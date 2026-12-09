import 'dotenv/config';

/**
 * Configuración del agente de Minecraft.
 *
 * Todo lo que sea un número que valga la pena tocar sin leer código vive
 * acá. Las credenciales salen del .env de la raíz; nunca van en este archivo.
 *
 * Lo que NO está acá a propósito: los `timeoutMs` y los `domain` de cada
 * acción. Esos son parte del contrato de la acción (lo que el LLM ve y lo
 * que se valida), así que viven junto a su declaración en
 * `src/action/catalog/`.
 */
export default {
  // ── Minecraft ──────────────────────────────────────────────────────────
  MINECRAFT_HOST: 'localhost',
  MINECRAFT_PORT: 49358,
  BOT_USERNAME: 'Nila',
  OBSERVATION_DISTANCE: 32, // Debe ser múltiplo de 16

  // ── Visor POV nativo (Proxy Mirror Survival) ───────────────────────────
  // Expone un servidor Minecraft local al que conectás tu cliente 1.20.4
  // (localhost:25566) para ver el POV completo de Nila (vida, hambre,
  // armadura, hotbar, mano, mesas/cofres) mientras ella juega sola.
  // Poner ENABLED en false para desactivar con overhead cero.
  POV_PROXY: {
    ENABLED: true,
    HOST: '127.0.0.1',
    PORT: 25566,
    MAX_VIEWERS: 2,
    ALLOW_TAKEOVER: true,          // habilita $link / $unlink desde el chat local
    FLYING_STABILIZATION: true,    // desactiva gravedad local en Survival manteniendo el HUD
    MIRROR_LOOK_IN_VEHICLE: true,  // refleja giros de cabeza mientras Nila va en barco
    LOG_PACKETS: false,
  },

  // ── Quién es quién ─────────────────────────────────────────────────────
  // La misma persona tiene un nombre en Discord y otro en Minecraft. Nila
  // conoce a la gente por el de Discord (es el que escucha y el que está en
  // sus recuerdos); acá se traduce al del servidor.
  //
  // Sólo hacen falta los casos que el emparejado automático NO resuelve. El
  // resolvedor ya prueba coincidencia exacta, sin mayúsculas y por prefijo,
  // así que `Piero02` → `Piero` saldría igual sin esta entrada — está para
  // dejarlo explícito y como ejemplo de dónde agregar los demás.
  //
  //    'nombreEnDiscord': 'nombreEnMinecraft'
  PLAYER_ALIASES: {
    Piero02: 'Piero',
    Piero: 'Piero',
    Renzo: 'RENZOZF',
    RenzoZF: 'RENZOZF',
    'Nestey Walker': 'RENZOZF',
  },

  // ── Puente con el agente Python ────────────────────────────────────────
  // Tiene que coincidir con `minecraft.port` en src/config.py del proyecto
  // de Nila. No usar 8081: ahí escucha el servidor de Minecraft (java), y
  // el choque impedía que el puente levantara.
  PYTHON_AGENT_PORT: 8765,
  PYTHON_AGENT_HOST: 'localhost',
  ENVIRONMENT_UPDATE_INTERVAL: 10000,

  // ── Observación ────────────────────────────────────────────────────────
  OBSERVATION_RADIUS: {x: 8, y: 2, z: 8},
  NEARBY_BLOCKS_RADIUS: 16,

  // ── Ejecución ──────────────────────────────────────────────────────────
  MAX_ACTIONS_PER_REQUEST: 10,
  MAX_RETRIES: 3,
  ACTION_TIMEOUT: 60000,      // tope por defecto si la acción no declara el suyo
  ATTACKED_INTERVAL: 3000,    // ventana para agrupar golpes seguidos

  /**
   * Qué golpes ameritan interrumpir a Nila.
   *
   * Un golpe suelto a mano limpia es jugueteo entre amigos: si cada uno
   * generara un turno, Nila se pasaría el stream reaccionando a nada.
   *
   *   - Con arma → hostil, sube al primer golpe.
   *   - A mano   → recién sube si insisten (`MIN_GOLPES_MANO` en la ventana).
   */
  ATTACK: {
    ARMAS_HOSTILES: [
      '_sword', '_axe', 'trident', 'bow', 'crossbow', 'arrow', 'mace',
    ],
    MIN_GOLPES_MANO: 3,

    /**
     * Con qué pega, de mejor a peor.
     *
     * Hay que declararlo porque NINGÚN plugin equipa el arma. `mineflayer-pvp`
     * llama a `bot.attack()` con lo que haya en la mano y listo, y bloodhound
     * es un detector — mira quién le pegó a quién, no toca el inventario. El
     * que sí equipa solo es `collectBlock` con el pico, y de ahí viene la
     * confusión: eso es la excepción, no la regla.
     *
     * Sin esto Nila peleaba a mano limpia con una espada de diamante en el
     * bolsillo.
     *
     * Las hachas van después de las espadas: pegan más fuerte por golpe pero
     * más lento, y contra mobs la espada rinde mejor.
     */
    MELEE_RANKING: [
      'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword',
      'golden_sword', 'wooden_sword',
      'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe',
      'golden_axe', 'wooden_axe',
    ],

    /** Cómo se sostiene una pelea cuerpo a cuerpo. */
    PELEA: {
      POLL_MS: 200,        // cada cuánto se mira si el otro sigue vivo
      ABANDONO: 14,        // si se aleja más que esto, se lo deja ir
      TOPE_MS: 20000,      // tope duro por pelea
    },

    /**
     * Los tres modos con que Nila puede pegarle a alguien.
     *
     * `joke` cuenta GOLPES y los demás cuentan TIEMPO, y no es un descuido:
     * un cachetazo de broma tiene que ser exactamente un cachetazo, mientras
     * que "pegarle un rato" o "matarlo" no tienen un número de golpes fijo —
     * dependen de la armadura, del arma y de si el otro se defiende. Contar
     * lo que en cada caso define el gesto es más fiel que forzar una unidad.
     *
     * `joke` además NO persigue: si el otro se aleja, el chiste terminó.
     */
    MODOS: {
      joke:   {golpes: 1,  perseguir: false},
      serius: {ms: 8000,   perseguir: true},
      kill:   {ms: 60000,  perseguir: true},   // tope duro por si no muere
    },
  },
  /**
   * Gestos: cosas que Nila hace con el cuerpo y no sirven para nada.
   *
   * Existen porque el juego es lo secundario. Nila se pasa ratos largos
   * charlando y quieta, y un muñeco inmóvil mientras habla se ve muerto.
   * Estos gestos no cambian el mundo — cambian cómo se la ve.
   *
   * `AGACHARSE` alterna agachada/parada con tramos de duración al azar. El
   * azar es el punto: con tramos fijos parece un metrónomo, que es peor que
   * no moverse.
   */
  GESTOS: {
    AGACHARSE: {
      SEGUNDOS: 10,        // cuánto dura el gesto entero
      TRAMO_MIN_MS: 200,   // lo más corto que puede durar una postura
      TRAMO_MAX_MS: 1600,  // lo más largo
    },

    /**
     * Escribir un cartel.
     *
     * `ANCHO` no es un capricho: en un cartel entran unos 15 caracteres por
     * línea antes de que el texto se recorte solo en pantalla. El protocolo
     * acepta 45 y mineflayer valida contra ese número, así que si no cortamos
     * nosotros el paquete sale igual y queda un cartel ilegible.
     *
     * `ESPERA_MS` es el margen para que el servidor registre el block entity
     * del cartel recién puesto. El paquete `update_sign` sólo lo acepta el
     * servidor para un cartel que ya existe y que estamos editando.
     */
    CARTEL: {
      ANCHO: 15,       // caracteres por línea que de verdad se leen
      LINEAS: 4,       // las que tiene un cartel, ni una más
      ESPERA_MS: 400,  // margen para que el servidor lo registre
    },
  },

  CLEAR_CONTEXT_N: 10,        // eventos que se conservan al limpiar el contexto

  /**
   * Core: slot único, interrupción y narración.
   */
  CORE: {
    // Cuánto se espera a que una acción suelte el slot antes de forzar.
    GRACE_MS: 10000,
    // Los plugins terminan de desarmarse un instante después de que la
    // acción devolvió. Sin esto, la acción nueva arranca y le pisan el
    // pathfinder. Medido contra servidor real.
    SETTLE_MS: 250,
    // Granularidad de `safeWait`: cada cuánto se chequea la interrupción.
    WAIT_CHUNK_MS: 200,
    // La narración se recorta a esto conservando principio y final.
    MAX_NARRATION_CHARS: 1200,
    // Detección de bucle: N acciones separadas por menos de esto = algo se
    // está retroalimentando.
    LOOP_WINDOW_MS: 20,
    LOOP_THRESHOLD: 5,

    /**
     * Bitácora: lo que viene haciendo el cuerpo, para que Nila lo vea.
     *
     * Corta a propósito. No es memoria — es "qué estuve haciendo recién".
     * Pasado el TTL deja de ser lo que está haciendo y pasa a ser historia,
     * y de la historia se encarga la memoria de Nila.
     */
    BITACORA: {
      MAX: 40,
      TTL_MS: 900000,   // 15 minutos
    },
  },

  /**
   * Retomar lo que un reflejo cortó.
   *
   * Las habilidades directas de Nila (pescar, ir hacia alguien, dar algo) no
   * pasan por el bucle de objetivos: son un `slot.run` y listo. Si un reflejo
   * las pisaba, morían ahí — se ponía a pescar, mataba un zombie y se quedaba
   * parada mirando el agua.
   *
   * El bucle de objetivos no necesita nada de esto: ya replanifica solo
   * cuando lo interrumpen.
   *
   * Los tres números son guardas contra el mismo problema — que reflejo →
   * corta → retoma → reflejo se retroalimente. El slot tiene un detector de
   * bucles que nos salva, pero es mejor no llegar a él.
   */
  REANUDACION: {
    ESPERA_MS: 1500,      // respiro antes de mirar si ya se puede retomar
    CHEQUEO_MS: 1000,     // cada cuánto se vuelve a mirar
    MAX_ESPERA_MS: 60000, // si en un minuto no se pudo, se abandona
    MAX_INTENTOS: 2,      // cuántas veces se la retoma antes de darla por perdida
  },

  /**
   * Capas por debajo del LLM.
   */
  LAYERS: {
    TICK_MS: 300,

    // L0 — reflejos vitales.
    REFLEX: {
      HOSTILE_RANGE: 10,       // a partir de acá se defiende
      CREEPER_RANGE: 6,       // a partir de acá se aleja del creeper
      FLEE_RANGE: 12,         // radio en que un hostil la hace huir si está débil
      LOW_HEALTH: 6,          // por debajo huye en vez de pelear
      DROWNING_OXYGEN: 18,    // oxígeno por debajo del cual sale a respirar
      STUCK_MS: 20000,        // sin avanzar "moviéndose" = trabada
      STUCK_MIN_MOVE: 1.5,    // bloques que cuentan como haberse movido
      WATER_SEARCH: 24,       // radio para buscar agua si se quema

      /**
       * A quién ataca el reflejo de supervivencia.
       *
       * ── Por qué lista BLANCA y no lista negra ──
       *
       * El criterio viejo era `type === 'mob' || type === 'hostile'`, y en los
       * datos reales del juego eso incluye al `warden`, al `wither`, al
       * `ender_dragon` y al `ravager` — o sea, el reflejo iba a mano limpia
       * contra cosas que la matan sin despeinarse. También incluía al
       * `allay`, que es inofensivo.
       *
       * Con lista blanca, un mob que no esté acá NO dispara el reflejo. Si
       * mañana sale uno nuevo, o entra un mod, el default es "no te metas",
       * que es el único default seguro para código que pelea solo.
       *
       * `PELEAR` = lo que se mata cuerpo a cuerpo sin que sea un suicidio.
       * Quedan afuera a propósito:
       *   - creeper → lo maneja `alejarseDelCreeper`; acercarse es el error.
       *   - blaze, ghast → ataque a distancia, y perseguirlos es meterse en lava.
       *   - guardian, elder_guardian → bajo el agua: perseguir = ahogarse.
       *   - phantom, vex → vuelan; el pathfinder no llega y el pvp gira en falso.
       *   - warden, wither, ender_dragon, ravager, evoker, illusioner → te matan.
       *   - wither_skeleton, magma_cube → pegan de vuelta con efecto/fuego.
       */
      PELEAR: [
        'zombie', 'zombie_villager', 'husk', 'drowned',
        'skeleton', 'stray',
        'spider', 'cave_spider',
        'silverfish', 'endermite',
        'slime',
        'witch', 'pillager', 'vindicator',
        'zoglin', 'hoglin',
      ],

      /**
       * Neutrales: NO se los ataca salvo que ellos peguen primero.
       *
       * El enderman es el caso de manual — mirarlo mal ya es un problema, y
       * atacarlo sin motivo es empezar una pelea que nadie pidió. Los piglin
       * son peores: pegarle a uno aggrea a todo el grupo.
       */
      SI_ME_PEGAN: [
        'enderman', 'zombified_piglin', 'piglin', 'piglin_brute',
        'iron_golem', 'wolf', 'polar_bear', 'bee',
      ],

      // Cuánto dura el rencor contra un neutral que le pegó. Pasado esto
      // vuelve a ser neutral: si el enderman se fue y no molestó más, ir a
      // buscarlo es empezar la pelea de nuevo.
      RENCOR_MS: 30000,
    },

    /**
     * L1 — micromovimiento social.
     *
     * `min` es el piso entre repeticiones, `jitter` el ruido que se le suma
     * y `prob` la probabilidad de que el disparo produzca algo. Las tres
     * importan: sin `prob` el gesto es predecible aunque el intervalo varíe.
     *
     * Si se ve robótico, subí `jitter` y bajá `prob`.
     */
    SOCIAL: {
      RECENT_SPEECH_MS: 6000,   // ventana para "acaba de hablar"
      JUMP_RANGE: 8,            // hay que tener a alguien así de cerca para saltar

      mirarAQuienHabla:  {min: 1500,  jitter: 1000,  prob: 1.0},
      seguirConLaMirada: {min: 6000,  jitter: 8000,  prob: 0.6},
      miradaPerdida:     {min: 8000,  jitter: 12000, prob: 0.5},
      saltitoDeAlegria:  {min: 15000, jitter: 25000, prob: 0.35},
      agacharse:         {min: 20000, jitter: 40000, prob: 0.3},
      asentirSolita:     {min: 12000, jitter: 18000, prob: 0.4},
    },
  },

  /**
   * L3 — bucle de objetivo. El agente decide su próximo paso contra el
   * mundo real en vez de seguir un plan precalculado.
   */
  AGENT: {
    DECISION_INTERVAL_MS: 4000,   // pausa entre decisiones (la latencia acá no es crítica)
    MAX_STEPS: 15,                // tope de pasos por objetivo (evita bucles infinitos)
    MAX_NO_ACTION: 3,             // respuestas seguidas sin acción → se apaga solo
    MAX_ERRORS: 3,                // fallos seguidos → abandona el objetivo e informa a Nila
    HISTORY_SIZE: 8,              // pasos recientes que se le muestran al modelo
  },

  /**
   * LLM del agente de Minecraft (capa L3).
   *
   * `PROVIDER` decide cuál se usa; los demás quedan configurados por si hay
   * que cambiar. Nunca se hardcodea un proveedor en el código.
   */
  LLM: {
    PROVIDER: 'openai',        // 'openai' | 'gemini'
    TEMPERATURE: 0.2,
    MAX_OUTPUT_TOKENS: 1024,
    TIMEOUT_MS: 60000,

    openai: {
      apiKey: process.env.OPENAI_API_KEY || '',
      baseURL: process.env.OPENAI_BASE_URL || '',
      model: process.env.OPENAI_MODEL_NAME || 'openai.gpt-oss-120b',
      /**
       * `response_format: json_object`.
       *
       * En FALSE a propósito. Medido contra el gateway actual con
       * gpt-oss-120b: con el parámetro parsea 1 de cada 4 respuestas, sin él
       * 4 de 4. El gateway siembra la respuesta con `{` y el modelo emite el
       * suyo, así que sale la llave de apertura duplicada.
       *
       * El prompt ya exige JSON explícitamente, así que no se pierde nada.
       * Si cambiás de gateway, probá ponerlo en true y medí de nuevo.
       */
      jsonMode: false,
    },
    gemini: {
      project: process.env.PROJECT_ID || '',
      location: process.env.REGION || 'us-central1',
      model: process.env.MODEL_NAME || '',
    },
  },
};
