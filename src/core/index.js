import {injectInterrupt} from './interrupt.js';
import {injectNarration} from './narration.js';
import {ActionSlot} from './action_slot.js';

export {ActionSlot} from './action_slot.js';
export {ActionInterrupted, StopReason} from './errors.js';
export {IDLE_EVENT} from './action_slot.js';
export {INTERRUPT_EVENT} from './interrupt.js';

/**
 * Instala el core sobre el bot y devuelve el slot.
 *
 * Hay que llamarlo UNA vez, después del spawn y después de cargar los
 * plugins — el corte duro los referencia.
 */
export function installCore(bot, options = {}) {
  injectInterrupt(bot);
  injectNarration(bot);
  const slot = new ActionSlot(bot, options);
  bot.actionSlot = slot;
  return slot;
}
