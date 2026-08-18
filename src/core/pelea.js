import config from '../../util/constants.js';
import {objetivoDeAtaque, posicionDe} from '../../util/mcData.js';

const A = config.ATTACK;
const P = A.PELEA;

/**
 * Cómo se pelea cuerpo a cuerpo.
 *
 * Vive en el core porque lo usan los dos lados: los reflejos (defenderse solo)
 * y el catálogo de acciones (matar algo porque se lo pidieron). Estaba
 * duplicado y con el mismo bug en los dos.
 */

/**
 * Se pone en la mano la mejor arma que tenga.
 *
 * NINGÚN plugin hace esto. `mineflayer-pvp` pega con lo que haya en la mano
 * — su `attemptAttack` es literalmente `bot.attack(target)` — y bloodhound
 * sólo detecta quién le pegó a quién. El único que equipa solo es
 * `collectBlock` con el pico.
 *
 * No lanza nunca: pelear con lo que sea es mejor que no pelear. Si el equipar
 * falla, se sigue con la mano.
 */
export async function equiparMejorArma(bot) {
  try {
    let mejor = null;
    let mejorPuesto = Infinity;

    for (const item of bot.inventory?.items() || []) {
      const puesto = A.MELEE_RANKING.indexOf(item.name);
      if (puesto !== -1 && puesto < mejorPuesto) {
        mejor = item;
        mejorPuesto = puesto;
      }
    }

    if (!mejor) return null;                      // a mano limpia, no hay nada
    if (bot.heldItem?.name === mejor.name) return mejor.name;   // ya la tenía

    await bot.equip(mejor, 'hand');
    return mejor.name;
  } catch (err) {
    console.warn(`[pelea] no pude equiparme un arma: ${err.message}`);
    return null;
  }
}

/**
 * Le pega a una entidad hasta que muera, se escape o se acabe el tiempo.
 *
 * ── Por qué no se espera el evento `entityGone` ──
 *
 * Porque `entityGone` es GLOBAL: salta cuando desaparece CUALQUIER entidad,
 * no la que estamos peleando. En una pelea eso pasa todo el tiempo — los
 * ítems que suelta el mob al morir, las flechas que caen, los mobs que se
 * queman al amanecer, cualquier cosa que se aleje del radio.
 *
 * El síntoma era exacto: pegaba dos golpes, algo desaparecía en el mundo, la
 * espera se resolvía sola, el `finally` llamaba a `pvp.stop()` y salía
 * "dejó de atacar". Un segundo después el reflejo volvía a dispararse y
 * empezaba de nuevo. Así hasta matarlo, a los tirones.
 *
 * Acá se mira LA entidad, por id, y nada más.
 *
 * El `pvp.stop()` NO va acá: lo hace quien llama, en su `finally`, porque es
 * quien sabe si después va a seguir peleando o no.
 *
 * @returns 'muerto' | 'escapo' | 'soltado' | 'tope'
 */
export async function pelearCon(bot, entidad, {topeMs = P.TOPE_MS} = {}) {
  // Si va montado, se le pega al vehículo. El pvp y el pathfinder trabajan
  // contra `position`, y la del pasajero está vieja: perseguirían un fantasma
  // y nunca entrarían en rango. Muerto el pollo, el zombie cae al piso y en
  // el tick siguiente el reflejo lo agarra como a uno común.
  const objetivo = objetivoDeAtaque(entidad);
  const id = objetivo.id;
  await bot.pvp.attack(objetivo);

  const hasta = Date.now() + topeMs;
  while (Date.now() < hasta) {
    // `safeWait` lanza ActionInterrupted si interrumpen: una pelea tiene que
    // poder cortarse como cualquier otra cosa.
    await bot.safeWait(P.POLL_MS);

    const actual = bot.entities[id];
    if (!actual) return 'muerto';
    if (!bot.pvp.target) return 'soltado';   // el pvp lo soltó por su cuenta

    const donde = posicionDe(actual);
    const d = donde?.distanceTo(bot.entity.position);
    if (d === undefined || d > P.ABANDONO) return 'escapo';
  }
  return 'tope';
}
