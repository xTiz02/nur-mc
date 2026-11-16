import config from '../../../util/constants.js';
import {NEAR, findPlayer, formatCoords, nearbyPlayers} from './_helpers.js';
import {ponerBloque} from './_skills.js';

const G = config.GESTOS.AGACHARSE;
const C = config.GESTOS.CARTEL;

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

/**
 * Reparte un texto en las líneas de un cartel, cortando por palabras.
 *
 * Corta acá y no en `updateSign` a propósito. mineflayer valida contra el
 * límite del protocolo (45 por línea) y contra 4 líneas, pero cuando algo no
 * pasa **no tira**: hace `bot.emit('error', ...)` y se va sin escribir nada.
 * Un `error` sin handler tumba el proceso, y en el mejor caso el cartel queda
 * puesto y en blanco. Acá el texto entra siempre, aunque sea recortado.
 *
 * Lo que sobra se pierde, y eso está bien: el que narra devuelve lo que quedó
 * escrito de verdad, así que si se cortó, Nila lo ve y puede hacer un chiste
 * con eso en vez de creer que escribió un párrafo.
 */
function repartirEnLineas(texto) {
  const lineas = [];
  let actual = '';

  const cerrar = () => {
    if (actual) lineas.push(actual);
    actual = '';
  };

  for (let palabra of String(texto).trim().split(/\s+/).filter(Boolean)) {
    // Una palabra más larga que el cartel entero no se puede acomodar: se
    // parte a lo bruto, que es lo que hace el juego al dibujarla.
    while (palabra.length > C.ANCHO) {
      cerrar();
      lineas.push(palabra.slice(0, C.ANCHO));
      palabra = palabra.slice(C.ANCHO);
      if (lineas.length >= C.LINEAS) return lineas.slice(0, C.LINEAS);
    }
    if (!actual) actual = palabra;
    else if (actual.length + 1 + palabra.length <= C.ANCHO) actual += ` ${palabra}`;
    else {
      cerrar();
      actual = palabra;
    }
    if (lineas.length >= C.LINEAS) return lineas.slice(0, C.LINEAS);
  }
  cerrar();
  return lineas.slice(0, C.LINEAS);
}

export default [
  {
    name: 'chat',
    description: 'Dice algo por el chat público de Minecraft.',
    allowInVehicle: true,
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
    allowInVehicle: true,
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
    allowInVehicle: true,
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
    allowInVehicle: true,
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
    allowInVehicle: true,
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
    name: 'placeSign',
    description:
      'Pone un cartel del inventario en el suelo al lado suyo y le escribe ' +
      'algo. Necesita tener carteles encima; no los fabrica. Entra poco: ' +
      '4 líneas de unos 15 caracteres.',
    params: {
      text: {type: 'string', description: 'qué escribir en el cartel'},
    },
    timeoutMs: 60000,
    execute: async (bot, {text}) => {
      const lineas = repartirEnLineas(text);
      if (!lineas.length) throw new Error('No me dijiste qué escribir');

      // Los colgantes terminan en `_sign` igual que los normales, pero van
      // agarrados de un techo. `ponerBloque` busca un hueco con piso, así que
      // con uno de ésos la colocación falla y el motivo no se entendería.
      const item = bot.inventory.items().find(
        i => i.name.endsWith('_sign') && !i.name.endsWith('_hanging_sign'),
      );
      if (!item) throw new Error('No tengo ningún cartel en el inventario');

      const puesto = await ponerBloque(bot, item.name);
      // El servidor tiene que registrar el block entity antes de aceptar el
      // texto: `update_sign` sobre un cartel que todavía no existe se descarta
      // en silencio y queda un cartel en blanco.
      await bot.safeWait(C.ESPERA_MS);

      const cartel = bot.blockAt(puesto.position);
      if (!cartel?.name.endsWith('_sign')) {
        throw new Error('Puse el cartel pero no lo encuentro para escribirle');
      }
      bot.updateSign(cartel, lineas.join('\n'));
      bot.narrate(`Puse un ${item.name} en ${formatCoords(puesto.position)} que dice "${lineas.join(' / ')}".`);
    },
  },

  {
    name: 'whoIsNearby',
    description: 'Mira quién está cerca. No hace nada, sólo informa.',
    allowInVehicle: true,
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
