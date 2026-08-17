import {FAR, findPlayer, goTo, goalNear, goals, nearbyPlayers, requirePlayer} from './_helpers.js';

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
      const entity = requirePlayer(bot, playerName, FAR);
      // El nombre que resolvió puede no ser el que pidieron: Nila dice
      // "Piero02" y en el servidor es "Piero". Se narra el del juego.
      const quien = findPlayer(bot, playerName).name;
      bot.narrate(`Voy hacia ${quien}.`);
      // GoalFollow y no GoalNear: el jugador se mueve mientras camino.
      await goTo(bot, new goals.GoalFollow(entity, Math.max(distance, 1)));
      bot.narrate(`Llegué hasta ${quien}.`);
    },
  },

  {
    name: 'goToBlock',
    description: 'Camina hasta el bloque más cercano del tipo indicado.',
    params: {
      blockType: {type: 'BlockName', description: 'qué bloque buscar'},
      // Tope 64 y no más. `findBlocks` de mineflayer clona un Vec3 por CADA
      // bloque que matchea antes de ordenarlos y quedarse con uno; pedir
      // `stone` con radio 128 son millones de objetos en una sola llamada.
      // Ver `buscarPorEtapas` en _skills.js: eso ya reventó el proceso una vez.
      range: {type: 'int', domain: [8, 64], default: 32, description: 'radio de búsqueda'},
    },
    timeoutMs: 60000,
    execute: async (bot, {blockType, range}) => {
      const block = bot.findBlock({matching: b => b.name === blockType, maxDistance: range});
      if (!block) {
        throw new Error(`No hay ningún ${blockType} en ${range} bloques a la redonda`);
      }
      bot.narrate(`Voy hacia un ${blockType}.`);
      await goTo(bot, goalNear(block.position));
      bot.narrate(`Llegué al ${blockType}.`);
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
      const entity = requirePlayer(bot, playerName, FAR);
      const quien = findPlayer(bot, playerName).name;
      bot.narrate(`Sigo a ${quien}.`);

      // `dynamic = true`: el pathfinder recalcula solo mientras el jugador se
      // mueve. El bucle está para SOSTENER el slot — si la acción retornara
      // acá, el slot quedaría libre y "seguir" no sería interrumpible.
      bot.pathfinder.setGoal(new goals.GoalFollow(entity, Math.max(distance, 1)), true);

      while (true) {
        await bot.safeWait(500);          // lanza si interrumpen
        if (!bot.players[quien]?.entity) {
          bot.narrate(`${quien} desapareció, dejo de seguirlo.`);
          bot.pathfinder.setGoal(null);
          return;
        }
      }
    },
  },

  {
    name: 'stopMoving',
    description: 'Se queda quieta donde está.',
    params: {},
    execute: async (bot) => {
      bot.pathfinder.setGoal(null);
      bot.narrate('Me quedo quieta.');
    },
  },
];
