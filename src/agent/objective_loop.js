import config from '../../util/constants.js';
import registry, {tiempoLimite} from '../action/index.js';
import {parseJsonLoose} from '../llm/llm_client.js';
import {buildOrderPrompt, buildStepPrompt, buildSystemPrompt} from './prompts.js';
import {getWorldState} from './world_state.js';

const A = config.AGENT;

/**
 * L3 — el bucle de objetivo.
 *
 * Esta capa es la dueña de los pasos. Nila manda un objetivo en lenguaje
 * natural; acá se decide paso a paso contra el mundo real y se re-planifica
 * solo cuando algo falla. Nila se entera del resultado, no de cada paso.
 *
 * Salvaguardas (todas aprendidas de Mindcraft):
 *   - N respuestas seguidas sin acción → se apaga solo. Un bot que filosofa
 *     en vez de actuar deja de quemar API.
 *   - Tope de pasos por objetivo.
 *   - N fallos seguidos → abandona y lo reporta.
 */
export class ObjectiveLoop {
  constructor(bot, slot, llm, {onReport = null} = {}) {
    this.bot = bot;
    this.slot = slot;
    this.llm = llm;
    this._onReport = onReport;   // se llama cuando hay algo que contarle a Nila

    this.objective = null;
    this._running = false;
    this._history = [];
    this._recentObjectives = [];
    this._recentSeq = 0;
    this._lastResult = null;
    this._lastImpossible = null;
    this._systemPrompt = buildSystemPrompt();
    // Generación del bucle. Sin esto, al reemplazar un objetivo el bucle
    // viejo seguía vivo junto al nuevo: `clearObjective` baja `_running` pero
    // `setObjective` lo vuelve a subir antes de que el viejo alcance a
    // chequearlo, así que su `while` lo veía en true y seguía girando.
    this._gen = 0;
  }

  get active() {
    return this._running;
  }

  /** Estado que se sube a Nila dentro del <ENVIRONMENT>. */
  snapshot() {
    return {
      objetivo: this.objective,
      activo: this._running,
      pasos: this._history.map(h => ({accion: h.accion, resultado: h.resultado})),
      recientes: this._recentObjectives.map(o => ({
        seq: o.seq,
        objetivo: o.objetivo,
        estado: o.estado,
        mensaje: o.mensaje,
        pasos: o.pasosCount,
        timestamp: o.timestamp,
        hace: Math.round((Date.now() - o.timestamp) / 1000),
      })),
    };
  }

  // ── API que usa Nila ──────────────────────────────────────────────────────

  /**
   * Fija el objetivo. Singleton: uno nuevo reemplaza al anterior, y eso es
   * algo que Nila puede narrar ("bueno, dejo la casa, vamos a la cueva").
   */
  async setObjective(text, {reiniciar = false} = {}) {
    const nuevo = String(text || '').trim();
    if (!nuevo) return;

    // IDEMPOTENTE. Nila re-emite el objetivo activo en casi todos sus turnos
    // ("sigo con lo mismo"), y tratar eso como un reemplazo era catastrófico:
    // interrumpía la acción en curso, el bucle re-decidía, veía que ya estaba
    // haciéndolo y reportaba "cumplido", lo que le generaba otro turno a Nila,
    // que volvía a mandar el mismo objetivo. Bucle infinito por un no-op.
    //
    // EXCEPCIÓN: `reiniciar`. Si el objetivo llega porque una persona dijo
    // que NO está pasando ("no me estás seguiendo"), ignorarlo por repetido
    // sería tragarse la corrección. Ahí se arranca de cero aunque el texto
    // sea idéntico: el estado interno decía que iba bien y el humano, que
    // está mirando el juego, dice que no.
    if (this._running && mismoObjetivo(this.objective, nuevo) && !reiniciar) {
      console.log(`[L3] ya estoy en "${nuevo}", sigo con lo mío`);
      return;
    }
    if (reiniciar && this._running && mismoObjetivo(this.objective, nuevo)) {
      console.log(`[L3] reinicio forzado de "${nuevo}" (alguien dijo que no estaba pasando)`);
      await this.clearObjective({silent: true});
    }

    if (!reiniciar && this._esFalloRepetidoEnSitio(nuevo)) {
      const prev = this._lastImpossible;
      const msg = `Ya intenté "${nuevo}" aquí hace un momento y falló (${prev.mensaje}). Movete de zona, pedí ayuda o cambiá de objetivo.`;
      console.log(`[L3] corto repetición inmediata en mismo sitio para "${nuevo}"`);
      this._recordRecent(nuevo, 'objetivo_imposible', prev.mensaje);
      this._onReport?.({tipo: 'objetivo_imposible', mensaje: msg, objetivo: nuevo});
      return;
    }

    if (this._running) {
      // NO se reporta el reemplazo. El único que fija objetivos es Nila, así
      // que avisarle sería contarle algo que acaba de hacer ella, y ese eco
      // le genera otro turno.
      console.log(`[L3] reemplazo: "${this.objective}" → "${nuevo}"`);
      this._recordRecent(this.objective, 'reemplazado', `Reemplazado por "${nuevo}".`);
      await this.clearObjective({silent: true});
    }

    const gen = ++this._gen;
    this.objective = nuevo;
    this._history = [];
    this._lastResult = null;
    this._running = true;

    console.log(`[L3] objetivo: ${nuevo}`);
    this._loop(gen).catch(err => {
      console.error(`[L3] el bucle murió: ${err.message}`);
      if (gen === this._gen) this._running = false;
    });
  }

  async clearObjective({silent = false} = {}) {
    if (!this._running && !this.objective) return;
    this._running = false;
    const anterior = this.objective;
    if (anterior) {
      this._recordRecent(anterior, 'cancelado', `Cancelado antes de terminar.`);
    }
    this.objective = null;
    await this.slot.stop();
    if (!silent && anterior) {
      this._report('objetivo_cancelado', `Dejé de intentar "${anterior}".`);
    }
  }

  /**
   * Orden directa e inmediata. Pisa lo que esté haciendo, ejecuta UNA acción
   * y devuelve el control al objetivo si había uno.
   */
  async order(text) {
    const userPrompt = buildOrderPrompt({order: text, bot: this.bot});
    const raw = await this.llm.complete({
      systemPrompt: this._systemPrompt,
      userPrompt,
      jsonOutput: true,
    });
    this._logLlmExchange({
      kind: 'orden',
      systemPrompt: this._systemPrompt,
      userPrompt,
      response: raw,
    });

    const decision = parseJsonLoose(raw);
    if (!decision) {
      this._report('orden_incomprendida', `No entendí qué hacer con "${text}".`);
      return null;
    }
    if (!decision.accion) {
      this._report('orden_imposible', decision.motivo || `No puedo hacer eso.`);
      return null;
    }

    return this._runAction(decision.accion);
  }

  stop() {
    this._running = false;
  }

  // ── Internos ──────────────────────────────────────────────────────────────

  async _loop(gen) {
    let pasos = 0;
    let sinAccion = 0;
    let errores = 0;
    let ultimaEtiquetaOk = null;
    const hechasUnaVez = new Set();

    // `gen !== this._gen` significa que otro objetivo tomó el control: este
    // bucle es el viejo y tiene que morirse sin tocar nada.
    while (this._running && this.objective && gen === this._gen) {
      if (pasos++ >= A.MAX_STEPS) {
        this._report('objetivo_agotado',
          `Le di muchas vueltas a "${this.objective}" y no salió. Lo dejo.`);
        break;
      }

      this._logContexto(pasos);

      const userPrompt = buildStepPrompt({
        objective: this.objective,
        bot: this.bot,
        history: this._history.slice(-A.HISTORY_SIZE),
        lastResult: this._lastResult,
      });
      const raw = await this.llm.complete({
        systemPrompt: this._systemPrompt,
        userPrompt,
        jsonOutput: true,
      });
      this._logLlmExchange({
        kind: `paso ${pasos}`,
        systemPrompt: this._systemPrompt,
        userPrompt,
        response: raw,
      });

      if (!this._running || gen !== this._gen) break;   // la cancelaron o la reemplazaron mientras pensaba

      const decision = parseJsonLoose(raw);
      if (!decision) {
        // Respuesta vacía o rota. Pasa; se cuenta como turno sin acción para
        // que no gire para siempre contra un modelo que no responde.
        console.warn('[L3] respuesta del modelo ilegible');
        if (++sinAccion >= A.MAX_NO_ACTION) {
          this._report('objetivo_abandonado', `Me trabé pensando en "${this.objective}".`);
          break;
        }
        await this._pausa();
        continue;
      }

      if (decision.razonamiento) console.log(`[L3]    piensa: ${decision.razonamiento}`);
      if (decision.accion?.nombre) {
        console.log(`[L3]    → ${decision.accion.nombre}(${JSON.stringify(decision.accion.args || {})})`);
      }

      if (decision.listo) {
        this._report('objetivo_cumplido', `Listo: ${this.objective}.`);
        break;
      }

      if (decision.abandonar) {
        this._report('objetivo_imposible',
          decision.motivo || `No puedo con "${this.objective}".`);
        break;
      }

      // Validación preventiva: El agente de Minecraft NO tiene permitido usar chat ni whisper.
      if (decision.accion?.nombre === 'chat' || decision.accion?.nombre === 'whisper') {
        console.warn(`[L3] Acción prohibida "${decision.accion.nombre}": el actuador motriz no puede hablar ni chatear.`);
        this._report('objetivo_imposible',
          `El agente de Minecraft no puede hablar ni hacerse pasar por Nila. Como faltan materiales o asistencia para "${this.objective}", se termina el objetivo para que Nila lo decida.`);
        break;
      }

      // Bloquear esperas pasivas (ej: "esperando a que Piero me dé madera")
      if (/esperando|esperar|a que .* me (de|dé)|a que me pasen/i.test(decision.razonamiento || '')) {
        console.warn(`[L3] Espera pasiva bloqueada: "${decision.razonamiento}"`);
        this._report('objetivo_imposible',
          decision.motivo || `No se puede avanzar con "${this.objective}" sin los materiales necesarios. Se cancela el objetivo para que Nila decida.`);
        break;
      }

      if (!decision.accion?.nombre) {
        if (++sinAccion >= A.MAX_NO_ACTION) {
          this._report('objetivo_abandonado',
            `Estuve dando vueltas con "${this.objective}" sin hacer nada. Lo dejo.`);
          break;
        }
        await this._pausa();
        continue;
      }
      sinAccion = 0;

      const nombreAccion = decision.accion?.nombre;

      // Validación preventiva de `explore`: sólo se permite si Nila pidió
      // explícitamente explorar/moverse de zona, nunca tras faltar algo ni
      // más de una vez por objetivo.
      if (nombreAccion === 'explore') {
        const permiteExplorar = /\b(explor|camin|alej|recorr|otra zona|moverse lejos|salir\b.*(?:cueva|superficie|afuera)|subir\b.*(?:superficie|arriba)|ir\s+(?:al|hacia)\s+(?:norte|sur|este|oeste|arriba|afuera|superficie))/i
          .test(this.objective || '');
        const faltaAlgo = /no veo a|demasiado lejos|no est[aá] cerca|no encontr[eé] ning[uú]n|no hay ning[uú]n/i
          .test(this._lastResult || '');
        if (!permiteExplorar || faltaAlgo || hechasUnaVez.has('explore')) {
          this._report(
            hechasUnaVez.has('explore') ? 'objetivo_cumplido' : 'objetivo_imposible',
            hechasUnaVez.has('explore')
              ? (this._lastResult || `Listo: ${this.objective}.`)
              : (this._lastResult || `No puedo explorar por cuenta propia con "${this.objective}". Abandono para que Nila decida.`),
          );
          break;
        }
      }

      // Evitar picar/recolectar en bucle o repetir idéntica acción ya cumplida.
      const propuestaEtiqueta = `${nombreAccion}(${JSON.stringify(decision.accion?.args || {})})`;
      if (
        (ACCIONES_UNA_VEZ.has(nombreAccion) && hechasUnaVez.has(nombreAccion)) ||
        (ultimaEtiquetaOk && propuestaEtiqueta === ultimaEtiquetaOk)
      ) {
        this._report('objetivo_cumplido', this._lastResult || `Listo: ${this.objective}.`);
        break;
      }

      const salida = await this._runAction(decision.accion);
      this._lastResult = salida.texto;
      this._history.push({accion: salida.etiqueta, resultado: salida.texto});

      // Que la interrumpan no cuenta como fallo: significa que algo más
      // importante pasó (un reflejo, una orden de Nila).
      if (salida.status === 'interrupted') {
        ultimaEtiquetaOk = null;
        await this._pausa();
        continue;
      }

      if (salida.status === 'ok') {
        ultimaEtiquetaOk = salida.etiqueta;
        if (ACCIONES_UNA_VEZ.has(nombreAccion)) {
          hechasUnaVez.add(nombreAccion);
          // Explorar siempre cierra tras 1 ejecución. Picar/recolectar también
          // cierran directo si el objetivo no pide encadenar crafteo/entrega.
          const tienePasoPosterior = /\b(dar|d[aá]rs|entreg|llev|crafte|hac|hag|fabri|fund|cocin|horne|pon|coloc|constru|escrib|equip|dorm)/i
            .test(this.objective || '');
          if (nombreAccion === 'explore' || !tienePasoPosterior) {
            this._report('objetivo_cumplido', salida.texto || `Listo: ${this.objective}.`);
            break;
          }
        }
      } else {
        ultimaEtiquetaOk = null;
      }

      // Si una acción orientada a un jugador falla porque no está cargado o está demasiado lejos,
      // no tiene sentido vagar o reintentar en bucle: se informa de inmediato a Nila.
      if (salida.status !== 'ok' && /no veo a .* por ac[aá]|est[aá] demasiado lejos/i.test(salida.texto)) {
        this._report('objetivo_imposible', salida.texto);
        break;
      }

      // Si una acción falla porque no encontró el bloque/material en el radio local,
      // se frena inmediatamente y se notifica a Nila sin forzar al avatar a explorar a ciegas.
      if (salida.status !== 'ok' && /no encontr[eé] ning[uú]n .* cerca|no hay ning[uú]n .* en/i.test(salida.texto)) {
        this._report('objetivo_imposible', salida.texto);
        break;
      }

      errores = salida.status === 'ok' ? 0 : errores + 1;
      if (errores >= A.MAX_ERRORS) {
        this._report('objetivo_trabado',
          `Vengo fallando seguido con "${this.objective}". Lo dejo por ahora.`);
        break;
      }

      await this._pausa();
    }

    // Sólo el bucle vigente puede declarar que no hay objetivo. Si esto es
    // un bucle viejo saliendo, dejarlo limpiar borraría el objetivo nuevo.
    if (gen === this._gen) {
      this._running = false;
      this.objective = null;
    }
  }

  /**
   * Valida y ejecuta una acción propuesta por el modelo.
   *
   * Los errores de validación vuelven como texto legible y entran al
   * historial: el error ES la señal para que el modelo se corrija en el
   * turno siguiente.
   */
  async _runAction(propuesta) {
    const nombre = propuesta?.nombre;
    const args = propuesta?.args || {};
    const etiqueta = `${nombre}(${JSON.stringify(args)})`;

    const action = registry.get(nombre);
    if (!action) {
      const texto = `La acción "${nombre}" no existe.`;
      console.warn(`[L3] ${texto}`);
      return {status: 'error', texto, etiqueta};
    }

    const check = registry.validate(nombre, args);
    if (!check.ok) {
      const texto = `Argumentos mal: ${check.errors.join('; ')}`;
      console.warn(`[L3] ${nombre}: ${texto}`);
      return {status: 'error', texto, etiqueta};
    }

    const outcome = await this.slot.run(
      `action:${nombre}`,
      (bot) => action.execute(bot, check.args),
      {timeoutMs: tiempoLimite(action)},
    );

    let texto;
    if (outcome.status === 'interrupted') {
      const detalle = outcome.narration ? ` (${outcome.narration})` : '';
      texto = `Acción interrumpida antes de terminar por ${outcome.reason || 'un evento del juego'}${detalle}. NO des por hecho que se completó.`;
    } else {
      texto = outcome.error
        ? `Falló: ${outcome.error}`
        : (outcome.narration || `${nombre} terminó.`);
    }

    if (outcome.error) {
      console.error(`[L3] ${nombre} stack de error:\n${outcome.errorStack || '(sin stack disponible)'}`);
    }
    console.log(`[L3] ${nombre} → ${outcome.status}: ${texto.split('\n')[0]}`);
    return {status: outcome.status, texto, etiqueta, outcome};
  }

  /**
   * Lo relevante del prompt que se le va a mandar al modelo, en pocas líneas.
   *
   * El prompt entero son miles de caracteres y volcarlo tapa todo lo demás.
   * Lo que hace falta para depurar es: qué está persiguiendo, cómo ve el
   * mundo y qué pasó en el paso anterior — que es exactamente lo que hace
   * que elija una acción u otra.
   */
  _logContexto(paso) {
    try {
      const w = getWorldState(this.bot);
      const inv = Object.entries(w.inventario || {})
        .sort((a, b) => b[1] - a[1]).slice(0, 6)
        .map(([k, v]) => `${v} ${k}`).join(', ') || 'vacío';
      const jugadores = (w.jugadores || [])
        .map(p => `${p.nombre}(${p.distancia})`).join(' ') || '-';
      const criaturas = (w.entidades || []).slice(0, 4)
        .map(e => `${e.nombre}(${e.distancia})`).join(' ') || '-';

      console.log(`[L3] ── paso ${paso} ─ objetivo: ${this.objective}`);
      console.log(`[L3]    yo: vida ${w.vida}/20 · comida ${w.comida}/20 · ${w.momento} · en mano ${w.enLaMano || 'nada'}`);
      console.log(`[L3]    jugadores: ${jugadores} · criaturas: ${criaturas}`);
      console.log(`[L3]    bloques: ${(w.bloques || []).slice(0, 8).join(', ') || '-'}`);
      console.log(`[L3]    inventario: ${inv}`);
      if (this._lastResult) {
        console.log(`[L3]    último paso: ${unaLinea(this._lastResult)}`);
      }
    } catch (err) {
      console.warn(`[L3] no pude loguear el contexto: ${err.message}`);
    }
  }

  _logLlmExchange({kind, systemPrompt, userPrompt, response}) {
    console.log(`[L3] ┌─ LLM ${kind} ─────────────────────────────────────────`);
    console.log('[L3] system prompt completo:');
    // console.log(systemPrompt);
    console.log('[L3] user prompt completo:');
    console.log(userPrompt);
    console.log('[L3] respuesta completa:');
    console.log(response || '(vacía)');
    console.log('[L3] └─ fin LLM ─────────────────────────────────────────────');
  }

  _pausa() {
    return new Promise(r => setTimeout(r, A.DECISION_INTERVAL_MS));
  }

  /** Lo único que sube a Nila: hitos, no cada paso. */
  _report(tipo, mensaje) {
    console.log(`[L3→Nila] ${tipo}: ${mensaje}`);
    if (this.objective) {
      this._recordRecent(this.objective, tipo, mensaje);
      if (tipo === 'objetivo_imposible' || tipo === 'objetivo_trabado') {
        this._lastImpossible = {
          objective: this.objective,
          mensaje: String(mensaje || ''),
          pos: this.bot?.entity?.position?.clone?.() || null,
          invSig: inventorySignature(this.bot),
          at: Date.now(),
        };
      } else if (tipo === 'objetivo_cumplido') {
        this._lastImpossible = null;
      }
    }
    if (this._onReport) {
      try {
        this._onReport({tipo, mensaje, objetivo: this.objective});
      } catch (err) {
        console.warn(`[L3] el reporte falló: ${err.message}`);
      }
    }
  }

  _esFalloRepetidoEnSitio(nuevo) {
    const prev = this._lastImpossible;
    if (!prev) return false;
    if ((Date.now() - prev.at) > 30000) return false;
    if (!mismoObjetivo(nuevo, prev.objective)) return false;
    if (inventorySignature(this.bot) !== prev.invSig) return false;
    const posActual = this.bot?.entity?.position;
    if (prev.pos && posActual && typeof posActual.distanceTo === 'function') {
      if (posActual.distanceTo(prev.pos) >= 8) return false;
    }
    return true;
  }

  _recordRecent(objetivo, estado, mensaje) {
    const obj = String(objetivo || '').trim();
    if (!obj) return;
    const primer = this._recentObjectives[0];
    if (primer && primer.objetivo === obj && primer.estado === estado) {
      return;
    }
    this._recentObjectives.unshift({
      seq: ++this._recentSeq,
      objetivo: obj,
      estado: estado || 'finalizado',
      mensaje: mensaje || '',
      pasosCount: this._history.length,
      timestamp: Date.now(),
    });
    if (this._recentObjectives.length > 15) {
      this._recentObjectives.pop();
    }
  }
}

const ACCIONES_UNA_VEZ = new Set(['explore', 'mineBlock', 'collectNearby', 'pickupDrop']);

/**
 * ¿Es el mismo objetivo? Comparación laxa: el LLM escribe "Seguir a Piero" y
 * "seguir a piero " en turnos distintos queriendo decir lo mismo.
 */
function mismoObjetivo(a, b) {
  const norm = (s) => String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return norm(a) === norm(b);
}

/** Aplasta una narración multilínea para que entre en una línea de log. */
function unaLinea(texto, max = 120) {
  const t = String(texto).split('\n').map(l => l.trim()).filter(Boolean).join(' · ');
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function inventorySignature(bot) {
  const items = bot?.inventory?.items?.() || [];
  if (!items.length) return '';
  const counts = new Map();
  for (const it of items) {
    counts.set(it.name, (counts.get(it.name) || 0) + (it.count || 0));
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
}
