import config from '../../util/constants.js';

// Acciones complementarias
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
  waitForMobRemoved: (bot, entity, timeout = 300) => {
    return new Promise((resolve, reject) => {
      let timeoutId;

      function cleanup() {
        clearTimeout(timeoutId);
        bot.removeListener("entityGone", onGone);
        bot.removeListener("itemDrop", onDrop);
        bot.removeListener("stoppedAttacking", onStop);
      }

      let droppedItem = null;

      function onDrop(item) {
        if (entity.position.distanceTo(item.position) <= 2) {
          droppedItem = item;
        }
      }

      function onGone(e) {
        if (e === entity) {
          cleanup();
          resolve(droppedItem);
        }
      }

      function onStop() {
        cleanup();
        reject(new Error("Se detuvo el ataque antes de matar al mob."));
      }

      timeoutId = setTimeout(() => {
        cleanup();
        reject(new Error("Tiempo excedido esperando que muera el mob."));
      }, timeout * 1000);

      bot.on("entityGone", onGone);
      bot.on("itemDrop", onDrop);
      bot.on("stoppedAttacking", onStop);
    });
  },
  waitUntilPvpEnds: {
    execute: (bot, params) => {
      return new Promise((resolve, reject) => {
        const {secondsTime} = params;

        // Timeout estándar
        const timer = setTimeout(() => {
          console.log("Tiempo cumplido (PVP)");
          resolve("timeout");
        }, secondsTime * 1000);

        const onStopped = () => {
          console.log("PVP detuvo el ataque automáticamente");
          clearTimeout(timer);
          resolve("stopped");
        };

        const onError = (err) => {
          console.log("Error durante PVP:", err);
          clearTimeout(timer);
          reject(err);
        };

        bot.once("stoppedAttacking", onStopped);
        bot.once("error", onError);
      });
    }
  },
  waitUntilAirHitsEnds: {
    execute: (bot, params) => {
      return new Promise((resolve, reject) => {
        const {secondsTime} = params;
        // Timeout normal
        const timer = setTimeout(() => {
          console.log("Tiempo cumplido");
          resolve("timeout");
        }, secondsTime * 1000);

        const onAutoShotStopped = () => {
          console.log("HawkEye detuvo el auto-ataque");
          clearTimeout(timer);
          resolve("stopped");
        };

        const onError = (err) => {
          console.log("Error del bot durante ataque", err);
          clearTimeout(timer);
          reject(err);
        };

        bot.once("auto_shot_stopped", onAutoShotStopped);
        bot.once("error", onError);
      });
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