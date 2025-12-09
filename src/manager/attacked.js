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

  async registerMobAttack(attackerName, victimName, weaponName) {
// 1. Buscar entidad del atacante
    const mob = this.bot.nearestEntity(
      e =>
        e.name === attackerName &&
        e.position.distanceTo(this.bot.entity.position) < config.OBSERVATION_DISTANCE
    );

    if (!mob) return; // ya no existe

    // 2. Guardar en la lista de mobs agresores
    this.aggroMobs.set(attackerName, Date.now());

    // 3. Si no estamos defendiendo → iniciar defensa
    if (!this.isDefending) {
      this.isDefending = true;
      await this.startDefenseLoop();
    }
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

  async startDefenseLoop() {
    while (this.isDefending) {

      // 1. Seleccionar el mob más cercano de la lista
      const mobs = [...this.aggroMobs.keys()]
        .map(name => this.bot.nearestEntity(e =>
          e.name === name &&
          e.position.distanceTo(this.bot.entity.position) < config.OBSERVATION_DISTANCE))
        .filter(e => e)  // entidades válidas
        .sort((a, b) =>
          a.position.distanceTo(this.bot.entity.position) -
          b.position.distanceTo(this.bot.entity.position)
        );

      if (mobs.length === 0) {
        this.isDefending = false;
        this.currentTarget = null;
        return;
      }

      const target = mobs[0];
      this.currentTarget = target;

      this.cm.set({
        state: `Defendiéndome del mob ${target.name}`,
        time: new Date()
      },false);

      // 2. Atacar con timeout corto para permitir cambiar de target rápido
      try {
        await Promise.race([
          this.bot.pvp.attack(target),
          this.shortTimeout(2500)   // 2.5 segundos
        ]);
      } catch (err) {
        console.log("Error de pvp:", err.message);
      }

      // 3. Si el mob murió → quitarlo de aggro
      if (!this.bot.entities[target.id]) {
        this.aggroMobs.delete(target.name);
      }

      // 4. Pausa corta antes del siguiente ciclo
      await this.shortTimeout(200);
    }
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