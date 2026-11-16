import {Weapons} from 'minecrafthawkeye';
import config from '../../../util/constants.js';
import {NEAR, findPlayer, formatCoords, goTo, goalNear, nearestEntityNamed, requirePlayer} from './_helpers.js';
import {equiparMejorArma, pelearCon} from '../../core/pelea.js';

/** Objetivo que puede ser un jugador o un mob, resuelto en ese orden. */
function resolveTarget(bot, name) {
  const player = findPlayer(bot, name).entity;
  if (player && player.position.distanceTo(bot.entity.position) < NEAR) return player;

  const mob = nearestEntityNamed(bot, name);
  if (mob) return mob;

  throw new Error(`No veo a ningún ${name} cerca`);
}

export default [
  {
    name: 'attackPlayer',
    description: 'Pelea cuerpo a cuerpo con un jugador durante unos segundos.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién atacar'},
      seconds: {type: 'int', domain: [1, 30], default: 4, description: 'cuánto tiempo'},
    },
    timeoutMs: 60000,
    execute: async (bot, {playerName, seconds}) => {
      const target = requirePlayer(bot, playerName);
      bot.narrate(`Le entro a ${playerName}.`);

      await bot.pvp.attack(target);
      try {
        const {event} = await bot.waitForEvent('stoppedAttacking', seconds * 1000);
        bot.narrate(event
          ? `Dejé de pelear con ${playerName}.`
          : `Le pegué a ${playerName} un rato y paré.`);
      } finally {
        // Pase lo que pase el pvp tiene que quedar apagado. Si esto falta,
        // el bot sigue persiguiendo después de terminar la acción.
        await bot.pvp.stop();
      }
    },
  },

  {
    name: 'attackPlayerMode',
    description:
      'Le pega a un jugador con una intención concreta: "joke" un cachetazo ' +
      'de broma, "serius" pegarle un rato en serio, "kill" hasta matarlo.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién'},
      mode: {
        type: 'string', default: 'joke',
        description: 'joke (un golpe), serius (un rato), kill (hasta matarlo)',
      },
    },
    timeoutMs: 90000,
    // NO se retoma si un reflejo la corta. Pegarle a alguien es un gesto con
    // un momento: si a mitad del cachetazo apareció un zombie, volver a
    // buscar a la persona treinta segundos después ya no se lee como una
    // broma, se lee como que lo persigue.
    reanudable: false,
    execute: async (bot, {playerName, mode}) => {
      const target = requirePlayer(bot, playerName);
      const quien = findPlayer(bot, playerName).name;
      await atacarConModo(bot, target, quien, mode);
    },
  },

  {
    name: 'killMob',
    description: 'Mata a un mob cercano y recoge lo que suelte.',
    params: {
      mobName: {type: 'MobName', description: 'qué mob, por ejemplo zombie o cow'},
    },
    timeoutMs: 90000,
    execute: async (bot, {mobName}) => {
      const entity = nearestEntityNamed(bot, mobName);
      if (!entity) throw new Error(`No veo ningún ${mobName} cerca`);

      bot.narrate(`Voy por el ${mobName} en ${formatCoords(entity.position)}.`);
      await goTo(bot, goalNear(entity.position, 2));

      let drop = null;
      const onDrop = (item) => {
        if (entity.position.distanceTo(item.position) <= 2) drop = item;
      };
      bot.on('itemDrop', onDrop);

      try {
        const arma = await equiparMejorArma(bot);
        if (arma) bot.narrate(`Saco ${arma}.`);

        // Se mira ESTE mob por id, no el evento global `entityGone`. Con el
        // evento, cualquier entidad que desapareciera cerca — empezando por
        // los ítems que suelta el propio mob — cortaba la espera, y encima
        // narraba "lo maté" sin haberlo matado.
        const final = await pelearCon(bot, entity, {topeMs: 30000});
        if (final !== 'muerto') {
          bot.narrate(`No pude con el ${mobName}.`);
          return;
        }
        bot.narrate(`Maté al ${mobName} cerca de ${formatCoords(bot.entity?.position)}.`);
      } finally {
        bot.removeListener('itemDrop', onDrop);
        await bot.pvp.stop();
      }

      if (drop && bot.entities[drop.id]) {
        try {
          await goTo(bot, goalNear(drop.position, 1));
          bot.narrate('Agarré lo que soltó.');
        } catch (err) {
          if (bot.isInterrupted()) throw err;
          bot.narrate('No llegué a agarrar lo que soltó.');
        }
      }
    },
  },

  {
    name: 'shootBow',
    description: 'Dispara una flecha con el arco a un jugador o mob.',
    params: {
      target: {type: 'string', description: 'nombre del jugador o del mob'},
    },
    timeoutMs: 30000,
    execute: async (bot, {target}) => {
      const entity = resolveTarget(bot, target);
      bot.narrate(`Le tiro una flecha a ${target}.`);
      bot.hawkEye.oneShot(entity, Weapons.bow);
      try {
        await bot.waitForEvent('auto_shot_stopped', 4000);
      } finally {
        bot.hawkEye.stop();
      }
    },
  },

  {
    name: 'shootBowRepeatedly',
    description: 'Dispara flechas con el arco a un jugador durante unos segundos.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién dispararle'},
      seconds: {type: 'int', domain: [1, 30], default: 6, description: 'cuánto tiempo'},
    },
    timeoutMs: 60000,
    execute: async (bot, {playerName, seconds}) => {
      requirePlayer(bot, playerName);
      const target = bot.hawkEye.getPlayer(playerName);
      if (!target) throw new Error(`No pude apuntarle a ${playerName}`);

      bot.narrate(`Le tiro flechas a ${playerName}.`);
      bot.hawkEye.autoAttack(target, Weapons.bow);
      try {
        await bot.waitForEvent('auto_shot_stopped', seconds * 1000);
        bot.narrate(`Dejé de dispararle a ${playerName}.`);
      } finally {
        bot.hawkEye.stop();
      }
    },
  },

  {
    name: 'throwSnowballs',
    description: 'Tira bolas de nieve a alguien. Es para jugar, casi no hace daño.',
    params: {
      target: {type: 'string', description: 'nombre del jugador o del mob'},
      count: {type: 'int', domain: [1, 16], default: 1, description: 'cuántas tirar'},
    },
    timeoutMs: 30000,
    execute: async (bot, {target, count}) => {
      const entity = resolveTarget(bot, target);
      bot.narrate(`Le tiro ${count} bola(s) de nieve a ${target}.`);

      for (let i = 0; i < count; i++) {
        bot.checkInterrupt();
        bot.hawkEye.oneShot(entity, Weapons.snowball);
      }

      try {
        await bot.waitForEvent('auto_shot_stopped', count > 10 ? 6000 : count > 5 ? 4000 : 3000);
      } finally {
        bot.hawkEye.stop();
      }
    },
  },
];

/**
 * Pegarle a alguien con una intención, no con un número.
 *
 * Los tres modos existen porque en un servidor entre amigos "pegarle a
 * alguien" significa cosas muy distintas, y el gesto se define por la
 * intención más que por el daño:
 *
 *   joke   — UN golpe y se acaba. No persigue: si el otro se corre, el
 *            chiste terminó. Es el empujoncito de "eh, mirame".
 *   serius — le entra en serio un rato. Persigue. Es un escarmiento.
 *   kill   — hasta que caiga, con un tope duro por si no muere nunca
 *            (armadura, regeneración, o PvP apagado en el servidor).
 *
 * `joke` cuenta golpes y los otros cuentan tiempo a propósito: un cachetazo
 * tiene que ser exactamente un cachetazo, mientras que cuántos golpes lleva
 * matar a alguien depende de su armadura y de si se defiende.
 */
export async function atacarConModo(bot, target, quien, mode) {
  const modo = String(mode || 'joke').toLowerCase();
  const cfg = config.ATTACK.MODOS[modo];
  if (!cfg) {
    throw new Error(`No sé qué es el modo "${mode}". Usá joke, serius o kill.`);
  }

  // ── joke: golpes contados, sin perseguir ──
  if (cfg.golpes) {
    await bot.lookAt(target.position.offset(0, 1.6, 0), true);
    for (let i = 0; i < cfg.golpes; i++) {
      bot.checkInterrupt();
      bot.attack(target);
      if (i < cfg.golpes - 1) await bot.safeWait(600);
    }
    bot.narrate(`Le di un golpecito a ${quien}, de broma.`);
    return;
  }

  // ── serius / kill: pvp con tope ──
  const matar = modo === 'kill';
  bot.narrate(matar
    ? `Voy a matar a ${quien}.`
    : `Le estoy entrando a ${quien} en serio.`);

  await bot.pvp.attack(target);
  const limite = Date.now() + cfg.ms;
  try {
    while (Date.now() < limite) {
      await bot.safeWait(400);          // lanza si la interrumpen
      // Si desapareció de la lista de entidades, murió o se fue del área.
      if (!bot.entities[target.id]) {
        bot.narrate(matar
          ? `${quien} cayó.`
          : `${quien} se me escapó.`);
        return;
      }
    }
    bot.narrate(matar
      ? `Le pegué a ${quien} un montón y sigue en pie. Lo dejo.`
      : `Ya fue suficiente para ${quien}.`);
  } finally {
    // Pase lo que pase el pvp queda apagado. Sin esto el bot sigue
    // persiguiendo después de que la acción terminó.
    await bot.pvp.stop();
  }
}
