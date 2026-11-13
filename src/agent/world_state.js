import config from '../../util/constants.js';
import {isDroppedItem} from '../../util/mcData.js';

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
const JUGADORES_RADIO = config.OBSERVATION_DISTANCE * 2;   // 64

export function getWorldState(bot) {
  const pos = bot.entity?.position;

  return {
    posicion: pos ? {x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z)} : null,
    vida: bot.health,
    comida: bot.food,
    bioma: biomaDe(bot),
    momento: momentoDelDia(bot),
    lloviendo: !!bot.isRaining,
    dimension: bot.game?.dimension,
    enLaMano: bot.heldItem?.name || null,
    inventario: inventario(bot),
    espacioInventario: espacioInventario(bot),
    jugadores: jugadores(bot),
    entidades: entidades(bot),
    bloques: bloquesCerca(bot),
  };
}

/** El mismo estado, formateado para meter en un prompt. */
export function renderWorldState(bot) {
  const s = getWorldState(bot);
  const lineas = [];

  lineas.push(`Posición: ${s.posicion ? `x=${s.posicion.x} y=${s.posicion.y} z=${s.posicion.z}` : 'desconocida'}`);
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
 * Tipos únicos de bloque alrededor, sin coordenadas.
 *
 * Al modelo no le sirve saber dónde está cada uno de los 400 bloques de
 * tierra: le alcanza con saber que hay `acacia_log` cerca. Las acciones ya
 * encuentran el más cercano cuando hace falta.
 */
function bloquesCerca(bot) {
  const tipos = new Set();
  const pos = bot.entity?.position;
  if (!pos) return [];

  const ignorar = new Set(['air', 'cave_air', 'void_air']);
  const cursor = pos.floored();
  const ox = cursor.x, oy = cursor.y, oz = cursor.z;
  // Radio fijo y pequeño. Se reutiliza el cursor para no crear 18.000 objetos Vec3 por consulta.
  for (let dx = -BLOQUES_RADIO; dx <= BLOQUES_RADIO; dx++) {
    for (let dy = -8; dy <= 8; dy++) {
      for (let dz = -BLOQUES_RADIO; dz <= BLOQUES_RADIO; dz++) {
        cursor.x = ox + dx;
        cursor.y = oy + dy;
        cursor.z = oz + dz;
        const b = bot.blockAt(cursor);
        if (b?.name && !ignorar.has(b.name)) tipos.add(b.name);
      }
    }
  }
  return [...tipos];
}
