import config from '../../util/constants.js';

const B = config.CORE.BITACORA;

/**
 * La bitácora: qué viene haciendo el cuerpo, en pocas líneas.
 *
 * ── Por qué existe ──
 *
 * `bot.narrate` es un buffer POR ACCIÓN: se vacía al empezar cada una y se
 * lee al terminar. Sirve para que el bucle de objetivos sepa cómo salió el
 * paso anterior, y nada más — un segundo después no queda nada.
 *
 * El problema es todo lo que pasa sin que Nila lo pida. Los reflejos corren
 * solos: matan un zombie mientras ella está hablando por Discord, y esa
 * narración se perdía entera (el scheduler descarta el resultado del slot).
 * Si después alguien le preguntaba "¿qué estás haciendo?", Nila veía zombies
 * en "Criaturas cerca" y no tenía forma de saber que los estaba matando.
 *
 * Esto es la contraparte persistente: un anillo corto de lo que terminó,
 * fechado, que viaja dentro del `<ENVIRONMENT>`.
 *
 * ── Lo que NO es ──
 *
 * No es un canal de eventos. NO le genera turnos a Nila: no dispara nada,
 * sólo está ahí cuando el prompt se arma por otra razón. Que un reflejo mate
 * un zombie no amerita interrumpirla; que ella pueda contarlo si se lo
 * preguntan, sí.
 */
export class Bitacora {
  constructor({max = B.MAX, ttlMs = B.TTL_MS} = {}) {
    this._max = max;
    this._ttlMs = ttlMs;
    this._seq = 0;
    this._entradas = [];   // {seq, t, texto, veces}
  }

  /**
   * Anota el resultado de una acción que terminó.
   *
   * Se queda con la NARRACIÓN, no con la etiqueta: "Maté al zombie" es lo que
   * Nila puede contar, `mode:defenderse` no. Cuando no hubo narración no se
   * anota nada — una acción que no supo decir qué hizo no tiene nada que
   * aportar acá.
   */
  anotarSalida(salida) {
    if (!salida) return;

    // Que la corten es rutina y no se cuenta. Pero si alcanzó a narrar algo
    // antes de que la cortaran, eso SÍ pasó y vale: "me puse a pescar" es
    // cierto aunque un creeper haya interrumpido la pesca.
    const texto = String(salida.narration || '').trim();
    if (texto) {
      for (const linea of texto.split('\n')) this.anotar(linea);
    }
    if (salida.error) this.anotar(`No pude: ${salida.error}`);
  }

  anotar(texto) {
    const limpio = String(texto || '').trim();
    if (!limpio) return;

    const seq = ++this._seq;
    const ahora = Date.now();

    // Repetido → se agrupa, y se lo mueve al final con la fecha y seq nuevos.
    //
    // Ojo con "repetido": NO alcanza con mirar la última entrada. Una pelea
    // narra dos líneas alternadas ("me defiendo del zombie" / "maté al
    // zombie"), así que cuatro zombies seguidos quedan A,B,A,B,A,B y nunca
    // hay dos iguales consecutivas — el anillo entero se llenaba con la misma
    // pelea. Se busca en todo el buffer.
    //
    // Reordenar no rompe la cronología: la fecha que se muestra es la de la
    // última vez que pasó, que es la que importa para "hace cuánto".
    const previa = this._entradas.findIndex(e => e.texto === limpio);
    if (previa !== -1) {
      const [entrada] = this._entradas.splice(previa, 1);
      entrada.veces++;
      entrada.t = ahora;
      entrada.seq = seq;
      this._entradas.push(entrada);
      return;
    }

    this._entradas.push({seq, t: ahora, texto: limpio, veces: 1});
    if (this._entradas.length > this._max) this._entradas.shift();
  }

  /**
   * Lo reciente, lo más viejo primero.
   *
   * Se descarta lo vencido: "hace dos horas maté un zombie" no es lo que
   * está haciendo, es historia, y para eso Nila tiene su propia memoria.
   */
  reciente() {
    const ahora = Date.now();
    const corte = ahora - this._ttlMs;
    this._entradas = this._entradas.filter(e => e.t >= corte);
    return this._entradas.map(e => ({
      seq: e.seq,
      t: e.t,
      hace: Math.round((ahora - e.t) / 1000),
      texto: e.veces > 1 ? `${e.texto} (x${e.veces})` : e.texto,
    }));
  }

  limpiar() {
    this._entradas = [];
  }
}

export function injectActivityLog(bot) {
  bot.bitacora = new Bitacora();
  return bot.bitacora;
}
