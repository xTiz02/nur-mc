import {buscarBloquesCercanos} from './_skills.js';
import {FAR, NEAR, findPlayer, formatCoords, goTo, goalNear, goals, nearbyPlayers, requirePlayer} from './_helpers.js';
import {
  dismountVehicle,
  getVehicleCompanions,
  isSeatedInVehicle,
  nearestBoat,
  resetVehicleTracking,
  syncVehicleState,
} from '../../../util/vehicle.js';

async function esperarMontura(bot, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    bot.checkInterrupt?.();
    if (syncVehicleState(bot)) return true;
    await (bot.safeWait ? bot.safeWait(50) : new Promise((r) => setTimeout(r, 50)));
  }
  return syncVehicleState(bot);
}

export default [
  {
    name: 'goToPlayer',
    description: 'Camina hasta quedar al lado de un jugador.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién ir a buscar'},
      distance: {type: 'int', domain: [1, 8], default: 2, description: 'a cuántos bloques quedarse'},
    },
    timeoutMs: 60000,
    execute: async (bot, {playerName, distance}) => {
      const entity = requirePlayer(bot, playerName, NEAR);
      // El nombre que resolvió puede no ser el que pidieron: Nila dice
      // "Piero02" y en el servidor es "Piero". Se narra el del juego.
      const quien = findPlayer(bot, playerName).name;
      bot.narrate(`Voy hacia ${quien} ${formatCoords(entity.position)}.`);
      // GoalFollow y no GoalNear: el jugador se mueve mientras camino.
      await goTo(bot, new goals.GoalFollow(entity, Math.max(distance, 1)));
      bot.narrate(`Llegué hasta ${quien} en ${formatCoords(bot.entity?.position)}.`);
    },
  },

  {
    name: 'goToBlock',
    description: 'Camina hasta el bloque más cercano del tipo indicado dentro del radio local fijo.',
    params: {
      blockType: {type: 'BlockName', description: 'qué bloque buscar'},
    },
    timeoutMs: 60000,
    execute: async (bot, {blockType}) => {
      const [position] = buscarBloquesCercanos(bot, [blockType], 1);
      if (!position) {
        throw new Error(`No hay ningún ${blockType} en ${NEAR} bloques a la redonda`);
      }
      bot.narrate(`Voy hacia ${blockType} en ${formatCoords(position)}.`);
      await goTo(bot, goalNear(position));
      bot.narrate(`Llegué a ${blockType} cerca de ${formatCoords(bot.entity?.position)}.`);
    },
  },

  {
    name: 'followPlayer',
    description: 'Sigue a un jugador y se queda siguiéndolo hasta que algo lo interrumpa.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién seguir'},
      distance: {type: 'int', domain: [1, 8], default: 3, description: 'a qué distancia mantenerse'},
    },
    // Sin timeout: es una acción continua. Termina cuando la interrumpen.
    timeoutMs: -1,
    execute: async (bot, {playerName, distance}) => {
      let currentEntity = requirePlayer(bot, playerName, NEAR);
      const quien = findPlayer(bot, playerName).name;
      const range = Math.max(distance, 1);
      bot.narrate(`Empiezo a seguir a ${quien} desde ${formatCoords(bot.entity?.position)}.`);

      const armGoal = (ent) => {
        // `dynamic = true`: el pathfinder recalcula solo mientras el jugador se
        // mueve. El bucle está para SOSTENER el slot — si la acción retornara
        // acá, el slot quedaría libre y "seguir" no sería interrumpible.
        bot.pathfinder.setGoal(new goals.GoalFollow(ent, range), true);
      };

      armGoal(currentEntity);
      if (!bot.pathfinder.goal) {
        // Defensa ante `stopPathing = true` residual: el primer `setGoal` lo
        // consume llamando a `stop()`; reintentar una vez antes de reportar fallo.
        armGoal(currentEntity);
        if (!bot.pathfinder.goal) {
          throw new Error(`No pude activar el pathfinder para seguir a ${quien}.`);
        }
      }

      let noPathStreak = 0;
      const onPathUpdate = (results) => {
        if (!results || !currentEntity?.position || !bot.entity?.position) return;
        const dist = bot.entity.position.distanceTo(currentEntity.position);
        if (results.status === 'noPath' && dist > range + 1.5) {
          noPathStreak += 1;
        } else if (
          results.status === 'success' ||
          results.status === 'partial' ||
          dist <= range + 1.5
        ) {
          noPathStreak = 0;
        }
      };
      bot.on('path_update', onPathUpdate);

      try {
        while (true) {
          await bot.safeWait(500);          // lanza si interrumpen
          const freshEntity = bot.players[quien]?.entity;
          if (!freshEntity) {
            bot.narrate(`${quien} desapareció, dejo de seguirlo.`);
            bot.pathfinder.setGoal(null);
            return;
          }
          if (freshEntity !== currentEntity || !bot.pathfinder.goal) {
            currentEntity = freshEntity;
            noPathStreak = 0;
            armGoal(currentEntity);
            if (!bot.pathfinder.goal) {
              throw new Error(`Se perdió el objetivo de seguimiento hacia ${quien}.`);
            }
          }
          if (noPathStreak >= 4) {
            bot.pathfinder.setGoal(null);
            throw new Error(`No encuentro camino para seguir a ${quien}.`);
          }
        }
      } finally {
        bot.removeListener('path_update', onPathUpdate);
      }
    },
  },

  {
    name: 'stopMoving',
    description: 'Se queda quieta donde está.',
    params: {},
    execute: async (bot) => {
      bot.pathfinder.setGoal(null);
      bot.narrate(`Me detuve en ${formatCoords(bot.entity?.position)}.`);
    },
  },

  {
    name: 'boardBoat',
    description: 'Busca un barco cercano (a menos de 16 bloques), se acerca si hace falta y se sube como pasajera hasta que le pidan bajar.',
    params: {},
    allowInVehicle: true,
    timeoutMs: 30000,
    execute: async (bot) => {
      if (isSeatedInVehicle(bot)) {
        bot.narrate('Ya estoy sentada en un barco.');
        return;
      }
      const boat = nearestBoat(bot, NEAR);
      if (!boat) {
        throw new Error(`No hay ningún barco cerca (a menos de ${NEAR} bloques).`);
      }
      if (bot.entity?.position && boat.position && bot.entity.position.distanceTo(boat.position) > 3.2) {
        await goTo(bot, goalNear(boat.position, 2));
      }
      bot.checkInterrupt?.();
      const target = (boat.isValid !== false && (!bot.entities || bot.entities[boat.id])) ? boat : nearestBoat(bot, NEAR);
      if (!target) {
        throw new Error('El barco desapareció antes de poder subirme.');
      }
      bot.pathfinder?.setGoal?.(null);
      bot.clearControlStates?.();
      resetVehicleTracking(bot);
      await bot.mount(target);
      const montada = await esperarMontura(bot);
      if (!montada) {
        throw new Error('Intenté subirme al barco pero el servidor no confirmó que haya quedado sentada.');
      }
      // Fija la posición base del barco al instante de quedar sentada (sin marcar movimiento previo).
      resetVehicleTracking(bot);
      syncVehicleState(bot);
      const acompanantes = getVehicleCompanions(bot);
      const conQuien = acompanantes.length ? ` con ${acompanantes.join(', ')}` : ' (estoy sola)';
      bot.narrate(`Me subí al ${target.name || 'barco'}${conQuien}. Mientras esté sentada acá no puedo moverme ni pelear hasta bajarme.`);
    },
  },

  {
    name: 'dismountBoat',
    description: 'Se baja del barco en el que está sentada.',
    params: {},
    allowInVehicle: true,
    timeoutMs: 10000,
    execute: async (bot) => {
      if (!isSeatedInVehicle(bot)) {
        bot.narrate('No estaba subida en ningún barco.');
        return;
      }
      await dismountVehicle(bot);
      bot.narrate('Me bajé del barco.');
    },
  },
];
