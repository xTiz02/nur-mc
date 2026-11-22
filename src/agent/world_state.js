import config from '../../util/constants.js';
import {droppedItemInfo, isDroppedItem} from '../../util/mcData.js';
import {getVehicleCompanions, isVehicleMoving, syncVehicleState} from '../../util/vehicle.js';

/**
 * Estado del mundo en texto.
 *
 * Es la percepción que ve el LLM del agente, y también la base del
 * `<ENVIRONMENT>` que sube a Nila. Una sola función para los dos consumidores:
 * si divergen, el agente y Nila estarían viendo mundos distintos.
 *
 * Percepción 100% textual, sin imagen (decisión del diseño: el POV visual va
 * a existir pero por otra vía, y ninguna decisión de control depende de él).
 *
 * Los radios son distintos por consulta a propósito, igual que en Mindcraft:
 * los bloques cerca, las entidades un poco más lejos, los jugadores mucho
 * más. Conviene tenerlo presente al interpretar por qué "no ve" algo.
 */

const BLOQUES_RADIO = 16;
const ENTIDADES_RADIO = config.OBSERVATION_DISTANCE / 2;   // 16
const JUGADORES_RADIO = config.OBSERVATION_DISTANCE;   // 32
const DROPS_RADIO = 8;
const MAX_DROP_TYPES = 25;

// Preasignados a nivel de módulo para evitar reservas de memoria por consulta.
const IGNORED_BLOCKS = new Set(['air', 'cave_air', 'void_air']);

// Solo se cuentan bloques clave/core (troncos, madera procesada/tablones, menas core
// incluyendo variantes normales y profundas `deepslate_*_ore`, y estaciones útiles).
// Se excluyen explícitamente del conteo menas no core como cobre, redstone, lapislázuli,
// esmeralda o cuarzo, además de roca/tierra comunes.
export const CORE_COUNT_BLOCKS = new Set([
  // Troncos de cualquier tipo (incluye sin corteza, madera completa, tallos del Nether y bambú)
  'oak_log', 'spruce_log', 'birch_log', 'jungle_log',
  'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log',
  'stripped_oak_log', 'stripped_spruce_log', 'stripped_birch_log', 'stripped_jungle_log',
  'stripped_acacia_log', 'stripped_dark_oak_log', 'stripped_mangrove_log', 'stripped_cherry_log',
  'crimson_stem', 'warped_stem', 'stripped_crimson_stem', 'stripped_warped_stem',
  'oak_wood', 'spruce_wood', 'birch_wood', 'jungle_wood',
  'acacia_wood', 'dark_oak_wood', 'mangrove_wood', 'cherry_wood',
  'stripped_oak_wood', 'stripped_spruce_wood', 'stripped_birch_wood', 'stripped_jungle_wood',
  'stripped_acacia_wood', 'stripped_dark_oak_wood', 'stripped_mangrove_wood', 'stripped_cherry_wood',
  'crimson_hyphae', 'warped_hyphae', 'stripped_crimson_hyphae', 'stripped_warped_hyphae',
  'bamboo_block', 'stripped_bamboo_block',

  // Madera procesada (tablones: bloque de 4 que da un tronco)
  'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks',
  'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks',
  'bamboo_planks', 'crimson_planks', 'warped_planks',

  // Minerales core (normal + capas profundas `deepslate_*_ore` + Nether)
  'coal_ore', 'deepslate_coal_ore',
  'iron_ore', 'deepslate_iron_ore', 'raw_iron_block',
  'gold_ore', 'deepslate_gold_ore', 'nether_gold_ore', 'raw_gold_block',
  'diamond_ore', 'deepslate_diamond_ore',
  'ancient_debris',

  // Bloques clave de utilidad / base
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'chest', 'ender_chest',
]);

export function getWorldState(bot) {
  const enBarco = syncVehicleState(bot);
  const barcoEnMovimiento = enBarco ? isVehicleMoving(bot) : false;
  const acompanantesBarco = enBarco ? getVehicleCompanions(bot) : [];
  const pos = bot.entity?.position;

  return {
    posicion: pos ? {x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z)} : null,
    aCieloAbierto: aCieloAbierto(bot),
    vida: bot.health,
    comida: bot.food,
    bioma: biomaDe(bot),
    momento: momentoDelDia(bot),
    lloviendo: !!bot.isRaining,
    dimension: bot.game?.dimension,
    enLaMano: bot.heldItem?.name || null,
    enBarco,
    vehiculo: enBarco ? (bot.vehicle?.name || 'boat') : null,
    barcoEnMovimiento,
    acompanantesBarco,
    enMovimiento: !enBarco && Boolean(bot.pathfinder?.isMoving?.()),
    inventario: inventario(bot),
    espacioInventario: espacioInventario(bot),
    jugadores: jugadores(bot),
    jugadoresConectados: jugadoresConectados(bot),
    entidades: entidades(bot),
    drops: dropsCerca(bot),
    bloques: bloquesCerca(bot),
  };
}

/** El mismo estado, formateado para meter en un prompt. */
export function renderWorldState(bot) {
  const s = getWorldState(bot);
  const lineas = [];

  const cieloTxt = s.aCieloAbierto === true
    ? ' (a cielo abierto)'
    : s.aCieloAbierto === false
      ? ' (bajo techo / posible cueva)'
      : '';
  lineas.push(`Posición: ${s.posicion ? `x=${s.posicion.x} y=${s.posicion.y} z=${s.posicion.z}${cieloTxt}` : 'desconocida'}`);
  if (s.enBarco) {
    const movTxt = s.barcoEnMovimiento ? 'en movimiento (viajando)' : 'detenido';
    const compTxt = s.acompanantesBarco?.length
      ? `con ${s.acompanantesBarco.join(', ')}`
      : 'sola en el barco';
    lineas.push(
      `Estado físico: SENTADA EN UN BARCO (${s.vehiculo || 'boat'}, ${movTxt}, ${compTxt}) — inerte; no podés caminar, saltar, picar, craftear ni pelear hasta bajarte con dismountBoat`,
    );
  }
  lineas.push(`Vida: ${s.vida}/20  Comida: ${s.comida}/20`);
  lineas.push(`Bioma: ${s.bioma}  Momento: ${s.momento}${s.lloviendo ? '  (lloviendo)' : ''}`);
  lineas.push(`En la mano: ${s.enLaMano || 'nada'}`);

  const inv = Object.entries(s.inventario);
  lineas.push(`Inventario (${inv.length}): ${inv.length ? inv.map(([k, v]) => `${v} ${k}`).join(', ') : 'vacío'}`);
  const espacio = s.espacioInventario;
  if (espacio) {
    lineas.push(
      `Espacio del inventario: ${espacio.ocupados}/${espacio.total} slots ocupados, ` +
      `${espacio.libres} libres (${espacio.estado})`,
    );
  }

  lineas.push(`Jugadores cerca: ${s.jugadores.length ? s.jugadores.map(p => `${p.nombre} (a ${p.distancia})`).join(', ') : 'ninguno'}`);
  lineas.push(`Entidades cerca: ${s.entidades.length ? s.entidades.map(e => `${e.nombre} (a ${e.distancia})`).join(', ') : 'ninguna'}`);
  lineas.push(`Objetos tirados (<=${DROPS_RADIO}m): ${s.drops.length ? s.drops.map(d => `${d.nombre} (x${d.cantidad}, a ${d.distancia}m)`).join(', ') : 'ninguno'}`);
  lineas.push(`Bloques alrededor: ${s.bloques.length ? s.bloques.join(', ') : 'nada reconocible'}`);

  return lineas.join('\n');
}

// ── Internos ────────────────────────────────────────────────────────────────

function biomaDe(bot) {
  try {
    return bot.blockAt(bot.entity.position)?.biome?.name || 'desconocido';
  } catch {
    return 'desconocido';
  }
}

/** Al modelo le sirve "noche", no "13500". */
function momentoDelDia(bot) {
  const t = bot.time?.timeOfDay ?? 0;
  if (t < 1000) return 'amanecer';
  if (t < 6000) return 'mañana';
  if (t < 7000) return 'mediodía';
  if (t < 12000) return 'tarde';
  if (t < 13000) return 'atardecer';
  if (t < 18000) return 'noche';
  return 'madrugada';
}

function inventario(bot) {
  const map = {};
  for (const item of bot.inventory?.items() || []) {
    map[item.name] = (map[item.name] || 0) + item.count;
  }
  return map;
}

function espacioInventario(bot) {
  const slots = bot.inventory?.slots || [];
  const inicio = Number.isInteger(bot.inventory?.inventoryStart)
    ? bot.inventory.inventoryStart
    : 9;
  const fin = Number.isInteger(bot.inventory?.inventoryEnd)
    ? bot.inventory.inventoryEnd
    : Math.min(inicio + 36, slots.length);
  const total = Math.max(0, fin - inicio);
  const ocupados = slots
    .slice(inicio, fin)
    .filter(Boolean)
    .length;
  const libres = total - ocupados;
  const proporcion = total ? ocupados / total : 0;

  let estado = 'con espacio disponible';
  if (ocupados === 0) estado = 'vacío';
  else if (proporcion >= 0.9) estado = 'lleno';
  else if (proporcion >= 0.5) estado = 'semilleno';
  else if (proporcion <= 0.25) estado = 'con mucho espacio';

  return {ocupados, libres, total, estado};
}

function jugadores(bot) {
  return Object.values(bot.players || {})
    .filter(p => p.entity && p.username !== bot.username)
    .map(p => ({nombre: p.username, d: p.entity.position.distanceTo(bot.entity.position)}))
    .filter(p => p.d < JUGADORES_RADIO)
    .sort((a, b) => a.d - b.d)
    .map(p => ({nombre: p.nombre, distancia: Math.round(p.d)}));
}

/** Todos los jugadores conectados al servidor según Tab-list, sin usar ubicación. */
function jugadoresConectados(bot) {
  const vistos = new Set();
  for (const [key, p] of Object.entries(bot.players || {})) {
    const nombre = String(p?.username || key || '').trim();
    if (!nombre || nombre === bot.username) continue;
    vistos.add(nombre);
  }
  return [...vistos].sort((a, b) => a.localeCompare(b));
}

/**
 * Comprueba si sobre la cabeza del bot hay cielo despejado o techo sólido.
 * Ignora hojas/lianas para no confundir un bosque al aire libre con una cueva.
 */
export function aCieloAbierto(bot) {
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') return null;
  const cursor = typeof pos.floored === 'function'
    ? pos.floored()
    : {x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z)};
  const baseY = cursor.y;
  const maxDy = Math.min(48, 319 - baseY);
  for (let dy = 2; dy <= maxDy; dy++) {
    cursor.y = baseY + dy;
    const b = bot.blockAt(cursor);
    if (!b || IGNORED_BLOCKS.has(b.name)) continue;
    if (b.name.endsWith('_leaves') || b.name === 'vine') continue;
    if (b.boundingBox === 'block') return false;
  }
  return true;
}

function entidades(bot) {
  const vistos = new Map();
  for (const e of Object.values(bot.entities || {})) {
    if (!e.position || e.type === 'player' || isDroppedItem(e)) continue;
    const nombre = e.name || e.displayName;
    if (!nombre) continue;
    const d = e.position.distanceTo(bot.entity.position);
    if (d >= ENTIDADES_RADIO) continue;
    // Sólo el más cercano de cada tipo: el LLM no necesita saber que hay
    // catorce vacas, necesita saber que hay vacas y a qué distancia.
    if (!vistos.has(nombre) || vistos.get(nombre) > d) vistos.set(nombre, d);
  }
  return [...vistos.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([nombre, d]) => ({nombre, distancia: Math.round(d)}));
}

/**
 * Ítems tirados en el suelo a <=8 bloques.
 *
 * Primero filtra distancia y tipo entidad antes de leer `getDroppedItem()`
 * para minimizar asignaciones y mantener el uso de RAM despreciable.
 */
function dropsCerca(bot) {
  const pos = bot.entity?.position;
  if (!pos) return [];
  const porTipo = new Map();
  for (const e of Object.values(bot.entities || {})) {
    if (!e.position || !isDroppedItem(e)) continue;
    const d = e.position.distanceTo(pos);
    if (d > DROPS_RADIO) continue;
    const info = droppedItemInfo(e);
    if (!info) continue;
    const prev = porTipo.get(info.name);
    if (prev) {
      prev.cantidad += info.count;
      if (d < prev.minDist) prev.minDist = d;
    } else {
      porTipo.set(info.name, {cantidad: info.count, minDist: d});
    }
  }
  return [...porTipo.entries()]
    .sort((a, b) => a[1].minDist - b[1].minDist || a[0].localeCompare(b[0]))
    .slice(0, MAX_DROP_TYPES)
    .map(([nombre, v]) => ({nombre, cantidad: v.cantidad, distancia: Math.round(v.minDist)}));
}

/**
 * Bloques alrededor en el radio fijo, sin coordenadas.
 *
 * Contar los 18.500 bloques o guardar sus posiciones dispara el uso de RAM y
 * llena el prompt de ruido. Por eso solo se acumula la cantidad de los bloques
 * core (`CORE_COUNT_BLOCKS`: troncos, tablones, minerales clave y estaciones)
 * y el resto (piedra, tierra, cobre, redstone, lapislázuli, etc.) se lista
 * únicamente por nombre una sola vez.
 */
function bloquesCerca(bot) {
  const pos = bot.entity?.position;
  if (!pos) return [];

  const conteos = new Map();
  const otros = new Set();
  const cursor = pos.floored();
  const ox = cursor.x, oy = cursor.y, oz = cursor.z;
  // Se reutiliza el cursor para no crear ~18.500 objetos Vec3 por consulta.
  for (let dx = -BLOQUES_RADIO; dx <= BLOQUES_RADIO; dx++) {
    for (let dy = -8; dy <= 8; dy++) {
      for (let dz = -BLOQUES_RADIO; dz <= BLOQUES_RADIO; dz++) {
        cursor.x = ox + dx;
        cursor.y = oy + dy;
        cursor.z = oz + dz;
        const b = bot.blockAt(cursor);
        const name = b?.name;
        if (!name || IGNORED_BLOCKS.has(name)) continue;
        if (CORE_COUNT_BLOCKS.has(name)) {
          conteos.set(name, (conteos.get(name) || 0) + 1);
        } else {
          otros.add(name);
        }
      }
    }
  }

  const claves = [...conteos.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name} (x${count})`);

  return [...claves, ...otros];
}
