import pathfinder from 'mineflayer-pathfinder';
import config from '../../util/constants.js';
import {isHostile} from '../../util/mcData.js';
import {isSeatedInVehicle} from '../../util/vehicle.js';
import {enemigoCerca} from './threat.js';
import {equiparMejorArma, pelearCon} from '../core/pelea.js';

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
      if (!bot.entity || isSeatedInVehicle(bot)) return false;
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
      if (!bot.entity || isSeatedInVehicle(bot)) return false;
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
      if (!bot.entity || isSeatedInVehicle(bot) || bot.health > R.LOW_HEALTH) return false;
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
    description: 'Si hay un enemigo cerca, lo ataca antes de que la ataque él.',
    interrupts: ['all'],
    minIntervalMs: 1000,
    timeoutMs: 30000,
    // Un enemigo A OCHO BLOQUES no es una amenaza hipotética: si está ahí,
    // en unos segundos la está golpeando. Por eso el reflejo no espera a que
    // le peguen — eso ya sería tarde y además la deja peleando con menos vida.
    //
    // A quién se considera enemigo lo decide `threat.js`: lista blanca, más
    // los neutrales que hayan pegado primero. Acá NO se re-chequea el
    // creeper: no está en la lista, así que ya no puede aparecer.
    shouldRun: (bot) => {
      if (!bot.entity || isSeatedInVehicle(bot) || bot.health <= R.LOW_HEALTH) return false;   // eso lo maneja huirConVidaBaja
      return !!enemigoCerca(bot);
    },
    run: async (bot) => {
      const enemigo = enemigoCerca(bot);
      if (!enemigo) return;

      // El nombre se guarda ANTES de pelear: si lo mata, la entidad se va del
      // mundo y `enemigo.name` puede quedar en nada justo cuando hay que
      // contar qué pasó.
      const quien = enemigo.name;
      const id = enemigo.id;
      // Va montado en algo (el zombie bebé arriba del pollo). Se lo cuenta
      // aparte porque lo que se mata es la montura, no él, y narrar "maté al
      // zombie" cuando el zombie sigue vivo en el piso sería mentirle a Nila.
      const montura = enemigo.vehicle?.name || null;

      // Primero el arma. Sin esto peleaba a mano con la espada en el bolsillo:
      // ni el pvp ni bloodhound equipan nada.
      const arma = await equiparMejorArma(bot);
      const conQue = arma ? `con ${arma}` : 'a mano limpia';
      bot.narrate(montura
        ? `Me defiendo de un ${quien} montado en un ${montura}, ${conQue}.`
        : `Me defiendo de un ${quien} ${conQue}.`);

      let final;
      try {
        final = await pelearCon(bot, enemigo);
      } finally {
        await bot.pvp.stop();
      }

      // El desenlace también se narra, y no es cosmético: es lo único que
      // termina llegando a Nila. Sin esta línea, la bitácora dice que se puso
      // a pelear y nunca dice cómo terminó.
      if (final === 'muerto' && montura) {
        // Cayó la montura, no el jinete. El zombie queda en el piso y ya con
        // posición real: el tick siguiente lo agarra como a cualquier otro.
        bot.narrate(`Maté al ${montura} que traía al ${quien}.`);
      } else if (final === 'muerto') {
        bot.narrate(`Maté al ${quien}.`);
        bot.rencores?.olvidar({id});
      } else if (final === 'escapo') {
        bot.narrate(`El ${quien} se alejó y lo dejé ir.`);
      } else {
        bot.narrate(`Dejé de pelear con el ${quien}.`);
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
      if (!bot.entity || isSeatedInVehicle(bot)) return false;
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
      if (!bot.entity || isSeatedInVehicle(bot)) return false;
      // Peleando NO está trabada. El pvp le pone un GoalFollow al objetivo, así
      // que el pathfinder dice "me muevo" mientras ella se queda al lado del
      // mob dándole golpes — que es exactamente el patrón que este reflejo
      // busca. Sin esta línea, una pelea que pase de `STUCK_MS` se corta sola
      // para "desatascarse" de nada.
      if (bot.pvp?.target) {
        this._stuckSince = 0;
        this._lastPos = null;
        return false;
      }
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
