import minecraftData from 'minecraft-data';
import mineflayer from "mineflayer";
import minecraftHawkEye from "minecrafthawkeye";
import config from "./constants.js";
import {pathfinder} from "mineflayer-pathfinder";
import armorManager from "mineflayer-armor-manager";
import {loader as autoEat} from "mineflayer-auto-eat";
import {plugin as collectBlock} from "mineflayer-collectblock";
import {plugin as pvp} from 'mineflayer-pvp';
import bloodhound from "../src/mc/plugin/bloodhound.js";
import {installPovProxy} from "../src/dev/pov_proxy.js";

export const WOOD_TYPES = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry'];
export const MATCHING_WOOD_BLOCKS = [
  'log',
  'planks',
  'sign',
  'boat',
  'fence_gate',
  'door',
  'fence',
  'slab',
  'stairs',
  'button',
  'pressure_plate',
  'trapdoor'
]
export const WOOL_COLORS = [
  'white',
  'orange',
  'magenta',
  'light_blue',
  'yellow',
  'lime',
  'pink',
  'gray',
  'light_gray',
  'cyan',
  'purple',
  'blue',
  'brown',
  'green',
  'red',
  'black'
]
let mc_version = '1.20.4';
let mcdata = null;

/**
 * Acceso perezoso a minecraft-data.
 *
 * Antes sólo se inicializaba en el 'login', así que cualquier consulta previa
 * reventaba o se salteaba en silencio — y la validación de nombres de bloque
 * dependía de eso. Ahora arranca con la versión por defecto y se reemplaza
 * con la real cuando el bot entra.
 */
function data() {
  if (!mcdata) mcdata = minecraftData(mc_version);
  return mcdata;
}

export function initBot() {
  const botVersion = '1.20.4';

  // const bot = mineflayer.createBot({
  //   host: config.MINECRAFT_HOST,
  //   port: config.MINECRAFT_PORT,
  //   username: config.BOT_USERNAME,
  //   auth: 'offline',
  //   // version: false, // Auto-detect
  // });
  const bot = mineflayer.createBot({
    host: "xtiz022.aternos.me",
    port: 35102,
    username: config.BOT_USERNAME,
    auth: 'offline',
    version: botVersion
  });

  if (config.POV_PROXY?.ENABLED) {
    bot.povProxy = installPovProxy(bot, {
      ...config.POV_PROXY,
      version: botVersion,
    });
  }

  bot.loadPlugin(pvp);
  bot.loadPlugin(pathfinder);
  bot.loadPlugin(armorManager);
  bot.loadPlugin(autoEat)
  bot.loadPlugin(collectBlock)
  bot.loadPlugin(minecraftHawkEye.default)
  // bot.loadPlugin(bloodhound)
  bloodhound(mineflayer)(bot)
  // bot.once('resourcePack', () => {
  //   bot.acceptResourcePack();
  // });


  bot.once('login', () => {
    mc_version = bot.version;
    mcdata = minecraftData(mc_version);

  });

  return bot;
}

// Función para verificar si un mob es cazable
export function isHuntable(mob) {
  if (!mob || !mob.name) return false;
  const animals = ['chicken', 'cow', 'llama', 'mooshroom', 'pig', 'rabbit', 'sheep'];
  return animals.includes(mob.name.toLowerCase()) && !mob.metadata[16]; // metadata 16 is not baby
}

/**
 * ¿Es un ítem tirado en el suelo?
 *
 * NO usar `entity.objectType`: en prismarine-entity 2.x es un alias
 * deprecado de `displayName` que imprime un `console.trace` en CADA acceso.
 * Recorrer las entidades del mundo con eso inunda la consola.
 *
 * Se chequean las dos formas porque el nombre cambió entre versiones.
 */
export function isDroppedItem(entity) {
  return entity?.name === 'item' || entity?.displayName === 'Item';
}

/**
 * Lee nombre y cantidad del stack contenido en una entidad `item` sin lanzar.
 * El `name` de la entidad siempre es `'item'`; el objeto real vive en `getDroppedItem()`.
 */
export function droppedItemInfo(entity) {
  try {
    const stack = entity?.getDroppedItem?.();
    if (!stack?.name) return null;
    return {
      name: stack.name,
      count: typeof stack.count === 'number' && stack.count > 0 ? stack.count : 1,
    };
  } catch {
    return null;
  }
}

export function nombreDelDrop(entity) {
  return droppedItemInfo(entity)?.name || null;
}

/**
 * ¿Es algo de lo que conviene alejarse?
 *
 * Criterio ANCHO a propósito: lo usa `huirConVidaBaja`, y con dos corazones
 * de vida da igual si lo que se acerca es un zombie o un ravager. Para
 * decidir si PELEAR, que es la decisión cara, está `esPeleable`.
 *
 * Se excluyen los golems (son de los buenos) y el allay, que es inofensivo y
 * cae en el balde `mob` sólo por cómo clasifica el juego.
 */
/**
 * Dónde está DE VERDAD una entidad.
 *
 * Si va montada en otra, su `position` está vieja y no sirve: el servidor no
 * manda movimiento para los pasajeros — el cliente los dibuja pegados a su
 * vehículo — así que mineflayer nunca la actualiza. Queda clavada donde el
 * bicho apareció.
 *
 * El caso concreto es el zombie bebé arriba de un pollo: el zombie se te
 * viene encima y su `position` dice que está a cien bloques, así que ningún
 * cálculo de distancia lo ve.
 *
 * El `while` es por si alguna vez hay algo montado sobre algo montado, con
 * tope por las dudas: una referencia circular acá colgaría el tick entero.
 */
export function posicionDe(entidad) {
  let e = entidad;
  for (let i = 0; e?.vehicle && i < 4; i++) e = e.vehicle;
  return e?.position || null;
}

/**
 * Sobre qué hay que pegar para lastimar a esta entidad.
 *
 * Al que va montado no se le puede pegar por el camino normal: el pathfinder
 * y el pvp trabajan contra `position`, que está vieja, así que persiguen un
 * fantasma y nunca entran en rango. Se le pega al vehículo — matás al pollo,
 * el zombie cae al piso, y ahí ya es un zombie común con posición real.
 */
export function objetivoDeAtaque(entidad) {
  let e = entidad;
  for (let i = 0; e?.vehicle && i < 4; i++) e = e.vehicle;
  return e || entidad;
}

const NO_PELIGROSOS = new Set(['iron_golem', 'snow_golem', 'allay']);

export function isHostile(mob) {
  if (!mob || !mob.name) return false;
  return (mob.type === 'mob' || mob.type === 'hostile') && !NO_PELIGROSOS.has(mob.name);
}

const PELEAR = new Set(config.LAYERS.REFLEX.PELEAR);
const SI_ME_PEGAN = new Set(config.LAYERS.REFLEX.SI_ME_PEGAN);

/**
 * ¿Se le puede ir al humo a esto sin que sea un suicidio?
 *
 * Lista blanca: ver el porqué en `LAYERS.REFLEX.PELEAR`. Lo que no está
 * declarado NO se ataca, y ése es el punto.
 */
export function esPeleable(mob) {
  return !!mob?.name && PELEAR.has(mob.name);
}

/**
 * ¿Es neutral? Se lo deja en paz salvo que pegue primero.
 *
 * Quién pegó primero no se responde acá — eso es estado que cambia con el
 * tiempo y vive en el registro de rencores de los reflejos.
 */
export function esNeutral(mob) {
  return !!mob?.name && SI_ME_PEGAN.has(mob.name);
}

// Bloques que no funcionan con collectBlock, necesitan ser recolectados manualmente
export function mustCollectManually(blockName) {
  // Todo los cultivos (que no son bloques normales), antorchas, botones, palancas, redstone,
  const full_names = ['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'cocoa', 'sugar_cane', 'kelp', 'short_grass', 'fern', 'tall_grass', 'bamboo',
    'poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lilac', 'wither_rose', 'lily_of_the_valley', 'wither_rose',
    'lever', 'redstone_wire', 'lantern']
  const partial_names = ['sapling', 'torch', 'button', 'carpet', 'pressure_plate', 'mushroom', 'tulip', 'bush', 'vines', 'fern']
  return full_names.includes(blockName.toLowerCase()) || partial_names.some(partial => blockName.toLowerCase().includes(partial));
}


//Esta función busca todas las recetas de crafteo de un ítem específico usando
// los datos de mcdata (los datos oficiales de Minecraft que usa Mineflayer).
// Luego procesa las recetas, cuenta los ingredientes, y ordena las recetas
// para que primero aparezcan las que usan ingredientes más “comunes”.
export function getItemCraftingRecipes(itemName) {
  let itemId = getItemId(itemName);
  if (!data().recipes[itemId]) {
    return null;
  }

  let recipes = [];
  for (let r of data().recipes[itemId]) {
    let recipe = {};
    let ingredients = [];
    if (r.ingredients) {
      ingredients = r.ingredients;
    } else if (r.inShape) {
      ingredients = r.inShape.flat();
    }
    for (let ingredient of ingredients) {
      let ingredientName = getItemName(ingredient);
      if (ingredientName === null) continue;
      if (!recipe[ingredientName])
        recipe[ingredientName] = 0;
      recipe[ingredientName]++;
    }
    recipes.push([
      recipe,
      {craftedCount: r.result.count}
    ]);
  }
  // sort recipes by if their ingredients include common items
  const commonItems = ['oak_planks', 'oak_log', 'coal', 'cobblestone'];
  recipes.sort((a, b) => {
    let commonCountA = Object.keys(a[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + a[0][key], 0);
    let commonCountB = Object.keys(b[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + b[0][key], 0);
    return commonCountB - commonCountA;
  });

  return recipes;
}

// Si llamas:
// getItemCraftingRecipes("stick");
// Podrías obtener:
//
// [
//   [
//     { oak_planks: 2 },
//     { craftedCount: 4 }
//   ]
// ]


export function getItemId(itemName) {
  let item = data().itemsByName[itemName];
  if (item) {
    return item.id;
  }
  return null;
}

export function getItemName(itemId) {
  let item = data().items[itemId]
  if (item) {
    return item.name;
  }
  return null;
}

export function getBlockId(blockName) {
  let block = data().blocksByName[blockName];
  if (block) {
    return block.id;
  }
  return null;
}

export function getBlockName(blockId) {
  let block = data().blocks[blockId]
  if (block) {
    return block.name;
  }
  return null;
}

export function getEntityId(entityName) {
  let entity = data().entitiesByName[entityName];
  if (entity) {
    return entity.id;
  }
  return null;
}

export function getAllItems(ignore) {
  if (!ignore) {
    ignore = [];
  }
  let items = []
  for (const itemId in data().items) {
    const item = data().items[itemId];
    if (!ignore.includes(item.name)) {
      items.push(item);
    }
  }
  return items;
}
