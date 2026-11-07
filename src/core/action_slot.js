import config from '../../util/constants.js';
import {ActionInterrupted, StopReason} from './errors.js';
import {INTERRUPT_EVENT} from './interrupt.js';

/**
 * El slot único de acción.
 *
 * Invariante 1: UNA acción a la vez. Toda acción nueva primero pide el fin de
 * la anterior y espera, con gracia limitada; si no suelta, se fuerza.
 *
 * Invariante 3: el timeout NO es un `Promise.race` que rechaza y deja la
 * acción viva. Dispara exactamente la misma ruta de interrupción que todo lo
 * demás.
 *
 * Invariante 4: interrumpido ≠ fallado. El resultado trae `reportable` para
 * que las capas de arriba sepan si esto merece subir a Nila o no.
 */

const IDLE_EVENT = 'nila:idle';

const DEFAULT_GRACE_MS = config.CORE.GRACE_MS;

// Los plugins siguen desarmando su tarea un instante DESPUÉS de que la acción
// devolvió. Medido contra servidor real: `collectBlock` suelta el pathfinder
// unos ms más tarde y le pisa el camino a la acción que ya arrancó. Se espera
// esto antes de largar la siguiente, sólo cuando hubo interrupción.
const DEFAULT_SETTLE_MS = config.CORE.SETTLE_MS;

// Detección de bucle: si llegan N acciones separadas por menos de esto, algo
// se está retroalimentando (típicamente reflejo → interrumpe → replanifica →
// reflejo). Mindcraft aprendió esto a la mala.
const LOOP_WINDOW_MS = config.CORE.LOOP_WINDOW_MS;
const LOOP_THRESHOLD = config.CORE.LOOP_THRESHOLD;

export class ActionSlot {
  constructor(bot, {graceMs = DEFAULT_GRACE_MS, settleMs = DEFAULT_SETTLE_MS} = {}) {
    this.bot = bot;
    this._graceMs = graceMs;
    this._settleMs = settleMs;

    this._current = null;      // promesa de la acción en curso
    this._reserved = false;    // slot tomado pero la acción todavía no arrancó
    this._label = null;
    this._lockChain = Promise.resolve();

    this._lastStart = 0;
    this._rapidCount = 0;

    // Da igual quién pidió el corte (otra acción, un reflejo, el timeout):
    // lo que importa para el asentamiento es cuándo fue el último.
    this._interruptedAt = 0;
    bot.on(INTERRUPT_EVENT, () => {
      this._interruptedAt = Date.now();
    });
  }

  // Incluye la ventana de asentamiento: durante ella todavía no hay promesa,
  // pero el slot ya tiene dueño. Sin esto una acción que llegue justo ahí se
  // encolaría detrás de otra que ni siquiera arrancó, en vez de pisarla.
  get busy() {
    return this._current !== null || this._reserved;
  }

  /** Etiqueta de lo que se está ejecutando, o null. La consultan los reflejos. */
  get label() {
    return this._label;
  }

  /**
   * Ejecuta `fn(bot)` en el slot, interrumpiendo lo que haya.
   *
   * Devuelve siempre un resultado — nunca lanza por interrupción ni por
   * fallo de la acción. Los errores de programación sí se propagan como
   * status 'error' con el mensaje.
   */
  async run(label, fn, {timeoutMs = -1, reason = StopReason.ORDER} = {}) {
    // La interrupción se pide ANTES de tomar el lock, si no la acción nueva
    // esperaría a que termine sola la vieja y nunca la cortaría.
    //
    // `reason` dice QUIÉN pisa. Por defecto una orden, que es lo que era
    // siempre; los reflejos pasan `REFLEX`, y esa diferencia es la que le
    // permite a quien fue interrumpido decidir si vuelve a intentarlo: si lo
    // cortó un zombie tiene sentido retomar la pesca, si lo cortó una orden
    // nueva de Nila, no.
    if (this.busy) this.bot.requestInterrupt(reason);

    return this._withLock(() => this._execute(label, fn, timeoutMs));
  }

  /**
   * Suelta el slot. La usa `stop()` de arriba y la va a usar la capa de
   * reflejos cuando pise una acción.
   */
  async stop(reason = StopReason.ORDER) {
    if (!this.busy) return true;
    this.bot.requestInterrupt(reason);
    return this._awaitRelease();
  }

  async shutdown() {
    await this.stop(StopReason.SHUTDOWN);
  }

  // ── Internos ──────────────────────────────────────────────────────────────

  _withLock(fn) {
    const task = this._lockChain.then(fn, fn);
    this._lockChain = task.then(() => {}, () => {});
    return task;
  }

  /**
   * Espera a que la acción en curso desocupe el slot. Si no lo suelta dentro
   * de la gracia, se fuerza: la promesa zombi sigue viva (en JS no se puede
   * matar) pero deja de bloquear al resto.
   */
  async _awaitRelease() {
    if (!this._current) return true;

    const zombieLabel = this._label;
    const released = await Promise.race([
      this._current.then(() => true, () => true),
      sleep(this._graceMs).then(() => false),
    ]);

    if (!released) {
      console.error(
        `[slot] '${zombieLabel}' no soltó el slot en ${this._graceMs}ms. ` +
        `Se fuerza la liberación; la acción sigue viva de fondo.`,
      );
      this._current = null;
      this._label = null;
    }
    return released;
  }

  async _execute(label, fn, timeoutMs) {
    await this._awaitRelease();

    // Se reserva ANTES de asentar. Durante el asentamiento todavía no hay
    // promesa; sin la reserva el slot figuraría libre y una acción que
    // llegue en esa ventana no pisaría a ésta.
    this._reserved = true;
    this._label = label;
    this.bot.clearNarration();

    try {
      const salida = await this._executeReserved(label, fn, timeoutMs);
      // Punto único: TODA acción pasa por acá — pasos del objetivo, gestos
      // directos de Nila y reflejos. Enganchar la bitácora en un solo lugar
      // es lo que hace que lo que hace el cuerpo solo (matar un zombie) llegue
      // a Nila sin que nadie se acuerde de anotarlo en cada sitio.
      this.bot.bitacora?.anotarSalida(salida);
      return salida;
    } finally {
      this._reserved = false;
      this._label = null;
      this.bot.emit(IDLE_EVENT);
    }
  }

  async _executeReserved(label, fn, timeoutMs) {
    await this._settle();

    // Llegó otra acción mientras asentábamos: ésta ya nació vieja y no
    // llega a ejecutarse. Se reporta como interrumpida, que es lo que es.
    if (this.bot.isInterrupted()) {
      return this._interruptedResult(label, this.bot.interruptReason);
    }

    if (this._detectLoop(label)) {
      return result(label, 'error', '', 'bucle de acciones detectado; se aborta');
    }

    // Arranque limpio: sin banderas viejas.
    this.bot.clearInterrupt();

    let timer = null;
    if (timeoutMs > 0) {
      // Invariante 3: el timeout va por la ruta de interrupción, no por un
      // reject paralelo que dejaría la acción corriendo.
      timer = setTimeout(
        () => this.bot.requestInterrupt(StopReason.TIMEOUT),
        timeoutMs,
      );
    }

    const task = (async () => {
      try {
        await fn(this.bot);
        // La acción volvió sin lanzar, pero eso NO alcanza para decir que
        // completó: casi todas las acciones envuelven su cuerpo en un
        // try/catch propio y se tragan el error de la interrupción. Si la
        // bandera sigue puesta, no completó — da igual qué haya devuelto.
        if (this.bot.isInterrupted()) {
          return this._interruptedResult(label, this.bot.interruptReason);
        }
        return result(label, 'ok', this.bot.readNarration());
      } catch (err) {
        if (err instanceof ActionInterrupted) {
          return this._interruptedResult(label, err.reason);
        }
        // Puede haber atrapado la interrupción y lanzado otro error encima.
        // La bandera manda por sobre el error.
        if (this.bot.isInterrupted()) {
          return this._interruptedResult(label, this.bot.interruptReason);
        }
        return result(label, 'error', this.bot.readNarration(), err.message, null, err.stack);
      }
    })();

    this._current = task;

    try {
      return await task;
    } finally {
      if (timer) clearTimeout(timer);
      this._current = null;
      this.bot.clearInterrupt();
    }
  }

  /** Invariante 4: sólo el timeout narra y sube; que la corten es rutina. */
  _interruptedResult(label, reason) {
    if (reason === StopReason.TIMEOUT) {
      this.bot.narrate(`Me pasé de tiempo con ${label} y lo dejé.`);
      return result(label, 'timeout', this.bot.readNarration(), null, reason);
    }
    return result(label, 'interrupted', this.bot.readNarration(), null, reason);
  }

  /** Le da al plugin interrumpido el instante que le falta para soltar todo. */
  async _settle() {
    const since = Date.now() - this._interruptedAt;
    if (since < this._settleMs) {
      await sleep(this._settleMs - since);
    }
  }

  _detectLoop(label) {
    const now = Date.now();
    if (now - this._lastStart < LOOP_WINDOW_MS) {
      this._rapidCount++;
    } else {
      this._rapidCount = 0;
    }
    this._lastStart = now;

    if (this._rapidCount >= LOOP_THRESHOLD) {
      console.error(
        `[slot] ${this._rapidCount} acciones en <${LOOP_WINDOW_MS}ms ` +
        `(última: '${label}'). Se corta el bucle.`,
      );
      this._rapidCount = 0;
      return true;
    }
    return false;
  }
}

function result(label, status, narration = '', error = null, reason = null, errorStack = null) {
  return {
    label,
    status,
    narration,
    error,
    errorStack,
    // Quién la cortó, cuando la cortaron. `null` si terminó sola.
    reason,
    // Lo único que merece subir a Nila: terminó bien, se pasó de tiempo, o
    // reventó. Que la interrumpan es rutina.
    reportable: status !== 'interrupted',
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export {IDLE_EVENT, DEFAULT_GRACE_MS, DEFAULT_SETTLE_MS};
