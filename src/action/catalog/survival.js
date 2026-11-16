import {Vec3} from 'vec3';
import {FAR, NEAR, formatCoords, goTo, goalNear, requireItem} from './_helpers.js';
import {ponerBloque} from './_skills.js';

export default [
  {
    name: 'placeBlock',
    description: 'Pone un bloque o barco del inventario en el suelo o agua al lado suyo. Si no hay lugar, lo hace.',
    params: {
      blockType: {type: 'ItemName', description: 'qué bloque poner'},
    },
    timeoutMs: 60000,
    execute: async (bot, {blockType}) => {
      await ponerBloque(bot, blockType);
    },
  },

  {
    name: 'sleep',
    description:
      'Se va a dormir: busca una cama cerca o pone la suya si no hay. ' +
      'Sólo funciona de noche o con tormenta.',
    params: {},
    timeoutMs: 120000,
    execute: async (bot) => {
      // Buscar cama → ponerla → caminar hasta ella → dormir es UNA intención,
      // no cuatro. Antes esta acción sólo dormía, así que el agente gastaba
      // un prompt del LLM en cada paso: placeBlock, goToBlock, sleep. Poner
      // la cama que tenés en el bolsillo no es una decisión.
      let cama = bot.findBlock({matching: b => b && bot.isABed(b), maxDistance: FAR});

      if (!cama) {
        const enBolsillo = bot.inventory.items().find(i => i.name.endsWith('_bed'));
        if (!enBolsillo) {
          throw new Error('No hay ninguna cama cerca y no tengo una encima');
        }
        const puesta = await ponerBloque(bot, enBolsillo.name);
        cama = bot.blockAt(puesta.position);
      }

      await goTo(bot, goalNear(cama.position, 2));
      bot.checkInterrupt();

      try {
        // Releída del mundo: si la acabo de poner, el objeto de antes puede
        // ser anterior a que el servidor confirmara la colocación.
        await bot.sleep(bot.blockAt(cama.position));
        bot.narrate(`Me acosté a dormir en la cama ${formatCoords(cama.position)}.`);
      } catch (err) {
        // Los motivos de mineflayer son útiles tal cual: "it's not night",
        // "there are monsters nearby". Se pasan como están.
        throw new Error(`No pude dormir: ${err.message}`);
      }
    },
  },

  {
    name: 'wakeUp',
    description: 'Se levanta de la cama.',
    params: {},
    timeoutMs: 15000,
    execute: async (bot) => {
      await bot.wake();
      bot.narrate('Me desperté.');
    },
  },

  {
    name: 'plantSeed',
    description: 'Planta semillas en tierra de cultivo. Si no hay, ara la tierra con la azada.',
    params: {
      seedName: {type: 'ItemName', default: 'wheat_seeds', description: 'qué semilla plantar'},
    },
    timeoutMs: 60000,
    execute: async (bot, {seedName}) => {
      const seed = requireItem(bot, seedName);

      // `matching` sin posición y la condición de "libre arriba" en
      // `useExtraInfo`: mineflayer llama al primero con bloques de paleta que
      // no tienen `position`, y tocarla ahí revienta. Ver el comentario en
      // `buscarSuperficieDeAgua`.
      let farmland = bot.findBlock({
        matching: (b) => b?.name === 'farmland',
        useExtraInfo: (b) => bot.blockAt(b.position.offset(0, 1, 0))?.name === 'air',
        maxDistance: NEAR,
      });

      if (!farmland) {
        // Sin tierra arada, hay que ararla. Necesita azada.
        const hoe = bot.inventory.items().find(i => i.name.endsWith('_hoe'));
        if (!hoe) {
          throw new Error('No hay tierra de cultivo cerca y no tengo azada para arar');
        }

        const tierra = bot.findBlock({
          matching: (b) => ['dirt', 'grass_block'].includes(b?.name),
          useExtraInfo: (b) => bot.blockAt(b.position.offset(0, 1, 0))?.name === 'air',
          maxDistance: NEAR,
        });
        if (!tierra) throw new Error('No hay tierra donde plantar por acá');

        await goTo(bot, goalNear(tierra.position, 2));
        await bot.equip(hoe, 'hand');
        await bot.activateBlock(tierra);
        bot.narrate(`Aré tierra en ${formatCoords(tierra.position)}.`);

        farmland = bot.blockAt(tierra.position);
      } else {
        await goTo(bot, goalNear(farmland.position, 2));
      }

      bot.checkInterrupt();
      await bot.equip(seed, 'hand');
      await bot.placeBlock(farmland, new Vec3(0, 1, 0));
      bot.narrate(`Planté ${seedName} en ${formatCoords(farmland.position)}.`);
    },
  },

  {
    name: 'fish',
    description: 'Pesca en el agua más cercana. Necesita caña de pescar.',
    params: {
      times: {type: 'int', domain: [1, 10], default: 1, description: 'cuántas veces pescar'},
    },
    timeoutMs: 180000,
    execute: async (bot, {times}) => {
      const rod = requireItem(bot, 'fishing_rod');
      const agua = buscarSuperficieDeAgua(bot);
      if (!agua) throw new Error('No hay agua cerca para pescar');

      // A 3 bloques y no encima: parada al borde, con el agua por delante.
      await goTo(bot, goalNear(agua.position, 3));
      await bot.equip(rod, 'hand');

      let pescados = 0;
      try {
        for (let i = 0; i < times; i++) {
          bot.checkInterrupt();
          // Se apunta al CENTRO del bloque de agua, no a su esquina. El
          // anzuelo sale hacia donde está mirando la cabeza en el instante
          // del lanzamiento: apuntar a `position` pelado (la esquina mínima
          // del bloque) desviaba el tiro, y si había alguien parado en esa
          // dirección el anzuelo se le enganchaba a la persona.
          await bot.lookAt(agua.position.offset(0.5, 0.5, 0.5), true);
          if (await pescarUnaVez(bot)) pescados++;
          else break;
        }
      } finally {
        // Pase lo que pase — se pescó, falló o la cancelaron — el sedal se
        // recoge. `bot.fish()` no tiene forma de abortar: su promesa sólo
        // resuelve cuando pica un pez o cuando el anzuelo desaparece. Sin
        // esto, cancelar dejaba la acción viva de fondo ("no soltó el slot
        // en 10000ms") y al jugador enganchado hasta que algo lo soltara.
        await recogerSedal(bot);
      }

      bot.checkInterrupt();
      bot.narrate(pescados > 0
        ? `Pesqué ${pescados} vez(ces) en ${formatCoords(agua.position)}.`
        : `Estuve pescando en ${formatCoords(agua.position)} pero no saqué nada.`);
    },
  },
];

/**
 * Un bloque de agua con aire encima: la SUPERFICIE.
 *
 * `findBlock` a secas devuelve el agua más cercana, que puede estar bajo
 * tierra o a los pies del bot. Pescar necesita superficie abierta, y apuntar
 * a un bloque de agua tapado manda el anzuelo contra el terreno.
 */
function buscarSuperficieDeAgua(bot) {
  return bot.findBlock({
    maxDistance: NEAR,
    // `matching` NO puede mirar la posición. mineflayer lo llama dos veces
    // con cosas distintas: primero con bloques de PALETA
    // (`Block.fromStateId`, sin posición) para descartar secciones enteras de
    // golpe, y después con los bloques reales. Tocar `b.position` acá revienta
    // con "Cannot read properties of null (reading 'offset')" en cuanto la
    // paleta de una sección contiene agua.
    matching: (b) => b?.name === 'water',
    // Para eso está `useExtraInfo`: se llama SÓLO con bloques reales, que sí
    // tienen posición. Acá va la condición de superficie — agua con aire
    // encima. Pescar necesita cielo abierto; apuntarle a agua tapada manda el
    // anzuelo contra el terreno.
    useExtraInfo: (b) => bot.blockAt(b.position.offset(0, 1, 0))?.name === 'air',
  });
}

/**
 * Un lanzamiento, con tope de espera.
 *
 * `bot.fish()` espera indefinidamente: su promesa resuelve cuando pica un pez
 * o cuando el anzuelo se destruye, y nada más. Sin este tope, un lanzamiento
 * al que no pica nada bloqueaba el slot para siempre.
 */
async function pescarUnaVez(bot) {
  const ESPERA_MS = 45000;
  let vencido = null;
  const tope = new Promise((_, reject) => {
    vencido = setTimeout(() => reject(new Error('TIMEOUT_PESCA')), ESPERA_MS);
  });

  try {
    await Promise.race([bot.fish(), tope]);
    return true;
  } catch (err) {
    if (bot.isInterrupted()) throw err;
    if (String(err?.message) === 'TIMEOUT_PESCA') {
      bot.narrate('Estuve un rato con la caña y no picó nada.');
    } else {
      bot.narrate(`Se me escapó: ${err.message}`);
    }
    return false;
  } finally {
    clearTimeout(vencido);
  }
}

/**
 * Recoge el sedal si quedó tirado.
 *
 * Activar la caña de nuevo la recoge; eso destruye el anzuelo, lo que a su
 * vez cancela la promesa que `bot.fish()` dejó colgada. Es la única forma de
 * abortar una pesca en mineflayer, y de paso suelta a quien haya quedado
 * enganchado.
 */
async function recogerSedal(bot) {
  try {
    const enMano = bot.heldItem;
    if (enMano?.name === 'fishing_rod') {
      bot.activateItem();
      // Un instante para que el servidor procese el recogido antes de que la
      // acción devuelva y otra cosa tome el control.
      await new Promise(r => setTimeout(r, 250));
    }
  } catch {
    // Si no se puede recoger no vale abortar: la acción ya terminó.
  }

  // Y guardar la caña.
  //
  // No es cosmético. Mientras siga en la mano, el `<ENVIRONMENT>` que lee
  // Nila dice "En la mano: fishing_rod", y ella lo interpreta como que
  // todavía está pescando — aunque la acción se haya cortado hace rato para
  // ir a seguir a alguien. Terminaba diciendo "sigo pescando" mientras
  // caminaba detrás de una persona.
  //
  // La mano vacía es la señal honesta de que la pesca terminó.
  try {
    if (bot.heldItem?.name === 'fishing_rod') {
      await bot.unequip('hand');
    }
  } catch {
    // Si el servidor no deja soltarla, no vale abortar por eso.
  }
}
