import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import {
  installPovProxy,
  makeTextNbt,
  nbtToPlainText,
  normalizePlayerInfoAction,
  resolvePositionPacket,
} from '../src/dev/pov_proxy.js';

const require = createRequire(import.meta.url);
const mc = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const mcData = require('minecraft-data')('1.20.4');
const ChunkColumn = require('prismarine-chunk')('1.20.4');
const nbt = require('prismarine-nbt');

const VERSION = '1.20.4';

function buildEmptyChunkPacket(x, z) {
  const col = new ChunkColumn({ minY: -64, worldHeight: 384 });
  return {
    x,
    z,
    heightmaps: {
      type: 'compound',
      name: '',
      value: {
        MOTION_BLOCKING: { type: 'longArray', value: new Array(37).fill([0, 0]) },
      },
    },
    chunkData: col.dump(),
    blockEntities: [],
    ...col.dumpLight(),
  };
}

function makeTestItem(name, count = 1) {
  const item = mcData.itemsByName[name];
  assert.ok(item, `item desconocido en 1.20.4: ${name}`);
  return { present: true, itemId: item.id, itemCount: count, nbtData: undefined };
}

function emptySlots46(overrides = {}) {
  const slots = new Array(46).fill({ present: false });
  for (const [idx, val] of Object.entries(overrides)) {
    slots[Number(idx)] = val;
  }
  return slots;
}

function waitForEvent(emitter, eventName, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.removeListener(eventName, onEvent);
      reject(new Error(`Timeout esperando evento '${eventName}'`));
    }, timeoutMs);
    function onEvent(...args) {
      if (predicate(...args)) {
        clearTimeout(timer);
        emitter.removeListener(eventName, onEvent);
        resolve(args.length <= 1 ? args[0] : args);
      }
    }
    emitter.on(eventName, onEvent);
  });
}

function collectPackets(client) {
  const packets = [];
  const listeners = [];
  client.on('packet', (data, meta) => {
    if (meta?.state !== mc.states.PLAY) return;
    const entry = { name: meta.name, data };
    packets.push(entry);
    for (let i = listeners.length - 1; i >= 0; i--) {
      const l = listeners[i];
      if (l.name === meta.name && l.pred(data)) {
        listeners.splice(i, 1);
        l.resolve(data);
      }
    }
  });
  return {
    packets,
    waitPacket(name, pred = () => true, timeoutMs = 4000) {
      const existing = packets.find((p) => p.name === name && pred(p.data));
      if (existing) return Promise.resolve(existing.data);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = listeners.findIndex((x) => x.resolve === resolve);
          if (idx >= 0) listeners.splice(idx, 1);
          reject(new Error(`Timeout esperando paquete S2C '${name}'`));
        }, timeoutMs);
        listeners.push({
          name,
          pred,
          resolve: (d) => {
            clearTimeout(timer);
            resolve(d);
          },
        });
      });
    },
    clear() {
      packets.length = 0;
    },
  };
}

function sendViewerChat(client, message) {
  client.write('chat_message', {
    message,
    timestamp: BigInt(Date.now()),
    salt: 0n,
    signature: undefined,
    offset: 0,
    acknowledged: Buffer.alloc(3),
  });
}

async function createHarness() {
  const upstreamPacketsC2S = [];
  const createdViewers = [];
  let upstreamClient = null;

  const upstream = mc.createServer({
    host: '127.0.0.1',
    port: 0,
    version: VERSION,
    'online-mode': false,
    keepAlive: false,
    hideErrors: true,
  });

  await waitForEvent(upstream, 'listening');
  const upstreamPort = upstream.socketServer.address().port;

  const botJoinedPromise = new Promise((resolve) => {
    upstream.on('playerJoin', (client) => {
      upstreamClient = client;
      client.on('packet', (data, meta) => {
        if (meta?.state === mc.states.PLAY) {
          upstreamPacketsC2S.push({ name: meta.name, data });
        }
      });

      const loginPacket = {
        ...mcData.loginPacket,
        entityId: 42,
        gameMode: 0,
        previousGameMode: -1,
        worldType: 'minecraft:overworld',
        worldName: 'minecraft:overworld',
      };
      delete loginPacket.dimensionCodec;

      client.write('login', loginPacket);
      client.write('difficulty', { difficulty: 2, difficultyLocked: false });
      client.write('abilities', { flags: 0, flyingSpeed: 0.05, walkingSpeed: 0.1 });
      client.write('held_item_slot', { slot: 2 });
      client.write('game_state_change', { reason: 13, gameMode: 0 });
      client.write('update_time', { age: 100n, time: 6000n });
      client.write('spawn_position', { location: { x: 10, y: 65, z: 20 }, angle: 0 });
      client.write('update_view_position', { chunkX: 0, chunkZ: 1 });
      client.write('map_chunk', buildEmptyChunkPacket(0, 1));
      client.write('block_change', {
        location: { x: 11, y: 64, z: 21 },
        type: 1,
      });
      client.write('player_info', {
        action: {
          add_player: true,
          initialize_chat: false,
          update_game_mode: true,
          update_listed: true,
          update_latency: true,
          update_display_name: false,
        },
        data: [
          {
            uuid: client.uuid,
            player: { name: 'Nila', properties: [] },
            gamemode: 0,
            listed: 1,
            latency: 15,
          },
          {
            uuid: '11111111-1111-3111-8111-111111111111',
            player: { name: 'Piero', properties: [] },
            gamemode: 0,
            listed: 1,
            latency: 25,
          },
        ],
      });
      client.write('spawn_entity', {
        entityId: 77,
        objectUUID: '22222222-2222-3222-8222-222222222222',
        type: mcData.entitiesByName.boat.id,
        x: 12.5,
        y: 64,
        z: 22.5,
        pitch: 0,
        yaw: 0,
        headPitch: 0,
        objectData: 0,
        velocityX: 0,
        velocityY: 0,
        velocityZ: 0,
      });
      client.write('window_items', {
        windowId: 0,
        stateId: 5,
        items: emptySlots46({
          36: makeTestItem('diamond_pickaxe', 1),
          38: makeTestItem('oak_log', 4),
        }),
        carriedItem: { present: false },
      });
      client.write('update_health', { health: 17.5, food: 18, foodSaturation: 4.0 });
      client.write('experience', { experienceBar: 0.5, level: 7, totalExperience: 120 });
      client.write('position', {
        x: 10.5,
        y: 64,
        z: 20.5,
        yaw: 90,
        pitch: 15,
        flags: 0,
        teleportId: 1,
      });

      resolve(client);
    });
  });

  const bot = mineflayer.createBot({
    host: '127.0.0.1',
    port: upstreamPort,
    username: 'Nila',
    auth: 'offline',
    version: VERSION,
    hideErrors: true,
    physicsEnabled: false,
  });

  const proxy = installPovProxy(bot, {
    HOST: '127.0.0.1',
    PORT: 0,
    MAX_VIEWERS: 2,
    ALLOW_TAKEOVER: true,
    FLYING_STABILIZATION: true,
    MIRROR_LOOK_IN_VEHICLE: true,
    version: VERSION,
  });

  await Promise.all([
    botJoinedPromise,
    waitForEvent(bot, 'spawn'),
    proxy.server.socketServer?.listening
      ? Promise.resolve()
      : waitForEvent(proxy.server, 'listening'),
  ]);

  const proxyPort = proxy.getAddress().port;

  async function connectViewer(username = 'PieroCam') {
    const viewer = mc.createClient({
      host: '127.0.0.1',
      port: proxyPort,
      username,
      auth: 'offline',
      version: VERSION,
      hideErrors: true,
    });
    createdViewers.push(viewer);
    const recorder = collectPackets(viewer);
    await waitForEvent(viewer, 'playerJoin');
    return { viewer, recorder };
  }

  async function teardown() {
    for (const v of createdViewers) {
      try { v.end('test_done'); } catch {}
      try { v.socket?.destroy?.(); } catch {}
    }
    proxy.close();
    try { bot.end('test_done'); } catch {}
    try { bot._client?.socket?.destroy?.(); } catch {}
    try { upstreamClient?.end?.('test_done'); } catch {}
    try { upstreamClient?.socket?.destroy?.(); } catch {}
    try { upstream.close(); } catch {}
  }

  return {
    upstream,
    get upstreamClient() { return upstreamClient; },
    upstreamPacketsC2S,
    bot,
    proxy,
    connectViewer,
    teardown,
  };
}

test('helpers: nbt, position flags y player_info action', () => {
  const comp = makeTextNbt('Hola Nila');
  assert.equal(nbtToPlainText(comp), 'Hola Nila');
  assert.equal(
    nbtToPlainText(nbt.comp({
      text: nbt.string(''),
      extra: nbt.list(nbt.comp([{ text: nbt.string('Piero') }])),
    })),
    'Piero',
  );

  const pose = resolvePositionPacket(
    { x: 10, y: 64, z: 20, yaw: 90, pitch: 10 },
    { x: 2, y: -1, z: 5, yaw: 180, pitch: -5, flags: 0x01 | 0x04 | 0x10 },
  );
  assert.deepEqual(pose, { x: 12, y: -1, z: 25, yaw: 180, pitch: 5 });

  assert.deepEqual(normalizePlayerInfoAction(0x2d), {
    add_player: true,
    initialize_chat: false,
    update_game_mode: true,
    update_listed: true,
    update_latency: false,
    update_display_name: true,
  });
});

test('1.20.4 mid-session join recibe estado Survival completo, inventario, chunks, entidades y POV', async () => {
  const h = await createHarness();
  try {
    const { viewer, recorder } = await h.connectViewer('ObsCam');

    const login = await recorder.waitPacket('login');
    assert.equal(login.entityId, 42);
    assert.equal(login.gameMode, 0);

    const abilities = await recorder.waitPacket('abilities');
    assert.equal(abilities.flags & 0x06, 0x06);

    const gsc = await recorder.waitPacket('game_state_change', (d) => d.reason === 13);
    assert.equal(gsc.reason, 13);

    const held = await recorder.waitPacket('held_item_slot');
    assert.equal(held.slot, 2);

    const health = await recorder.waitPacket('update_health');
    assert.equal(health.health, 17.5);
    assert.equal(health.food, 18);

    const exp = await recorder.waitPacket('experience');
    assert.equal(exp.level, 7);

    const inv = await recorder.waitPacket('window_items', (d) => d.windowId === 0);
    assert.equal(inv.items[38].itemId, mcData.itemsByName.oak_log.id);
    assert.equal(inv.items[38].itemCount, 4);

    await recorder.waitPacket('map_chunk', (d) => d.x === 0 && d.z === 1);
    await recorder.waitPacket('block_change', (d) => d.location.x === 11 && d.location.z === 21);
    await recorder.waitPacket('spawn_entity', (d) => d.entityId === 77);
    await recorder.waitPacket('player_info', (d) => d.data.some((p) => p.player?.name === 'Piero'));

    const pos = await recorder.waitPacket('position');
    assert.equal(pos.x, 10.5);
    assert.equal(pos.z, 20.5);
    assert.equal(pos.yaw, 90);

    viewer.end();
  } finally {
    await h.teardown();
  }
});

test('mirroring C2S del bot y S2C de Aternos (movimiento, hotbar, brazo, cofre, chat, barco)', async () => {
  const h = await createHarness();
  try {
    const { viewer, recorder } = await h.connectViewer('ObsStream');
    await recorder.waitPacket('position');
    recorder.clear();

    // 1. Bot moves + changes held item + swings arm + closes window -> mirrored to viewer
    h.bot._client.write('position_look', {
      x: 14.25,
      y: 65,
      z: 24.75,
      yaw: 135,
      pitch: -20,
      onGround: true,
    });
    const mirroredPos = await recorder.waitPacket('position', (d) => Math.abs(d.x - 14.25) < 0.01);
    assert.equal(mirroredPos.yaw, 135);
    assert.equal(mirroredPos.pitch, -20);

    h.bot._client.write('held_item_slot', { slotId: 5 });
    const mirroredSlot = await recorder.waitPacket('held_item_slot');
    assert.equal(mirroredSlot.slot, 5);

    h.bot._client.write('arm_animation', { hand: 0 });
    const mirroredSwing = await recorder.waitPacket('animation');
    assert.equal(mirroredSwing.entityId, 42);
    assert.equal(mirroredSwing.animation, 0);

    // 2. Upstream opens crafting table + puts item + bot closes it
    h.upstreamClient.write('open_window', {
      windowId: 3,
      inventoryType: 11,
      windowTitle: makeTextNbt('Mesa'),
    });
    const opened = await recorder.waitPacket('open_window', (d) => d.windowId === 3);
    assert.equal(opened.inventoryType, 11);

    h.upstreamClient.write('set_slot', {
      windowId: 3,
      stateId: 10,
      slot: 1,
      item: makeTestItem('oak_planks', 2),
    });
    await recorder.waitPacket('set_slot', (d) => d.windowId === 3 && d.slot === 1);

    h.bot._client.write('close_window', { windowId: 3 });
    const closedWin = await recorder.waitPacket('close_window', (d) => d.windowId === 3);
    assert.equal(closedWin.windowId, 3);

    // 3. Upstream signed chat converted to safe system_chat NBT
    h.upstreamClient.write('player_chat', {
      senderUuid: '11111111-1111-3111-8111-111111111111',
      index: 0,
      signature: undefined,
      plainMessage: 'hola nila',
      timestamp: 1000n,
      salt: 1n,
      previousMessages: [],
      unsignedChatContent: undefined,
      filterType: 0,
      type: 0,
      networkName: makeTextNbt('Piero'),
      networkTargetName: undefined,
    });
    const sysChat = await recorder.waitPacket('system_chat', (d) => nbtToPlainText(d.content).includes('<Piero> hola nila'));
    assert.ok(nbtToPlainText(sysChat.content).includes('<Piero> hola nila'));

    // 4. Mounting a boat suspends flying stabilization & suppresses XYZ overwrite; look delta mirrors with flags=0x07
    recorder.clear();
    h.upstreamClient.write('set_passengers', { entityId: 77, passengers: [42] });
    await recorder.waitPacket('set_passengers', (d) => d.entityId === 77);
    const vehicleAbilities = await recorder.waitPacket('abilities', (d) => (d.flags & 0x06) === 0);
    assert.equal(vehicleAbilities.flags & 0x06, 0);

    recorder.clear();
    h.bot._client.write('position', { x: 50, y: 63, z: 50, onGround: false });
    h.bot._client.write('look', { yaw: 200, pitch: 5, onGround: false });
    const boatLook = await recorder.waitPacket('position', (d) => d.flags === 0x07);
    assert.equal(boatLook.x, 0);
    assert.equal(boatLook.y, 0);
    assert.equal(boatLook.z, 0);
    assert.equal(boatLook.yaw, 200);
    // Position C2S should NOT have overwritten boat position
    assert.equal(recorder.packets.some((p) => p.name === 'position' && p.data.flags === 0 && p.data.x === 50), false);

    // Dismount restores flying stabilization
    recorder.clear();
    h.upstreamClient.write('set_passengers', { entityId: 77, passengers: [] });
    await recorder.waitPacket('set_passengers', (d) => d.passengers.length === 0);
    const restoredAbilities = await recorder.waitPacket('abilities', (d) => (d.flags & 0x06) === 0x06);
    assert.equal(restoredAbilities.flags & 0x06, 0x06);

    viewer.end();
  } finally {
    await h.teardown();
  }
});

test('aislamiento en modo espejo + $link / $unlink + reconexión sin tumbar a Nila', async () => {
  const h = await createHarness();
  try {
    const { viewer, recorder } = await h.connectViewer('Controller');
    await recorder.waitPacket('position');

    const baselineCount = h.upstreamPacketsC2S.length;
    viewer.write('position', { x: 999, y: 80, z: 999, onGround: true });
    viewer.write('arm_animation', { hand: 0 });
    sendViewerChat(viewer, 'no deberia salir al server');
    await recorder.waitPacket('system_chat', (d) => nbtToPlainText(d.content).includes('Modo espejo'));
    await new Promise((r) => setTimeout(r, 80));

    // None of the viewer mirror-mode inputs leaked to upstream
    assert.equal(h.upstreamPacketsC2S.length, baselineCount);

    // $link transfers manual control, blocks bot movement, forwards viewer movement
    recorder.clear();
    sendViewerChat(viewer, '$link');
    await recorder.waitPacket('system_chat', (d) => nbtToPlainText(d.content).includes('Control manual activo'));
    assert.equal(h.proxy.getLinkedClient()?.username, 'Controller');
    assert.equal(h.proxy.getLinkedClient()?.uuid, viewer.uuid);

    const beforeBotSuppressed = h.upstreamPacketsC2S.length;
    h.bot._client.write('position_look', { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, onGround: true });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.upstreamPacketsC2S.length, beforeBotSuppressed);

    viewer.write('position_look', { x: 33.5, y: 70, z: -12.5, yaw: 45, pitch: 0, onGround: true });
    await waitForEvent(
      h.upstream.clients[Object.keys(h.upstream.clients)[0]],
      'position_look',
      (d) => Math.abs(d.x - 33.5) < 0.01,
    );
    assert.equal(h.upstreamPacketsC2S.some((p) => p.name === 'position_look' && Math.abs(p.data.x - 33.5) < 0.01), true);

    // Disconnecting linked viewer auto-unlinks and leaves Nila connected & autonomous
    viewer.end();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(h.proxy.getLinkedClient(), null);
    assert.equal(h.proxy.getViewerCount(), 0);

    // Reconnect a fresh viewer after disconnect works cleanly with updated pose
    const { viewer: viewer2, recorder: rec2 } = await h.connectViewer('ObsCam2');
    const pos2 = await rec2.waitPacket('position');
    assert.ok(Math.abs(pos2.x - 33.5) < 0.01);
    assert.ok(Math.abs(pos2.z - (-12.5)) < 0.01);

    // Explicit $unlink flow works too
    sendViewerChat(viewer2, '$link');
    await rec2.waitPacket('system_chat', (d) => nbtToPlainText(d.content).includes('Control manual activo'));
    sendViewerChat(viewer2, '$unlink');
    await rec2.waitPacket('system_chat', (d) => nbtToPlainText(d.content).includes('Control devuelto a Nila'));
    assert.equal(h.proxy.getLinkedClient(), null);

    viewer2.end();
  } finally {
    await h.teardown();
  }
});
