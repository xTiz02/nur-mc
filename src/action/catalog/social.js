import config from '../../../util/constants.js';
import {NEAR, findPlayer, nearbyPlayers} from './_helpers.js';

const G = config.GESTOS.AGACHARSE;

/** Cuánto dura una postura. Al azar: con tramos fijos parece un metrónomo. */
function tramo() {
  return G.TRAMO_MIN_MS + Math.random() * (G.TRAMO_MAX_MS - G.TRAMO_MIN_MS);
}

/**
 * Gestos con la cámara. Son acciones "de verdad" (las puede pedir el agente),
 * pero la capa social L1 va a disparar variantes de esto sola, sin LLM.
 */
async function pitchGesture(bot, delta, veces) {
  const yaw = bot.entity.yaw;
  const base = bot.entity.pitch;
  for (let i = 0; i < veces; i++) {
    bot.checkInterrupt();
    await bot.look(yaw, clampPitch(base - delta), true);
    await bot.safeWait(180);
    await bot.look(yaw, clampPitch(base + delta), true);
    await bot.safeWait(180);
  }
  await bot.look(yaw, base, true);
}

function clampPitch(p) {
  return Math.max(-Math.PI / 2, Math.min(Math.PI / 2, p));
}

export default [
  {
    name: 'chat',
    description: 'Dice algo por el chat público de Minecraft.',
    params: {
      message: {type: 'string', description: 'qué decir'},
    },
    timeoutMs: 10000,
    execute: async (bot, {message}) => {
      bot.chat(message);
      bot.narrate(`Dije por el chat: "${message}"`);
    },
  },

  {
    name: 'whisper',
    description: 'Le manda un mensaje privado a un jugador. Sólo para cosas privadas.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién'},
      message: {type: 'string', description: 'qué decirle'},
    },
    timeoutMs: 10000,
    execute: async (bot, {playerName, message}) => {
      const quien = findPlayer(bot, playerName).name;
      bot.whisper(quien, message);
      bot.narrate(`Le susurré a ${quien}: "${message}"`);
    },
  },

  {
    name: 'lookAtPlayer',
    description: 'Mira a un jugador a la cara.',
    params: {
      playerName: {type: 'PlayerName', description: 'a quién mirar'},
    },
    timeoutMs: 10000,
    execute: async (bot, {playerName}) => {
      const {entity, name: quien} = findPlayer(bot, playerName);
      if (!entity) throw new Error(`No veo a ${quien}`);
      await bot.lookAt(entity.position.offset(0, 1.6, 0), true);
      bot.narrate(`Miré a ${quien}.`);
    },
  },

  {
    name: 'nodHead',
    description: 'Asiente con la cabeza, como diciendo que sí.',
    params: {},
    timeoutMs: 10000,
    execute: async (bot) => {
      await pitchGesture(bot, 0.5, 2);
      bot.narrate('Asentí con la cabeza.');
    },
  },

  {
    name: 'shakeHead',
    description: 'Niega con la cabeza, como diciendo que no.',
    params: {},
    timeoutMs: 10000,
    execute: async (bot) => {
      // Antes esta acción estaba anidada DENTRO de nodHead por error y era
      // inalcanzable desde el registro.
      const pitch = bot.entity.pitch;
      const base = bot.entity.yaw;
      for (let i = 0; i < 2; i++) {
        bot.checkInterrupt();
        await bot.look(base - 0.5, pitch, true);
        await bot.safeWait(180);
        await bot.look(base + 0.5, pitch, true);
        await bot.safeWait(180);
      }
      await bot.look(base, pitch, true);
      bot.narrate('Negué con la cabeza.');
    },
  },

  {
    name: 'jump',
    description: 'Pega saltitos. Sirve para expresar alegría o llamar la atención.',
    params: {
      times: {type: 'int', domain: [1, 6], default: 2, description: 'cuántos saltos'},
    },
    timeoutMs: 15000,
    execute: async (bot, {times}) => {
      for (let i = 0; i < times; i++) {
        bot.checkInterrupt();
        bot.setControlState('jump', true);
        await bot.safeWait(150);
        bot.setControlState('jump', false);
        await bot.safeWait(250);
      }
      bot.narrate('Pegué unos saltitos.');
    },
  },

  {
    name: 'crouch',
    description:
      'Se agacha y se para varias veces seguidas, a lo tonto. No sirve para ' +
      'nada: es un gesto, para hacerse la graciosa o saludar.',
    params: {
      seconds: {
        type: 'int', domain: [2, 15], default: G.SEGUNDOS,
        description: 'cuántos segundos hacerlo',
      },
    },
    timeoutMs: 20000,
    execute: async (bot, {seconds}) => {
      const hasta = Date.now() + seconds * 1000;
      try {
        while (Date.now() < hasta) {
          bot.checkInterrupt();
          bot.setControlState('sneak', true);
          await bot.safeWait(tramo());
          bot.checkInterrupt();
          bot.setControlState('sneak', false);
          await bot.safeWait(tramo());
        }
      } finally {
        // Sí o sí. Si la interrumpen a mitad de un tramo agachado, sin esto
        // se queda agachada para siempre: `sneak` es un estado que se
        // mantiene hasta que alguien lo apaga, no un movimiento que termina.
        bot.setControlState('sneak', false);
      }
      bot.narrate('Me estuve agachando y parando un rato, por nada.');
    },
  },

  {
    name: 'whoIsNearby',
    description: 'Mira quién está cerca. No hace nada, sólo informa.',
    params: {},
    timeoutMs: 5000,
    execute: async (bot) => {
      const players = nearbyPlayers(bot, NEAR * 2);
      bot.narrate(players.length
        ? `Cerca están: ${players.join(', ')}.`
        : 'No hay nadie cerca.');
    },
  },
];
