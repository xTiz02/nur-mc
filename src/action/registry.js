import config from '../../util/constants.js';
import {getType} from './types.js';

/**
 * Registro de acciones.
 *
 * Una acción se declara una sola vez y esa declaración cumple tres funciones:
 *
 *   1. **Contrato con el LLM** — `description` + `params` se convierten en la
 *      documentación del prompt (`docs()`).
 *   2. **Esquema de validación** — `type` y `domain` alimentan `validate()`.
 *   3. **Implementación** — `execute(bot, args)`.
 *
 * Es imposible que la doc y el validador se desincronicen porque salen de la
 * misma estructura. Agregar una acción = agregar un objeto, sin tocar el
 * prompt ni el parser.
 *
 * Las acciones NO reciben el ContextManager: narran con `bot.narrate()` y el
 * ejecutor decide qué hacer con esa narración. Una responsabilidad cada uno.
 */
export class ActionRegistry {
  constructor() {
    this._actions = new Map();
  }

  register(spec) {
    validateSpec(spec);
    if (this._actions.has(spec.name)) {
      console.warn(`[registry] '${spec.name}' ya estaba registrada; se sobrescribe`);
    }
    // `timeoutMs` NO lleva default acá. Tiene que poder distinguirse "no
    // declaró tope" (undefined → se aplica el de config) de "declaró que no
    // tiene tope" (<= 0 → corre hasta que la interrumpan). Con un default de
    // -1 las dos cosas se veían iguales y quien invoca no podía diferenciarlas.
    this._actions.set(spec.name, {
      params: {},
      ...spec,
    });
    return this;
  }

  registerAll(specs) {
    for (const spec of specs) this.register(spec);
    return this;
  }

  get(name) {
    return this._actions.get(name) || null;
  }

  has(name) {
    return this._actions.has(name);
  }

  names() {
    return [...this._actions.keys()];
  }

  all() {
    return [...this._actions.values()];
  }

  /**
   * Valida y convierte los argumentos que mandó el LLM.
   *
   * Devuelve `{ok, args, errors, notes}`. Los `notes` son correcciones
   * silenciosas que se aplicaron (un número ajustado, un plural arreglado):
   * conviene narrarlas para que el modelo aprenda, pero no son fallos.
   */
  validate(name, rawArgs = {}) {
    const action = this.get(name);
    if (!action) {
      return {ok: false, args: {}, errors: [`la acción '${name}' no existe`], notes: []};
    }

    const args = {};
    const errors = [];
    const notes = [];

    for (const [key, param] of Object.entries(action.params)) {
      const raw = rawArgs[key];
      const missing = raw === undefined || raw === null || raw === '';

      if (missing) {
        if (param.default !== undefined) {
          args[key] = param.default;
        } else if (param.required !== false) {
          errors.push(`falta el argumento '${key}' (${describeParam(param)})`);
        }
        continue;
      }

      const type = getType(param.type);
      if (!type) {
        errors.push(`'${key}' declara un tipo desconocido: ${param.type}`);
        continue;
      }

      const out = type.coerce(raw, param);
      if (!out.ok) {
        errors.push(`'${key}': ${out.error}`);
        continue;
      }
      args[key] = out.value;
      if (out.note) notes.push(`'${key}': ${out.note}`);
    }

    // Argumentos que el LLM inventó. No es fatal — se ignoran — pero se avisa
    // porque suele ser síntoma de que confundió una acción con otra.
    for (const key of Object.keys(rawArgs)) {
      if (!(key in action.params)) {
        notes.push(`ignoré el argumento '${key}', que ${name} no acepta`);
      }
    }

    return {ok: errors.length === 0, args, errors, notes};
  }

  /**
   * La documentación que ve el LLM, generada desde las mismas estructuras que
   * usa el validador.
   */
  docs({only = null, exclude = null} = {}) {
    const lines = [];
    for (const action of this.all()) {
      if (only && !only.includes(action.name)) continue;
      if (exclude && exclude.includes(action.name)) continue;

      const params = Object.entries(action.params);
      const firma = params.length
        ? params.map(([k, p]) => (p.default !== undefined || p.required === false) ? `${k}?` : k).join(', ')
        : '';

      lines.push(`${action.name}(${firma}) — ${action.description}`);
      for (const [key, param] of params) {
        const extra = param.default !== undefined ? `, por defecto ${JSON.stringify(param.default)}` : '';
        lines.push(`    ${key}: ${describeParam(param)}${extra}${param.description ? ` — ${param.description}` : ''}`);
      }
    }
    return lines.join('\n');
  }
}

function describeParam(param) {
  const type = getType(param.type);
  return type ? type.describe(param) : param.type;
}

function validateSpec(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('la acción debe ser un objeto');
  }
  if (!spec.name || typeof spec.name !== 'string') {
    throw new Error('la acción necesita un `name`');
  }
  if (!spec.description) {
    throw new Error(`'${spec.name}' necesita una \`description\`: es lo que lee el LLM`);
  }
  if (typeof spec.execute !== 'function') {
    throw new Error(`'${spec.name}' necesita un \`execute\``);
  }
  for (const [key, param] of Object.entries(spec.params || {})) {
    if (!getType(param.type)) {
      throw new Error(`'${spec.name}.${key}' declara un tipo desconocido: ${param.type}`);
    }
    if (param.domain && !['int', 'float'].includes(param.type)) {
      throw new Error(`'${spec.name}.${key}' usa \`domain\` con un tipo no numérico`);
    }
  }
}

/**
 * Cuánto puede durar una acción.
 *
 * Tres casos, y dos de ellos se confundían:
 *
 *   - no declara `timeoutMs`  → el tope por defecto de config
 *   - declara un número > 0   → ese
 *   - declara <= 0            → **sin límite**, a propósito
 *
 * El último es el que importa: `followPlayer` declara `-1` porque seguir a
 * alguien no termina por reloj, termina cuando la interrumpen. Con la
 * comparación ingenua `t > 0 ? t : DEFAULT` caía en el default de 60s y
 * soltaba sola al minuto.
 *
 * Vive acá porque es parte del contrato de la acción, y porque estaba
 * copiado en tres archivos — que es como empiezan a divergir.
 */
export function tiempoLimite(action) {
  if (action?.timeoutMs === undefined || action?.timeoutMs === null) {
    return config.ACTION_TIMEOUT;
  }
  return action.timeoutMs;   // <= 0 pasa tal cual: el slot lo lee como "sin tope"
}
