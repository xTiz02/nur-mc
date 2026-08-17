import config from '../../util/constants.js';

class AttackManager {
  constructor(socket, context, bot) {
    this.socket = socket;
    this.bot = bot;
    this.cm = context;

    this.eventFirstHit = "bot_attacked"; //primer golpe
    this.eventSummary = "bot_attack_summary"; // muchos golpes consecutivos

    this.attackTrack = {};

    this.windowMs = config.ATTACKED_INTERVAL;
    this.isDefending = false;     // Modo defensa activo
    this.currentTarget = null;    // Mob actual
    this.aggroMobs = new Map();   // { mobName => timestamp }
  }

  /**
   * Registra que un mob la atacó.
   *
   * Ya NO pelea: defenderse es un reflejo de L0
   * (`src/layers/reflexes.js` → `defenderse`). Tener dos sistemas llamando a
   * `bot.pvp.attack` en paralelo es exactamente el problema de acciones
   * peleándose por el bot que el slot único vino a resolver.
   *
   * Acá queda sólo lo que este manager hace bien: llevar la cuenta de quién
   * la está agrediendo, que es información de contexto.
   */
  async registerMobAttack(attackerName, victimName, weaponName) {
    const mob = this.bot.nearestEntity(
      e =>
        e.name === attackerName &&
        e.position.distanceTo(this.bot.entity.position) < config.OBSERVATION_DISTANCE
    );

    if (!mob) return; // ya no existe

    this.aggroMobs.set(attackerName, Date.now());
  }

  registerAttack(attackerName, victimName, weaponName) {
    if (!attackerName) {
      return;
    }

    // Si NO existe un ciclo activo → iniciamos uno nuevo
    if (!this.attackTrack[attackerName]) {
      this.attackTrack[attackerName] = {
        count: 1,
        timeout: null
      };
      console.log(`[AttackManager] Nuevo ciclo de ataque iniciado por ${attackerName}`);
      this.cm.set({
        state: `${attackerName} te dio un golpe con ${weaponName}.`,
        time: new Date(),
        priority: true
      })

      // Iniciar ciclo de 3 segundos
      this.startCycle(attackerName);
    } else {
      // Ya hay un ciclo activo → acumular golpe
      this.attackTrack[attackerName].count++;
    }
  }

  startCycle(attackerName) {
    this.attackTrack[attackerName].timeout = setTimeout(() => {
      const {count} = this.attackTrack[attackerName];

      // Si golpeó más de 1 vez → enviar resumen
      if (count > 1) {
        console.log(`[AttackManager] Ciclo de ataque finalizado por ${attackerName} con ${count} golpes.`);
        this.cm.set({
          state: `${attackerName} te dio ${count} golpes consecutivos.`,
          time: new Date(),
          priority: true
        })

        // this.socket.emit(this.eventSummary, {
        //     attacker: attackerName,
        //     hits: count,
        //     firstHit: false
        // });

        // Reiniciar ciclo para seguir esperando golpes
        this.attackTrack[attackerName].count = 0;
        this.waitForNextAttack(attackerName);
      } else {
        // NO hubo mas golpes → fin total
        delete this.attackTrack[attackerName];
      }
    }, this.windowMs);
  }

  /** Mobs que la agredieron hace poco. Lo lee el contexto, no pelea. */
  aggroActivo(ventanaMs = 15000) {
    const ahora = Date.now();
    return [...this.aggroMobs.entries()]
      .filter(([, t]) => ahora - t < ventanaMs)
      .map(([name]) => name);
  }

  shortTimeout(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Espera al siguiente golpe para iniciar otro ciclo
  waitForNextAttack(attackerName) {
    // Se da un tiempo para que llegue otro golpe
    // Si llega → count aumentará y el ciclo se reiniciará en registerAttack()
    this.attackTrack[attackerName].timeout = setTimeout(() => {
      // Si count sigue en 0 → no hubo golpes → fin total
      if (this.attackTrack[attackerName].count === 0) {
        delete this.attackTrack[attackerName];
      }
    }, this.windowMs);
  }
}

export default AttackManager;