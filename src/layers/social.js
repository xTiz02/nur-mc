import config from '../../util/constants.js';
import {isSeatedInVehicle, syncVehicleState} from '../../util/vehicle.js';
import {NEAR} from '../action/catalog/_helpers.js';

/**
 * L1 — Micromovimiento social.
 *
 * Esto es el diferencial. Voyager no tiene nada de esto y Mindcraft tiene uno
 * solo (`idle_staring`). Es lo que hace que Nila deje de parecer un bot y
 * pase a parecer graciosa o tierna.
 *
 * Tres reglas:
 *
 *   1. **Nunca toma el slot.** Un saltito no puede bloquear el minado.
 *   2. **Sólo cuando está libre.** Mirar alrededor mientras mina se ve roto.
 *      Además se exige que el pathfinder no esté navegando, porque él manda
 *      sobre la cámara y pelearle produce temblores.
 *   3. **Todo aleatorizado, y a veces no hacer nada.** Un gesto con período
 *      fijo se lee como un bot.
 *
 * Las perillas (`min`, `jitter`, `prob`) están en `util/constants.js` →
 * `LAYERS.SOCIAL`. Si se ve robótico, subí `jitter` y bajá `prob`.
 */

const S = config.LAYERS.SOCIAL;

const dado = (p) => Math.random() < p;

function quieto(bot) {
  syncVehicleState(bot);
  return bot.entity && !bot.pathfinder?.isMoving?.();
}

function jugadoresCerca(bot, radio = NEAR) {
  return Object.values(bot.players)
    .filter(p => p.entity && p.username !== bot.username &&
      p.entity.position.distanceTo(bot.entity.position) < radio)
    .sort((a, b) =>
      a.entity.position.distanceTo(bot.entity.position) -
      b.entity.position.distanceTo(bot.entity.position));
}

function hablóReciénCerca(bot, ctx) {
  const {lastSpeaker, lastSpeakerAt} = ctx.social;
  if (!lastSpeaker || ctx.now - lastSpeakerAt > S.RECENT_SPEECH_MS) return null;
  const p = bot.players[lastSpeaker];
  if (!p?.entity) return null;
  return p.entity.position.distanceTo(bot.entity.position) < NEAR * 2 ? p.entity : null;
}

async function mirarA(bot, entity) {
  await bot.lookAt(entity.position.offset(0, 1.6, 0), true);
}

/** Copia las perillas de constants sobre la declaración del comportamiento. */
function tune(name, behavior) {
  const k = S[name];
  return {...behavior, name, minIntervalMs: k.min, jitterMs: k.jitter, _prob: k.prob};
}

export default [
  tune('mirarAQuienHabla', {
    layer: 1,
    description: 'Mira a quien acaba de hablar por el chat.',
    shouldRun(bot, ctx) {
      return quieto(bot) && !!hablóReciénCerca(bot, ctx) && dado(this._prob);
    },
    run: async (bot, ctx) => {
      const entity = hablóReciénCerca(bot, ctx);
      if (entity) await mirarA(bot, entity);
    },
  }),

  tune('seguirConLaMirada', {
    layer: 1,
    description: 'Sigue con la mirada al que pasa cerca, unos segundos.',
    shouldRun(bot) {
      return quieto(bot) && jugadoresCerca(bot).length > 0 && dado(this._prob);
    },
    run: async (bot) => {
      const objetivo = jugadoresCerca(bot)[0];
      if (!objetivo) return;
      // Varias miradas seguidas para que acompañe el movimiento en vez de
      // quedar clavada donde el otro estaba.
      for (let i = 0; i < 6; i++) {
        if (!objetivo.entity) return;
        await mirarA(bot, objetivo.entity);
        await new Promise(r => setTimeout(r, 350));
      }
    },
  }),

  tune('miradaPerdida', {
    layer: 1,
    description: 'Mira para cualquier lado cuando no hay nadie a quien mirar.',
    shouldRun(bot) {
      return quieto(bot) && jugadoresCerca(bot).length === 0 && dado(this._prob);
    },
    run: async (bot) => {
      const yaw = Math.random() * Math.PI * 2;
      const pitch = (Math.random() - 0.5) * 0.6;
      await bot.look(yaw, pitch, true);
    },
  }),

  tune('saltitoDeAlegria', {
    layer: 1,
    description: 'Pega un saltito cuando hay alguien cerca. Sin motivo.',
    shouldRun(bot) {
      return !isSeatedInVehicle(bot) && quieto(bot) && jugadoresCerca(bot, S.JUMP_RANGE).length > 0 && dado(this._prob);
    },
    run: async (bot) => {
      const veces = 1 + Math.floor(Math.random() * 2);
      for (let i = 0; i < veces; i++) {
        bot.setControlState('jump', true);
        await new Promise(r => setTimeout(r, 140));
        bot.setControlState('jump', false);
        await new Promise(r => setTimeout(r, 260));
      }
    },
  }),

  tune('agacharse', {
    layer: 1,
    description: 'Se agacha un momento, como espiando.',
    shouldRun(bot) {
      return !isSeatedInVehicle(bot) && quieto(bot) && dado(this._prob);
    },
    run: async (bot) => {
      bot.setControlState('sneak', true);
      await new Promise(r => setTimeout(r, 600 + Math.random() * 1200));
      bot.setControlState('sneak', false);
    },
  }),

  tune('asentirSolita', {
    layer: 1,
    description: 'Asiente con la cabeza mientras alguien le habla.',
    shouldRun(bot, ctx) {
      return quieto(bot) && !!hablóReciénCerca(bot, ctx) &&
        jugadoresCerca(bot).length > 0 && dado(this._prob);
    },
    run: async (bot) => {
      const yaw = bot.entity.yaw;
      const base = bot.entity.pitch;
      for (let i = 0; i < 2; i++) {
        await bot.look(yaw, Math.min(base + 0.35, Math.PI / 2), true);
        await new Promise(r => setTimeout(r, 200));
        await bot.look(yaw, base, true);
        await new Promise(r => setTimeout(r, 200));
      }
    },
  }),
];
