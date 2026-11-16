import {getBlockId, getItemId, getEntityId} from '../../util/mcData.js';

/**
 * Tipos de argumento de las acciones.
 *
 * Cada tipo hace dos cosas con la MISMA definición:
 *   1. `coerce` — valida y convierte lo que mandó el LLM.
 *   2. `describe` — genera el texto que el LLM ve en el prompt.
 *
 * Por eso la documentación no se puede desincronizar del validador: son la
 * misma estructura leída de dos maneras.
 *
 * Política de errores, sacada de lo que se ve fallar en la práctica:
 *   - **Números fuera de rango se ajustan**, no se rechazan. Los LLM piden
 *     "minar 500 bloques" o "buscar en radio 3"; ajustar y avisar es más
 *     robusto que fallar.
 *   - **Nombres inválidos se rechazan.** Si pidió un bloque que no existe no
 *     hay nada que adivinar, y el mensaje de error es la señal para que se
 *     corrija en el turno siguiente.
 */

// mcdata recién existe después del 'login'. Si una validación corre antes,
// se deja pasar en vez de reventar: el runtime igual va a fallar con un
// mensaje claro.
function safeLookup(fn, name) {
  try {
    return fn(name);
  } catch {
    return undefined;   // mcdata todavía no está listo
  }
}

/** Los LLM escriben `oak_plank` y `wheat_seed` en singular constantemente. */
function pluralGuess(name) {
  return name.endsWith('s') ? null : `${name}s`;
}

const GENERIC_WOOD_PREFIXED = new Set([
  'log', 'planks', 'sign', 'hanging_sign', 'door', 'trapdoor',
  'fence', 'fence_gate', 'stairs', 'slab', 'boat', 'chest_boat', 'button', 'pressure_plate',
]);

function genericNameHint(name) {
  if (GENERIC_WOOD_PREFIXED.has(name)) {
    return ` (usá prefijo de madera, por ejemplo oak_${name} o acacia_${name})`;
  }
  if (name === 'bed') {
    return ' (usá prefijo de color, por ejemplo white_bed)';
  }
  return '';
}

function makeNameType(kind, lookup, label) {
  return {
    label,
    describe: () => label,
    coerce: (raw) => {
      if (typeof raw !== 'string' || !raw.trim()) {
        return {ok: false, error: `se esperaba un ${label}`};
      }
      const name = raw.trim().toLowerCase().replace(/\s+/g, '_');

      const found = safeLookup(lookup, name);
      if (found === undefined) return {ok: true, value: name};  // sin mcdata
      if (found !== null) return {ok: true, value: name};

      const alt = pluralGuess(name);
      if (alt && safeLookup(lookup, alt)) {
        return {ok: true, value: alt, note: `corregí "${name}" a "${alt}"`};
      }

      return {ok: false, error: `"${name}" no es un ${kind} que exista en Minecraft${genericNameHint(name)}`};
    },
  };
}

function clamp(value, domain) {
  if (!domain) return {value, note: null};
  const [min, max] = domain;
  if (value < min) return {value: min, note: `ajusté a ${min} (mínimo)`};
  if (value > max) return {value: max, note: `ajusté a ${max} (máximo)`};
  return {value, note: null};
}

export const ArgTypes = {
  string: {
    label: 'texto',
    describe: () => 'texto',
    coerce: (raw) => {
      if (raw === null || raw === undefined) {
        return {ok: false, error: 'se esperaba texto'};
      }
      return {ok: true, value: String(raw)};
    },
  },

  int: {
    label: 'entero',
    describe: (param) => param.domain
      ? `entero entre ${param.domain[0]} y ${param.domain[1]}`
      : 'entero',
    coerce: (raw, param) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return {ok: false, error: `"${raw}" no es un número`};
      const {value, note} = clamp(Math.round(n), param.domain);
      return {ok: true, value, note};
    },
  },

  float: {
    label: 'decimal',
    describe: (param) => param.domain
      ? `decimal entre ${param.domain[0]} y ${param.domain[1]}`
      : 'decimal',
    coerce: (raw, param) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return {ok: false, error: `"${raw}" no es un número`};
      const {value, note} = clamp(n, param.domain);
      return {ok: true, value, note};
    },
  },

  boolean: {
    label: 'true/false',
    describe: () => 'true o false',
    coerce: (raw) => {
      if (typeof raw === 'boolean') return {ok: true, value: raw};
      const s = String(raw).toLowerCase();
      if (['true', '1', 'si', 'sí', 'yes', 'on'].includes(s)) return {ok: true, value: true};
      if (['false', '0', 'no', 'off'].includes(s)) return {ok: true, value: false};
      return {ok: false, error: `"${raw}" no es true ni false`};
    },
  },

  // No se valida contra una lista: quién está conectado cambia todo el
  // tiempo. La existencia se chequea al ejecutar, que es cuando importa.
  PlayerName: {
    label: 'nombre de jugador',
    describe: () => 'nombre exacto de un jugador',
    coerce: (raw) => {
      if (typeof raw !== 'string' || !raw.trim()) {
        return {ok: false, error: 'se esperaba un nombre de jugador'};
      }
      return {ok: true, value: raw.trim()};
    },
  },

  BlockName: makeNameType('bloque', getBlockId, 'nombre de bloque'),
  ItemName: makeNameType('ítem', getItemId, 'nombre de ítem'),
  MobName: makeNameType('mob', getEntityId, 'nombre de mob'),
};

export function getType(name) {
  return ArgTypes[name] || null;
}
