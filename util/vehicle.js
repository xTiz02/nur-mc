export const BOAT_BLOCKED_ERROR =
  'Estás sentada en un barco; no puedes moverte ni hacer eso hasta bajarte.';

export const VEHICLE_MOVING_WINDOW_MS = 3000;

const STANDALONE_BOAT_NAMES = new Set([
  'boat',
  'chest_boat',
  'bamboo_raft',
  'bamboo_chest_raft',
]);

function normalizeName(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

/**
 * ¿El nombre de ítem corresponde a un barco o balsa colocable?
 */
export function isBoatItemName(name) {
  const n = normalizeName(name);
  if (!n) return false;
  return (
    STANDALONE_BOAT_NAMES.has(n) ||
    n.endsWith('_boat') ||
    n.endsWith('_chest_boat') ||
    n.endsWith('_raft') ||
    n.endsWith('_chest_raft')
  );
}

/**
 * ¿La entidad es un barco o balsa (cubre 1.20 'boat'/'chest_boat' y 1.21+ '*_boat')?
 */
export function isBoatEntity(entity) {
  return isBoatItemName(entity?.name);
}

function copyPositionToEntity(bot, vp) {
  if (!bot?.entity || !vp || vp.x === undefined) return;
  const cur = bot.entity.position;
  if (cur && typeof cur.set === 'function') {
    cur.set(vp.x, vp.y, vp.z);
  } else if (typeof vp.clone === 'function') {
    bot.entity.position = vp.clone();
  } else {
    bot.entity.position = {...vp};
  }
}

export function resetVehicleTracking(bot) {
  if (!bot) return;
  bot._vehicleLastPos = null;
  bot._vehicleLastMovedAt = 0;
}

/**
 * Registra desplazamiento real del vehículo actual, filtrando giros puros de
 * cámara (`entity_look`) y micro-ajustes verticales en agua.
 */
export function recordVehicleMovement(bot, entity, now = Date.now()) {
  if (!bot?.vehicle || entity !== bot.vehicle || !entity?.position) return false;
  const {x, y, z} = entity.position;
  if (x === undefined || y === undefined || z === undefined) return false;

  const prev = bot._vehicleLastPos;
  if (!prev) {
    bot._vehicleLastPos = {x, y, z};
    return false;
  }
  const horiz = Math.hypot(x - prev.x, z - prev.z);
  const vert = Math.abs(y - prev.y);
  if (horiz > 0.12 || vert > 0.25) {
    bot._vehicleLastPos = {x, y, z};
    bot._vehicleLastMovedAt = now;
    return true;
  }
  return false;
}

export function isVehicleMoving(bot, now = Date.now()) {
  if (!isSeatedInVehicle(bot)) return false;
  const at = bot._vehicleLastMovedAt || 0;
  return at > 0 && now - at <= VEHICLE_MOVING_WINDOW_MS;
}

function resolvePassengerName(bot, passenger) {
  if (!passenger) return null;
  if (passenger === bot.entity) return null;
  if (bot.entity?.id !== undefined && passenger.id === bot.entity.id) return null;

  for (const p of Object.values(bot.players || {})) {
    if (
      p?.username &&
      p.username !== bot.username &&
      (p.entity === passenger || (passenger.id !== undefined && p.entity?.id === passenger.id))
    ) {
      return p.username;
    }
  }
  if (passenger.username && passenger.username !== bot.username) {
    return passenger.username;
  }
  return passenger.name || passenger.displayName || null;
}

/**
 * Nombres de acompañantes sentados en el mismo vehículo que el bot (sin duplicados).
 * En barcos de MC, el pasajero índice 0 suele ser quien conduce/rema.
 */
export function getVehicleCompanions(bot) {
  if (!isSeatedInVehicle(bot)) return [];
  const passengers = Array.isArray(bot.vehicle?.passengers) ? bot.vehicle.passengers : [];
  const names = [];
  const seen = new Set();
  for (const passenger of passengers) {
    const name = resolvePassengerName(bot, passenger);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * Reconstruye `vehicle.passengers` a partir de `set_passengers` para corregir el
 * bug de Mineflayer 4.33 donde nunca se elimina a quien se baja del barco.
 */
export function reconcileVehiclePassengers(bot, entityId, passengerIds) {
  if (!bot?.entities || entityId === -1 || !Array.isArray(passengerIds)) return;
  const vehicle = bot.entities[entityId];
  if (!vehicle) return;

  const keepSet = new Set(passengerIds);
  if (Array.isArray(vehicle.passengers)) {
    for (const prev of vehicle.passengers) {
      if (prev && !keepSet.has(prev.id) && prev.vehicle === vehicle) {
        prev.vehicle = null;
      }
    }
  }

  const nextPassengers = [];
  for (const pid of passengerIds) {
    const ent = bot.entities[pid];
    if (!ent) continue;
    ent.vehicle = vehicle;
    if (!nextPassengers.includes(ent)) {
      nextPassengers.push(ent);
    }
  }
  vehicle.passengers = nextPassengers;
}

/**
 * Contrasta `bot.vehicle` contra el estado vivo del mundo y limpia referencias
 * colgadas si el barco fue destruido o el bot ya no existe en `bot.entities`.
 * También mantiene `bot.entity.position` alineada con la del barco para que
 * distancias, percepción y miradas usen la ubicación real mientras otro rema.
 */
export function syncVehicleState(bot) {
  const v = bot?.vehicle;
  if (!v) {
    resetVehicleTracking(bot);
    return false;
  }

  if (v.isValid === false) {
    bot.vehicle = null;
    resetVehicleTracking(bot);
    return false;
  }
  if (v.id !== undefined && v.id !== null && bot.entities && !bot.entities[v.id]) {
    bot.vehicle = null;
    resetVehicleTracking(bot);
    return false;
  }

  if (v.position) {
    recordVehicleMovement(bot, v);
    copyPositionToEntity(bot, v.position);
  }
  return true;
}

export function isSeatedInVehicle(bot) {
  return Boolean(syncVehicleState(bot));
}

export function effectivePosition(bot) {
  if (isSeatedInVehicle(bot) && bot.vehicle?.position) {
    return bot.vehicle.position;
  }
  return bot?.entity?.position || null;
}

/**
 * Barco más cercano dentro de `radius` bloques (estricto `< radius`, igual que `NEAR`).
 */
export function nearestBoat(bot, radius = 16) {
  const yo = effectivePosition(bot);
  if (!yo) return null;

  let best = null;
  let bestDist = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e.isValid === false || !isBoatEntity(e)) continue;
    const d = e.position.distanceTo(yo);
    if (d < radius && d < bestDist) {
      best = e;
      bestDist = d;
    }
  }
  return best;
}

/**
 * Valida si una acción del catálogo puede ejecutarse mientras el personaje va en barco.
 */
export function assertCanExecuteInVehicle(bot, actionDef) {
  if (!isSeatedInVehicle(bot)) return;
  if (actionDef?.allowInVehicle) return;
  throw new Error(BOAT_BLOCKED_ERROR);
}

/**
 * Desmonta de forma segura evitando el `bot.emit('error', ...)` de Mineflayer
 * cuando `!bot.vehicle` y contemplando tanto `1.20.4` (`steer_vehicle`) como
 * `1.21.3+` (`player_input.inputs.shift`).
 */
export async function dismountVehicle(bot) {
  if (!isSeatedInVehicle(bot)) {
    return {alreadyDismounted: true};
  }

  try {
    if (bot.supportFeature?.('newPlayerInputPacket') && bot._client?.write) {
      bot._client.write('player_input', {inputs: {shift: true}});
      await new Promise(r => setTimeout(r, 100));
      bot._client.write('player_input', {inputs: {shift: false}});
    } else if (typeof bot.dismount === 'function') {
      bot.dismount();
    } else if (typeof bot.setControlState === 'function') {
      bot.setControlState('sneak', true);
      await new Promise(r => setTimeout(r, 100));
      bot.setControlState('sneak', false);
    }
  } finally {
    bot.vehicle = null;
    resetVehicleTracking(bot);
    try {
      bot.clearControlStates?.();
    } catch {
      // Sin estado de control activo no hace falta propagar.
    }
  }
  return {alreadyDismounted: false};
}
