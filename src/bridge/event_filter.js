import config from '../../util/constants.js';
import {toDiscordName} from '../../util/player_names.js';

/**
 * Filtro de eventos hacia Nila.
 *
 * La regla del diseño: **la mayoría de lo que pasa NO sube.** El agente
 * absorbe o replanifica solo, y Nila se entera de hitos, no de pasos. Si esto
 * se vuelve ruidoso, se ajusta acá y no del lado de Nila.
 *
 * Lo que sube:
 *   - Alguien le habla por el chat de Minecraft (público o privado).
 *   - Un jugador la agrede **de verdad** (ver abajo).
 *   - Se muere.
 *   - Hitos del objetivo (esos los manda el ObjectiveLoop).
 *
 * ── Sobre los golpes ──
 *
 * Un golpe suelto a mano limpia entre amigos NO es una agresión, y generar un
 * turno de Nila por cada uno la deja reaccionando a nada toda la sesión.
 * Se distingue por dos ejes:
 *
 *   - **Con qué**: espada, hacha, arco → hostil, sube al primer golpe.
 *   - **Cuántos**: a mano, recién sube si insisten dentro de la ventana.
 *
 * Y en los dos casos la ráfaga se agrupa: un evento por ráfaga, no por golpe.
 */
export class EventFilter {
  constructor(bot, bridge) {
    this.bot = bot;
    this.bridge = bridge;
    this._rafagas = new Map();   // atacante → {conteo, avisado, arma, timer}
    this._ventanaMs = config.ATTACKED_INTERVAL;
    this._minMano = config.ATTACK.MIN_GOLPES_MANO;
    this._install();
  }

  _install() {
    const bot = this.bot;

    // `jugador` y `texto` van SUELTOS además del mensaje armado: del otro
    // lado, Nila los necesita separados para anotar en su CONTEXT_LOG quién
    // habló y qué dijo, en vez de guardar la frase entera como si fuera un
    // evento del sistema. `toDiscordName` porque en su memoria y sus
    // recuerdos la gente figura con el nombre de Discord.
    bot.on('chat', (username, message) => {
      if (username === bot.username) return;
      this.bridge.sendEvent({
        tipo: 'chat_minecraft',
        mensaje: `${username} dijo por el chat de Minecraft: "${message}"`,
        jugador: toDiscordName(username),
        texto: message,
      });
    });

    bot.on('whisper', (username, message) => {
      if (username === bot.username) return;
      this.bridge.sendEvent({
        tipo: 'susurro_minecraft',
        mensaje: `${username} te susurró en privado: "${message}"`,
        jugador: toDiscordName(username),
        texto: message,
      });
    });

    bot.on('death', () => {
      this.bridge.sendEvent({
        tipo: 'muerte',
        mensaje: 'Te mataron en Minecraft. Reapareciste en el punto de spawn.',
      });
    });

    // Sólo jugadores: que un mob le pegue lo resuelve el reflejo de L0 y no
    // amerita interrumpir a Nila.
    bot.on('onCorrelateAttack', (atacante, victima, arma) => {
      if (!atacante || victima?.username !== bot.username) return;
      if (atacante.type !== 'player' || atacante.username === bot.username) return;
      this._golpe(atacante.username, nombreDeArma(arma));
    });
  }

  _golpe(nombre, arma) {
    const hostil = esArmaHostil(arma);
    let rafaga = this._rafagas.get(nombre);

    if (!rafaga) {
      rafaga = {conteo: 0, avisado: false, avisadoHostil: false, arma, timer: null};
      this._rafagas.set(nombre, rafaga);
      rafaga.timer = this._armarVentana(nombre);
    }

    rafaga.conteo++;

    // Sacar el arma a mitad de la ráfaga es información NUEVA: pasó de
    // jugueteo a agresión. Se avisa aunque ya se hubiera avisado por los
    // golpes a mano.
    if (hostil && !rafaga.avisadoHostil) {
      rafaga.arma = arma;
      rafaga.avisado = true;
      rafaga.avisadoHostil = true;
      this.bridge.sendEvent({
        tipo: 'agresion',
        mensaje: `${nombre} te atacó con ${arma}.`,
      });
      return;
    }

    if (rafaga.avisado) return;

    if (rafaga.conteo >= this._minMano) {
      rafaga.avisado = true;
      this.bridge.sendEvent({
        tipo: 'golpes_insistentes',
        mensaje: `${nombre} te viene pegando (${rafaga.conteo} golpes seguidos, a mano).`,
      });
    }
    // Uno o dos golpes a mano: no sube nada. Es jugueteo.
  }

  /**
   * Cierra la ráfaga tras una ventana sin golpes.
   *
   * Después la ráfaga se borra siempre: una ventana de silencio y listo. Si
   * en realidad siguen pegando, el próximo golpe abre una ráfaga nueva y
   * vuelve a aplicar las reglas: con arma avisa al toque, a mano necesita
   * insistencia. Una pelea sostenida informa cada tanto, no en cada golpe.
   *
   * ── Por qué el resumen casi nunca sale ──
   *
   * Antes, una ráfaga con espada mandaba DOS eventos: `agresion` al primer
   * golpe y `golpes_seguidos` al cerrar la ventana. Eso son dos turnos de
   * Nila por un solo hecho, y el segundo no aportaba nada — ya sabía que la
   * estaban atacando. En los logs se la veía decir "Detente." dos veces
   * seguidas por la misma ráfaga.
   *
   * El resumen sólo tiene sentido cuando la ráfaga fue a MANO: ahí el aviso
   * dijo "te viene pegando" sin número, y el total final es información
   * nueva. Si ya se avisó por arma, no sube nada.
   */
  _armarVentana(nombre) {
    return setTimeout(() => {
      const rafaga = this._rafagas.get(nombre);
      if (!rafaga) return;

      const valeElResumen =
        rafaga.avisado && !rafaga.avisadoHostil && rafaga.conteo > this._minMano;
      if (valeElResumen) {
        this.bridge.sendEvent({
          tipo: 'golpes_seguidos',
          mensaje: `${nombre} te pegó ${rafaga.conteo} veces en total.`,
        });
      }
      this._rafagas.delete(nombre);
    }, this._ventanaMs);
  }

  stop() {
    for (const rafaga of this._rafagas.values()) {
      if (rafaga?.timer) clearTimeout(rafaga.timer);
    }
    this._rafagas.clear();
  }
}

function nombreDeArma(arma) {
  if (!arma) return 'la mano';
  return arma.name || arma.displayName || 'algo';
}

function esArmaHostil(nombre) {
  if (!nombre || nombre === 'la mano') return false;
  const n = String(nombre).toLowerCase();
  return config.ATTACK.ARMAS_HOSTILES.some(a => n.includes(a));
}

export default EventFilter;
