import {nombreDelDrop} from '../../../util/mcData.js';
import {
  DROPS_RADIO,
  NEAR,
  findNearbyDrops,
  findPlayer,
  formatCoords,
  goTo,
  goalNear,
  requireItem,
  requirePlayer,
} from './_helpers.js';
import {inventoryDiff, inventorySnapshot} from './_skills.js';

const SLOTS = ['hand', 'head', 'torso', 'legs', 'feet', 'off-hand'];

/**
 * Tira `quantity` (o el stack completo de referencia) sumando todos los stacks
 * coincidentes del inventario sin quedar corto al dividir stacks.
 */
async function tossMatchingItems(bot, itemName, quantity) {
  const ref = requireItem(bot, itemName);
  const resolvedName = ref.name;
  const stacks = bot.inventory.items()
    .filter(i => i.name.toLowerCase() === resolvedName.toLowerCase());
  const disponibles = stacks.reduce((total, i) => total + i.count, 0);
  const objetivo = quantity ?? ref.count;
  if (objetivo > disponibles) {
    throw new Error(`Sólo tengo ${disponibles} ${resolvedName}, no ${objetivo}`);
  }

  let restante = objetivo;
  for (const stack of stacks) {
    if (restante <= 0) break;
    bot.checkInterrupt();
    const tomar = Math.min(restante, stack.count);
    await bot.toss(stack.type, stack.metadata ?? null, tomar);
    restante -= tomar;
  }
  return {entregados: objetivo - restante, resolvedName};
}

export default [
  {
    name: 'dropItem',
    description: 'Tira ítems al suelo.',
    allowInVehicle: true,
    params: {
      itemName: {type: 'ItemName', description: 'qué tirar'},
      quantity: {type: 'int', domain: [1, 64], required: false, description: 'cuántos; si no se dice, todos'},
    },
    timeoutMs: 30000,
    execute: async (bot, {itemName, quantity}) => {
      const {entregados, resolvedName} = await tossMatchingItems(bot, itemName, quantity);
      bot.checkInterrupt();
      bot.narrate(`Tiré ${entregados} de ${resolvedName} al suelo en ${formatCoords(bot.entity?.position)}.`);
    },
  },

  {
    name: 'giveToPlayer',
    description: 'Le da ítems a un jugador acercándose y tirándoselos. Una vez tirados se asume entrega exitosa.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién dárselos'},
      itemName: {type: 'ItemName', description: 'qué darle'},
      quantity: {type: 'int', domain: [1, 64], required: false, description: 'cuántos; si no se dice, todos'},
    },
    timeoutMs: 60000,
    execute: async (bot, {playerName, itemName, quantity}) => {
      const entity = requirePlayer(bot, playerName, NEAR * 2);
      const {name: resolvedPlayer} = findPlayer(bot, playerName);
      const destName = entity.username || resolvedPlayer || playerName;

      const ref = requireItem(bot, itemName);
      const totalDisponible = bot.inventory.items()
        .filter(i => i.name.toLowerCase() === ref.name.toLowerCase())
        .reduce((total, i) => total + i.count, 0);
      const cuantos = quantity ?? ref.count;
      if (cuantos > totalDisponible) {
        throw new Error(`Sólo tengo ${totalDisponible} ${ref.name}, no ${cuantos}`);
      }

      bot.narrate(`Voy hacia ${destName} ${formatCoords(entity.position)} para darle ${cuantos} de ${ref.name}.`);
      await goTo(bot, goalNear(entity.position, 2));

      const actual = findPlayer(bot, playerName).entity || entity;
      await bot.lookAt(actual.position.offset(0, 1.0, 0), true);
      const {entregados, resolvedName} = await tossMatchingItems(bot, itemName, cuantos);
      bot.checkInterrupt();

      // Una vez tirados frente al jugador, se asume entrega completa salvo que diga lo contrario.
      bot.narrate(`Le entregué ${entregados} de ${resolvedName} a ${destName} cerca de ${formatCoords(actual.position)}.`);
    },
  },

  {
    name: 'pickupDrop',
    description: 'Camina hacia UN ítem tirado en el suelo (<=8 bloques) para recogerlo junto con lo apilado allí.',
    params: {
      itemName: {type: 'ItemName', required: false, description: 'opcional: priorizar este ítem tirado'},
    },
    timeoutMs: 30000,
    execute: async (bot, {itemName}) => {
      const drops = findNearbyDrops(bot, {radius: DROPS_RADIO, itemName: itemName || null});
      if (drops.length === 0) {
        throw new Error(itemName
          ? `No hay ningún ${itemName} tirado en el suelo a menos de ${DROPS_RADIO} bloques`
          : `No hay ítems tirados en el suelo a menos de ${DROPS_RADIO} bloques`);
      }

      const target = drops[0];
      const targetName = nombreDelDrop(target) || itemName || 'ítem';
      const destino = target.position.clone();
      const antes = inventorySnapshot(bot);

      bot.narrate(`Voy a recoger ${targetName} tirado en ${formatCoords(destino)}.`);
      await goTo(bot, goalNear(destino, 1));
      await new Promise(resolve => setTimeout(resolve, 350));
      bot.checkInterrupt();

      const ganado = inventoryDiff(antes, inventorySnapshot(bot));
      bot.narrate(ganado.length
        ? `Recogí del suelo en ${formatCoords(destino)}: ${ganado.join(', ')}.`
        : `Me acerqué a ${targetName} en ${formatCoords(destino)}, pero ya no quedaba nada por recoger.`);
    },
  },

  {
    name: 'equipItem',
    description: 'Se equipa algo: arma en la mano o una pieza de armadura.',
    allowInVehicle: true,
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
      bot.narrate(`Me equipé ${item.name} en ${slot}.`);
    },
  },
];
