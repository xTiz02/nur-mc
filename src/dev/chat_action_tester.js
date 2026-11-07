import registry, {tiempoLimite} from '../action/index.js';

const PREFIX = '!testaccion';
const MAX_CHAT_LENGTH = 240;
const SOCIAL_ACTIONS = [
  'chat', 'whisper', 'lookAtPlayer', 'nodHead', 'shakeHead',
  'jump', 'crouch', 'placeSign', 'whoIsNearby',
];

/**
 * Ejecuta una acción registrada directamente desde el chat, sin LLM ni L3.
 *
 * Sintaxis:
 *   !testaccion lista
 *   !testaccion ayuda
 *   !testaccion mineBlock {"blockType":"dirt","count":1}
 */
export function installChatActionTester(bot, slot, {users = null} = {}) {
  const allowed = users && users.length ? new Set(users) : null;
  let running = false;

  const onChat = async (username, message) => {
    if (username === bot.username || !message?.startsWith(PREFIX)) return;
    if (allowed && !allowed.has(username)) return;

    const command = parseCommand(message);
    if (!command) {
      send(bot, 'Uso: !testaccion <accion> <JSON de parametros>');
      return;
    }

    if (command.name === 'ayuda') {
      send(bot, 'Usa !testaccion lista, !testaccion social o !testaccion mineBlock {"blockType":"dirt","count":1}');
      return;
    }
    if (command.name === 'lista') {
      sendActionList(bot, registry.names());
      return;
    }
    if (command.name === 'social') {
      sendActionList(bot, registry.names().filter(name => SOCIAL_ACTIONS.includes(name)));
      return;
    }
    const actionName = resolveActionName(command.name);
    if (!actionName) {
      send(bot, `Acción desconocida: ${command.name}. Usa !testaccion lista`);
      return;
    }

    function sendActionList(bot, names) {
      const ordered = [
        ...SOCIAL_ACTIONS.filter(name => names.includes(name)),
        ...names.filter(name => !SOCIAL_ACTIONS.includes(name)),
      ];
      const prefix = 'Acciones: ';
      let message = prefix;
      for (const name of ordered) {
        const addition = message === prefix ? name : `, ${name}`;
        if ((message + addition).length > MAX_CHAT_LENGTH) {
          send(bot, message);
          message = name;
        } else {
          message += addition;
        }
      }
      if (message !== prefix) send(bot, message);
    }
    if (running || slot.busy) {
      send(bot, 'Ya hay una acción en ejecución; espera a que termine.');
      return;
    }

    const check = registry.validate(actionName, command.args);
    if (!check.ok) {
      send(bot, `Parámetros inválidos: ${check.errors.join('; ')}`);
      return;
    }
    for (const note of check.notes) {
      console.log(`[chat-test] ${actionName}: ${note}`);
    }

    running = true;
    const monitor = startMemoryMonitor();
    send(bot, `Probando ${actionName}...`);
    console.log(`[chat-test] ${username} → ${actionName}(${JSON.stringify(check.args)})`);

    try {
      const result = await slot.run(
        `chat-test:${actionName}`,
        (actionBot) => registry.get(actionName).execute(actionBot, check.args),
        {timeoutMs: tiempoLimite(registry.get(actionName))},
      );
      const memory = formatMemoryDelta(monitor.finish());
      const detail = result.error ? ` ${result.error}` : '';
      if (result.errorStack) {
        console.error(`[chat-test] ${actionName} stack:\n${result.errorStack}`);
      }
      console.log(`[chat-test] ${actionName} resultado=${result.status}.${detail} ${memory}`);
      send(bot, `${actionName}: ${result.status}.${detail} ${memory}`);
    } catch (err) {
      const memory = formatMemoryDelta(monitor.finish());
      console.error(`[chat-test] ${actionName} error: ${err.stack || err.message}`);
      send(bot, `${actionName}: error ${err.message}. ${memory}`);
    } finally {
      running = false;
    }
  };

  bot.on('chat', onChat);
  return () => bot.off('chat', onChat);
}

function parseCommand(message) {
  const rest = message.slice(PREFIX.length).trim();
  if (!rest) return null;
  const split = rest.search(/\s/);
  if (split < 0) return {name: rest, args: {}};

  const name = rest.slice(0, split).trim();
  const rawArgs = rest.slice(split).trim();
  if (!rawArgs) return {name, args: {}};
  try {
    const args = JSON.parse(rawArgs);
    if (!args || Array.isArray(args) || typeof args !== 'object') return null;
    return {name, args};
  } catch {
    return null;
  }
}

function resolveActionName(name) {
  const normalized = String(name).toLowerCase();
  return registry.names().find(candidate => candidate.toLowerCase() === normalized) || null;
}

function memorySnapshot() {
  const memory = process.memoryUsage();
  return {
    heapUsed: memory.heapUsed,
    rss: memory.rss,
  };
}

function startMemoryMonitor() {
  const before = memorySnapshot();
  let peak = before;
  const timer = setInterval(() => {
    const current = memorySnapshot();
    peak = {
      heapUsed: Math.max(peak.heapUsed, current.heapUsed),
      rss: Math.max(peak.rss, current.rss),
    };
  }, 100);

  return {
    finish() {
      clearInterval(timer);
      const after = memorySnapshot();
      peak = {
        heapUsed: Math.max(peak.heapUsed, after.heapUsed),
        rss: Math.max(peak.rss, after.rss),
      };
      return {before, peak, after};
    },
  };
}

function formatMemoryDelta({before, peak, after}) {
  const heap = toMb(peak.heapUsed - before.heapUsed);
  const rss = toMb(peak.rss - before.rss);
  const finalHeap = toMb(after.heapUsed - before.heapUsed);
  const finalRss = toMb(after.rss - before.rss);
  const peakValue = Math.max(heap, rss);
  const level = peakValue < 5
    ? 'muy bajo'
    : peakValue < 25
      ? 'normal'
      : peakValue < 100
        ? 'alto'
        : 'muy alto';
  return `RAM ${level} (pico heap ${signed(heap)} MB, RSS ${signed(rss)} MB; ` +
    `final heap ${signed(finalHeap)} MB, RSS ${signed(finalRss)} MB)`;
}

function toMb(bytes) {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

function signed(value) {
  return value >= 0 ? `+${value}` : `${value}`;
}

function send(bot, message) {
  bot.chat(message.slice(0, MAX_CHAT_LENGTH));
}


/*

!testaccion mineBlock {"blockType":"dirt","count":1}
!testaccion goToPlayer {"playerName":"Piero","distance":2}
!testaccion craftItem {"itemName":"wooden_pickaxe"}
!testaccion attackPlayerMode {"playerName":"Piero","mode":"joke"}
*/