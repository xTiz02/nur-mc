import pathfinder from 'mineflayer-pathfinder';
import config from '../../../util/constants.js';
import {isDroppedItem, nombreDelDrop} from '../../../util/mcData.js';
import {resolvePlayerName} from '../../../util/player_names.js';
import {BOAT_BLOCKED_ERROR, isSeatedInVehicle} from '../../../util/vehicle.js';
import {ActionInterrupted} from '../../core/index.js';

const {goals} = pathfinder;

export {goals};

export const NEAR = config.OBSERVATION_DISTANCE / 2;   // 16
export const FAR = config.OBSERVATION_DISTANCE;        // 32
export const DROPS_RADIO = 8;

export function formatCoords(pos) {
  if (!pos) return '(desconocida)';
  return `(${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
}

/**
 * Drops tirados dentro de `radius` bloques, ordenados del más cercano al más lejano.
 */
export function findNearbyDrops(bot, {radius = DROPS_RADIO, itemName = null} = {}) {
  const pos = bot.entity?.position;
  if (!pos) return [];
  const buscado = itemName ? String(itemName).trim().toLowerCase() : null;
  return Object.values(bot.entities || {})
    .filter(e => isDroppedItem(e) && e.position)
    .map(e => ({entity: e, d: e.position.distanceTo(pos)}))
    .filter(({entity, d}) => {
      if (d > radius) return false;
      if (!buscado) return true;
      return nombreDelDrop(entity)?.toLowerCase() === buscado;
    })
    .sort((a, b) => a.d - b.d)
    .map(({entity}) => entity);
}

/** Jugadores cargados dentro del radio, del más cercano al más lejano. */
export function nearbyPlayers(bot, radius = NEAR) {
  return Object.values(bot.players)
    .filter(p => p.entity && p.entity.position.distanceTo(bot.entity.position) < radius)
    .sort((a, b) =>
      a.entity.position.distanceTo(bot.entity.position) -
      b.entity.position.distanceTo(bot.entity.position))
    .map(p => p.username);
}

/**
 * La entidad de un jugador, buscándolo por cualquiera de sus nombres.
 *
 * Devuelve `{entity, name}` porque el nombre que resolvió no siempre es el
 * que pidieron: Nila dice "Piero02" (Discord) y en el servidor es "Piero".
 * Las narraciones tienen que usar el resuelto, si no cuentan algo sobre
 * alguien que en el juego no existe.
 */
export function findPlayer(bot, name) {
  const resuelto = resolvePlayerName(bot, name);
  return {entity: bot.players[resuelto]?.entity || null, name: resuelto};
}

/**
 * Devuelve la entidad del jugador o lanza un error legible.
 *
 * El mensaje importa: es lo que el LLM va a leer para corregirse. "No veo a
 * Piero cerca" es accionable; un `undefined` no.
 */
export function requirePlayer(bot, name, radius = NEAR) {
  const {entity, name: resuelto} = findPlayer(bot, name);
  if (!entity) {
    throw new Error(`No veo a ${resuelto} por acá`);
  }
  if (entity.position.distanceTo(bot.entity.position) >= radius) {
    throw new Error(`${resuelto} está demasiado lejos (más de ${radius} bloques)`);
  }
  return entity;
}

export function requireItem(bot, itemName) {
  const buscado = String(itemName || '').trim().toLowerCase();
  const item = bot.inventory.items().find(i => i.name.toLowerCase() === buscado);
  if (!item) {
    const disponibles = bot.inventory.items().map(i => i.name).join(', ');
    throw new Error(
      `No tengo ${itemName} en el inventario` +
      (disponibles ? `. Disponibles: ${disponibles}` : ''),
    );
  }
  return item;
}

export function nearestEntityNamed(bot, name, radius = NEAR) {
  return bot.nearestEntity(
    e => e.name === name && e.position.distanceTo(bot.entity.position) < radius,
  );
}

/**
 * Navegación. Traduce el `GoalChanged` del pathfinder en una interrupción.
 *
 * Cuando cortamos una acción hacemos `setGoal(null)`, y el pathfinder rechaza
 * la promesa con `GoalChanged`. Eso NO es un fallo de la acción: es la
 * interrupción llegando por otro camino. Sin esta traducción cada corte se
 * vería como un error.
 */
export async function goTo(bot, goal) {
  if (isSeatedInVehicle(bot)) {
    throw new Error(BOAT_BLOCKED_ERROR);
  }
  try {
    await bot.pathfinder.goto(goal);
  } catch (err) {
    if (bot.isInterrupted()) {
      throw new ActionInterrupted(bot.interruptReason);
    }
    const msg = String(err?.message || err);
    if (msg.includes('GoalChanged') || msg.includes('Path was stopped')) {
      throw new ActionInterrupted();
    }
    if (msg.includes('NoPath') || msg.includes('Timeout')) {
      throw new Error('No encontré camino hasta ahí');
    }
    throw err;
  }
}

export function goalNear(pos, range = 2) {
  return new goals.GoalNear(pos.x, pos.y, pos.z, range);
}
