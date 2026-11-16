import config from '../../util/constants.js';
import {ActionInterrupted, StopReason} from './errors.js';

/**
 * Invariante 2 del core: la interrupción es COOPERATIVA, porque en JS no se
 * puede matar una promesa.
 *
 * Son dos mitades y hacen falta las dos:
 *
 *   a) Corte duro de las capas de abajo — pathfinder, dig, pvp, collectblock,
 *      hawkEye. Esto para el movimiento real de inmediato.
 *   b) Una bandera que los bucles largos de las acciones consultan. Sin esto,
 *      el bucle JS sigue girando aunque el bot ya no se mueva.
 *
 * Regla dura que se deriva: NINGUNA acción puede tener un `setTimeout` largo
 * no cancelable. Toda espera va por `bot.safeWait` o `bot.waitForEvent`.
 */

const INTERRUPT_EVENT = 'nila:interrupt';
const WAIT_CHUNK_MS = config.CORE.WAIT_CHUNK_MS;

export function injectInterrupt(bot) {
  bot.interruptCode = false;
  bot.interruptReason = '';

  // Varias esperas pueden estar escuchando a la vez (la acción + un helper
  // anidado). El default de 10 es bajo para eso.
  bot.setMaxListeners(Math.max(bot.getMaxListeners(), 50));

  /**
   * Pide la interrupción y corta en seco las capas de abajo.
   * Idempotente: llamarla dos veces no rompe nada.
   */
  bot.requestInterrupt = (reason = StopReason.ORDER) => {
    if (bot.interruptCode) return;
    bot.interruptCode = true;
    bot.interruptReason = reason;
    hardStop(bot);
    bot.emit(INTERRUPT_EVENT, reason);
  };

  bot.clearInterrupt = () => {
    bot.interruptCode = false;
    bot.interruptReason = '';
  };

  /** Chequeo barato, sin lanzar. Para `if (bot.isInterrupted()) break;`. */
  bot.isInterrupted = () => bot.interruptCode;

  /**
   * Chequeo que lanza. Es la forma preferida dentro de una acción: se pone
   * dentro de cada iteración de un bucle largo y no hay que propagar nada.
   */
  bot.checkInterrupt = () => {
    if (bot.interruptCode) throw new ActionInterrupted(bot.interruptReason);
  };

  /**
   * Reemplazo cancelable de `setTimeout`. Duerme en trozos chequeando la
   * bandera, así una espera de 30 s se corta en 200 ms.
   */
  bot.safeWait = async (ms) => {
    let remaining = ms;
    while (remaining > 0) {
      bot.checkInterrupt();
      const chunk = Math.min(WAIT_CHUNK_MS, remaining);
      await new Promise((resolve) => setTimeout(resolve, chunk));
      remaining -= chunk;
    }
    bot.checkInterrupt();
  };

  /**
   * Espera a que ocurra alguno de `events`, con timeout, y sensible a la
   * interrupción.
   *
   * Resuelve `{event, args}` si disparó alguno, o `{event: null}` si venció
   * el tiempo. Lanza ActionInterrupted si interrumpieron. Siempre limpia sus
   * listeners — de lo contrario se acumulan a lo largo del stream.
   */
  bot.waitForEvent = (events, timeoutMs) => {
    const names = Array.isArray(events) ? events : [events];

    return new Promise((resolve, reject) => {
      if (bot.interruptCode) {
        reject(new ActionInterrupted(bot.interruptReason));
        return;
      }

      let done = false;
      const handlers = [];
      let timer = null;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        for (const [name, fn] of handlers) bot.removeListener(name, fn);
        bot.removeListener(INTERRUPT_EVENT, onInterrupt);
      };

      const finish = (fn, value) => {
        if (done) return;
        done = true;
        cleanup();
        fn(value);
      };

      function onInterrupt(reason) {
        finish(reject, new ActionInterrupted(reason));
      }

      for (const name of names) {
        const fn = (...args) => finish(resolve, {event: name, args});
        handlers.push([name, fn]);
        bot.on(name, fn);
      }
      bot.on(INTERRUPT_EVENT, onInterrupt);

      if (timeoutMs > 0) {
        timer = setTimeout(() => finish(resolve, {event: null, args: []}), timeoutMs);
      }
    });
  };
}

/**
 * Corte duro de todo lo que mueve al bot. Cada plugin va en su propio
 * try/catch: si uno no está cargado o revienta, los demás igual tienen que
 * pararse.
 */
function hardStop(bot) {
  const stops = [
    // `stop()` debe ir antes que `setGoal(null)`: `stop()` solo marca `stopPathing = true`,
    // y si `path` ya se vació antes, `monitorMovement()` nunca lo resetea; llamar a `setGoal(null)`
    // después dispara `resetPath()`, que consume `stopPathing = true` y lo devuelve a `false`
    // para que el siguiente `setGoal(...)` no quede borrado a `null`.
    ['pathfinder.stop', () => bot.pathfinder?.stop?.()],
    ['pathfinder', () => bot.pathfinder?.setGoal(null)],
    ['dig', () => bot.stopDigging?.()],
    ['pvp', () => bot.pvp?.stop?.()],
    ['collectBlock', () => bot.collectBlock?.cancelTask?.()],
    ['hawkEye', () => bot.hawkEye?.stop?.()],
    ['controls', () => bot.clearControlStates?.()],
  ];

  for (const [name, stop] of stops) {
    try {
      stop();
    } catch (err) {
      // Que un plugin falle al parar no puede impedir que paren los otros.
      console.warn(`[interrupt] fallo parando ${name}: ${err.message}`);
    }
  }
}

export {INTERRUPT_EVENT};
