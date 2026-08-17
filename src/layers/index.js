import {LayerScheduler} from './scheduler.js';
import reflexes from './reflexes.js';
import social from './social.js';

export {LayerScheduler} from './scheduler.js';

/**
 * Instala L0 (reflejos) y L1 (social) sobre el bot.
 *
 * El orden de registro es la prioridad: los reflejos primero, y dentro de
 * ellos los que resuelven muerte inminente antes que los de comodidad.
 *
 * Llamar DESPUÉS de `installCore`, porque los reflejos usan el slot.
 */
export function installLayers(bot, slot, {intervalMs, autoStart = true} = {}) {
  const scheduler = new LayerScheduler(bot, slot, {intervalMs});

  scheduler
    .registerAll(reflexes)
    .registerAll(social);

  bot.layers = scheduler;
  if (autoStart) scheduler.start();
  return scheduler;
}
