import {NEAR, goTo, goalNear, requireItem, requirePlayer} from './_helpers.js';

const SLOTS = ['hand', 'head', 'torso', 'legs', 'feet', 'off-hand'];

export default [
  {
    name: 'dropItem',
    description: 'Tira ítems al suelo.',
    params: {
      itemName: {type: 'ItemName', description: 'qué tirar'},
      quantity: {type: 'int', domain: [1, 64], required: false, description: 'cuántos; si no se dice, todos'},
    },
    timeoutMs: 30000,
    execute: async (bot, {itemName, quantity}) => {
      const item = requireItem(bot, itemName);
      const cuantos = quantity ?? item.count;
      const disponibles = bot.inventory.items()
        .filter(i => i.name.toLowerCase() === item.name.toLowerCase())
        .reduce((total, i) => total + i.count, 0);
      if (cuantos > disponibles) {
        throw new Error(`Sólo tengo ${disponibles} ${item.name}, no ${cuantos}`);
      }
      await bot.toss(item.type, null, cuantos);
      bot.narrate(`Tiré ${cuantos} de ${itemName} al suelo.`);
    },
  },

  {
    name: 'giveToPlayer',
    description: 'Le da ítems a un jugador acercándose y tirándoselos.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién dárselos'},
      itemName: {type: 'ItemName', description: 'qué darle'},
      quantity: {type: 'int', domain: [1, 64], required: false, description: 'cuántos; si no se dice, todos'},
    },
    timeoutMs: 60000,
    execute: async (bot, {playerName, itemName, quantity}) => {
      const entity = requirePlayer(bot, playerName, NEAR * 2);
      const item = requireItem(bot, itemName);
      const cuantos = quantity ?? item.count;

      await goTo(bot, goalNear(entity.position, 2));
      await bot.lookAt(entity.position.offset(0, 1.0, 0), true);
      await bot.toss(item.type, null, cuantos);

      // Verificar que lo agarró: tirar ítems a bocajarro rebota y quedan en
      // el piso. Decir "te lo di" cuando no lo agarró es peor que no decirlo.
      const {event} = await bot.waitForEvent('playerCollect', 3000);
      bot.narrate(event
        ? `Le di ${cuantos} de ${itemName} a ${playerName}.`
        : `Le tiré ${cuantos} de ${itemName} a ${playerName}, pero no vi que los agarrara.`);
    },
  },

  {
    name: 'equipItem',
    description: 'Se equipa algo: arma en la mano o una pieza de armadura.',
    params: {
      itemName: {type: 'ItemName', description: 'qué equiparse'},
      slot: {type: 'string', default: 'hand', description: `dónde: ${SLOTS.join(', ')}`},
    },
    timeoutMs: 15000,
    execute: async (bot, {itemName, slot}) => {
      if (!SLOTS.includes(slot)) {
        throw new Error(`'${slot}' no es un lugar donde equipar; usá: ${SLOTS.join(', ')}`);
      }
      const item = requireItem(bot, itemName);
      await bot.equip(item, slot);
      bot.narrate(`Me equipé ${itemName}.`);
    },
  },
];
