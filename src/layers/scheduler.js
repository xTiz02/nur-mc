/**
 * El planificador de capas.
 *
 * Corre las capas que van POR DEBAJO del LLM:
 *
 *   L0 — reflejos vitales. Pueden pisar la acción en curso. No ahogarse, no
 *        quemarse, defenderse, desatascarse.
 *   L1 — micromovimiento social. NUNCA pisa una acción; sólo corre cuando el
 *        slot está libre (o durante acciones que lo permiten explícitamente).
 *
 * Reglas que vienen del diseño y no se negocian:
 *
 *   - Un solo comportamiento activo por tick. Nunca dos reflejos peleándose.
 *   - El orden de registro ES la prioridad.
 *   - `shouldRun` tiene que ser BARATO (<~10 ms): corre en cada tick y
 *     bloquea el bucle. Lo caro va en `run`.
 *   - L1 se aleatoriza. Un gesto con período fijo se lee como un bot.
 */

import config from '../../util/constants.js';
import {StopReason} from '../core/errors.js';

const DEFAULT_INTERVAL_MS = config.LAYERS.TICK_MS;

export class LayerScheduler {
  constructor(bot, slot, {intervalMs = DEFAULT_INTERVAL_MS} = {}) {
    this.bot = bot;
    this.slot = slot;
    this._intervalMs = intervalMs;
    this._behaviors = [];
    this._running = false;
    this._timer = null;

    // Estado social compartido: quién habló recién y quién nos pegó. Lo
    // llenan los listeners de acá y lo leen los comportamientos de L1.
    this.social = {
      lastSpeaker: null,
      lastSpeakerAt: 0,
      lastDamageAt: 0,
    };

    bot.on('chat', (username) => {
      if (username === bot.username) return;
      this.social.lastSpeaker = username;
      this.social.lastSpeakerAt = Date.now();
    });
    bot.on('health', () => {
      this.social.lastDamageAt = Date.now();
    });
  }

  register(behavior) {
    validate(behavior);
    this._behaviors.push({
      layer: 0,
      interrupts: [],
      allowedDuring: [],
      minIntervalMs: 0,
      jitterMs: 0,
      on: true,
      paused: false,
      active: false,
      _nextAt: 0,
      ...behavior,
    });
    return this;
  }

  registerAll(list) {
    for (const b of list) this.register(b);
    return this;
  }

  get(name) {
    return this._behaviors.find(b => b.name === name) || null;
  }

  setEnabled(name, on) {
    const b = this.get(name);
    if (b) b.on = on;
    return this;
  }

  /** Las habilidades silencian comportamientos mientras duran. */
  pause(name) {
    const b = this.get(name);
    if (b) b.paused = true;
  }

  unpause(name) {
    const b = this.get(name);
    if (b) b.paused = false;
  }

  unpauseAll() {
    for (const b of this._behaviors) b.paused = false;
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._loop();
    console.log(`[layers] arrancado con ${this._behaviors.length} comportamiento(s)`);
  }

  stop() {
    this._running = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
  }

  /**
   * Bucle con `setTimeout` encadenado y no `setInterval`: espera a que
   * termine el tick antes de programar el siguiente, así nunca se solapan
   * dos aunque uno tarde de más.
   */
  _loop() {
    if (!this._running) return;
    const started = Date.now();

    this._tick()
      .catch(err => console.error(`[layers] error en el tick: ${err.message}`))
      .finally(() => {
        if (!this._running) return;
        const resto = this._intervalMs - (Date.now() - started);
        this._timer = setTimeout(() => this._loop(), Math.max(resto, 0));
      });
  }

  async _tick() {
    const now = Date.now();
    const ctx = {now, slot: this.slot, scheduler: this, social: this.social};

    for (const b of this._behaviors) {
      if (!b.on || b.paused || b.active) continue;
      if (now < b._nextAt) continue;
      if (!this._puedeCorrer(b)) continue;

      let quiere = false;
      try {
        quiere = await b.shouldRun(this.bot, ctx);
      } catch (err) {
        console.warn(`[layers] ${b.name}.shouldRun falló: ${err.message}`);
        continue;
      }
      if (!quiere) continue;

      await this._ejecutar(b, ctx);

      // Uno solo por tick. Sin esto, dos reflejos se pisan entre sí.
      break;
    }
  }

  _puedeCorrer(b) {
    const label = this.slot.label;

    if (!this.slot.busy) return true;

    if (b.layer === 0) {
      // Un reflejo corre si declara que puede pisar lo que está sonando.
      return b.interrupts.includes('all') || b.interrupts.includes(label);
    }

    // L1 nunca pisa nada. Sólo corre durante acciones que lo permiten —
    // mirar alrededor mientras seguís a alguien está bien; mientras minás
    // se ve roto.
    return b.allowedDuring.includes(label);
  }

  async _ejecutar(b, ctx) {
    b.active = true;
    try {
      if (b.layer === 0 && b.useSlot !== false) {
        // Los reflejos toman el slot: así interrumpen la acción en curso y
        // quedan sujetos a las mismas reglas que todo lo demás.
        await this.slot.run(`mode:${b.name}`, (bot) => b.run(bot, ctx), {
          timeoutMs: b.timeoutMs ?? 15000,
          // Se declara que quien pisa es un reflejo, no una orden. Lo que
          // quedó cortado usa eso para saber que puede retomar: la
          // interrupción fue una emergencia, no un cambio de planes.
          reason: StopReason.REFLEX,
        });
      } else {
        // L1 NO toma el slot. Un saltito no puede bloquear el minado.
        await b.run(this.bot, ctx);
      }
    } catch (err) {
      console.warn(`[layers] ${b.name} falló: ${err.message}`);
    } finally {
      b.active = false;
      b._nextAt = Date.now() + b.minIntervalMs + Math.random() * b.jitterMs;
    }
  }

  /** Para inspeccionar desde consola qué capas hay y en qué estado. */
  docs() {
    return this._behaviors.map(b => {
      const estado = !b.on ? 'apagado' : b.paused ? 'pausado' : 'activo';
      return `L${b.layer} ${b.name} [${estado}] — ${b.description}`;
    }).join('\n');
  }
}

function validate(b) {
  if (!b?.name) throw new Error('el comportamiento necesita un `name`');
  if (!b.description) throw new Error(`'${b.name}' necesita una \`description\``);
  if (typeof b.shouldRun !== 'function') throw new Error(`'${b.name}' necesita \`shouldRun\``);
  if (typeof b.run !== 'function') throw new Error(`'${b.name}' necesita \`run\``);
  if (![0, 1].includes(b.layer ?? 0)) throw new Error(`'${b.name}': layer debe ser 0 o 1`);
}

export {DEFAULT_INTERVAL_MS};
