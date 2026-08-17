/**
 * Motivos por los que una acción puede terminar sin completarse.
 *
 * La distinción importa: `INTERRUPTED` NO es un fallo. Si a Nila la
 * interrumpieron porque ella misma dio otra orden, no tiene que enterarse de
 * que "falló" el minado. Sólo TIMEOUT y los errores reales narran hacia
 * arriba.
 */
export const StopReason = {
  ORDER: 'order',           // llegó otra acción / orden explícita
  REFLEX: 'reflex',         // una capa de abajo (L0) pisó la acción
  TIMEOUT: 'timeout',       // la acción se pasó de tiempo
  SHUTDOWN: 'shutdown',     // se está cerrando todo
};

/**
 * Se lanza desde `bot.checkInterrupt()` y desde los helpers de espera.
 *
 * Va como excepción y no como valor de retorno a propósito: así una acción
 * no necesita ir propagando un booleano a través de cada helper anidado.
 * El ActionSlot la captura y decide si narra o no según `reason`.
 */
export class ActionInterrupted extends Error {
  constructor(reason = StopReason.ORDER) {
    super(`Acción interrumpida (${reason})`);
    this.name = 'ActionInterrupted';
    this.reason = reason;
  }

  /** El timeout sí es una condición reportable; el resto no. */
  get isFailure() {
    return this.reason === StopReason.TIMEOUT;
  }
}
