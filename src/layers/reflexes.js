import pathfinder from 'mineflayer-pathfinder';
import config from '../../util/constants.js';
import {isHostile} from '../../util/mcData.js';

const {goals} = pathfinder;
const R = config.LAYERS.REFLEX;

/**
 * L0 — Reflejos vitales.
 *
 * Código puro, sin LLM. Pueden pisar la acción en curso porque lo que
 * resuelven no admite deliberación: ahogarse, quemarse, que te maten.
 *
 * Van en orden de prioridad: el primero que quiera correr, corre, y el tick
 * termina ahí.
 */

/** Huir es acercarse con el signo cambiado. */
function awayFrom(entity, distance) {
  return new goals.GoalInvert(new goals.GoalFollow(entity, distance));
}

export default [
  {
    name: 'noAhogarse',
    layer: 0,
    description: 'Si tiene la cabeza bajo el agua, nada hacia arriba.',
    interrupts: ['all'],
    minIntervalMs: 0,
    useSlot: false,   // es apretar "saltar": no tiene sentido tomar el slot
    shouldRun: (bot) => {
      if (!bot.entity) return false;
      const cabeza = bot.blockAt(bot.entity.position.offset(0, 1, 0));
      return cabeza?.name === 'water' && bot.oxygenLevel !== undefined && bot.oxygenLevel < R.DROWNING_OXYGEN;
    },
    run: async (bot) => {
      bot.setControlState('jump', true);
      await new Promise(r => setTimeout(r, 400));
      bot.setControlState('jump', false);
    },
  },

  {
    name: 'salirDelFuego',
    layer: 0,
    description: 'Si se está quemando o está sobre lava, corre al agua más cercana.',
    interrupts: ['all'],
    minIntervalMs: 3000,
    timeoutMs: 20000,
    shouldRun: (bot) => {
      if (!bot.entity) return false;
      const pies = bot.blockAt(bot.entity.position);
      const abajo = bot.blockAt(bot.entity.position.offset(0, -1, 0));
      return pies?.name === 'lava' || abajo?.name === 'lava' || pies?.name === 'fire';
    },
    run: async (bot) => {
      bot.narrate('¡Me estoy quemando!');
      const agua = bot.findBlock({matching: b => b?.name === 'water', maxDistance: R.WATER_SEARCH});
      if (agua) {
        await bot.pathfinder.goto(new goals.GoalNear(agua.position.x, agua.position.y, agua.position.z, 1));
        bot.narrate('Me metí al agua.');
        return;
      }
      // Sin agua cerca, al menos alejarse del fuego.
      const pos = bot.entity.position;
      await bot.pathfinder.goto(
        new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 8)),
      );
      bot.narrate('Me alejé del fuego.');
    },
  },

  {
    name: 'huirConVidaBaja',
    layer: 0,
    description: 'Con muy poca vida y un hostil cerca, se aleja en vez de pelear.',
    interrupts: ['all'],
    minIntervalMs: 5000,
    timeoutMs: 20000,
    shouldRun: (bot) => {
      if (!bot.entity || bot.health > R.LOW_HEALTH) return false;
      return !!bot.nearestEntity(e => isHostile(e) &&
        e.position.distanceTo(bot.entity.position) < R.FLEE_RANGE);
    },
    run: async (bot) => {
      const enemigo = bot.nearestEntity(e => isHostile(e) &&
        e.position.distanceTo(bot.entity.position) < R.FLEE_RANGE);
      if (!enemigo) return;
      bot.narrate(`Estoy muy lastimada, me alejo del ${enemigo.name}.`);
      await bot.pathfinder.goto(awayFrom(enemigo, 20));
    },
  },

  {
    name: 'defenderse',
    layer: 0,
    description: 'Si hay un mob hostil cerca, lo ataca.',
    interrupts: ['all'],
    minIntervalMs: 1000,
    timeoutMs: 30000,
    shouldRun: (bot) => {
      if (!bot.entity || bot.health <= R.LOW_HEALTH) return false;   // eso lo maneja huirConVidaBaja
      const enemigo = bot.nearestEntity(e => isHostile(e) &&
        e.position.distanceTo(bot.entity.position) < R.HOSTILE_RANGE);
      if (!enemigo) return false;
      // Los creepers no se persiguen: acercarse es exactamente lo que no hay
      // que hacer. Que se encargue huirConVidaBaja si hace falta.
      return enemigo.name !== 'creeper';
    },
    run: async (bot) => {
      const enemigo = bot.nearestEntity(e => isHostile(e) &&
        e.position.distanceTo(bot.entity.position) < R.HOSTILE_RANGE);
      if (!enemigo) return;

      bot.narrate(`Me defiendo de un ${enemigo.name}.`);
      await bot.pvp.attack(enemigo);
      try {
        await bot.waitForEvent(['entityGone', 'stoppedAttacking'], 20000);
      } finally {
        await bot.pvp.stop();
      }
    },
  },

  {
    name: 'alejarseDelCreeper',
    layer: 0,
    description: 'Se aleja de los creepers antes de que exploten.',
    interrupts: ['all'],
    minIntervalMs: 2000,
    timeoutMs: 15000,
    shouldRun: (bot) => {
      if (!bot.entity) return false;
      return !!bot.nearestEntity(e => e.name === 'creeper' &&
        e.position.distanceTo(bot.entity.position) < R.CREEPER_RANGE);
    },
    run: async (bot) => {
      const creeper = bot.nearestEntity(e => e.name === 'creeper' &&
        e.position.distanceTo(bot.entity.position) < R.CREEPER_RANGE);
      if (!creeper) return;
      bot.narrate('¡Un creeper! Me alejo.');
      await bot.pathfinder.goto(awayFrom(creeper, 16));
    },
  },

  {
    name: 'desatascarse',
    layer: 0,
    description: 'Si el pathfinder cree que se mueve pero no avanza, se sacude.',
    interrupts: ['all'],
    minIntervalMs: 5000,
    timeoutMs: 15000,
    // Estado propio del comportamiento: dónde estaba y desde cuándo.
    _lastPos: null,
    _stuckSince: 0,
    shouldRun(bot, ctx) {
      if (!bot.entity) return false;
      if (!bot.pathfinder?.isMoving?.()) {
        this._stuckSince = 0;
        this._lastPos = null;
        return false;
      }

      const pos = bot.entity.position;
      if (!this._lastPos || pos.distanceTo(this._lastPos) > R.STUCK_MIN_MOVE) {
        this._lastPos = pos.clone();
        this._stuckSince = ctx.now;
        return false;
      }
      // Se mueve "según el pathfinder" pero la posición real no cambia.
      return ctx.now - this._stuckSince > R.STUCK_MS;
    },
    run: async (bot) => {
      bot.narrate('Me quedé trabada, me sacudo.');
      const pos = bot.entity.position;
      bot.setControlState('jump', true);
      try {
        await bot.pathfinder.goto(
          new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 5)),
        );
      } finally {
        bot.setControlState('jump', false);
      }
      this._stuckSince = 0;
      this._lastPos = null;
    },
  },
];
