import {Vec3} from 'vec3';
import {getItemId} from '../../../util/mcData.js';
import {isDroppedItem} from '../../../util/mcData.js';
import {FAR, NEAR, goTo, goalNear} from './_helpers.js';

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
  oak_log:      ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log'],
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

/** Cualquier tronco sirve donde una receta pide "madera". */
const CUALQUIER_TRONCO = FUENTES.oak_log;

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
  if (itemName.endsWith('_log')) return CUALQUIER_TRONCO;
  return null;
}

export function seFunde(itemName) {
  return FUNDIDOS[itemName] || null;
}

export function contar(bot, itemName) {
  return bot.inventory.items()
    .filter(i => i.name === itemName)
    .reduce((n, i) => n + i.count, 0);
}

/** Cualquier variante de tronco que tenga encima. */
export function contarTroncos(bot) {
  return bot.inventory.items()
    .filter(i => i.name.endsWith('_log'))
    .reduce((n, i) => n + i.count, 0);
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
export async function barrerDrops(bot, {radio = 12, max = 12} = {}) {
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
 * Buscando por etapas, la piedra y la tierra — que es lo que más se pide —
 * se resuelven en el primer radio y nunca pagan el barrido grande. Sólo un
 * mineral genuinamente escaso llega a la tercera etapa.
 */
function buscarPorEtapas(bot, lista, cantidad) {
  const matching = (b) => b && lista.includes(b.name);
  let ultimas = [];
  for (const radio of [NEAR, FAR, FAR * 2]) {
    ultimas = bot.findBlocks({matching, maxDistance: radio, count: cantidad});
    if (ultimas.length >= cantidad) return ultimas;
  }
  // Menos de los pedidos, pero algo es algo: se pica lo que haya.
  return ultimas;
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
  const lista = Array.isArray(nombres) ? nombres : [nombres];
  const posiciones = buscarPorEtapas(bot, lista, cantidad);
  if (posiciones.length === 0) {
    throw new Error(`No encontré ningún ${lista[0]} cerca`);
  }

  const objetivos = posiciones.map(p => bot.blockAt(p)).filter(Boolean);

  // Sin la herramienta correcta picaría para siempre sin resultado. Avisarlo
  // es accionable: puede craftear el pico que le falta.
  const muestra = objetivos[0];
  const enMano = bot.heldItem ? bot.heldItem.type : null;
  if (muestra && typeof muestra.canHarvest === 'function' && !muestra.canHarvest(enMano)) {
    if (!bot.pathfinder?.bestHarvestTool?.(muestra)) {
      throw new Error(`No tengo herramienta para picar ${muestra.name}`);
    }
  }

  const antes = inventorySnapshot(bot);
  try {
    // `collectBlock` equipa la herramienta correcta solo. Por eso el agente
    // casi nunca necesita una acción aparte para equipar.
    await bot.collectBlock.collect(objetivos, {ignoreNoPath: true});
  } catch (err) {
    if (bot.isInterrupted()) throw err;
    // Picó de menos, no es un fallo: lo que juntó se mide abajo igual.
  }

  await barrerDrops(bot);
  return inventoryDiff(antes, inventorySnapshot(bot));
}

// ── Poner un bloque ──────────────────────────────────────────────────────────

const ALREDEDOR = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
  [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1],
  [2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2],
];

function huecoUsable(bot, spot) {
  const aqui = bot.blockAt(spot);
  const abajo = bot.blockAt(spot.offset(0, -1, 0));
  return aqui?.name === 'air' && abajo && abajo.boundingBox === 'block';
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

  for (const [dx, dy, dz] of ALREDEDOR) {
    bot.checkInterrupt();
    const spot = base.offset(dx, dy, dz);
    if (!huecoUsable(bot, spot)) continue;
    await bot.equip(item, 'hand');
    await bot.lookAt(spot, true);
    await bot.placeBlock(bot.blockAt(spot.offset(0, -1, 0)), new Vec3(0, 1, 0));
    return bot.blockAt(spot);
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

    await bot.equip(item, 'hand');
    await bot.lookAt(spot, true);
    await bot.placeBlock(bot.blockAt(spot.offset(0, -1, 0)), new Vec3(0, 1, 0));
    return bot.blockAt(spot);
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
  bot.narrate('Puse una mesa de trabajo.');
  return {mesa: bot.blockAt(puesta.position), puesta: true};
}

/** Se la lleva de vuelta si la puso ella. */
export async function levantarMesa(bot, mesa) {
  // Dejarla tirada ensucia el mundo de otros y encima la va a necesitar en
  // el próximo crafteo.
  try {
    await bot.dig(bot.blockAt(mesa.position));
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

  if (contar(bot, itemName) >= cantidad) return;

  if (profundidad > MAX_PROFUNDIDAD) {
    throw new Error(`La receta de ${itemName} se enreda demasiado, no puedo resolverla sola`);
  }

  // ¿Es algo que se saca del mundo picando?
  const fuentes = fuentesDe(itemName);
  if (fuentes) {
    const faltan = cantidad - contar(bot, itemName);
    const ganado = await picarBloques(bot, fuentes, Math.max(faltan, 1));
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
  const receta = posibles.find(r => !r.requiresTable) || posibles[0];

  // ¿Tengo los materiales? Se pregunta con la bandera puesta para que la
  // respuesta sea sobre los MATERIALES y no sobre la mesa.
  //
  // Hace falta MÁS DE UNA VUELTA porque los ingredientes compiten por la
  // misma materia prima. Un pico de madera pide 3 tablones y 2 palos; al
  // resolver los palos se gastan 2 tablones de los 4 que había, y al volver
  // faltan tablones otra vez. Cada vuelta pide de nuevo lo que falta AHORA,
  // así que converge; el tope está para no girar si algo no avanza.
  // Antes de salir a juntar NADA — ni siquiera la mesa —: ¿hay algún
  // material que no se busca solo?
  //
  // El orden importa. Si esto quedaba después de conseguir la mesa, pedir
  // una caña sin madera fallaba con "No encontré ningún oak_log cerca"
  // cuando lo que de verdad faltaba era la cuerda. Se avisa por lo que
  // bloquea, no por lo primero que se tropieza.
  //
  // Se revisan TODOS de una y se avisa junto. Fallar de a uno haría que Nila
  // pidiera lana, la consiguiera, y recién ahí se enterara de que también le
  // falta cuerda — dos turnos para lo que es una sola conversación.
  const faltanPedidos = [];
  for (const ing of ingredientesDe(bot, receta)) {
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

  // La MESA SE PAGA PRIMERO, antes de contar los materiales del ítem.
  //
  // Es un ingrediente más aunque la receta no la liste. Si se dejaba para el
  // final pasaba esto: para el pico se juntaban 6 tablones, se iba a buscar
  // la mesa, la mesa costaba 4 tablones, y al volver quedaban 2 de los 3 que
  // el pico necesitaba → "me faltan materiales" con un árbol al lado.
  //
  // Se consigue el ÍTEM, no se pone todavía: ponerla ahora y salir a picar
  // después la dejaría lejos, y craftear exige tenerla a distancia de brazo.
  if (receta.requiresTable) {
    const hayCerca = bot.findBlock({
      matching: b => b?.name === 'crafting_table', maxDistance: NEAR,
    });
    if (!hayCerca && contar(bot, 'crafting_table') === 0) {
      await ensureItem(bot, 'crafting_table', 1, profundidad + 1);
    }
  }

  let vueltas = 0;
  while (bot.recipesFor(itemId, null, 1, true).length === 0) {
    if (++vueltas > 4) {
      throw new Error(`No puedo craftear ${itemName}: me faltan materiales`);
    }
    for (const ing of ingredientesDe(bot, receta)) {
      await ensureItem(bot, ing.nombre, ing.cantidad, profundidad + 1);
    }
    bot.checkInterrupt();
  }

  if (!receta.requiresTable) {
    await bot.craft(bot.recipesFor(itemId, null, 1, null)[0] || receta, 1, null);
    return;
  }

  // Con todo junto, recién acá se pone la mesa y se craftea sin moverse.
  const {mesa, puesta} = await asegurarMesa(bot, {ensureItem});
  const conMesa = bot.recipesFor(itemId, null, 1, mesa);
  if (conMesa.length === 0) {
    if (puesta) await levantarMesa(bot, mesa);
    throw new Error(`No puedo craftear ${itemName}: me faltan materiales`);
  }
  await bot.craft(conMesa[0], 1, mesa);
  if (puesta) await levantarMesa(bot, mesa);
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

function nombreDeId(bot, id) {
  try {
    return bot.registry?.items?.[id]?.name || null;
  } catch {
    return null;
  }
}
