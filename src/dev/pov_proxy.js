import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const mc = require('minecraft-protocol');
const nbt = require('prismarine-nbt');

const { states } = mc;

// Packets handled explicitly or unsafe to replay/forward verbatim to viewers.
const EXCLUDED_LIVE_S2C = new Set([
  'keep_alive',
  'ping',
  'start_configuration',
  'bundle_delimiter',
  'kick_disconnect',
  'disconnect',
  'compress',
  'set_compression',
  'encryption_begin',
  'cookie_request',
  'store_cookie',
  'transfer',
  'custom_payload',
  'player_chat',
  'add_resource_pack',
  'remove_resource_pack',
  'login',
  'respawn',
  'abilities',
  'position',
  'held_item_slot',
  'player_info',
]);

// Packets still forwarded upstream from the bot when a viewer takes manual control ($link).
const LINKED_PASSTHROUGH_C2S = new Set([
  'keep_alive',
  'pong',
  'chunk_batch_received',
  'configuration_acknowledged',
  'client_command',
  'settings',
  'chat_session_update',
]);

// Movement/action packets suppressed from the bot while a viewer holds manual control ($link).
const LINKED_SUPPRESSED_BOT_C2S = new Set([
  'position',
  'position_look',
  'look',
  'flying',
  'block_dig',
  'block_place',
  'use_item',
  'use_entity',
  'arm_animation',
  'held_item_slot',
  'window_click',
  'close_window',
  'entity_action',
  'steer_vehicle',
  'vehicle_move',
  'teleport_confirm',
]);

// Packets forwarded upstream from the linked viewer when holding manual control ($link).
const LINKED_VIEWER_C2S = new Set([
  'position',
  'position_look',
  'look',
  'flying',
  'block_dig',
  'block_place',
  'use_item',
  'use_entity',
  'arm_animation',
  'held_item_slot',
  'window_click',
  'close_window',
  'entity_action',
  'steer_vehicle',
  'vehicle_move',
  'teleport_confirm',
]);

const MAX_CHUNKS_DELTAS_PER_CHUNK = 512;

/**
 * Builds an anonymous NBT text component matching Minecraft 1.20.4 expectations.
 *
 * @param {string} text
 */
export function makeTextNbt(text) {
  return nbt.comp({ text: nbt.string(String(text ?? '')) });
}

/**
 * Extracts readable plain text from an anonymous/named NBT chat component.
 *
 * @param {unknown} node
 * @returns {string}
 */
export function nbtToPlainText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;

  let simplified = node;
  try {
    if (typeof node === 'object' && 'type' in node && 'value' in node) {
      simplified = nbt.simplify(node);
    }
  } catch {
    simplified = node;
  }

  return flattenSimplifiedChat(simplified);
}

function flattenSimplifiedChat(val) {
  if (val == null) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return val.map(flattenSimplifiedChat).join('');
  if (typeof val === 'object') {
    let out = '';
    if (typeof val.text === 'string') out += val.text;
    else if (typeof val[''] === 'string') out += val[''];
    if (typeof val.translate === 'string') {
      const args = Array.isArray(val.with) ? val.with.map(flattenSimplifiedChat).join(', ') : '';
      out += args ? `${val.translate}(${args})` : val.translate;
    }
    if (Array.isArray(val.extra)) {
      out += val.extra.map(flattenSimplifiedChat).join('');
    }
    return out;
  }
  return '';
}

/**
 * Normalizes `player_info` action bitflags into a plain boolean flags object.
 *
 * @param {number|object} action
 */
export function normalizePlayerInfoAction(action) {
  if (typeof action === 'number') {
    return {
      add_player: Boolean(action & 0x01),
      initialize_chat: Boolean(action & 0x02),
      update_game_mode: Boolean(action & 0x04),
      update_listed: Boolean(action & 0x08),
      update_latency: Boolean(action & 0x10),
      update_display_name: Boolean(action & 0x20),
    };
  }
  const obj = action && typeof action === 'object' ? action : {};
  return {
    add_player: Boolean(obj.add_player),
    initialize_chat: Boolean(obj.initialize_chat),
    update_game_mode: Boolean(obj.update_game_mode),
    update_listed: Boolean(obj.update_listed),
    update_latency: Boolean(obj.update_latency),
    update_display_name: Boolean(obj.update_display_name),
  };
}

/**
 * Resolves an S2C `position` packet against the previous Notchian pose using
 * 1.20.4 relative flags bits (0x01=X, 0x02=Y, 0x04=Z, 0x08=yaw, 0x10=pitch).
 */
export function resolvePositionPacket(prevPose, packet) {
  const prev = prevPose || { x: 0, y: 64, z: 0, yaw: 0, pitch: 0 };
  const flags = typeof packet?.flags === 'number' ? packet.flags : 0;
  return {
    x: (flags & 0x01) ? prev.x + packet.x : packet.x,
    y: (flags & 0x02) ? prev.y + packet.y : packet.y,
    z: (flags & 0x04) ? prev.z + packet.z : packet.z,
    yaw: (flags & 0x08) ? prev.yaw + packet.yaw : packet.yaw,
    pitch: (flags & 0x10) ? prev.pitch + packet.pitch : packet.pitch,
  };
}

function getFallbackPoseFromBot(bot) {
  const pos = bot?.entity?.position;
  const x = Number.isFinite(pos?.x) ? pos.x : 0;
  const y = Number.isFinite(pos?.y) ? pos.y : 64;
  const z = Number.isFinite(pos?.z) ? pos.z : 0;
  const rawYaw = Number.isFinite(bot?.entity?.yaw) ? bot.entity.yaw : 0;
  const rawPitch = Number.isFinite(bot?.entity?.pitch) ? bot.entity.pitch : 0;
  return {
    x,
    y,
    z,
    yaw: Math.fround((Math.PI - rawYaw) * (180 / Math.PI)),
    pitch: Math.fround(-rawPitch * (180 / Math.PI)),
  };
}

function syncBotEntityFromPose(bot, pose) {
  if (!bot?.entity || !pose) return;
  if (typeof bot.entity.position?.set === 'function') {
    bot.entity.position.set(pose.x, pose.y, pose.z);
  } else if (bot.entity.position) {
    bot.entity.position.x = pose.x;
    bot.entity.position.y = pose.y;
    bot.entity.position.z = pose.z;
  }
  const tau = Math.PI * 2;
  const radYaw = ((Math.PI - (pose.yaw * Math.PI) / 180) % tau + tau) % tau;
  let radPitch = (-pose.pitch * Math.PI) / 180;
  if (radPitch > Math.PI / 2) radPitch = Math.PI / 2;
  if (radPitch < -Math.PI / 2) radPitch = -Math.PI / 2;
  bot.entity.yaw = radYaw;
  bot.entity.pitch = radPitch;
}

/**
 * Installs a Survival POV Mirror Proxy onto a Mineflayer bot for Minecraft 1.20.4.
 * Must be called immediately after `mineflayer.createBot(...)` (before login)
 * so configuration-phase `registry_data` and `login` packets are captured.
 */
export function installPovProxy(bot, options = {}) {
  if (!bot?._client) {
    throw new Error('installPovProxy requiere bot._client inicializado');
  }
  if (bot.povProxy) {
    return bot.povProxy;
  }

  const host = options.HOST ?? options.host ?? '127.0.0.1';
  const port = options.PORT ?? options.port ?? 25566;
  const maxViewers = options.MAX_VIEWERS ?? options.maxViewers ?? 2;
  const allowTakeover = options.ALLOW_TAKEOVER ?? options.allowTakeover ?? true;
  const flyingStabilization = options.FLYING_STABILIZATION ?? options.flyingStabilization ?? true;
  const mirrorLookInVehicle = options.MIRROR_LOOK_IN_VEHICLE ?? options.mirrorLookInVehicle ?? true;
  const logPackets = options.LOG_PACKETS ?? options.logPackets ?? false;
  const targetVersion = options.version || '1.20.4';

  const state = {
    worldReady: false,
    botEntityId: null,
    loginPacket: null,
    difficulty: null,
    serverAbilities: { flags: 0, flyingSpeed: 0.05, walkingSpeed: 0.1 },
    rainState: 0,
    thunderState: 0,
    updateTime: null,
    spawnPosition: null,
    worldBorderInit: null,
    declareRecipes: null,
    tags: null,
    viewPosition: null,
    updateHealth: null,
    experience: null,
    heldSlot: 0,
    playerInventory: null,
    openWindow: null,
    pose: null,
    botMetadata: new Map(),
    botEffects: new Map(),
    chunks: new Map(),
    chunkDeltas: new Map(),
    players: new Map(),
    entities: new Map(),
    passengers: new Map(),
    botVehicleId: null,
  };

  const viewers = new Set();
  let linkedClient = null;
  let savedPhysicsEnabled = true;
  let closed = false;
  let teleportSeq = 100;
  let lastVehicleLook = { yaw: null, pitch: null };

  const shortestDegDelta = (a, b) => {
    const d = ((a - b) % 360 + 540) % 360 - 180;
    return Math.abs(d);
  };

  const nextTeleportId = () => {
    teleportSeq = (teleportSeq % 1000000) + 1;
    return teleportSeq;
  };

  const isInVehicle = () => state.botVehicleId !== null;

  const buildMirrorAbilities = () => {
    const base = state.serverAbilities || { flags: 0, flyingSpeed: 0.05, walkingSpeed: 0.1 };
    return {
      flags: ((base.flags ?? 0) & ~0x08) | 0x06,
      flyingSpeed: base.flyingSpeed ?? 0.05,
      walkingSpeed: base.walkingSpeed ?? 0.1,
    };
  };

  const abilitiesForViewer = (client) => {
    if (client === linkedClient || isInVehicle() || !flyingStabilization) {
      return state.serverAbilities;
    }
    return buildMirrorAbilities();
  };

  const safeWrite = (client, name, data) => {
    if (!client || client.ended || client.state !== states.PLAY) return false;
    try {
      client.write(name, data);
      return true;
    } catch (err) {
      console.warn(`[pov_proxy] error escribiendo '${name}' a ${client.username || 'viewer'}: ${err.message}`);
      return false;
    }
  };

  const sendSystemChat = (client, text) => {
    safeWrite(client, 'system_chat', {
      content: makeTextNbt(text),
      isActionBar: false,
    });
  };

  const broadcast = (name, data, { excludeLinked = false, onlyLinked = false } = {}) => {
    for (const client of viewers) {
      if (excludeLinked && client === linkedClient) continue;
      if (onlyLinked && client !== linkedClient) continue;
      safeWrite(client, name, data);
    }
  };

  const getCurrentPose = () => state.pose || getFallbackPoseFromBot(bot);

  const syncAbilitiesToNonLinkedViewers = () => {
    if (!flyingStabilization) return;
    const pkt = isInVehicle() ? state.serverAbilities : buildMirrorAbilities();
    broadcast('abilities', pkt, { excludeLinked: true });
  };

  const recordChunkDelta = (cx, cz, name, data) => {
    const key = `${cx},${cz}`;
    if (!state.chunks.has(key)) return;
    let list = state.chunkDeltas.get(key);
    if (!list) {
      list = [];
      state.chunkDeltas.set(key, list);
    }
    if (list.length >= MAX_CHUNKS_DELTAS_PER_CHUNK) {
      list.shift();
    }
    list.push([name, data]);
  };

  const serverOptions = {
    host,
    port,
    version: targetVersion,
    'online-mode': false,
    maxPlayers: maxViewers,
    keepAlive: true,
    hideErrors: true,
    motd: `Nila POV (${targetVersion})`,
  };

  const server = mc.createServer(serverOptions);

  server.on('error', (err) => {
    console.warn(`[pov_proxy] error del servidor local: ${err.message}`);
  });

  server.on('listening', () => {
    const addr = server.socketServer?.address?.();
    const listeningPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[pov_proxy] Visor POV activo en ${host}:${listeningPort} (Minecraft ${targetVersion})`);
  });

  // Preserve original bot._client.write before installing the C2S mirror wrapper.
  const botClient = bot._client;
  const origWrite = botClient.write.bind(botClient);

  const unlinkClient = (client, reasonText = '[POV] Control devuelto a Nila.') => {
    if (!client || linkedClient !== client) return false;
    linkedClient = null;
    bot.physicsEnabled = savedPhysicsEnabled;
    if (bot.entity?.velocity?.set) {
      bot.entity.velocity.set(0, 0, 0);
    }
    if (state.pose) {
      syncBotEntityFromPose(bot, state.pose);
    }
    if (viewers.has(client)) {
      safeWrite(client, 'abilities', abilitiesForViewer(client));
      const pose = getCurrentPose();
      safeWrite(client, 'position', {
        ...pose,
        flags: 0,
        teleportId: nextTeleportId(),
      });
      if (reasonText) sendSystemChat(client, reasonText);
    }
    console.log(`[pov_proxy] $unlink (${client.username})`);
    return true;
  };

  const linkClient = (client) => {
    if (!allowTakeover) {
      sendSystemChat(client, '[POV] El control manual ($link) está deshabilitado.');
      return false;
    }
    if (linkedClient && linkedClient !== client) {
      sendSystemChat(client, `[POV] No se puede enlazar: ${linkedClient.username} tiene el control.`);
      return false;
    }
    if (linkedClient === client) {
      sendSystemChat(client, '[POV] Ya estás en control ($unlink para devolverlo).');
      return false;
    }
    savedPhysicsEnabled = bot.physicsEnabled ?? true;
    linkedClient = client;
    bot.physicsEnabled = false;
    safeWrite(client, 'abilities', state.serverAbilities);
    sendSystemChat(client, '[POV] Control manual activo. Escribí $unlink en chat para devolverle el control a Nila.');
    console.log(`[pov_proxy] $link (${client.username})`);
    return true;
  };

  // Wrapper around outgoing packets from Mineflayer -> upstream server.
  botClient.write = function wrappedBotWrite(name, params) {
    if (closed) {
      return origWrite(name, params);
    }

    if (linkedClient) {
      if (LINKED_SUPPRESSED_BOT_C2S.has(name)) {
        return;
      }
      if (LINKED_PASSTHROUGH_C2S.has(name)) {
        return origWrite(name, params);
      }
      return origWrite(name, params);
    }

    const res = origWrite(name, params);

    if (!state.worldReady || viewers.size === 0 || botClient.state !== states.PLAY) {
      // Still keep state.pose/heldSlot up to date even before viewers join.
      updateLocalBotCacheFromC2S(name, params);
      return res;
    }

    updateLocalBotCacheFromC2S(name, params);

    switch (name) {
      case 'position_look':
      case 'position': {
        if (!isInVehicle()) {
          const pose = getCurrentPose();
          broadcast('position', {
            x: pose.x,
            y: pose.y,
            z: pose.z,
            yaw: pose.yaw,
            pitch: pose.pitch,
            flags: 0,
            teleportId: nextTeleportId(),
          }, { excludeLinked: true });
        }
        break;
      }
      case 'look': {
        const pose = getCurrentPose();
        if (!isInVehicle()) {
          broadcast('position', {
            x: pose.x,
            y: pose.y,
            z: pose.z,
            yaw: pose.yaw,
            pitch: pose.pitch,
            flags: 0,
            teleportId: nextTeleportId(),
          }, { excludeLinked: true });
        } else if (mirrorLookInVehicle) {
          const dYaw = lastVehicleLook.yaw === null ? Infinity : shortestDegDelta(pose.yaw, lastVehicleLook.yaw);
          const dPitch = lastVehicleLook.pitch === null ? Infinity : Math.abs(pose.pitch - lastVehicleLook.pitch);
          if (dYaw > 0.5 || dPitch > 0.5) {
            lastVehicleLook = { yaw: pose.yaw, pitch: pose.pitch };
            broadcast('position', {
              x: 0,
              y: 0,
              z: 0,
              yaw: pose.yaw,
              pitch: pose.pitch,
              flags: 0x07, // relative XYZ (0 delta), absolute yaw/pitch
              teleportId: nextTeleportId(),
            }, { excludeLinked: true });
          }
        }
        break;
      }
      case 'held_item_slot': {
        const slot = Number(params?.slotId ?? 0);
        broadcast('held_item_slot', { slot }, { excludeLinked: true });
        break;
      }
      case 'arm_animation': {
        if (state.botEntityId !== null) {
          broadcast('animation', {
            entityId: state.botEntityId,
            animation: params?.hand === 1 ? 3 : 0,
          }, { excludeLinked: true });
        }
        break;
      }
      case 'close_window': {
        if ((params?.windowId ?? 0) > 0) {
          broadcast('close_window', { windowId: params.windowId }, { excludeLinked: true });
        }
        break;
      }
    }

    return res;
  };

  function updateLocalBotCacheFromC2S(name, params) {
    if (!params) return;
    switch (name) {
      case 'position_look': {
        const prev = state.pose || getFallbackPoseFromBot(bot);
        state.pose = {
          x: params.x,
          y: params.y,
          z: params.z,
          yaw: Number.isFinite(params.yaw) ? params.yaw : prev.yaw,
          pitch: Number.isFinite(params.pitch) ? params.pitch : prev.pitch,
        };
        break;
      }
      case 'position': {
        const prev = state.pose || getFallbackPoseFromBot(bot);
        state.pose = {
          ...prev,
          x: params.x,
          y: params.y,
          z: params.z,
        };
        break;
      }
      case 'look': {
        const prev = state.pose || getFallbackPoseFromBot(bot);
        state.pose = {
          ...prev,
          yaw: Number.isFinite(params.yaw) ? params.yaw : prev.yaw,
          pitch: Number.isFinite(params.pitch) ? params.pitch : prev.pitch,
        };
        break;
      }
      case 'held_item_slot': {
        if (Number.isInteger(params.slotId)) {
          state.heldSlot = params.slotId;
        }
        break;
      }
      case 'close_window': {
        if ((params.windowId ?? 0) > 0 && state.openWindow?.openPacket?.windowId === params.windowId) {
          state.openWindow = null;
        }
        break;
      }
    }
  }

  function updateEntityMetadata(targetMap, entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (entry && entry.key !== undefined) {
        targetMap.set(entry.key, entry);
      }
    }
  }

  function formatPlayerChatAsSystemText(data) {
    const senderFromPacket = nbtToPlainText(data?.networkName);
    const senderFromTab = data?.senderUuid ? state.players.get(data.senderUuid)?.player?.name : '';
    const sender = (senderFromPacket || senderFromTab || '').trim();
    const contentText = nbtToPlainText(data?.unsignedChatContent) || data?.plainMessage || '';
    return sender ? `<${sender}> ${contentText}` : contentText;
  }

  function sanitizePlayerInfoPacket(data) {
    const flags = normalizePlayerInfoAction(data?.action);
    const entries = Array.isArray(data?.data) ? data.data : [];
    const sanitizedFlags = {
      ...flags,
      initialize_chat: false,
    };
    const sanitizedData = entries.map((entry) => {
      const copy = { ...entry };
      delete copy.chatSession;
      return copy;
    });
    return { action: sanitizedFlags, data: sanitizedData };
  }

  function cacheAndForwardPacket(data, meta) {
    const stateName = meta?.state;
    const name = meta?.name;
    if (!name) return;

    if (logPackets) {
      console.log(`[pov_proxy S2C] ${stateName}.${name}`);
    }

    if (stateName === states.CONFIGURATION) {
      if (name === 'registry_data' && data?.codec) {
        serverOptions.registryCodec = data.codec;
      } else if (name === 'tags') {
        state.tags = data;
      }
      return;
    }

    if (stateName !== states.PLAY) return;

    switch (name) {
      case 'login': {
        state.loginPacket = { ...data };
        state.botEntityId = data.entityId;
        state.worldReady = true;
        server.motd = `POV de ${bot.username || 'Nila'} (${targetVersion})`;
        return;
      }
      case 'respawn': {
        const wasInVehicle = isInVehicle();
        state.chunks.clear();
        state.chunkDeltas.clear();
        state.entities.clear();
        state.passengers.clear();
        state.openWindow = null;
        state.botVehicleId = null;
        if (state.loginPacket) {
          state.loginPacket = {
            ...state.loginPacket,
            worldType: data.dimension ?? state.loginPacket.worldType,
            worldName: data.worldName ?? state.loginPacket.worldName,
            hashedSeed: data.hashedSeed ?? state.loginPacket.hashedSeed,
            gameMode: data.gamemode ?? state.loginPacket.gameMode,
            previousGameMode: data.previousGamemode ?? state.loginPacket.previousGameMode,
            isDebug: data.isDebug ?? state.loginPacket.isDebug,
            isFlat: data.isFlat ?? state.loginPacket.isFlat,
            death: data.death !== undefined ? data.death : state.loginPacket.death,
            portalCooldown: data.portalCooldown ?? state.loginPacket.portalCooldown,
          };
        }
        broadcast('respawn', data);
        if (!wasInVehicle || !isInVehicle()) {
          syncAbilitiesToNonLinkedViewers();
        }
        return;
      }
      case 'difficulty': {
        state.difficulty = data;
        break;
      }
      case 'abilities': {
        state.serverAbilities = { ...data };
        if (linkedClient) {
          safeWrite(linkedClient, 'abilities', state.serverAbilities);
        }
        broadcast('abilities', isInVehicle() || !flyingStabilization ? state.serverAbilities : buildMirrorAbilities(), { excludeLinked: true });
        return;
      }
      case 'game_state_change': {
        if (data.reason === 1) state.rainState = 1;
        else if (data.reason === 2) state.rainState = 0;
        else if (data.reason === 7) state.rainState = data.gameMode ?? 0;
        else if (data.reason === 8) state.thunderState = data.gameMode ?? 0;
        else if (data.reason === 3 && state.loginPacket) {
          state.loginPacket.gameMode = Math.round(data.gameMode ?? 0);
        }
        break;
      }
      case 'update_time': {
        state.updateTime = data;
        break;
      }
      case 'spawn_position': {
        state.spawnPosition = data;
        break;
      }
      case 'initialize_world_border': {
        state.worldBorderInit = { ...data };
        break;
      }
      case 'world_border_size': {
        if (state.worldBorderInit) {
          state.worldBorderInit.newDiameter = data.diameter;
          state.worldBorderInit.oldDiameter = data.diameter;
        }
        break;
      }
      case 'world_border_center': {
        if (state.worldBorderInit) {
          state.worldBorderInit.x = data.x;
          state.worldBorderInit.z = data.z;
        }
        break;
      }
      case 'declare_recipes': {
        state.declareRecipes = data;
        break;
      }
      case 'tags': {
        state.tags = data;
        break;
      }
      case 'update_view_position': {
        state.viewPosition = { chunkX: data.chunkX, chunkZ: data.chunkZ };
        break;
      }
      case 'update_health': {
        state.updateHealth = data;
        break;
      }
      case 'experience': {
        state.experience = data;
        break;
      }
      case 'held_item_slot': {
        state.heldSlot = data.slot;
        broadcast('held_item_slot', data);
        return;
      }
      case 'position': {
        const resolved = resolvePositionPacket(state.pose || getFallbackPoseFromBot(bot), data);
        state.pose = resolved;
        if (linkedClient) {
          safeWrite(linkedClient, 'position', data);
        }
        broadcast('position', {
          ...resolved,
          flags: 0,
          teleportId: nextTeleportId(),
        }, { excludeLinked: true });
        return;
      }
      case 'window_items': {
        if (data.windowId === 0) {
          state.playerInventory = {
            windowId: 0,
            stateId: data.stateId ?? 0,
            items: Array.isArray(data.items) ? [...data.items] : [],
            carriedItem: data.carriedItem ?? { present: false },
          };
        } else if (state.openWindow?.openPacket?.windowId === data.windowId) {
          state.openWindow.itemsPacket = data;
          state.openWindow.slotUpdates.clear();
        }
        break;
      }
      case 'set_slot': {
        if (data.windowId === 0) {
          if (state.playerInventory?.items && data.slot >= 0 && data.slot < state.playerInventory.items.length) {
            state.playerInventory.items[data.slot] = data.item;
            if (data.stateId !== undefined) state.playerInventory.stateId = data.stateId;
          }
        } else if (data.windowId === -1 && state.playerInventory) {
          state.playerInventory.carriedItem = data.item;
        } else if (state.openWindow?.openPacket?.windowId === data.windowId) {
          state.openWindow.slotUpdates.set(data.slot, data);
        }
        break;
      }
      case 'open_window': {
        state.openWindow = {
          openPacket: data,
          itemsPacket: null,
          slotUpdates: new Map(),
        };
        break;
      }
      case 'close_window': {
        if ((data.windowId ?? 0) > 0 && state.openWindow?.openPacket?.windowId === data.windowId) {
          state.openWindow = null;
        }
        break;
      }
      case 'map_chunk': {
        const key = `${data.x},${data.z}`;
        state.chunks.set(key, data);
        state.chunkDeltas.delete(key);
        break;
      }
      case 'unload_chunk': {
        const key = `${data.chunkX},${data.chunkZ}`;
        state.chunks.delete(key);
        state.chunkDeltas.delete(key);
        break;
      }
      case 'block_change':
      case 'tile_entity_data': {
        if (data?.location) {
          recordChunkDelta(data.location.x >> 4, data.location.z >> 4, name, data);
        }
        break;
      }
      case 'multi_block_change': {
        if (data?.chunkCoordinates) {
          recordChunkDelta(data.chunkCoordinates.x, data.chunkCoordinates.z, name, data);
        }
        break;
      }
      case 'player_info': {
        const flags = normalizePlayerInfoAction(data.action);
        const entries = Array.isArray(data.data) ? data.data : [];
        for (const entry of entries) {
          if (!entry?.uuid) continue;
          const prev = state.players.get(entry.uuid) || { uuid: entry.uuid };
          if (flags.add_player && entry.player) {
            prev.player = {
              name: entry.player.name,
              properties: Array.isArray(entry.player.properties) ? entry.player.properties : [],
            };
          }
          if (flags.update_game_mode && entry.gamemode !== undefined) {
            prev.gamemode = entry.gamemode;
          }
          if (flags.update_listed && entry.listed !== undefined) {
            prev.listed = entry.listed;
          }
          if (flags.update_latency && entry.latency !== undefined) {
            prev.latency = entry.latency;
          }
          if (flags.update_display_name) {
            prev.displayName = entry.displayName;
          }
          state.players.set(entry.uuid, prev);
        }
        broadcast('player_info', sanitizePlayerInfoPacket(data));
        return;
      }
      case 'player_remove': {
        if (Array.isArray(data?.players)) {
          for (const uuid of data.players) {
            state.players.delete(uuid);
          }
        }
        break;
      }
      case 'spawn_entity':
      case 'spawn_entity_experience_orb': {
        state.entities.set(data.entityId, {
          spawnName: name,
          data: { ...data },
          x: data.x,
          y: data.y,
          z: data.z,
          yaw: data.yaw ?? 0,
          pitch: data.pitch ?? 0,
          headYaw: data.headPitch ?? data.yaw ?? 0,
          metadata: new Map(),
          equipment: new Map(),
        });
        break;
      }
      case 'rel_entity_move': {
        const ent = state.entities.get(data.entityId);
        if (ent) {
          ent.x += (data.dX || 0) / 4096;
          ent.y += (data.dY || 0) / 4096;
          ent.z += (data.dZ || 0) / 4096;
        }
        break;
      }
      case 'entity_move_look': {
        const ent = state.entities.get(data.entityId);
        if (ent) {
          ent.x += (data.dX || 0) / 4096;
          ent.y += (data.dY || 0) / 4096;
          ent.z += (data.dZ || 0) / 4096;
          ent.yaw = data.yaw;
          ent.pitch = data.pitch;
        }
        break;
      }
      case 'entity_teleport': {
        const ent = state.entities.get(data.entityId);
        if (ent) {
          ent.x = data.x;
          ent.y = data.y;
          ent.z = data.z;
          ent.yaw = data.yaw;
          ent.pitch = data.pitch;
        }
        break;
      }
      case 'entity_look': {
        const ent = state.entities.get(data.entityId);
        if (ent) {
          ent.yaw = data.yaw;
          ent.pitch = data.pitch;
        }
        break;
      }
      case 'entity_head_rotation': {
        const ent = state.entities.get(data.entityId);
        if (ent) {
          ent.headYaw = data.headYaw;
        }
        break;
      }
      case 'entity_metadata': {
        if (data.entityId === state.botEntityId) {
          updateEntityMetadata(state.botMetadata, data.metadata);
        } else {
          const ent = state.entities.get(data.entityId);
          if (ent) updateEntityMetadata(ent.metadata, data.metadata);
        }
        break;
      }
      case 'entity_equipment': {
        const ent = state.entities.get(data.entityId);
        if (ent && Array.isArray(data.equipments)) {
          for (const eq of data.equipments) {
            if (eq && eq.slot !== undefined) {
              ent.equipment.set(eq.slot, eq);
            }
          }
        }
        break;
      }
      case 'set_passengers': {
        const list = Array.isArray(data.passengers) ? [...data.passengers] : [];
        if (list.length > 0) {
          state.passengers.set(data.entityId, list);
        } else {
          state.passengers.delete(data.entityId);
        }
        const wasInVehicle = state.botVehicleId !== null;
        if (state.botEntityId !== null) {
          if (list.includes(state.botEntityId)) {
            state.botVehicleId = data.entityId;
          } else if (state.botVehicleId === data.entityId) {
            state.botVehicleId = null;
          }
        }
        const nowInVehicle = state.botVehicleId !== null;
        broadcast('set_passengers', data);
        if (wasInVehicle !== nowInVehicle) {
          lastVehicleLook = { yaw: null, pitch: null };
          syncAbilitiesToNonLinkedViewers();
          if (!nowInVehicle) {
            const pose = getCurrentPose();
            broadcast('position', {
              ...pose,
              flags: 0,
              teleportId: nextTeleportId(),
            }, { excludeLinked: true });
          }
        }
        return;
      }
      case 'entity_destroy': {
        if (Array.isArray(data?.entityIds)) {
          let exitedVehicle = false;
          for (const id of data.entityIds) {
            state.entities.delete(id);
            state.passengers.delete(id);
            if (state.botVehicleId === id) {
              state.botVehicleId = null;
              exitedVehicle = true;
            }
          }
          if (exitedVehicle) {
            lastVehicleLook = { yaw: null, pitch: null };
            syncAbilitiesToNonLinkedViewers();
          }
        }
        break;
      }
      case 'entity_effect': {
        if (data.entityId === state.botEntityId) {
          state.botEffects.set(data.effectId, data);
        }
        break;
      }
      case 'remove_entity_effect': {
        if (data.entityId === state.botEntityId) {
          state.botEffects.delete(data.effectId);
        }
        break;
      }
      case 'player_chat': {
        const text = formatPlayerChatAsSystemText(data);
        if (text) {
          broadcast('system_chat', {
            content: makeTextNbt(text),
            isActionBar: false,
          });
        }
        return;
      }
    }

    if (!EXCLUDED_LIVE_S2C.has(name)) {
      broadcast(name, data);
    }
  }

  botClient.on('packet', cacheAndForwardPacket);

  function replayStateToViewer(client) {
    safeWrite(client, 'login', state.loginPacket);

    if (state.difficulty) {
      safeWrite(client, 'difficulty', state.difficulty);
    }

    safeWrite(client, 'abilities', abilitiesForViewer(client));
    safeWrite(client, 'held_item_slot', { slot: state.heldSlot ?? 0 });

    if (state.tags) {
      safeWrite(client, 'tags', state.tags);
    }
    if (state.declareRecipes) {
      safeWrite(client, 'declare_recipes', state.declareRecipes);
    }
    if (state.updateTime) {
      safeWrite(client, 'update_time', state.updateTime);
    }
    if (state.spawnPosition) {
      safeWrite(client, 'spawn_position', state.spawnPosition);
    }
    if (state.worldBorderInit) {
      safeWrite(client, 'initialize_world_border', state.worldBorderInit);
    }

    // Signals Vanilla 1.20.3+ client to begin accepting chunks and leave "Loading terrain..."
    safeWrite(client, 'game_state_change', { reason: 13, gameMode: 0 });
    if (state.rainState > 0) {
      safeWrite(client, 'game_state_change', { reason: 1, gameMode: 0 });
      safeWrite(client, 'game_state_change', { reason: 7, gameMode: state.rainState });
    }
    if (state.thunderState > 0) {
      safeWrite(client, 'game_state_change', { reason: 8, gameMode: state.thunderState });
    }

    const pose = getCurrentPose();
    const viewPos = {
      chunkX: Math.floor(pose.x) >> 4,
      chunkZ: Math.floor(pose.z) >> 4,
    };
    safeWrite(client, 'update_view_position', viewPos);

    if (state.chunks.size > 0) {
      safeWrite(client, 'chunk_batch_start', {});
      let sentChunks = 0;
      for (const chunkPkt of state.chunks.values()) {
        if (safeWrite(client, 'map_chunk', chunkPkt)) sentChunks++;
      }
      safeWrite(client, 'chunk_batch_finished', { batchSize: sentChunks });
      for (const deltas of state.chunkDeltas.values()) {
        for (const [deltaName, deltaData] of deltas) {
          safeWrite(client, deltaName, deltaData);
        }
      }
    }

    const playerEntries = Array.from(state.players.values()).filter((p) => p.player?.name);
    if (playerEntries.length > 0) {
      safeWrite(client, 'player_info', {
        action: {
          add_player: true,
          initialize_chat: false,
          update_game_mode: true,
          update_listed: true,
          update_latency: true,
          update_display_name: false,
        },
        data: playerEntries.map((p) => ({
          uuid: p.uuid,
          player: p.player,
          gamemode: p.gamemode ?? 0,
          listed: p.listed ?? 1,
          latency: p.latency ?? 0,
        })),
      });

      const withDisplay = playerEntries.filter((p) => p.displayName !== undefined);
      if (withDisplay.length > 0) {
        safeWrite(client, 'player_info', {
          action: {
            add_player: false,
            initialize_chat: false,
            update_game_mode: false,
            update_listed: false,
            update_latency: false,
            update_display_name: true,
          },
          data: withDisplay.map((p) => ({
            uuid: p.uuid,
            displayName: p.displayName,
          })),
        });
      }
    }

    for (const ent of state.entities.values()) {
      const spawnData = {
        ...ent.data,
        x: ent.x,
        y: ent.y,
        z: ent.z,
      };
      if (ent.spawnName === 'spawn_entity') {
        spawnData.yaw = ent.yaw;
        spawnData.pitch = ent.pitch;
        spawnData.headPitch = ent.headYaw;
      }
      safeWrite(client, ent.spawnName, spawnData);
      if (ent.spawnName === 'spawn_entity') {
        safeWrite(client, 'entity_head_rotation', {
          entityId: ent.data.entityId,
          headYaw: ent.headYaw,
        });
      }
      if (ent.metadata.size > 0) {
        safeWrite(client, 'entity_metadata', {
          entityId: ent.data.entityId,
          metadata: Array.from(ent.metadata.values()),
        });
      }
      if (ent.equipment.size > 0) {
        safeWrite(client, 'entity_equipment', {
          entityId: ent.data.entityId,
          equipments: Array.from(ent.equipment.values()),
        });
      }
    }

    for (const [vehicleId, passengerList] of state.passengers.entries()) {
      safeWrite(client, 'set_passengers', {
        entityId: vehicleId,
        passengers: passengerList,
      });
    }

    if (state.botEntityId !== null && state.botMetadata.size > 0) {
      safeWrite(client, 'entity_metadata', {
        entityId: state.botEntityId,
        metadata: Array.from(state.botMetadata.values()),
      });
    }
    for (const eff of state.botEffects.values()) {
      safeWrite(client, 'entity_effect', eff);
    }

    if (state.playerInventory) {
      safeWrite(client, 'window_items', state.playerInventory);
    }
    if (state.openWindow) {
      safeWrite(client, 'open_window', state.openWindow.openPacket);
      if (state.openWindow.itemsPacket) {
        safeWrite(client, 'window_items', state.openWindow.itemsPacket);
      }
      for (const slotPkt of state.openWindow.slotUpdates.values()) {
        safeWrite(client, 'set_slot', slotPkt);
      }
    }

    if (state.updateHealth) {
      safeWrite(client, 'update_health', state.updateHealth);
    }
    if (state.experience) {
      safeWrite(client, 'experience', state.experience);
    }

    safeWrite(client, 'position', {
      ...pose,
      flags: 0,
      teleportId: nextTeleportId(),
    });
  }

  function handleViewerChat(client, rawMessage) {
    const message = String(rawMessage || '').trim();
    if (!message) return;

    if (message.startsWith('$')) {
      const cmd = message.slice(1).trim().toLowerCase();
      if (cmd === 'help' || cmd === 'pov') {
        sendSystemChat(client, '[POV] Comandos locales:');
        sendSystemChat(client, '  $tp     - Re-sincroniza tu cámara con Nila');
        sendSystemChat(client, '  $link   - Toma control manual temporal de Nila');
        sendSystemChat(client, '  $unlink - Devuelve el control a Nila (modo POV Survival)');
        sendSystemChat(client, '  $help   - Muestra esta ayuda');
        return;
      }
      if (cmd === 'tp') {
        const pose = getCurrentPose();
        safeWrite(client, 'position', {
          ...pose,
          flags: 0,
          teleportId: nextTeleportId(),
        });
        sendSystemChat(client, '[POV] Cámara sincronizada con Nila.');
        return;
      }
      if (cmd === 'link') {
        linkClient(client);
        return;
      }
      if (cmd === 'unlink') {
        if (!unlinkClient(client)) {
          sendSystemChat(client, '[POV] No estás en control actualmente.');
        }
        return;
      }
      sendSystemChat(client, `[POV] Comando desconocido "$${cmd}". Escribí $help.`);
      return;
    }

    if (client === linkedClient) {
      if (typeof bot.chat === 'function') {
        bot.chat(message.slice(0, 250));
      } else {
        origWrite('chat_message', {
          message: message.slice(0, 250),
          timestamp: BigInt(Date.now()),
          salt: 0n,
          signature: undefined,
          offset: 0,
          acknowledged: Buffer.alloc(3),
        });
      }
    } else {
      const now = Date.now();
      if (!client._lastPovChatHint || now - client._lastPovChatHint > 5000) {
        client._lastPovChatHint = now;
        sendSystemChat(client, '[POV] Modo espejo (solo lectura). Escribí $help para ver comandos o $link para controlar.');
      }
    }
  }

  server.on('playerJoin', (client) => {
    client.on('error', (err) => {
      console.warn(`[pov_proxy] error cliente ${client.username || 'viewer'}: ${err.message}`);
    });

    if (closed || !state.worldReady || !state.loginPacket) {
      client.end('Nila aún no terminó de entrar al servidor. Reintentá en unos segundos.');
      return;
    }

    if (viewers.size >= maxViewers) {
      client.end(`Visor POV lleno (máximo ${maxViewers} conexiones).`);
      return;
    }

    viewers.add(client);
    console.log(`[pov_proxy] Viewer "${client.username}" conectado (${viewers.size}/${maxViewers})`);

    replayStateToViewer(client);
    sendSystemChat(client, '[POV] Conectado al POV Survival de Nila. Escribí $help para ver comandos.');

    client.on('packet', (data, meta) => {
      if (meta?.state !== states.PLAY || !meta?.name) return;
      const name = meta.name;

      if (name === 'chat_message') {
        handleViewerChat(client, data?.message);
        return;
      }

      if (client !== linkedClient) {
        // Mirror mode: discard client inputs so viewer never moves Nila or sends upstream packets.
        return;
      }

      if (!LINKED_VIEWER_C2S.has(name)) return;

      if (name === 'position_look') {
        state.pose = { x: data.x, y: data.y, z: data.z, yaw: data.yaw, pitch: data.pitch };
        syncBotEntityFromPose(bot, state.pose);
      } else if (name === 'position') {
        const prev = getCurrentPose();
        state.pose = { ...prev, x: data.x, y: data.y, z: data.z };
        syncBotEntityFromPose(bot, state.pose);
      } else if (name === 'look') {
        const prev = getCurrentPose();
        state.pose = { ...prev, yaw: data.yaw, pitch: data.pitch };
        syncBotEntityFromPose(bot, state.pose);
      } else if (name === 'held_item_slot' && Number.isInteger(data?.slotId)) {
        state.heldSlot = data.slotId;
      } else if (name === 'close_window' && (data?.windowId ?? 0) > 0) {
        if (state.openWindow?.openPacket?.windowId === data.windowId) {
          state.openWindow = null;
        }
      }

      origWrite(name, data);
    });

    client.once('end', () => {
      viewers.delete(client);
      if (linkedClient === client) {
        linkedClient = null;
        bot.physicsEnabled = true;
        if (state.pose) syncBotEntityFromPose(bot, state.pose);
        console.log(`[pov_proxy] Viewer "${client.username}" desconectado; control devuelto a Nila`);
      } else {
        console.log(`[pov_proxy] Viewer "${client.username}" desconectado (${viewers.size}/${maxViewers})`);
      }
    });
  });

  function close() {
    if (closed) return;
    closed = true;

    if (linkedClient) {
      linkedClient = null;
      bot.physicsEnabled = true;
    }

    botClient.removeListener('packet', cacheAndForwardPacket);
    if (botClient.write !== origWrite) {
      botClient.write = origWrite;
    }

    for (const client of Array.from(viewers)) {
      try {
        client.end('Proxy POV cerrado');
      } catch {}
    }
    viewers.clear();

    try {
      server.close();
    } catch {}
  }

  bot.once('end', close);

  return {
    server,
    state,
    getAddress: () => server.socketServer?.address?.() || { host, port },
    getViewerCount: () => viewers.size,
    getLinkedClient: () => linkedClient,
    close,
  };
}

export default installPovProxy;
