import {isDroppedItem} from '../../../util/mcData.js';
import {FAR,NEAR, goTo, goalNear} from './_helpers.js';
import {barrerDrops, fuentesDe, picarBloques} from './_skills.js';

/**
 * Los LLM confunden mineral y mena todo el tiempo: piden "coal" cuando lo que
 * hay en el mundo es `coal_ore`. Y desde 1.17 cada mena tiene su gemela
 * `deepslate_*`. Absorber esto acá evita un ida y vuelta con el modelo por
 * algo que no es una decisión.
 */
function blockAliases(name) {
  const alias = new Set([name]);

  const ores = ['coal', 'iron', 'gold', 'diamond', 'emerald', 'lapis', 'redstone', 'copper'];
  if (ores.includes(name)) alias.add(`${name}_ore`);

  for (const candidate of [...alias]) {
    if (candidate.endsWith('_ore')) alias.add(`deepslate_${candidate}`);
  }

  if (name === 'stone') alias.add('cobblestone');
  if (name === 'cobblestone') alias.add('stone');
  if (name === 'dirt') alias.add('grass_block');

  // Si lo que pidió es un ítem que sale de picar algo (pide "raw_iron"
  // queriendo la mena), se agregan los bloques que lo sueltan.
  for (const fuente of fuentesDe(name) || []) alias.add(fuente);

  return [...alias];
}

export default [
  {
    name: 'mineBlock',
    description: 'Busca bloques de un tipo cerca, los pica y junta lo que cae. Para madera, piedra y minerales.',
    params: {
      blockType: {type: 'BlockName', description: 'qué picar, por ejemplo oak_log o iron_ore'},
      count: {type: 'int', domain: [1, 8], default: 1, description: 'cuántos bloques (máximo 8)'},
    },
    timeoutMs: 120000,
    execute: async (bot, {blockType, count}) => {
      bot.narrate(`Me pongo a picar ${blockType}.`);

      // Picar y recoger van juntos SIEMPRE: antes esto dejaba los drops en el
      // piso y el agente gastaba otro prompt en levantarlos, muchas veces con
      // el nombre equivocado (pedía `iron_ore` cuando lo que cae es
      // `raw_iron`).
      const ganado = await picarBloques(bot, blockAliases(blockType), count);

      bot.checkInterrupt();
      bot.narrate(ganado.length
        ? `Junté ${ganado.join(', ')}.`
        : `Piqué pero no junté nada de ${blockType}.`);
    },
  },

  {
    name: 'collectNearby',
    description: 'Recoge los ítems tirados en el suelo que tenga cerca.',
    params: {
      itemType: {type: 'ItemName', required: false, description: 'opcional: recoger sólo este ítem'},
    },
    timeoutMs: 60000,
    execute: async (bot, {itemType}) => {
      if (!itemType) {
        const juntados = await barrerDrops(bot, {radio: NEAR});
        bot.narrate(juntados > 0
          ? `Junté ${juntados} cosa(s) del suelo.`
          : 'No hay nada tirado por acá.');
        return;
      }

      const drops = Object.values(bot.entities).filter(e =>
        isDroppedItem(e) &&
        e.position &&
        e.position.distanceTo(bot.entity.position) < FAR &&
        nombreDelDrop(e) === itemType,
      );

      if (drops.length === 0) {
        bot.narrate(`No hay nada tirado por acá de ${itemType}.`);
        return;
      }

      let recogidos = 0;
      for (const drop of drops.slice(0, 8)) {
        bot.checkInterrupt();
        if (!bot.entities[drop.id]) continue;   // ya lo agarró alguien
        try {
          await goTo(bot, goalNear(drop.position, 1));
          recogidos++;
        } catch (err) {
          if (bot.isInterrupted()) throw err;
          // Un ítem en una grieta no vale abortar la acción entera.
        }
      }

      bot.narrate(`Junté ${recogidos} cosa(s) del suelo.`);
    },
  },
];

/**
 * Qué objeto es un ítem tirado.
 *
 * El `name` de la ENTIDAD siempre es `item` — el nombre real del objeto está
 * en el stack que lleva adentro. Filtrar por `e.name` nunca acertaba.
 */
function nombreDelDrop(entity) {
  try {
    return entity.getDroppedItem?.()?.name || null;
  } catch {
    return null;
  }
}
