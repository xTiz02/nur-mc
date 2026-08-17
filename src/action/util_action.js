import config from '../../util/constants.js';
import {ActionInterrupted, INTERRUPT_EVENT} from '../core/index.js';

// Acciones complementarias.
//
// Todas las esperas de este archivo pasan por el core. No queda ningún
// `setTimeout` largo sin cancelar: si no, una acción se sigue "esperando"
// 30 s después de que la interrumpieron.
//
// También se sacaron los `bot.once("error", ...)`: si el error nunca llegaba,
// el listener quedaba colgado para siempre — y a lo largo de un stream eso se
// acumula. Además un error global del bot no es necesariamente de esta acción.
const utilActions = {
  getNearbyPlayers: {
    execute: (bot, delimiter = config.OBSERVATION_DISTANCE / 2) => {
      return Object.values(bot.players)
        .filter(p => {
          return p.entity &&
            p.entity.position.distanceTo(bot.entity.position) < delimiter;
        })
        .sort((a, b) => {
          const distA = a.entity.position.distanceTo(bot.entity.position);
          const distB = b.entity.position.distanceTo(bot.entity.position);
          return distA - distB; // menor primero
        })
        .map(p => p.username);
    }
  },

  /**
   * Espera a que el mob muera y devuelve el ítem que soltó, si lo vio caer.
   *
   * No usa `bot.waitForEvent` porque hay que seguir escuchando `itemDrop`
   * MIENTRAS se espera `entityGone`, no quedarse con el primero que dispare.
   */
  waitForMobRemoved: (bot, entity, timeout = 300) => {
    return new Promise((resolve, reject) => {
      if (bot.isInterrupted()) {
        reject(new ActionInterrupted(bot.interruptReason));
        return;
      }

      let done = false;
      let droppedItem = null;
      let timeoutId = null;

      function cleanup() {
        if (timeoutId) clearTimeout(timeoutId);
        bot.removeListener('entityGone', onGone);
        bot.removeListener('itemDrop', onDrop);
        bot.removeListener('stoppedAttacking', onStop);
        bot.removeListener(INTERRUPT_EVENT, onInterrupt);
      }

      function finish(fn, value) {
        if (done) return;
        done = true;
        cleanup();
        fn(value);
      }

      function onDrop(item) {
        if (entity.position.distanceTo(item.position) <= 2) {
          droppedItem = item;
        }
      }

      function onGone(e) {
        if (e === entity) finish(resolve, droppedItem);
      }

      function onStop() {
        finish(reject, new Error('Se detuvo el ataque antes de matar al mob.'));
      }

      function onInterrupt(reason) {
        finish(reject, new ActionInterrupted(reason));
      }

      timeoutId = setTimeout(
        () => finish(reject, new Error('Tiempo excedido esperando que muera el mob.')),
        timeout * 1000,
      );

      bot.on('entityGone', onGone);
      bot.on('itemDrop', onDrop);
      bot.on('stoppedAttacking', onStop);
      bot.on(INTERRUPT_EVENT, onInterrupt);
    });
  },

  waitUntilPvpEnds: {
    // Lanza ActionInterrupted sola si la cortan; el slot la captura.
    execute: async (bot, params) => {
      const {secondsTime} = params;
      const {event} = await bot.waitForEvent('stoppedAttacking', secondsTime * 1000);
      return event ? 'stopped' : 'timeout';
    }
  },

  waitUntilAirHitsEnds: {
    execute: async (bot, params) => {
      const {secondsTime} = params;
      const {event} = await bot.waitForEvent('auto_shot_stopped', secondsTime * 1000);
      return event ? 'stopped' : 'timeout';
    }
  },

  getCoordinates: {
    execute: (bot) => {
      const pos = bot.entity.position;
      return {
        x: Math.floor(pos.x),
        y: Math.floor(pos.y),
        z: Math.floor(pos.z)
      };
    }
  }
}

export {utilActions};
