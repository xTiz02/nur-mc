import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';

import itemsActions from '../src/action/catalog/items.js';
import miningActions from '../src/action/catalog/mining.js';
import movementActions from '../src/action/catalog/movement.js';
import socialActions from '../src/action/catalog/social.js';
import survivalActions from '../src/action/catalog/survival.js';
import craftingActions from '../src/action/catalog/crafting.js';
import {picarBloques} from '../src/action/catalog/_skills.js';
import resolvePlayerName, {toDiscordName} from '../util/player_names.js';
import ActionExecutor from '../src/action/executor.js';
import {ArgTypes} from '../src/action/types.js';
import {ObjectiveLoop} from '../src/agent/objective_loop.js';
import {getWorldState, renderWorldState} from '../src/agent/world_state.js';
import {Bitacora, installCore} from '../src/core/index.js';
import reflexes from '../src/layers/reflexes.js';
import socialLayer from '../src/layers/social.js';
import {installVehicleSafetyPatches} from '../util/bot-patches.js';
import {
  VEHICLE_MOVING_WINDOW_MS,
  assertCanExecuteInVehicle,
  getVehicleCompanions,
  isSeatedInVehicle,
  isVehicleMoving,
  syncVehicleState,
} from '../util/vehicle.js';

function vec(x, y, z) {
  return {
    x,
    y,
    z,
    floored() { return vec(Math.floor(x), Math.floor(y), Math.floor(z)); },
    offset(dx, dy, dz) { return vec(x + dx, y + dy, z + dz); },
    clone() { return vec(x, y, z); },
    distanceTo(other) {
      return Math.hypot(x - other.x, y - other.y, z - other.z);
    },
  };
}

function makeMockBot({pos = vec(0, 64, 0), entities = {}, inv = [], players = {}} = {}) {
  const narrations = [];
  const inventoryItems = [...inv];
  const bot = {
    username: 'Nila',
    health: 20,
    food: 20,
    isRaining: false,
    time: {timeOfDay: 1000},
    game: {dimension: 'overworld'},
    heldItem: null,
    entity: {position: pos},
    entities,
    players,
    pathfinder: {
      isMoving: () => false,
      goto: async (goal) => {
        if (goal?.x !== undefined) {
          bot.entity.position = vec(goal.x, goal.y, goal.z);
        }
      },
      setGoal: () => {},
    },
    inventory: {
      slots: new Array(46).fill(null),
      items: () => inventoryItems,
    },
    blockAt: () => ({name: 'air', biome: {name: 'plains'}, boundingBox: 'empty'}),
    lookAt: async () => {},
    toss: async (type, _meta, count) => {
      let rem = count;
      for (const stack of inventoryItems) {
        if (stack.type !== type || rem <= 0) continue;
        const take = Math.min(rem, stack.count);
        stack.count -= take;
        rem -= take;
      }
      for (let i = inventoryItems.length - 1; i >= 0; i--) {
        if (inventoryItems[i].count <= 0) inventoryItems.splice(i, 1);
      }
    },
    checkInterrupt: () => {},
    isInterrupted: () => false,
    narrate: (msg) => narrations.push(msg),
    getNarrations: () => narrations,
    _inventoryItems: inventoryItems,
  };
  return bot;
}

test('world_state observa drops <=8m sin invocar getDroppedItem en drops lejanos', () => {
  let farDropCalls = 0;
  const nearCobble1 = {
    id: 1,
    name: 'item',
    position: vec(3, 64, 0),
    getDroppedItem: () => ({name: 'cobblestone', count: 5}),
  };
  const nearCobble2 = {
    id: 2,
    name: 'item',
    position: vec(5, 64, 0),
    getDroppedItem: () => ({name: 'cobblestone', count: 7}),
  };
  const farDiamond = {
    id: 3,
    name: 'item',
    position: vec(9, 64, 0),
    getDroppedItem: () => {
      farDropCalls++;
      return {name: 'diamond', count: 2};
    },
  };
  const bot = makeMockBot({
    entities: {1: nearCobble1, 2: nearCobble2, 3: farDiamond},
  });

  const ws = getWorldState(bot);
  assert.equal(farDropCalls, 0);
  assert.deepEqual(ws.drops, [{nombre: 'cobblestone', cantidad: 12, distancia: 3}]);

  const rendered = renderWorldState(bot);
  assert.match(rendered, /Objetos tirados \(<=8m\): cobblestone \(x12, a 3m\)/);
});

test('giveToPlayer entrega varios stacks y confirma sin esperar ni dudar', async () => {
  const pieroEntity = {username: 'Piero', position: vec(4, 64, 0)};
  const bot = makeMockBot({
    inv: [
      {name: 'acacia_sign', type: 323, count: 3},
      {name: 'acacia_sign', type: 323, count: 3},
    ],
    players: {Piero: {username: 'Piero', entity: pieroEntity}},
  });
  let waitedCollect = false;
  bot.waitForEvent = async () => {
    waitedCollect = true;
    return {event: null};
  };

  const giveToPlayer = itemsActions.find(a => a.name === 'giveToPlayer');
  await giveToPlayer.execute(bot, {playerName: 'Piero', itemName: 'acacia_sign', quantity: 6});

  assert.equal(waitedCollect, false);
  assert.equal(bot.inventory.items().length, 0);
  const text = bot.getNarrations().join('\n');
  assert.match(text, /Le entregué 6 de acacia_sign a Piero/);
  assert.doesNotMatch(text, /no vi que los agarrara/i);
});

test('pickupDrop camina a UN drop <=8m, recoge pila e informa si no hay ninguno', async () => {
  const pickupDrop = itemsActions.find(a => a.name === 'pickupDrop');
  assert.ok(pickupDrop);
  assert.equal(pickupDrop.params.quantity, undefined);

  const botEmpty = makeMockBot({
    entities: {
      10: {id: 10, name: 'item', position: vec(12, 64, 0), getDroppedItem: () => ({name: 'oak_log', count: 1})},
    },
  });
  await assert.rejects(
    () => pickupDrop.execute(botEmpty, {}),
    /No hay ítems tirados en el suelo a menos de 8 bloques/,
  );

  const dropClose = {
    id: 11,
    name: 'item',
    position: vec(4, 64, 0),
    getDroppedItem: () => ({name: 'raw_iron', count: 3}),
  };
  const dropFartherSameSpot = {
    id: 12,
    name: 'item',
    position: vec(4.5, 64, 0),
    getDroppedItem: () => ({name: 'coal', count: 2}),
  };
  const bot = makeMockBot({entities: {11: dropClose, 12: dropFartherSameSpot}});
  bot.pathfinder.goto = async (goal) => {
    bot.entity.position = vec(goal.x, goal.y, goal.z);
    // Al acercarse a la pila recoge ambos drops vecinos.
    bot._inventoryItems.push({name: 'raw_iron', type: 1, count: 3});
    bot._inventoryItems.push({name: 'coal', type: 2, count: 2});
  };

  await pickupDrop.execute(bot, {});
  const text = bot.getNarrations().join('\n');
  assert.match(text, /Voy a recoger raw_iron tirado/);
  assert.match(text, /Recogí del suelo: 3 raw_iron, 2 coal/);
});

test('collectNearby queda acotado a <=8 bloques', async () => {
  const collectNearby = miningActions.find(a => a.name === 'collectNearby');
  const bot = makeMockBot({
    entities: {
      20: {id: 20, name: 'item', position: vec(15, 64, 0), getDroppedItem: () => ({name: 'oak_log', count: 2})},
    },
  });
  await collectNearby.execute(bot, {itemType: 'oak_log'});
  assert.match(bot.getNarrations().join('\n'), /a menos de 8 bloques/);
});

test('Bitacora asigna seq monotónico y agrupa repetidos sin perder orden', () => {
  const bitacora = new Bitacora({max: 5, ttlMs: 60000});
  bitacora.anotar('Picó oak_log');
  bitacora.anotar('Maté zombie');
  bitacora.anotar('Picó oak_log');

  const rec = bitacora.reciente();
  assert.equal(rec.length, 2);
  assert.equal(rec[0].texto, 'Maté zombie');
  assert.equal(rec[1].texto, 'Picó oak_log (x2)');
  assert.ok(rec[1].seq > rec[0].seq);
});

test('ObjectiveLoop reporta interrupciones honestamente, bloquea explore autónomo y corta loops', async () => {
  const bot = makeMockBot();

  // Caso 1: _runAction con status interrupted NO oculta la interrupción.
  const slotInterrupted = {
    run: async () => ({
      status: 'interrupted',
      narration: 'Me pongo a hacer 1 acacia_sign.',
      reason: 'combat',
    }),
    stop: async () => {},
  };
  const loopInt = new ObjectiveLoop(bot, slotInterrupted, {complete: async () => ''});
  const resInt = await loopInt._runAction({nombre: 'stopMoving', args: {}});
  assert.equal(resInt.status, 'interrupted');
  assert.match(resInt.texto, /Acción interrumpida antes de terminar/);
  assert.match(resInt.texto, /NO des por hecho que se completó/);

  // Caso 2: bloquea explore autónomo cuando el objetivo no pide explorar.
  const reportesNoExplore = [];
  const loopNoExp = new ObjectiveLoop(
    bot,
    {run: async () => ({status: 'ok', narration: 'no debería correr'}), stop: async () => {}},
    {
      complete: async () => JSON.stringify({
        razonamiento: 'voy a explorar',
        accion: {nombre: 'explore', args: {blocks: 20, direction: 'norte'}},
        listo: false,
        abandonar: false,
        motivo: '',
      }),
    },
    {onReport: (r) => reportesNoExplore.push(r)},
  );
  await loopNoExp.setObjective('picar 2 coal_ore');
  await new Promise(r => setTimeout(r, 80));
  assert.equal(reportesNoExplore.length, 1);
  assert.equal(reportesNoExplore[0].tipo, 'objetivo_imposible');
  assert.match(reportesNoExplore[0].mensaje, /No puedo explorar por cuenta propia/i);

  // Caso 3: si el objetivo SÍ pide explorar, corre UNA sola vez y completa directo.
  const reportesExploreOk = [];
  let llmCalls = 0;
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const loopExpOnce = new ObjectiveLoop(
    bot,
    {
      run: async (_lbl, fn) => {
        bot.clearNarration = () => {};
        await fn(bot);
        return {status: 'ok', narration: bot.getNarrations().slice(-1)[0]};
      },
      stop: async () => {},
    },
    {
      complete: async () => {
        llmCalls++;
        return JSON.stringify({
          razonamiento: 'exploro al norte',
          accion: {nombre: 'explore', args: {blocks: 20, direction: 'norte'}},
          listo: false,
          abandonar: false,
          motivo: '',
        });
      },
    },
    {onReport: (r) => { reportesExploreOk.push(r); resolveDone(); }},
  );
  await loopExpOnce.setObjective('explorar 20 bloques al norte');
  await donePromise;
  assert.equal(llmCalls, 1);
  assert.equal(reportesExploreOk.length, 1);
  assert.equal(reportesExploreOk[0].tipo, 'objetivo_cumplido');
  assert.ok(loopExpOnce.snapshot().recientes[0].seq >= 1);
});

test('ObjectiveLoop cierra tras 1 ejecución de mineBlock sin picar en bucle infinito', async () => {
  const bot = makeMockBot();
  const reportes = [];
  let llmCalls = 0;
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const loop = new ObjectiveLoop(
    bot,
    {
      run: async () => ({status: 'ok', narration: 'Terminé de picar oak_log; obtuve: 4 oak_log.'}),
      stop: async () => {},
    },
    {
      complete: async () => {
        llmCalls++;
        return JSON.stringify({
          razonamiento: 'pico madera',
          accion: {nombre: 'mineBlock', args: {blockType: 'oak_log', count: 4}},
          listo: false,
          abandonar: false,
          motivo: '',
        });
      },
    },
    {onReport: (r) => { reportes.push(r); resolveDone(); }},
  );
  await loop.setObjective('picar 4 oak_log');
  await donePromise;
  assert.equal(llmCalls, 1);
  assert.equal(reportes.length, 1);
  assert.equal(reportes[0].tipo, 'objetivo_cumplido');
});

test('ObjectiveLoop permite paso posterior de crafteo tras mineBlock cuando el objetivo lo pide', async () => {
  const bot = makeMockBot();
  const reportes = [];
  let llmCalls = 0;
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const loop = new ObjectiveLoop(
    bot,
    {
      run: async (lbl) => ({status: 'ok', narration: `${lbl} ok.`}),
      stop: async () => {},
    },
    {
      complete: async () => {
        llmCalls++;
        if (llmCalls === 1) {
          return JSON.stringify({
            razonamiento: 'pico madera',
            accion: {nombre: 'mineBlock', args: {blockType: 'oak_log', count: 4}},
            listo: false,
            abandonar: false,
            motivo: '',
          });
        }
        if (llmCalls === 2) {
          return JSON.stringify({
            razonamiento: 'crafteo carteles',
            accion: {nombre: 'craftItem', args: {itemName: 'oak_sign', count: 1}},
            listo: false,
            abandonar: false,
            motivo: '',
          });
        }
        return JSON.stringify({
          razonamiento: 'ya están listos',
          accion: null,
          listo: true,
          abandonar: false,
          motivo: '',
        });
      },
    },
    {onReport: (r) => { reportes.push(r); resolveDone(); }},
  );
  await loop.setObjective('picar 4 oak_log y craftear 1 oak_sign');
  await donePromise;
  assert.equal(llmCalls, 3);
  assert.equal(reportes.length, 1);
  assert.equal(reportes[0].tipo, 'objetivo_cumplido');
});

test('ArgTypes sugiere prefijo de madera si reciben nombre genérico como sign', () => {
  const generic = ArgTypes.ItemName.coerce('sign');
  assert.equal(generic.ok, false);
  assert.match(generic.error, /usá prefijo de madera/i);

  const valid = ArgTypes.ItemName.coerce('acacia_sign');
  assert.equal(valid.ok, true);
  assert.equal(valid.value, 'acacia_sign');
});

test('boardBoat usa radio <16, inmoviliza L0/L1/acciones físicas pero permite hablar y gestos de cabeza', async () => {
  const farBoat = {id: 10, name: 'oak_boat', position: vec(22, 64, 0), isValid: true};
  const nearBoat = {id: 11, name: 'oak_boat', position: vec(8, 63, 0), isValid: true};
  const piero = {username: 'Piero', entity: {id: 2, position: vec(9, 64, 0), isValid: true}};

  const bot = Object.assign(new EventEmitter(), makeMockBot({
    pos: vec(0, 64, 0),
    entities: {10: farBoat},
    players: {Piero: piero},
  }));
  bot.clearControlStates = () => {};
  bot.setControlState = () => {};
  bot.look = async () => {};
  bot.lookAt = async () => {};
  bot.chat = () => {};
  bot.safeWait = async () => {};
  bot.waitForTicks = async () => {};
  bot.mount = async (ent) => {
    bot.vehicle = ent;
  };
  bot.dismount = async () => {
    bot.vehicle = null;
  };

  const board = movementActions.find((a) => a.name === 'boardBoat');
  const dismount = movementActions.find((a) => a.name === 'dismountBoat');

  await assert.rejects(() => board.execute(bot, {}), /menos de 16/);

  bot.entities[11] = nearBoat;
  await board.execute(bot, {});
  assert.equal(isSeatedInVehicle(bot), true);

  const ws = getWorldState(bot);
  assert.equal(ws.enBarco, true);
  assert.equal(ws.enMovimiento, false);
  assert.match(renderWorldState(bot), /SENTADA EN UN BARCO/);

  const slot = installCore(bot);
  const executor = new ActionExecutor(bot, null, slot);

  // Acciones físicas y crouch bloqueadas estando sentada
  for (const name of ['followPlayer', 'crouch', 'mineBlock']) {
    const args = name === 'followPlayer'
      ? {playerName: 'Piero'}
      : name === 'mineBlock'
        ? {blockType: 'oak_log', count: 1}
        : {};
    const outcome = await executor.executeActions([{name, params: args}]);
    assert.equal(outcome.results[0].success, false);
    assert.match(outcome.results[0].error, /barco/i);
  }

  // Gestos de cabeza y chat permitidos en barco
  const okChat = await executor.executeActions([{name: 'chat', params: {message: 'voy de pasajera'}}]);
  assert.equal(okChat.results[0].success, true);
  const okNod = await executor.executeActions([{name: 'nodHead', params: {}}]);
  assert.equal(okNod.results[0].success, true);

  // Reflejos L0 y gestos L1 de cuerpo quedan inactivos sentada; gestos de cabeza siguen activos
  bot.health = 4;
  bot.oxygenLevel = 2;
  bot.entities[99] = {id: 99, name: 'creeper', type: 'mob', position: vec(8, 64, 1), isValid: true};
  bot.blockAt = () => ({name: 'lava', boundingBox: 'empty'});
  for (const reflex of reflexes) {
    assert.equal(reflex.shouldRun(bot, {now: Date.now(), social: {}}), false);
  }

  const saltito = socialLayer.find((b) => b.name === 'saltitoDeAlegria');
  const agacharse = socialLayer.find((b) => b.name === 'agacharse');
  const asentir = socialLayer.find((b) => b.name === 'asentirSolita');
  saltito._prob = 1;
  agacharse._prob = 1;
  asentir._prob = 1;
  const now = Date.now();
  const socialCtx = {now, social: {lastSpeaker: 'Piero', lastSpeakerAt: now - 500}};
  assert.equal(saltito.shouldRun(bot, socialCtx), false);
  assert.equal(agacharse.shouldRun(bot, socialCtx), false);
  assert.equal(asentir.shouldRun(bot, socialCtx), true);

  // Al bajarse recupera el movimiento
  await dismount.execute(bot, {});
  assert.equal(isSeatedInVehicle(bot), false);
  assert.doesNotThrow(() => assertCanExecuteInVehicle(bot, socialActions.find((a) => a.name === 'crouch')));
});

test('installVehicleSafetyPatches sincroniza posición al remar, detecta acompañantes/movimiento y limpia barco destruido en validación viva', async () => {
  const packets = [];
  const client = new EventEmitter();
  client.write = (name, payload) => packets.push({name, payload});

  const bot = new EventEmitter();
  bot.username = 'Nila';
  bot.health = 20;
  bot.food = 20;
  bot.isRaining = false;
  bot.time = {timeOfDay: 1000};
  bot.game = {dimension: 'overworld'};
  bot.inventory = {slots: new Array(46).fill(null), items: () => []};
  bot.blockAt = () => ({name: 'water', biome: {name: 'river'}, boundingBox: 'empty'});
  bot._client = client;
  bot.entity = {id: 1, position: vec(0, 64, 0), yaw: 0, pitch: 0};
  const pieroEnt = {id: 2, type: 'player', username: 'Piero', position: vec(5, 64, 2), vehicle: null};
  bot.players = {Piero: {username: 'Piero', entity: pieroEnt}};
  const boat = {id: 77, name: 'spruce_boat', position: vec(5, 64, 2), isValid: true, passengers: []};
  bot.entities = {1: bot.entity, 2: pieroEnt, 77: boat};
  bot.physicsEnabled = true;
  bot.look = async (yaw, pitch) => {
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
  };
  bot.dismount = async () => {};

  installVehicleSafetyPatches(bot);
  bot.vehicle = boat;
  bot.physicsEnabled = false;
  syncVehicleState(bot);

  // Recién montada sin desplazamiento real: detenido y sola
  assert.equal(isVehicleMoving(bot), false);
  assert.deepEqual(getVehicleCompanions(bot), []);
  let ws = getWorldState(bot);
  assert.equal(ws.barcoEnMovimiento, false);
  assert.deepEqual(ws.acompanantesBarco, []);
  assert.match(renderWorldState(bot), /detenido, sola en el barco/);

  // Giro puro sin avanzar (ej. entity_look): no debe marcarse en movimiento
  bot.emit('entityMoved', boat);
  assert.equal(isVehicleMoving(bot), false);

  // Sube Piero como conductor y reman juntos: debe detectarse acompañado y en movimiento
  client.emit('set_passengers', {entityId: 77, passengers: [2, 1]});
  assert.deepEqual(getVehicleCompanions(bot), ['Piero']);
  boat.position = vec(14, 64, -3);
  bot.emit('entityMoved', boat);
  assert.equal(bot.entity.position.x, 14);
  assert.equal(bot.entity.position.z, -3);
  assert.equal(isVehicleMoving(bot), true);

  ws = getWorldState(bot);
  assert.equal(ws.barcoEnMovimiento, true);
  assert.deepEqual(ws.acompanantesBarco, ['Piero']);
  assert.match(renderWorldState(bot), /en movimiento \(viajando\), con Piero/);

  // Expira ventana de movimiento si dejan de remar
  assert.equal(isVehicleMoving(bot, Date.now() + VEHICLE_MOVING_WINDOW_MS + 100), false);

  // Piero se baja del barco (solo queda Nila [1]): reconcileVehiclePassengers evita fantasmas
  client.emit('set_passengers', {entityId: 77, passengers: [1]});
  assert.deepEqual(getVehicleCompanions(bot), []);
  assert.equal(pieroEnt.vehicle, null);

  // Aunque physicsEnabled sea false, look manda el paquete de rotación
  await bot.look(1.0, 0.25, true);
  assert.equal(packets.some((p) => p.name === 'look'), true);

  // Si se destruye el barco o desaparece, la validación viva limpia bot.vehicle y habilita acciones
  boat.isValid = false;
  delete bot.entities[77];
  assert.equal(syncVehicleState(bot), false);
  assert.equal(bot.vehicle, null);
  assert.doesNotThrow(() => assertCanExecuteInVehicle(bot, {name: 'goToPlayer'}));
});

test('placeBlock coloca un barco sobre agua cercana usando activateItem', async () => {
  const boatItem = {name: 'oak_boat', type: 700, count: 1};
  const bot = makeMockBot({pos: vec(0, 64, 0), inv: [boatItem]});
  let placed = false;
  bot.equip = async (item) => {
    bot.heldItem = item;
  };
  bot.blockAt = (p) => {
    if (p.x === 1 && p.y === 63 && p.z === 0) {
      return {name: 'water', position: vec(1, 63, 0), boundingBox: 'empty'};
    }
    return {name: 'air', position: p, boundingBox: 'empty'};
  };
  bot.activateItem = async () => {
    placed = true;
    bot.entities[55] = {id: 55, name: 'oak_boat', position: vec(1.5, 64, 0.5), isValid: true};
  };

  const placeBlock = survivalActions.find((a) => a.name === 'placeBlock');
  await placeBlock.execute(bot, {blockType: 'oak_boat'});
  assert.equal(placed, true);
  assert.match(bot.getNarrations().at(-1), /Puse oak_boat/);
});

test('world_state detecta jugadoresConectados sin entidad/ubicación y distingue cielo abierto vs cueva', () => {
  const nearPlayer = {username: 'Ana', entity: {position: vec(5, 54, 0)}};
  const farPlayer = {username: 'Renzo', entity: null};
  const bot = makeMockBot({
    pos: vec(0, 54, 0),
    players: {
      Nila: {username: 'Nila', entity: {position: vec(0, 54, 0)}},
      Ana: nearPlayer,
      Renzo: farPlayer,
    },
  });
  bot.blockAt = (p) => {
    if (p.y === 60) return {name: 'stone', boundingBox: 'block'};
    return {name: 'air', biome: {name: 'plains'}, boundingBox: 'empty'};
  };

  const ws = getWorldState(bot);
  assert.deepEqual(ws.jugadores, [{nombre: 'Ana', distancia: 5}]);
  assert.deepEqual(ws.jugadoresConectados, ['Ana', 'Renzo']);
  assert.equal(ws.aCieloAbierto, false);
  assert.match(renderWorldState(bot), /bajo techo \/ posible cueva/);

  // Hojas de árbol no se confunden con techo de cueva
  bot.blockAt = (p) => {
    if (p.y === 58) return {name: 'oak_leaves', boundingBox: 'block'};
    return {name: 'air', biome: {name: 'forest'}, boundingBox: 'empty'};
  };
  assert.equal(getWorldState(bot).aCieloAbierto, true);
});

test('picarBloques aclara falta total de árboles cuando no hay troncos cerca y ObjectiveLoop frena repetición idéntica', async () => {
  const bot = makeMockBot({
    pos: vec(0, 54, 0),
    inv: [{name: 'acacia_planks', type: 1, count: 1}],
  });
  await assert.rejects(
    () => picarBloques(bot, ['acacia_log'], 1),
    /ningún árbol ni tronco cerca/i,
  );

  let llmCalls = 0;
  const reportes = [];
  let doneFirst;
  const firstPromise = new Promise((r) => { doneFirst = r; });
  const loop = new ObjectiveLoop(
    bot,
    {
      run: async () => ({status: 'error', error: 'No encontré ningún árbol ni tronco cerca'}),
      stop: async () => {},
    },
    {
      complete: async () => {
        llmCalls++;
        return JSON.stringify({
          razonamiento: 'intento mineBlock',
          accion: {nombre: 'mineBlock', args: {blockType: 'oak_log', count: 2}},
          listo: false,
          abandonar: false,
          motivo: '',
        });
      },
    },
    {
      onReport: (r) => {
        reportes.push(r);
        if (reportes.length === 1) doneFirst();
      },
    },
  );

  await loop.setObjective('buscar 2 oak_log cerca');
  await firstPromise;
  assert.equal(llmCalls, 1);

  // Repetir el mismo objetivo sin moverse ni ganar ítems corta inmediato sin llamar LLM otra vez
  await loop.setObjective('buscar 2 oak_log cerca');
  assert.equal(llmCalls, 1);
  assert.equal(reportes.length, 2);
  assert.equal(reportes[1].tipo, 'objetivo_imposible');
  assert.match(reportes[1].mensaje, /Movete de zona|pedí ayuda/i);
});

test('explore soporta salir hacia superficie cuando el objetivo lo pide expresamente', async () => {
  const bot = makeMockBot({pos: vec(0, 54, 0)});
  bot.blockAt = (p) => {
    if (p.y === 65 && p.x === 8 && p.z === 0) return {name: 'grass_block', boundingBox: 'block'};
    if (p.y > 65 && p.x === 8 && p.z === 0) return {name: 'air', boundingBox: 'empty'};
    return {name: 'air', biome: {name: 'plains'}, boundingBox: 'empty'};
  };
  const explore = craftingActions.find((a) => a.name === 'explore');
  let reached = null;
  bot.pathfinder.goto = async (goal) => {
    reached = goal;
    bot.entity.position = vec(goal.x, goal.y, goal.z);
  };
  await explore.execute(bot, {blocks: 20, direction: 'superficie'});
  assert.ok(reached);
  assert.equal(reached.y, 66);
  assert.match(bot.getNarrations().join('\n'), /Busco una salida hacia la superficie/);
});

test('player_names resuelve Renzo y Nestey Walker a RENZOZF y devuelve Renzo hacia Python', () => {
  const bot = makeMockBot({
    players: {
      Nila: {username: 'Nila'},
      RENZOZF: {username: 'RENZOZF'},
    },
  });
  assert.equal(resolvePlayerName(bot, 'Renzo'), 'RENZOZF');
  assert.equal(resolvePlayerName(bot, 'RenzoZF'), 'RENZOZF');
  assert.equal(resolvePlayerName(bot, 'Nestey Walker'), 'RENZOZF');
  assert.equal(toDiscordName('RENZOZF'), 'Renzo');
});
