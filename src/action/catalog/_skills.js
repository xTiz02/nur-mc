import {Vec3} from 'vec3';
import {installToolSafetyPatch} from '../../../util/bot-patches.js';
import {getItemId, isDroppedItem} from '../../../util/mcData.js';
import {isBoatEntity, isBoatItemName} from '../../../util/vehicle.js';
import {DROPS_RADIO, FAR, NEAR, goTo, goalNear} from './_helpers.js';

/**
 * Habilidades compuestas: los pasos que en Minecraft SIEMPRE van juntos.
 *
 * ── Por qué existe este archivo ──
 *
 * El agente gastaba un prompt del LLM por cada micro-paso físico. Poner un
 * horno costaba cuatro llamadas: intentar → "no hay lugar" → picar tierra →
 * picar piedra → intentar de nuevo. Minar costaba dos: picar y después
 * recoger. Equipar el pico costaba otra, cuando `collectBlock` ya lo equipa
 * solo. A ~2500 tokens y varios segundos cada una, eso es el retraso que se
 * ve en el movimiento del bot.
 *
 * Nada de eso era una DECISIÓN. "Si no hay espacio, hacelo" no es una
 * elección que amerite pensar: es cómo funciona el juego. Acá abajo va todo
 * lo que se deduce de las reglas de Minecraft, y arriba, en las acciones,
 * queda sólo lo que de verdad se elige.
 *
 * ── Dónde está el límite ──
 *
 * La regla para decidir si algo baja acá: **¿lo diría una persona de un tirón?**
 * "Hacete un pico de madera" es una intención; "caminá al árbol, picá tres
 * troncos, convertilos en tablones, armá palos, buscá una mesa" son los pasos
 * de esa intención, y nadie los enumera al pedirla.
 *
 * Lo que NO baja acá es lo que depende del contexto o del gusto: a quién
 * seguir, si pelear o huir, qué hacer cuando algo falla de verdad. Eso sigue
 * siendo del agente — por eso los errores de acá suben tal cual, en texto
 * legible, para que él decida.
 */

// ── Qué se saca de dónde ─────────────────────────────────────────────────────
//
// Sólo materias primas: cosas que NO se craftean, se sacan del mundo picando.
// El resto se resuelve solo por receta.
const FUENTES = {
  // item que quiero        → bloques que lo sueltan
  oak_log:      ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log'],
  cobblestone:  ['stone', 'cobblestone'],
  coal:         ['coal_ore', 'deepslate_coal_ore'],
  raw_iron:     ['iron_ore', 'deepslate_iron_ore'],
  raw_copper:   ['copper_ore', 'deepslate_copper_ore'],
  raw_gold:     ['gold_ore', 'deepslate_gold_ore'],
  diamond:      ['diamond_ore', 'deepslate_diamond_ore'],
  dirt:         ['dirt', 'grass_block'],
  sand:         ['sand'],
  gravel:       ['gravel'],
};

/** Lo que sale del horno, para no confundir fundir con craftear. */
const FUNDIDOS = {
  iron_ingot:   'raw_iron',
  gold_ingot:   'raw_gold',
  copper_ingot: 'raw_copper',
  glass:        'sand',
  charcoal:     'oak_log',
};

/**
 * Materiales que NO se buscan solos: se piden.
 *
 * ── El criterio no es "difícil", es ACOTADO ──
 *
 * Picar piedra es acotado: mirás alrededor, cavás, listo. Se sabe cuánto
 * tarda y dónde pasa, y mientras tanto Nila puede decir "estoy picando
 * piedra" y seguir siendo cierto.
 *
 * Cazar arañas de noche no es nada de eso. Es búsqueda sin límite, con
 * combate, con posibilidad de morirse, cruzando biomas, durante minutos. Y
 * el problema no es que sea peligroso — es que **Nila no se entera**. El
 * agente resuelve la excursión por dentro y ella queda callada o diciendo
 * algo que dejó de ser verdad hace rato. Automatizar eso rompe justo lo
 * único que no se puede romper: que lo que dice coincida con lo que hace.
 *
 * Además, decir "me falta lana" ABRE una puerta que buscarla sola cierra.
 * Alguien se la puede dar, o decirle dónde hay, o mandarla a otra cosa. Eso
 * es interacción; una expedición silenciosa de cinco minutos es tiempo
 * muerto.
 *
 * Sigue habiendo salida para conseguirlo: que alguien le diga "andá a buscar
 * lana". Ahí es un OBJETIVO, con su `<PLAN>` visible, y el agente explora y
 * caza con todas las de la ley. Lo que no pasa es que se vaya sin avisar.
 */
const SE_PIDEN = new Set([
  // Sueltan los mobs
  'string', 'leather', 'feather', 'gunpowder', 'bone', 'slime_ball',
  'ink_sac', 'glow_ink_sac', 'spider_eye', 'rotten_flesh', 'egg',
  'rabbit_hide', 'rabbit_foot', 'phantom_membrane', 'honeycomb', 'scute',
  // Hay que ir a otra dimensión o a una estructura
  'ender_pearl', 'blaze_rod', 'ghast_tear', 'magma_cream', 'shulker_shell',
  'nether_star', 'netherite_scrap', 'ancient_debris', 'dragon_egg',
  'prismarine_shard', 'prismarine_crystals', 'nautilus_shell',
]);

export function seLePide(itemName) {
  if (SE_PIDEN.has(itemName)) return true;
  // La lana es de oveja en cualquiera de sus 16 colores.
  return itemName.endsWith('_wool');
}

export function fuentesDe(itemName) {
  if (FUENTES[itemName]) return FUENTES[itemName];
  // Una receta que pide una especie concreta no puede usar otra: Mineflayer
  // valida el ID exacto de los ingredientes. `oak_log` es la única entrada
  // genérica y representa deliberadamente cualquier tronco.
  if (itemName.endsWith('_log')) return [itemName];
  return null;
}

export function seFunde(itemName) {
  return FUNDIDOS[itemName] || null;
}

export function contar(bot, itemName) {
  return bot.inventory.items()
    .filter(i => esMaterialEquivalente(i.name, itemName))
    .reduce((n, i) => n + i.count, 0);
}

function esMaterialEquivalente(actual, solicitado) {
  if (solicitado === 'oak_log') return actual.endsWith('_log');
  return actual === solicitado;
}

/** Cualquier variante de tronco que tenga encima. */
export function contarTroncos(bot) {
  return bot.inventory.items()
    .filter(i => i.name.endsWith('_log'))
    .reduce((n, i) => n + i.count, 0);
}

/** True si hay al menos un tronco de cualquier especie dentro del radio local. */
export function hayAlgunTroncoCerca(bot) {
  return buscarBloquesCercanos(bot, FUENTES.oak_log, 1).length > 0;
}

export function inventorySnapshot(bot) {
  const map = new Map();
  for (const item of bot.inventory.items()) {
    map.set(item.name, (map.get(item.name) || 0) + item.count);
  }
  return map;
}

export function inventoryDiff(antes, despues) {
  const ganado = [];
  for (const [name, count] of despues) {
    const delta = count - (antes.get(name) || 0);
    if (delta > 0) ganado.push(`${delta} ${name}`);
  }
  return ganado;
}

// ── Recoger lo que quedó tirado ──────────────────────────────────────────────

/**
 * Barre los drops que hayan quedado alrededor.
 *
 * `collectBlock` normalmente los levanta solo, pero no cuando lo interrumpen
 * a mitad ni cuando el ítem sale despedido fuera de su alcance. Ese resto
 * quedaba en el piso y el agente gastaba un prompt en `collectNearby` — y a
 * menudo con el nombre equivocado, porque pedía `iron_ore` cuando lo que cae
 * es `raw_iron`.
 */
export async function barrerDrops(bot, {radio = DROPS_RADIO, max = 12} = {}) {
  const drops = Object.values(bot.entities).filter(e =>
    isDroppedItem(e) &&
    e.position &&
    e.position.distanceTo(bot.entity.position) < radio,
  );
  if (drops.length === 0) return 0;

  let juntados = 0;
  for (const drop of drops.slice(0, max)) {
    bot.checkInterrupt();
    if (!bot.entities[drop.id]) continue;   // ya se cayó solo o lo agarró otro
    try {
      await goTo(bot, goalNear(drop.position, 1));
      juntados++;
    } catch (err) {
      if (bot.isInterrupted()) throw err;
      // Un ítem en una grieta no vale abortar: se sigue con los demás.
    }
  }
  return juntados;
}

// ── Picar ────────────────────────────────────────────────────────────────────

/**
 * Busca bloques empezando cerca y ampliando sólo si hace falta.
 *
 * ── Por qué no se busca directo a 64 bloques ──
 *
 * `findBlocks` de mineflayer acumula TODOS los que matchean y recién al
 * final los ordena por distancia y recorta a `count`:
 *
 *     if (fullMatcher(cursor) && ...) blocks.push(cursor.clone())
 *     ...
 *     blocks.sort((a, b) => a.distanceTo(point) - b.distanceTo(point))
 *     if (blocks.length > count) blocks = blocks.slice(0, count)
 *
 * Pedir 5 `stone` con radio 64 bajo tierra significa clonar un `Vec3` por
 * cada bloque de piedra en una esfera de 64 — cientos de miles — y después
 * ordenarlos todos, para quedarse con cinco. En un bucle de minado eso es
 * una tormenta de asignación: el proceso se comió 3.9 GB y murió con
 * `Ineffective mark-compacts near heap limit`, con el GC ocupando el 99%
 * del tiempo (`average mu = 0.012` en el volcado).
 *
 * La búsqueda de materiales usa un único radio fijo. Si no alcanza, el
 * agente recibe el error y decide si explorar o cambiar de plan.
 */
const SEARCH_HORIZONTAL_RADIUS = NEAR;
const SEARCH_VERTICAL_RADIUS = 8;

/**
 * Busca sólo en el entorno inmediato y conserva los objetivos más cercanos.
 * El radio vertical es menor a propósito: para conseguir material se espera
 * que el bloque esté a la altura del bot o unos pocos bloques arriba/abajo.
 */
export function buscarBloquesCercanos(bot, lista, cantidad = 1) {
  const encontrados = [];
  const origen = bot.entity.position.floored();
  const radio2 = SEARCH_HORIZONTAL_RADIUS * SEARCH_HORIZONTAL_RADIUS;
  const cursor = origen.clone();
  for (let dx = -SEARCH_HORIZONTAL_RADIUS; dx <= SEARCH_HORIZONTAL_RADIUS; dx++) {
    for (let dy = -SEARCH_VERTICAL_RADIUS; dy <= SEARCH_VERTICAL_RADIUS; dy++) {
      for (let dz = -SEARCH_HORIZONTAL_RADIUS; dz <= SEARCH_HORIZONTAL_RADIUS; dz++) {
        if (dx * dx + dz * dz > radio2) continue;
        cursor.x = origen.x + dx;
        cursor.y = origen.y + dy;
        cursor.z = origen.z + dz;
        const bloque = bot.blockAt(cursor);
        if (bloque && lista.includes(bloque.name)) {
          const distancia = dx * dx + dy * dy + dz * dz;
          encontrados.push({posicion: cursor.clone(), distancia});
        }
      }
    }
  }
  encontrados.sort((a, b) => a.distancia - b.distancia);
  return encontrados.slice(0, cantidad).map(({posicion}) => posicion);
}

/**
 * Comprueba si el bot tiene al menos una forma válida de cosechar `bloque`
 * (en la mano, en el inventario, o a mano limpia si tiene hueco libre).
 */
function tieneHerramientaValida(bot, bloque) {
  if (!bloque || typeof bloque.canHarvest !== 'function') return true;
  const enMano = bot.heldItem ? bot.heldItem.type : null;
  if (bloque.canHarvest(enMano)) return true;

  const items = bot.inventory?.items?.() || [];
  if (items.some(item => bloque.canHarvest(item.type))) return true;

  // Sin espacio libre, mineflayer-tool no desequipará la mano para picar sin ítem.
  const libres = bot.inventory?.emptySlotCount?.() ?? 0;
  return libres >= 1 && Boolean(bloque.canHarvest(null));
}

function extraerPosicionMasCercana(bot, pendientes) {
  const origen = bot.entity?.position;
  if (!origen || pendientes.length <= 1) return pendientes.shift();

  let mejorIdx = 0;
  let mejorDist = origen.distanceSquared(pendientes[0]);
  for (let i = 1; i < pendientes.length; i++) {
    const d = origen.distanceSquared(pendientes[i]);
    if (d < mejorDist) {
      mejorDist = d;
      mejorIdx = i;
    }
  }
  return pendientes.splice(mejorIdx, 1)[0];
}

/**
 * Encuentra bloques de un tipo, va, los pica y junta lo que cae.
 *
 * Es la unidad real de "conseguir material": buscar, caminar, picar y
 * recoger nunca se piden por separado. Devuelve lo que entró al inventario,
 * medido por diferencia — picar `iron_ore` da `raw_iron` y `stone` da
 * `cobblestone`, así que contar por el nombre pedido daría cero justo en los
 * casos que importan.
 */
export async function picarBloques(bot, nombres, cantidad) {
  installToolSafetyPatch(bot);

  const lista = Array.isArray(nombres) ? nombres : [nombres];
  logHeap('mineBlock: antes de buscar');
  const posiciones = buscarBloquesCercanos(bot, lista, cantidad);
  logHeap(`mineBlock: después de buscar (${posiciones.length} objetivos)`);
  if (posiciones.length === 0) {
    const buscaMadera = lista.length > 0 && lista.every(n => n.endsWith('_log'));
    if (buscaMadera && !hayAlgunTroncoCerca(bot) && contarTroncos(bot) === 0) {
      throw new Error(
        `No encontré ningún árbol ni tronco cerca (en ${SEARCH_HORIZONTAL_RADIUS} bloques) ni tengo madera suficiente en el inventario`,
      );
    }
    throw new Error(`No encontré ningún ${lista[0]} cerca`);
  }

  // Sin la herramienta correcta picaría sin drop o dispararía `NoItem`. Avisarlo
  // es accionable: puede craftear el pico que le falta.
  const muestra = bot.blockAt(posiciones[0]);
  if (muestra && !tieneHerramientaValida(bot, muestra)) {
    throw new Error(`No tengo una herramienta válida para picar ${muestra.name}`);
  }

  const antes = inventorySnapshot(bot);
  const pendientes = [...posiciones];
  let errorDeRecoleccion = null;
  let sinHerramientaMsg = null;
  let saltadosInseguros = 0;

  // `collectBlock.collect()` pisa `dontCreateFlow = false` y
  // `dontMineUnderFallingBlock = false` en `this.movements`. Ocultarlo durante
  // el minado hace que use los `movements` seguros de `bot.pathfinder` (clave
  // cerca de lava y grava).
  const collectBlock = bot.collectBlock;
  const prevCollectMovements = collectBlock?.movements ?? null;
  const prevPathMovements = bot.pathfinder?.movements ?? null;
  if (collectBlock && prevPathMovements) {
    collectBlock.movements = null;
  }

  try {
    while (pendientes.length > 0) {
      bot.checkInterrupt();

      const pos = extraerPosicionMasCercana(bot, pendientes);
      const bloque = bot.blockAt(pos);
      if (!bloque || !lista.includes(bloque.name)) continue;

      // Re-chequear antes de cada bloque: si la herramienta se rompió a mitad
      // del lote, cortamos limpio sin perder lo recogido hasta acá.
      if (!tieneHerramientaValida(bot, bloque)) {
        sinHerramientaMsg = `Me quedé sin herramienta válida para seguir picando ${bloque.name}`;
        break;
      }

      if (bot.pathfinder?.movements?.safeToBreak && !bot.pathfinder.movements.safeToBreak(bloque)) {
        saltadosInseguros++;
        continue;
      }

      try {
        // Picar bloque a bloque sigue delegando pathing, herramienta y drops a
        // `collectBlock`, pero evita perder el lote entero si uno es inaccesible
        // (`ignoreNoPath` tiene `// TODO` sin implementar en mineflayer-collectblock).
        await collectBlock.collect(bloque, {ignoreNoPath: true});
        bot.narrate(`Piqué ${bloque.name}.`);
      } catch (err) {
        if (bot.isInterrupted()) throw err;
        if (!tieneHerramientaValida(bot, bloque) || err?.name === 'NoItem') {
          sinHerramientaMsg = `Me quedé sin herramienta válida para seguir picando ${bloque.name}`;
          break;
        }
        errorDeRecoleccion = err;
      }
    }
  } finally {
    if (collectBlock && prevCollectMovements !== null) {
      collectBlock.movements = prevCollectMovements;
    }
    if (!bot.isInterrupted() && prevPathMovements && bot.pathfinder?.movements !== prevPathMovements && bot.pathfinder?.setMovements) {
      bot.pathfinder.setMovements(prevPathMovements);
    }
  }
  logHeap('mineBlock: después de collectBlock');

  await barrerDrops(bot);
  logHeap('mineBlock: después de recoger drops');
  const ganado = inventoryDiff(antes, inventorySnapshot(bot));

  if (sinHerramientaMsg) {
    if (ganado.length === 0) {
      throw new Error(sinHerramientaMsg);
    }
    bot.narrate(`${sinHerramientaMsg}.`);
    return ganado;
  }

  if (ganado.length === 0) {
    if (errorDeRecoleccion) {
      throw new Error(`No pude recoger ${lista[0]}: ${errorDeRecoleccion.message}`);
    }
    if (saltadosInseguros > 0) {
      throw new Error(`Los bloques de ${lista[0]} cercanos están junto a lava/agua o bloques inestables`);
    }
  }
  return ganado;
}

function logHeap(label) {
  const memory = process.memoryUsage();
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
  console.log(
    `[L3] [mem] ${label}: ` +
    `heap=${mb(memory.heapUsed)} MB ` +
    `heapTotal=${mb(memory.heapTotal)} MB ` +
    `rss=${mb(memory.rss)} MB ` +
    `external=${mb(memory.external)} MB`,
  );
}

// ── Poner un bloque ──────────────────────────────────────────────────────────

const ALREDEDOR = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
  [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1],
  [2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2],
];

function esApoyoBarco(bloque) {
  return Boolean(bloque && (bloque.boundingBox === 'block' || bloque.name === 'water'));
}

function huecoUsable(bot, spot, {isBoat = false} = {}) {
  const aqui = bot.blockAt(spot);
  const abajo = bot.blockAt(spot.offset(0, -1, 0));
  if (aqui?.name !== 'air' || !abajo) return false;
  if (!isBoat) return abajo.boundingBox === 'block';
  const arriba = bot.blockAt(spot.offset(0, 1, 0));
  return esApoyoBarco(abajo) && (!arriba || arriba.boundingBox !== 'block');
}

async function colocarBarcoEn(bot, spot, item) {
  const referencia = bot.blockAt(spot.offset(0, -1, 0));
  if (!esApoyoBarco(referencia)) {
    throw new Error(`No hay un bloque ni agua de apoyo válido para poner ${item.name}`);
  }
  const contarBarcos = () =>
    bot.inventory?.items?.().filter((i) => i.name === item.name).reduce((s, i) => s + i.count, 0) ?? 0;
  const antesInv = contarBarcos();
  const barcoCerca = () => {
    for (const ent of Object.values(bot.entities || {})) {
      if (isBoatEntity(ent) && ent.position?.distanceTo?.(spot.offset(0.5, 0.5, 0.5)) < 4) {
        return ent;
      }
    }
    return null;
  };

  await bot.equip(item, 'hand');
  await bot.lookAt(spot.offset(0.5, 0, 0.5), true);

  let ultimoErr = null;
  if (referencia.name === 'water' && typeof bot.activateItem === 'function') {
    try {
      await bot.activateItem();
    } catch (err) {
      ultimoErr = err;
    }
    if (!barcoCerca() && contarBarcos() >= antesInv && typeof bot._genericPlace === 'function') {
      try {
        await bot._genericPlace(referencia, new Vec3(0, 1, 0), {swingArm: 'right'});
      } catch (err) {
        ultimoErr = ultimoErr || err;
      }
    }
  } else if (
    typeof bot.placeEntity === 'function' &&
    !item.name.endsWith('_raft') &&
    !item.name.endsWith('chest_boat')
  ) {
    try {
      await bot.placeEntity(referencia, new Vec3(0, 1, 0));
    } catch (err) {
      ultimoErr = err;
    }
  } else if (typeof bot._genericPlace === 'function') {
    try {
      await bot._genericPlace(referencia, new Vec3(0, 1, 0), {swingArm: 'right'});
    } catch (err) {
      ultimoErr = err;
    }
  } else if (typeof bot.placeBlock === 'function') {
    try {
      await bot.placeBlock(referencia, new Vec3(0, 1, 0));
    } catch (err) {
      ultimoErr = err;
    }
  }

  let colocado = barcoCerca();
  if (!colocado) {
    await bot.safeWait?.(250);
    colocado = barcoCerca();
  }
  if (!colocado && contarBarcos() >= antesInv) {
    if (ultimoErr) throw ultimoErr;
    throw new Error(`El servidor no confirmó la colocación de ${item.name} en ${spot}`);
  }
  bot.narrate(`Puse ${item.name}.`);
  return colocado;
}

async function colocarEn(bot, spot, item) {
  if (isBoatItemName(item.name)) {
    return colocarBarcoEn(bot, spot, item);
  }
  const referencia = bot.blockAt(spot.offset(0, -1, 0));
  if (!referencia || referencia.boundingBox !== 'block') {
    throw new Error(`No hay un bloque de apoyo válido para poner ${item.name}`);
  }

  await bot.equip(item, 'hand');
  await bot.lookAt(spot, true);
  try {
    await bot.placeBlock(referencia, new Vec3(0, 1, 0));
  } catch (err) {
    // Algunos servidores pierden el blockUpdate aunque la colocación sí
    // llegó. Confirmar el destino evita reportar un falso error.
    await bot.safeWait(250);
    if (bot.blockAt(spot)?.name !== item.name) throw err;
  }

  if (bot.blockAt(spot)?.name !== item.name) {
    throw new Error(`El servidor no confirmó ${item.name} en ${spot}`);
  }
  bot.narrate(`Puse ${item.name}.`);
  return bot.blockAt(spot);
}

/**
 * Deja un bloque del inventario en un hueco al lado.
 *
 * Si no hay ninguno libre, **lo hace**: pica lo que estorba y vuelve a
 * intentar. Antes esto tiraba "está todo ocupado" y el agente resolvía a mano
 * con dos o tres prompts más, adivinando qué picar. Hacer lugar para apoyar
 * algo no es una decisión, es parte de poner el bloque.
 */
export async function ponerBloque(bot, itemName) {
  const item = bot.inventory.items().find(i => i.name === itemName);
  if (!item) throw new Error(`No tengo ${itemName} en el inventario`);

  const base = bot.entity.position.floored();
  const esBarco = isBoatItemName(item.name);

  for (const [dx, dy, dz] of ALREDEDOR) {
    bot.checkInterrupt();
    const spot = base.offset(dx, dy, dz);
    if (!huecoUsable(bot, spot, {isBoat: esBarco})) continue;
    return colocarEn(bot, spot, item);
  }
  if (esBarco) {
    for (const [dx, dy, dz] of ALREDEDOR) {
      bot.checkInterrupt();
      const spot = base.offset(dx, dy + 1, dz);
      if (!huecoUsable(bot, spot, {isBoat: true})) continue;
      return colocarEn(bot, spot, item);
    }
  }

  // No había lugar: se despeja uno. Se pica lo que hay a la altura del bot,
  // que es lo que estorba, y no el piso, que es lo que lo sostiene.
  for (const [dx, dy, dz] of ALREDEDOR.slice(0, 8)) {
    bot.checkInterrupt();
    const spot = base.offset(dx, dy, dz);
    const estorbo = bot.blockAt(spot);
    const abajo = bot.blockAt(spot.offset(0, -1, 0));
    if (!estorbo || !abajo || abajo.boundingBox !== 'block') continue;
    if (estorbo.name === 'air' || !estorbo.diggable) continue;
    if (['bedrock', 'water', 'lava'].includes(estorbo.name)) continue;

    try {
      await goTo(bot, goalNear(spot, 3));
      await bot.dig(estorbo);
    } catch (err) {
      if (bot.isInterrupted()) throw err;
      continue;
    }
    if (!huecoUsable(bot, spot)) continue;

    return colocarEn(bot, spot, item);
  }

  throw new Error(`No pude hacer lugar para poner ${itemName}`);
}

// ── Mesa de trabajo ──────────────────────────────────────────────────────────

/**
 * Deja una mesa de trabajo lista para usar Y AL ALCANCE: la que haya cerca,
 * la del inventario, o una nueva crafteada con la madera que tenga.
 *
 * Devuelve el bloque REleído del mundo después de acercarse. Importa: para
 * craftear, mineflayer exige que la mesa esté a distancia de brazo, y el
 * bloque que devuelve `placeBlock` es el de antes de que el servidor lo
 * confirme. Usar ese objeto directamente hacía que el crafteo fallara sin
 * decir por qué.
 */
export async function asegurarMesa(bot, {ensureItem}) {
  const cerca = bot.findBlock({matching: b => b?.name === 'crafting_table', maxDistance: NEAR});
  if (cerca) {
    await goTo(bot, goalNear(cerca.position, 2));
    bot.narrate('Uso mesa de trabajo existente.');
    return {mesa: bot.blockAt(cerca.position), puesta: false};
  }

  if (contar(bot, 'crafting_table') === 0) {
    // Craftearla es parte de "necesito una mesa", no un objetivo aparte.
    // Va con `sinMesa` porque la mesa se hace en el inventario 2x2: si
    // entrara por el camino normal, pediría una mesa para hacer la mesa.
    await ensureItem(bot, 'crafting_table', 1);
  }

  const puesta = await ponerBloque(bot, 'crafting_table');
  await goTo(bot, goalNear(puesta.position, 2));
  return {mesa: bot.blockAt(puesta.position), puesta: true};
}

/** Se la lleva de vuelta si la puso ella. */
export async function levantarMesa(bot, mesa) {
  // Dejarla tirada ensucia el mundo de otros y encima la va a necesitar en
  // el próximo crafteo.
  try {
    await bot.dig(bot.blockAt(mesa.position));
    await barrerDrops(bot, {radio: 5, max: 3});
    bot.narrate('Recogí mi mesa de trabajo.');
  } catch {
    // Si no puede, no pasa nada: queda una mesa puesta.
  }
}

// ── Conseguir un ítem, cueste lo que cueste ──────────────────────────────────

const MAX_PROFUNDIDAD = 6;

/**
 * Se asegura de tener `cantidad` de `itemName`, resolviendo sola toda la
 * cadena: si falta un material lo craftea, y si el material es materia prima
 * lo va a picar. Si la receta necesita mesa, la consigue y la pone.
 *
 * Es la habilidad que hace que "hacete un pico de madera" sea UNA acción.
 *
 * ── Sobre preguntar "¿existe la receta?" ──
 *
 * En mineflayer, el parámetro `craftingTable` de `recipesFor`/`recipesAll`
 * NO es un bloque: es una BANDERA. Internamente sólo hace
 * `if (!recipe.requiresTable || craftingTable)`. Preguntar con `null`
 * significa "¿se puede hacer en el inventario 2x2?", y para todo lo que
 * necesita mesa 3x3 la respuesta es que no.
 *
 * Antes se preguntaba pasando la mesa que hubiera cerca, que casi siempre es
 * `null`, y el horno respondía "no existe receta" → el error absurdo
 * "No sé cómo conseguir furnace" teniendo 52 cobblestone encima. Ahora se
 * pregunta con `true` (¿existe la receta ASUMIENDO que puedo conseguir una
 * mesa?) y la mesa se resuelve después, que es cuando se sabe si hace falta.
 *
 * Los errores suben tal cual y en castellano. Eso es deliberado: si no hay
 * madera en todo el radio, la decisión de qué hacer — explorar, pedir ayuda,
 * cambiar de plan — es del agente, no de esta función.
 */
export async function ensureItem(bot, itemName, cantidad = 1, profundidad = 0) {
  bot.checkInterrupt();
  craftLog(bot, profundidad, `ensureItem ${itemName} x${cantidad} (actual=${contar(bot, itemName)})`);

  if (contar(bot, itemName) >= cantidad) {
    craftLog(bot, profundidad, `ya disponible ${itemName} x${contar(bot, itemName)}`);
    return;
  }

  if (profundidad > MAX_PROFUNDIDAD) {
    throw new Error(`La receta de ${itemName} se enreda demasiado, no puedo resolverla sola`);
  }

  // ¿Es algo que se saca del mundo picando?
  const fuentes = fuentesDe(itemName);
  if (fuentes) {
    const faltan = cantidad - contar(bot, itemName);
    craftLog(bot, profundidad, `materia prima ${itemName}: faltan=${faltan}, bloques=${fuentes.join(',')}`);
    const ganado = await picarBloques(bot, fuentes, Math.max(faltan, 1));
    craftLog(bot, profundidad, `materia prima recogida: ${ganado.join(', ') || 'nada'}; inventario=${inventarioTexto(bot)}`);
    if (contar(bot, itemName) < cantidad) {
      throw new Error(
        `Piqué ${ganado.join(', ') || 'nada'} pero sigo sin tener ${cantidad} ${itemName}`,
      );
    }
    return;
  }

  // ¿Sale del horno?
  const crudo = seFunde(itemName);
  if (crudo) {
    throw new Error(
      `${itemName} sale del horno, no de la mesa. Usá smeltItem con ${crudo}.`,
    );
  }

  const itemId = getItemId(itemName);
  if (itemId === null) throw new Error(`No sé qué es ${itemName}`);

  // ¿Existe la receta, asumiendo que puedo conseguir una mesa si hace falta?
  const posibles = bot.recipesAll(itemId, null, true);
  if (posibles.length === 0) {
    throw new Error(`No sé cómo conseguir ${itemName}`);
  }

  // Se prefiere una receta que NO necesite mesa: es más barata de ejecutar.
  const recetasSinMesa = posibles.filter(r => !r.requiresTable);
  const candidatas = recetasSinMesa.length ? recetasSinMesa : posibles;
  // Las recetas de madera tienen una variante por especie. Elegir siempre
  // la primera suele seleccionar oak aunque el mundo sólo tenga acacia.
  let receta = elegirRecetaPorMateriales(bot, candidatas);
  craftLog(bot, profundidad,
    `receta ${itemName}: mesa=${receta.requiresTable}, resultado=${receta.result?.count || 1}, ` +
    `ingredientes=${formatearIngredientes(ingredientesDe(bot, receta))}; inventario=${inventarioTexto(bot)}`);

  // La mesa es el primer requisito físico. Crear la mesa puede resolver por
  // sí mismo la cadena tronco -> tablones, antes de preparar el objeto final.
  const requiereMesa = receta.requiresTable;
  if (requiereMesa) {
    const hayCerca = bot.findBlock({
      matching: b => b?.name === 'crafting_table', maxDistance: NEAR,
    });
    if (!hayCerca && contar(bot, 'crafting_table') === 0) {
      await ensureItem(bot, 'crafting_table', 1, profundidad + 1);
    }
  }

  // Se revisan los materiales antes de empezar a minar. Las cantidades se
  // calculan para todas las tandas, de modo que la madera se prepara una sola
  // vez y no se vuelve a entrar en el mismo flujo después de cada ingrediente.
  const faltanPedidos = [];
  const porReceta = Math.max(1, receta.result?.count || 1);
  const tandas = Math.ceil(
    Math.max(0, cantidad - contar(bot, itemName)) / porReceta,
  );
  const ingredientes = ingredientesDe(bot, receta)
    .map(ing => ({...ing, cantidad: ing.cantidad * tandas}));
  craftLog(bot, profundidad,
    `plan ${itemName}: tandas=${tandas}, ingredientes totales=${formatearIngredientes(ingredientes)}`);
  for (const ing of ingredientes) {
    if (!seLePide(ing.nombre)) continue;
    const falta = ing.cantidad - contar(bot, ing.nombre);
    if (falta > 0) faltanPedidos.push(`${falta} de ${ing.nombre}`);
  }
  if (faltanPedidos.length > 0) {
    throw new Error(
      `Para ${itemName} me falta ${faltanPedidos.join(' y ')}. ` +
      `Eso no lo consigo picando: hay que cazar o explorar. ` +
      `Pedíselo a alguien, o decime que vaya a buscarlo.`,
    );
  }

  // Los palos y otros derivados consumen tablones. Prepararlos antes deja
  // los tablones directos de la receta final disponibles al final.
  const ordenDePreparacion = [...ingredientes].sort((a, b) =>
    Number(a.nombre.endsWith('_planks')) - Number(b.nombre.endsWith('_planks')));
  for (const ing of ordenDePreparacion) {
    craftLog(bot, profundidad,
      `preparando ${ing.nombre}: necesita=${ing.cantidad}, actual=${contar(bot, ing.nombre)}`);
    await ensureItem(bot, ing.nombre, ing.cantidad, profundidad + 1);
    craftLog(bot, profundidad,
      `preparado ${ing.nombre}: actual=${contar(bot, ing.nombre)}; inventario=${inventarioTexto(bot)}`);
    bot.checkInterrupt();
  }

  const recetaEjecutable = bot.recipesFor(itemId, null, 1, true)[0];
  craftLog(bot, profundidad,
    `verificación final ${itemName}: ejecutable=${Boolean(recetaEjecutable)}; ` +
    `inventario=${inventarioTexto(bot)}`);
  if (!requiereMesa) {
    if (!recetaEjecutable) {
      const faltantes = ingredientesFaltantes(bot, receta);
      throw new Error(
        `No puedo craftear ${itemName}: ` +
        (faltantes.length ? `faltan ${faltantes.join(', ')}` : 'no hay receta ejecutable'),
      );
    }
    try {
      await bot.craft(recetaEjecutable, tandas, null);
      bot.narrate(`Crafteé ${itemName} (total en inventario: ${contar(bot, itemName)}).`);
    } catch (error) {
      craftLog(bot, profundidad,
        `ERROR al craftear ${itemName}: ${error.message}; inventario=${inventarioTexto(bot)}`);
      throw error;
    }
    craftLog(bot, profundidad, `crafteado ${itemName} x${tandas}; inventario=${inventarioTexto(bot)}`);
    return;
  }

  const {mesa, puesta} = await asegurarMesa(bot, {ensureItem});
  craftLog(bot, profundidad, `mesa lista: puesta=${puesta}, bloque=${mesa?.name || 'desconocida'}`);
  const conMesa = bot.recipesFor(itemId, null, 1, true);
  if (conMesa.length === 0) {
    if (puesta) await levantarMesa(bot, mesa);
    const faltantes = ingredientesFaltantes(bot, receta);
    throw new Error(
      `No puedo craftear ${itemName}: ` +
      (faltantes.length
        ? `faltan ${faltantes.join(', ')}`
        : 'Mineflayer no encontró una receta ejecutable'),
    );
  }
  const faltan = Math.max(0, cantidad - contar(bot, itemName));
  const tandasConMesa = Math.ceil(
    faltan / Math.max(1, conMesa[0].result?.count || 1),
  );
  try {
    await bot.craft(conMesa[0], tandasConMesa, mesa);
    bot.narrate(`Crafteé ${itemName} en mesa (total en inventario: ${contar(bot, itemName)}).`);
  } catch (error) {
    craftLog(bot, profundidad,
      `ERROR al craftear ${itemName} con mesa: ${error.message}; ` +
      `inventario=${inventarioTexto(bot)}`);
    throw error;
  }
  craftLog(bot, profundidad, `crafteado ${itemName} x${tandasConMesa}; inventario=${inventarioTexto(bot)}`);
  if (puesta) await levantarMesa(bot, mesa);
}

function craftLog(bot, profundidad, mensaje) {
  console.log(`[L3] [craft] ${'  '.repeat(Math.min(profundidad, 8))}${mensaje}`);
}

function inventarioTexto(bot) {
  return bot.inventory.items()
    .map(item => `${item.name}=${item.count}`)
    .join(', ') || '(vacío)';
}

function formatearIngredientes(ingredientes) {
  return ingredientes.map(ing => `${ing.nombre}=${ing.cantidad}`).join(', ') || '(ninguno)';
}

function ingredientesFaltantes(bot, receta) {
  return ingredientesDe(bot, receta)
    .map((ing) => {
      const disponible = bot.inventory.items()
        .filter(item => item.name === ing.nombre)
        .reduce((total, item) => total + item.count, 0);
      return disponible < ing.cantidad
        ? `${ing.cantidad - disponible} ${ing.nombre}`
        : null;
    })
    .filter(Boolean);
}

/** Qué necesita una receta, en nombres de ítem y cantidades. */
function ingredientesDe(bot, receta) {
  if (!receta) return [];
  const piezas = receta.delta
    ? receta.delta.filter(d => d.count < 0)
    : [];
  const total = new Map();
  for (const pieza of piezas) {
    const nombre = nombreDeId(bot, pieza.id);
    if (!nombre) continue;
    total.set(nombre, (total.get(nombre) || 0) + Math.abs(pieza.count));
  }
  return [...total].map(([nombre, cantidad]) => ({nombre, cantidad}));
}

function elegirRecetaPorMateriales(bot, recetas) {
  return recetas
    .map((receta, indice) => {
      const ings = ingredientesDe(bot, receta);
      const todosCompletos = ings.every(ing => materialDisponible(bot, ing.nombre) >= ing.cantidad);
      const disponibles = ings.reduce(
        (total, ing) => total + Math.min(materialDisponible(bot, ing.nombre), ing.cantidad),
        0,
      );
      return {
        receta,
        indice,
        todosCompletos: Number(todosCompletos),
        disponibles,
      };
    })
    .sort((a, b) =>
      b.todosCompletos - a.todosCompletos ||
      b.disponibles - a.disponibles ||
      a.indice - b.indice,
    )[0].receta;
}

function materialDisponible(bot, itemName) {
  const directo = bot.inventory.items()
    .filter(item => item.name === itemName)
    .reduce((total, item) => total + item.count, 0);
  if (itemName.endsWith('_planks')) {
    const especie = itemName.slice(0, -7);
    const troncos = bot.inventory.items()
      .filter(i => i.name === `${especie}_log`)
      .reduce((total, item) => total + item.count * 4, 0);
    // Cuando aún no hay troncos en el inventario, usar la especie de madera
    // que realmente existe cerca evita elegir, por orden de receta, acacia
    // para luego intentar recogerla aunque el árbol visible sea de roble.
    const cerca = buscarBloquesCercanos(bot, [`${especie}_log`], 1).length > 0
      ? 16
      : 0;
    return directo + troncos + cerca;
  }
  return directo;
}

function nombreDeId(bot, id) {
  try {
    return bot.registry?.items?.[id]?.name || null;
  } catch {
    return null;
  }
}
