/**
 * El canal de narración.
 *
 * Principio (al que Mindcraft y Voyager llegan por separado): las acciones NO
 * lanzan excepciones hacia arriba para los fallos normales — narran. El bot
 * "sabe" que falló porque su propia habilidad se lo contó por escrito.
 *
 * Por eso "Cavé 4 bloques y encontré lava" es infinitamente más útil que
 * `false`, y "no tengo la herramienta" es accionable mientras que un
 * TypeError no lo es.
 *
 * Es un buffer por acción: se vacía al empezar cada una y se lee al terminar.
 * El log persistente del stream es otra cosa (ContextManager) y se alimenta
 * de esto.
 */

import config from '../../util/constants.js';

const MAX_NARRATION_CHARS = config.CORE.MAX_NARRATION_CHARS;

export function injectNarration(bot) {
  bot.narration = [];

  /** Lo que una acción quiere que se sepa. Va en primera persona. */
  bot.narrate = (message) => {
    if (!message) return;
    bot.narration.push(String(message));
    if (bot.narration.length > 50) {
      bot.narration.shift();
    }
  };

  bot.clearNarration = () => {
    bot.narration = [];
  };

  /**
   * Recorta conservando principio y final: el principio dice qué intentó y
   * el final cómo terminó. Lo del medio (200 líneas de "minando bloque N")
   * es lo prescindible.
   */
  bot.readNarration = () => {
    const full = bot.narration.join('\n');
    if (full.length <= MAX_NARRATION_CHARS) return full;

    const half = Math.floor((MAX_NARRATION_CHARS - 20) / 2);
    return `${full.slice(0, half)}\n...(recortado)...\n${full.slice(-half)}`;
  };
}

export {MAX_NARRATION_CHARS};
