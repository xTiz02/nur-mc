import config from './constants.js';

/**
 * Traduce nombres de Discord a nombres de Minecraft.
 *
 * La misma persona se llama distinto en cada lado: en Discord es `Piero02` y
 * en el servidor es `Piero`. Nila conoce a la gente por su nombre de Discord
 * — es el que escucha, el que está en sus recuerdos y el que aparece en los
 * perfiles — así que cuando pide "seguir a Piero02" manda ese.
 *
 * La traducción vive acá y no en Nila a propósito: quién es quién dentro del
 * servidor es conocimiento DEL SERVIDOR. Nila no tiene por qué saber que
 * existen dos nombres, y si mañana se juega en otro server con otros nicks se
 * cambia este archivo y nada más.
 *
 * El orden de resolución va de lo más confiable a lo más flexible:
 *
 *   1. Alias explícito de `PLAYER_ALIASES`.
 *   2. Coincidencia exacta con alguien conectado.
 *   3. Coincidencia sin distinguir mayúsculas.
 *   4. Prefijo: `Piero02` → `Piero` cuando el de Discord trae números pegados.
 *
 * Si nada engancha se devuelve el nombre tal cual vino. No se inventa: la
 * acción va a fallar con "No veo a X por acá", que es un error legible que el
 * agente puede usar para corregirse.
 */

/** Índice alias→minecraft, en minúsculas, armado una sola vez. */
const ALIAS = new Map(
  Object.entries(config.PLAYER_ALIASES || {})
    .map(([discord, minecraft]) => [discord.toLowerCase(), minecraft]),
);

export function resolvePlayerName(bot, raw) {
  const nombre = String(raw || '').trim();
  if (!nombre) return nombre;

  const alias = ALIAS.get(nombre.toLowerCase());
  if (alias) return alias;

  // Sin bot (validación antes del login) se devuelve lo que vino: la
  // existencia se chequea al ejecutar, que es cuando hay mundo.
  const conectados = bot?.players ? Object.keys(bot.players) : [];
  if (conectados.length === 0) return nombre;

  if (conectados.includes(nombre)) return nombre;

  const bajo = nombre.toLowerCase();
  const porCase = conectados.find(p => p.toLowerCase() === bajo);
  if (porCase) return porCase;

  // `Piero02` → `Piero`. Se exige 3+ caracteres para no matchear cualquier
  // cosa con un nick corto.
  const porPrefijo = conectados.find(p => {
    const pb = p.toLowerCase();
    return pb.length >= 3 && (bajo.startsWith(pb) || pb.startsWith(bajo));
  });
  if (porPrefijo) return porPrefijo;

  return nombre;
}

/** Al revés: de nombre de Minecraft al de Discord, para lo que sube a Nila. */
export function toDiscordName(minecraftName) {
  const nombre = String(minecraftName || '').trim();
  for (const [discord, mc] of Object.entries(config.PLAYER_ALIASES || {})) {
    if (mc.toLowerCase() === nombre.toLowerCase()) return discord;
  }
  return nombre;
}

export default resolvePlayerName;
