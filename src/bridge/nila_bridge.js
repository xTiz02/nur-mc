import {io} from 'socket.io-client';
import config from '../../util/constants.js';
import {resolvePlayerName} from '../../util/player_names.js';
import {assertCanExecuteInVehicle} from '../../util/vehicle.js';
import registry, {tiempoLimite} from '../action/index.js';
import {getWorldState} from '../agent/world_state.js';
import {StopReason} from '../core/errors.js';
import {enemigoCerca} from '../layers/threat.js';

const RE = config.REANUDACION;

/**
 * Puente con Nila.
 *
 * El agente de Minecraft es CLIENTE; Nila levanta el servidor. Si Nila no
 * está, el agente sigue jugando igual — reconecta solo y nada se rompe.
 *
 * Protocolo (§5 del diseño):
 *
 *   Nila → agente      mc:set_objective | mc:clear_objective | mc:order | mc:stop
 *                      mc:get_environment
 *   agente → Nila      mc:ready | mc:environment | mc:event
 *
 * El estado del mundo va por PULL: se manda cuando Nila lo pide, no en un
 * bucle. Un push periódico le inundaría el contexto y además obligaría a
 * consumir observaciones que otro puede necesitar.
 */
export class NilaBridge {
  constructor(bot, slot, loop) {
    this.bot = bot;
    this.slot = slot;
    this.loop = loop;
    this.socket = null;
    this.conectado = false;
    // Habilidad directa que un reflejo cortó y que hay que retomar. Una sola:
    // ver `_programarReanudacion`.
    this._pendiente = null;
  }

  connect() {
    const url = `http://${config.PYTHON_AGENT_HOST}:${config.PYTHON_AGENT_PORT}`;
    console.log(`[nila] conectando a ${url}...`);

    this.socket = io(url, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 5000,
    });

    this.socket.on('connect', () => {
      this.conectado = true;
      console.log('[nila] conectado');
      this.socket.emit('mc:ready', {
        bot: this.bot.username,
        acciones: this.loop ? undefined : 0,
      });
    });

    this.socket.on('disconnect', (motivo) => {
      this.conectado = false;
      console.log(`[nila] desconectado: ${motivo}`);
    });

    this.socket.on('connect_error', () => {
      // Silencioso a propósito: si Nila no está levantada, esto dispararía
      // cada 5 segundos y taparía todo lo demás en consola.
    });

    // ── Nila → agente ──────────────────────────────────────────────────────

    this.socket.on('mc:set_objective', async (data) => {
      const objetivo = data?.objetivo;
      if (!objetivo) return;
      const reiniciar = !!data?.reiniciar;
      console.log(`[nila→mc] objetivo: ${objetivo}${reiniciar ? ' (reinicio)' : ''}`);
      // Un objetivo nuevo también entierra la habilidad que quedó a medias:
      // decidió hacer otra cosa.
      this.olvidarPendiente();
      await this.loop.setObjective(objetivo, {reiniciar});
    });

    this.socket.on('mc:clear_objective', async () => {
      console.log('[nila→mc] cancelar objetivo');
      this.olvidarPendiente();
      // Silencioso: la única que cancela es Nila, así que reportarle
      // "objetivo_cancelado" sería contarle algo que acaba de hacer ella, y
      // ese eco le genera otro turno. Mismo caso que el reemplazo.
      await this.loop.clearObjective({silent: true});
    });

    this.socket.on('mc:order', async (data) => {
      const orden = data?.orden;
      if (!orden) return;
      console.log(`[nila→mc] orden: ${orden}`);
      await this.loop.order(orden);
    });

    this.socket.on('mc:stop', async () => {
      console.log('[nila→mc] parar todo (mc_force_stop)');
      this.olvidarPendiente();
      await this.loop.clearObjective();
      await this.slot.stop();
      try {
        this.bot.clearControlStates?.();
        this.bot.pathfinder?.stop?.();
        this.bot.pathfinder?.setGoal?.(null);
      } catch (err) {
        console.warn(`[mc:stop] error deteniendo movimiento: ${err.message}`);
      }
    });

    // ── Gestos directos de Nila ──────────────────────────────────────────
    //
    // No pasan por el bucle de objetivos: son una cosa sola, no un plan.
    // Hablar no interrumpe nada — se puede decir algo mientras se camina.
    // Seguir sí, porque ocupa el cuerpo, así que va como objetivo.

    this.socket.on('mc:chat', (data) => {
      const texto = data?.texto;
      if (!texto) return;
      console.log(`[nila→mc] chat: ${texto}`);
      this.bot.chat(texto);
    });

    this.socket.on('mc:whisper', (data) => {
      const texto = data?.texto;
      const pedido = data?.jugador;
      if (!texto || !pedido) return;
      // Nila manda el nombre que ella conoce (el de Discord); acá se traduce
      // al del servidor.
      const quien = resolvePlayerName(this.bot, pedido);
      console.log(`[nila→mc] susurro a ${quien}: ${texto}`);
      this.bot.whisper(quien, texto);
    });

    this.socket.on('mc:goto', async (data) => {
      const pedido = data?.jugador;
      if (!pedido) return;
      const quien = resolvePlayerName(this.bot, pedido);
      console.log(`[nila→mc] ir hacia ${quien}`);
      // `goToPlayer` y no `followPlayer`: acercarse TERMINA cuando llegó.
      // Seguir no termina nunca y le deja el cuerpo tomado, que es otra cosa
      // y ya tiene su propia acción.
      await this.correrAccion('goToPlayer', {playerName: quien});
    });

    this.socket.on('mc:follow', async (data) => {
      const pedido = data?.jugador;
      if (!pedido) return;
      const quien = resolvePlayerName(this.bot, pedido);
      console.log(`[nila→mc] seguir a ${quien}`);
      await this.correrAccion('followPlayer', {playerName: quien});
    });

    this.socket.on('mc:attack', async (data) => {
      const pedido = data?.jugador;
      const modo = data?.modo || 'joke';
      if (!pedido) return;
      const quien = resolvePlayerName(this.bot, pedido);
      console.log(`[nila→mc] atacar a ${quien} (${modo})`);
      await this.correrAccion('attackPlayerMode', {playerName: quien, mode: modo});
    });

    this.socket.on('mc:fish', async () => {
      console.log('[nila→mc] pescar');
      await this.correrAccion('fish', {times: 5});
    });

    this.socket.on('mc:sleep', async () => {
      console.log('[nila→mc] dormir');
      await this.correrAccion('sleep', {});
    });

    this.socket.on('mc:give', async (data) => {
      const pedido = data?.jugador;
      const item = data?.item;
      if (!pedido || !item) return;
      const quien = resolvePlayerName(this.bot, pedido);
      const cantidad = data?.cantidad;
      console.log(`[nila→mc] dar ${cantidad ?? 'todos'} ${item} a ${quien}`);
      // Ésta SÍ ocupa el cuerpo: camina hasta la persona antes de tirárselo.
      await this.correrAccion('giveToPlayer', {
        playerName: quien, itemName: item,
        ...(cantidad ? {quantity: cantidad} : {}),
      });
    });

    this.socket.on('mc:gesture', async (data) => {
      const cual = String(data?.gesto || '').toLowerCase();
      const accion = {nod: 'nodHead', shake: 'shakeHead', crouch: 'crouch'}[cual];
      if (!accion) return;
      console.log(`[nila→mc] gesto: ${cual}`);
      await this.correrAccion(accion, {}, {gesto: true});
    });

    this.socket.on('mc:sign', async (data) => {
      const texto = data?.texto;
      if (!texto) return;
      console.log(`[nila→mc] cartel: ${texto}`);
      // Ocupa el cuerpo: puede tener que caminar y picar para hacer lugar.
      await this.correrAccion('placeSign', {text: texto});
    });

    this.socket.on('mc:get_environment', () => {
      this.sendEnvironment();
    });

    this.socket.on('mc:board_boat', async () => {
      console.log('[nila→mc] subir a barco cercano');
      await this.correrAccion('boardBoat', {});
    });

    this.socket.on('mc:leave_boat', async () => {
      console.log('[nila→mc] bajar del barco');
      await this.correrAccion('dismountBoat', {});
    });
  }

  /**
   * Ejecuta UNA acción del catálogo, directo en el slot.
   *
   * ── Por qué no van como objetivo ──
   *
   * Antes `mc_fish` hacía `setObjective('pescar')`, y eso arrancaba el bucle
   * de L3: el modelo miraba el mundo, decidía "uso fish", lo ejecutaba, y
   * volvía a decidir. Dos llamadas al LLM y varios segundos para hacer
   * exactamente lo que la acción hace sola. Justo lo contrario de para qué
   * existen estas habilidades.
   *
   * El bucle de objetivos sirve cuando hay algo que DECIDIR paso a paso
   * ("fabricar una armadura" son diez decisiones contra el mundo). "Pescá"
   * no tiene ninguna: es una acción, y ya sabemos cuál.
   *
   * Se pierde poco: el slot ya da interrupción, y `setObjective` llama a
   * `slot.stop()`, así que un objetivo nuevo la pisa igual que antes.
   *
   * Los errores se reportan a Nila. Es la única forma de que se entere de
   * que lo que pidió no salió — acá no hay un bucle que replanifique.
   */
  async correrAccion(nombre, args, {gesto = false, reanudando = false} = {}) {
    // Cualquier cosa NUEVA que Nila pida cancela lo que había quedado a medias.
    // Si pidió otra cosa, es que ya no quiere la anterior — retomarla después
    // sería desobedecerla con dos minutos de retraso.
    if (!gesto && !reanudando) this.olvidarPendiente();

    const accion = registry.get(nombre);
    if (!accion) {
      console.warn(`[nila→mc] la acción '${nombre}' no existe`);
      return;
    }
    const check = registry.validate(nombre, args);
    if (!check.ok) {
      console.warn(`[nila→mc] ${nombre}: ${check.errors.join('; ')}`);
      return;
    }

    try {
      assertCanExecuteInVehicle(this.bot, accion);
    } catch (err) {
      console.warn(`[nila→mc] ${nombre}: ${err.message}`);
      this.sendEvent({tipo: 'accion_fallida', mensaje: `No pude: ${err.message}`});
      return;
    }

    // ── Gestos: no cancelan nada ──
    //
    // Asentir, negar o agacharse no ocupan el cuerpo: son expresión, como
    // hablar. Si pasaran por el camino de abajo, saludar con la cabeza le
    // cancelaría el objetivo y le cortaría lo que estuviera haciendo — que
    // es exactamente lo contrario de para qué existen. Nila los usa para
    // no verse como un muñeco inmóvil MIENTRAS hace otra cosa.
    //
    // Corren fuera del slot a propósito. `sneak` es independiente del
    // pathfinder (se puede caminar agachada), y los de cabeza los pisa el
    // pathfinder si va caminando — se ven en el peor caso como nada, nunca
    // como un choque.
    if (gesto) {
      if (this._gestoEnCurso) return;   // que no se apilen
      this._gestoEnCurso = true;
      try {
        await accion.execute(this.bot, check.args);
      } catch (err) {
        console.warn(`[nila→mc] el gesto ${nombre} falló: ${err.message}`);
      } finally {
        this._gestoEnCurso = false;
      }
      return;
    }

    // PRIMERO se mata el objetivo que estuviera corriendo.
    //
    // Interrumpir la ACCIÓN no alcanza: el bucle de L3 trata la interrupción
    // como "pasó algo más importante, sigo con lo mío" — que es lo correcto
    // cuando la cortó un reflejo (esquivar un creeper), pero no cuando la
    // cortó una orden nueva.
    //
    // Se veía así: Nila decía "seguir a Piero", el `mineBlock` se cortaba
    // bien, y en el paso siguiente el bucle volvía a minar como si nada,
    // gastando prompts en un objetivo que ya nadie quería.
    //
    // Antes esto salía gratis porque estas órdenes iban por `setObjective`,
    // que reemplaza. Al pasarlas a acción directa para ahorrar llamadas al
    // LLM se perdió el reemplazo; acá se recupera sin volver a pagarlo.
    if (this.loop) await this.loop.clearObjective({silent: true});

    // Y se suelta el slot aunque no hubiera objetivo: puede haber una acción
    // suelta corriendo (otra de estas, que no pasa por el bucle) y
    // `clearObjective` sale temprano cuando no hay objetivo que cancelar.
    await this.slot.stop();

    const salida = await this.slot.run(
      `action:${nombre}`,
      (bot) => accion.execute(bot, check.args),
      {timeoutMs: tiempoLimite(accion)},
    );

    if (salida.error) {
      this.sendEvent({
        tipo: 'accion_fallida',
        mensaje: `No pude: ${salida.error}`,
      });
      this.olvidarPendiente();
      return;
    }

    // La cortó un reflejo: no fue un cambio de planes, fue una emergencia.
    // Cuando pase, sigue queriendo hacer esto.
    if (salida.status === 'interrupted' && salida.reason === StopReason.REFLEX) {
      this._programarReanudacion(nombre, args, accion, reanudando);
      return;
    }

    // Terminó, o la cortó una orden nueva. En los dos casos ya no hay deuda.
    if (reanudando) this.olvidarPendiente();

    // Sincroniza el estado de barco al instante en Python al subir o bajar.
    if (salida.status === 'done' && (nombre === 'boardBoat' || nombre === 'dismountBoat')) {
      this.sendEnvironment();
    }
  }

  /**
   * Deja anotado lo que quedó a medias y espera a que se pueda retomar.
   *
   * ── Por qué no se retoma en el acto ──
   *
   * Porque el reflejo todavía está peleando. Retomar apenas se libera el slot
   * la haría volver a pescar entre zombie y zombie, y cada vuelta el reflejo
   * la corta de nuevo: reflejo → retoma → reflejo, que es exactamente el
   * bucle que el slot detecta y aborta. Se espera a que el slot esté libre Y
   * a que no queden enemigos cerca.
   *
   * Se guarda UNA sola pendiente. Si estaba pescando y algo la cortó dos
   * veces, sigue siendo "quería pescar", no dos deudas distintas.
   */
  _programarReanudacion(nombre, args, accion, reanudando) {
    if (accion.reanudable === false) return;

    const intentos = (reanudando ? this._pendiente?.intentos ?? 0 : 0) + 1;
    if (intentos > RE.MAX_INTENTOS) {
      console.log(`[nila→mc] '${nombre}' se cortó ${intentos} veces; la dejo`);
      this.olvidarPendiente();
      return;
    }

    this.olvidarPendiente();
    this._pendiente = {nombre, args, intentos, desde: Date.now()};
    console.log(`[nila→mc] un reflejo cortó '${nombre}'; lo retomo cuando se pueda`);

    // Todo el cuerpo va protegido: esto corre desde un `setTimeout`, donde un
    // throw no lo atrapa nadie y se lleva puesto el proceso entero.
    const mirar = () => {
      try {
        this._mirarPendiente(mirar);
      } catch (err) {
        console.warn(`[nila→mc] al intentar retomar: ${err.message}`);
        this.olvidarPendiente();
      }
    };

    this._pendiente.timer = setTimeout(mirar, RE.ESPERA_MS);
  }

  /** Una pasada: ¿ya se puede retomar? Si no, se vuelve a mirar más tarde. */
  _mirarPendiente(mirar) {
    const p = this._pendiente;
    if (!p) return;

    if (Date.now() - p.desde > RE.MAX_ESPERA_MS) {
      console.log(`[nila→mc] no se pudo retomar '${p.nombre}' a tiempo; lo dejo`);
      this.olvidarPendiente();
      return;
    }
    // Todavía no: o el cuerpo está ocupado (probablemente el reflejo sigue
    // peleando) o queda algo cerca que lo va a cortar de nuevo.
    if (this.slot.busy || enemigoCerca(this.bot)) {
      p.timer = setTimeout(mirar, RE.CHEQUEO_MS);
      return;
    }

    // `_pendiente` sigue en pie MIENTRAS se retoma: ahí vive el contador de
    // intentos, y borrarlo acá lo reiniciaba en cada vuelta — con lo cual el
    // tope no se alcanzaba nunca. La limpia el final de `correrAccion`.
    p.timer = null;
    console.log(`[nila→mc] retomo '${p.nombre}' (intento ${p.intentos})`);
    this.correrAccion(p.nombre, p.args, {reanudando: true})
      .catch(err => console.warn(`[nila→mc] al retomar '${p.nombre}': ${err.message}`));
  }

  olvidarPendiente() {
    if (this._pendiente?.timer) clearTimeout(this._pendiente.timer);
    this._pendiente = null;
  }

  // ── agente → Nila ────────────────────────────────────────────────────────

  /**
   * Snapshot del mundo + lo que está haciendo el agente.
   *
   * `agente.pasos` es REPORTE: Nila los ve pero no los controla. Ella fija el
   * objetivo, el agente decide y corrige los pasos.
   */
  sendEnvironment() {
    if (!this.conectado) return;
    const estado = this.buildEnvironment();
    if (estado) this.socket.emit('mc:environment', estado);
  }

  buildEnvironment() {
    try {
      const estado = getWorldState(this.bot);
      estado.agente = this.loop ? this.loop.snapshot() : {objetivo: null, activo: false, pasos: []};
      estado.haciendo = this.slot.label || null;

      // Lo que el cuerpo está narrando AHORA, mientras la acción corre. El
      // buffer de narración es en vivo: si está peleando, la última línea es
      // "Me defiendo de un zombie". Sólo vale con el slot ocupado — con el
      // slot libre lo que queda ahí son las sobras de la acción anterior, y
      // eso ya lo cuenta la bitácora con su fecha.
      estado.narrando = this.slot.busy
        ? (this.bot.narration?.[this.bot.narration.length - 1] || null)
        : null;

      // Qué viene haciendo sola. Es la única vía por la que Nila se entera de
      // lo que hicieron los reflejos: no genera eventos, viaja pegado al
      // estado y está ahí cuando el prompt se arma.
      estado.bitacora = this.bot.bitacora?.reciente() || [];
      return estado;
    } catch (err) {
      console.warn(`[nila] no pude armar el entorno: ${err.message}`);
      return null;
    }
  }

  /**
   * Evento crucial. Sólo lo que Nila tiene que saber: hitos del objetivo,
   * daño, muerte, alguien hablándole. NO cada paso ni cada fallo — de eso se
   * encarga el agente solo.
   */
  sendEvent({tipo, mensaje, objetivo = '', decision = false, opciones = [], jugador = '', texto = ''}) {
    if (!this.conectado) {
      console.log(`[mc→nila] (sin conexión, se pierde) ${tipo}: ${mensaje}`);
      return;
    }
    console.log(`[mc→nila] ${tipo}: ${mensaje}`);
    // El estado va PEGADO al evento a propósito. Un evento le genera un turno
    // a Nila, y ese turno necesita sí o sí saber cómo está el mundo. Sin esto
    // dependía del pull, que con 300ms de tope a veces vencía y le llegaba un
    // "te pegaron" sin ningún dato de Minecraft alrededor.
    this.socket.emit('mc:event', {
      tipo, mensaje, objetivo, decision, opciones,
      // Quién habló y qué dijo, separados: Nila los anota así en su
      // CONTEXT_LOG. Vacíos cuando el evento no lo dijo una persona.
      jugador, texto,
      estado: this.buildEnvironment(),
    });
  }

  disconnect() {
    this.olvidarPendiente();
    if (this.socket) this.socket.disconnect();
  }
}

export default NilaBridge;
