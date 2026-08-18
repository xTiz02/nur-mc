import config from '../../util/constants.js';
import {esNeutral, esPeleable, posicionDe} from '../../util/mcData.js';

const R = config.LAYERS.REFLEX;

/**
 * A quién hay que pelearle.
 *
 * Vive fuera de `reflexes.js` porque la respuesta depende de algo que los
 * reflejos no tienen: quién le pegó y hace cuánto. Un enderman es "no lo
 * toques" hasta el segundo en que te pega, y a partir de ahí es un enemigo
 * como cualquier otro — durante un rato.
 *
 * ── Por qué el rencor caduca ──
 *
 * Sin caducidad, un enderman que te rozó una vez queda marcado para siempre
 * y el reflejo lo va a ir a buscar cada vez que aparezca en el radio. Eso no
 * es defenderse, es guardar rencor de verdad. Pasados los `RENCOR_MS` vuelve
 * a ser neutral y se lo deja en paz.
 */
export class Rencores {
  constructor(bot, {duracionMs = R.RENCOR_MS} = {}) {
    this.bot = bot;
    this._duracionMs = duracionMs;
    this._hasta = new Map();   // id de entidad → timestamp hasta el que dura

    // El plugin bloodhound ya correlaciona golpe → atacante. Es el mismo
    // evento que usa `EventFilter` para avisarle a Nila que un JUGADOR la
    // agredió; acá interesa el caso contrario, el de los mobs.
    bot.on('onCorrelateAttack', (atacante, victima) => {
      if (!atacante || victima?.username !== bot.username) return;
      if (atacante.type === 'player') return;   // los jugadores no son asunto del reflejo
      this.anotar(atacante);
    });
  }

  anotar(entidad) {
    if (!entidad?.id) return;
    this._hasta.set(entidad.id, Date.now() + this._duracionMs);
  }

  /** ¿Este me pegó hace poco? Limpia de paso lo vencido. */
  tiene(entidad) {
    const hasta = this._hasta.get(entidad?.id);
    if (hasta === undefined) return false;
    if (Date.now() > hasta) {
      this._hasta.delete(entidad.id);
      return false;
    }
    return true;
  }

  olvidar(entidad) {
    if (entidad?.id) this._hasta.delete(entidad.id);
  }
}

/**
 * ¿Le pego a esto?
 *
 * Dos condiciones distintas: los de `PELEAR` sí siempre (si están cerca, en
 * un rato te están pegando igual), y los neutrales sólo si empezaron ellos.
 * Cualquier otra cosa — un creeper, un warden, una vaca — no es asunto de
 * este reflejo.
 */
export function esEnemigo(bot, entidad) {
  if (!entidad?.name) return false;
  if (esPeleable(entidad)) return true;
  if (esNeutral(entidad)) return !!bot.rencores?.tiene(entidad);
  return false;
}

/**
 * El enemigo más cercano dentro del radio, o null. Barato: lo llama cada tick.
 *
 * El chequeo de `position` no es paranoia: mineflayer tiene entidades en el
 * mapa sin posición todavía, y acá un throw sale por un `setTimeout` o por el
 * tick de las capas, donde nadie lo atrapa y se lleva puesto el proceso.
 */
export function enemigoCerca(bot, rango = R.HOSTILE_RANGE) {
  const yo = bot.entity?.position;
  if (!yo) return null;
  return bot.nearestEntity((e) => {
    if (!esEnemigo(bot, e)) return false;
    // `posicionDe` y no `e.position`: al que va montado (el zombie bebé
    // arriba del pollo) la posición propia le queda vieja y lo dejaba fuera
    // de todo radio, así que el reflejo no lo veía nunca.
    const donde = posicionDe(e);
    return !!donde && donde.distanceTo(yo) < rango;
  });
}
