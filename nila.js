import config from './util/constants.js';
import {inject as injectObservations} from './src/mc/observation/inject.js';
import {inject as injectPatches} from './util/bot-patches.js';
import Inventory from './src/mc/observation/inventory.js';
import {BlockRecords, Voxels} from './src/mc/observation/voxels.js';
import Chests from './src/mc/observation/chests.js';
import onChat from './src/mc/observation/onChat.js';
import onError from './src/mc/observation/onError.js';
import onSave from './src/mc/observation/onSave.js';
import {Vec3} from 'vec3';
import {Movements} from 'mineflayer-pathfinder';
//TEST
import {initBot} from "./util/mcData.js";
import {installCore} from './src/core/index.js';
import {installLayers} from './src/layers/index.js';
// TEMPORAL: pruebas del core. `tryAction` sirve para probar una acción suelta.
import {runProbe, tryAction} from './src/dev/slot_probe.js';
import {installChatActionTester} from './src/dev/chat_action_tester.js';

class MinecraftBot {
  constructor(context) {
    this.bot = null;
    this.isReady = false;
    this.agent = null;
    this.context = context;
    this.executor = null;
    this.slot = null;
    this.layers = null;
  }

  setExecutor(executor) {
    this.executor = executor;
  }

  setAgent(agent) {
    this.agent = agent;
  }

  async connect() {
    return new Promise((resolve, reject) => {
      console.log(
        ` Conectando al servidor ${config.MINECRAFT_HOST}:${config.MINECRAFT_PORT}...`);

      this.bot = initBot();
      // Configurar pathfinder cuando el bot se conecte

      this.bot.once('spawn', () => {
        console.log(' Bot spawneado en el mundo');
        const movimientos = new Movements(this.bot);
        // Puede usar saltos normales de parkour, pero no construir torres
        // verticales de tierra cuando no existe una ruta caminable.
        movimientos.allow1by1towers = false;
        movimientos.allowParkour = true;
        this.bot.pathfinder.setMovements(movimientos);
        console.log(' Pathfinder: parkour activo, sin torres 1x1');
        // this.bot.chat('/skin set web classic "https://www.minecraftskins.com/uploads/skins/2026/09/28/halloweeennn-2-24366097.png?v974" Nila')
        if (!this.bot.bloodhound) this.bot.bloodhound = {}
        this.bot.bloodhound.yaw_correlation_enabled = true
        // mineflayerViewer(this.bot, { firstPerson: true,port: 3000 }) // Start the viewing server on port 3000
        // const path = [this.bot.entity.position.clone()]
        //   this.bot.on('move', () => {
        //     if (path[path.length - 1].distanceTo(this.bot.entity.position) > 1) {
        //       path.push(this.bot.entity.position.clone())
        //       this.bot.viewer.drawLine('path', path)
        //     }
        //   })
        this.bot.armorManager.equipAll()
        this.bot.autoEat.enableAuto()


        // const movements = new Movements(this.bot);
        // this.bot.pathfinder.setMovements(movements);
        // this.bot.collectBlock.findFromVein();
        // Inyectar sistema de observaciones
        const observationsList = [
          Inventory,
          Voxels,
          BlockRecords,
          Chests,
          onChat,
          onError,
          onSave
        ];

        injectObservations(this.bot, observationsList);

        // Inyectar parches
        injectPatches(this.bot);

        // Core: interrupción cooperativa + narración + slot único de acción.
        // Va después de los plugins porque el corte duro los referencia.
        this.slot = installCore(this.bot);
        installChatActionTester(this.bot, this.slot, {
          users: Object.keys(config.PLAYER_ALIASES || {}),
        });

        // L0 reflejos + L1 micromovimiento social. Va después del core
        // porque los reflejos toman el slot para pisar la acción en curso.
        this.layers = installLayers(this.bot, this.slot);

        // Añadir Vec3 al bot para facilitar acceso
        this.bot.Vec3 = Vec3;

        this.isReady = true;
        console.log(` Bot "${this.bot.username}" listo para recibir comandos`);
        console.log(` Posición: ${this.bot.entity.position}`);
        console.log(` Vida: ${this.bot.health}/20`);

        resolve(this.bot);

        // const movements = new Movements(this.bot);
        // this.bot.pathfinder.setMovements(movements);
        //TEST ACTIONS
        setTimeout(async () => {
          // ─────────── PRUEBA DEL CORE (temporal) ───────────
          // Ajustá PLAYER y BLOCK en src/dev/slot_probe.js.
          // El 3er argumento elige la prueba: 0 | 1 | 2 | 3 | 4 | 'todas'
          // await runProbe(this.bot, this.slot, 'todas');

          // Para probar una acción suelta (craftear, dormir, pescar, plantar):
          // await tryAction(this.bot, this.slot, 'craftItem', {itemName: 'stick'});
          // await tryAction(this.bot, this.slot, 'fish', {times: 1});
          // ──────────────────────────────────────────────────

          // const randomActiond = primitiveActions.hitPlayerWhitBowForLoop;
          // try {
          //   console.log('Iniciando randomAction de atacar jugador con arco en bucle...');
          //   const result = await randomActiond.execute(  this.bot,{
          //       playerName: 'Piero',
          //       secondsTime: 10,
          //     });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          // const randomAction = randomActions.exploreUntil;
          // try {
          //   const result = await randomAction.execute(  this.bot,{
          //       direction: new Vec3(1,0,1),
          //       maxTime: 60,
          //     });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          //
          //
          // const randomAction0 = primitiveActions.hitOnceWithBow
          // try {
          //   console.log('Iniciando randomAction de atacar con arco...');
          //   const result = await randomAction0.execute(this.bot, {
          //     mobNameOrPlayerName: 'Piero',
          //   });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          //
          // const randomAction8 = primitiveActions.throwSnowballs
          // try {
          //   console.log('Iniciando randomAction de lanzar bolas de nieve...');
          //   const result = await randomAction8.execute(this.bot, {
          //     mobNameOrPlayerName: 'Piero',
          //     count: 5,
          //   });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          //
          //
          // const randomAction = primitiveActions.mineBlock
          // try {
          //   console.log('Iniciando randomAction de minar bloques...');
          //   const result = await randomAction.execute(this.bot, {
          //     blockType: 'dirt',
          //     count: 1,
          //   });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          //
          // const randomAction = primitiveActions.mineBlock;
          // try {
          //   console.log('Iniciando randomAction de minar bloques...');
          //   const result = await randomAction.execute(this.bot, {
          //     blockType: 'cobblestone',
          //     count: 2,
          //   });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }

          // const attack = primitiveActions.killMob;
          // try {
          //   console.log('Iniciando randomAction de atacar mob...');
          //   const result = await attack.execute(this.bot, {
          //     mobName: 'zombie',
          //   });
          //   console.log('Resultado de randomAction:', result);
          //
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          //
          // const follow = primitiveActions.followPlayer;
          //
          // try {
          //   console.log('Iniciando randomAction de seguir jugador...');
          //   const result = await follow.execute(this.bot, {
          //     playerName: 'Piero',
          //   });
          //   console.log('Resultado de randomAction:', result);
          // } catch (error) {
          //   console.error('Error en randomAction:', error);
          // }
          // while (true) {
          //   if (!this.bot.pvp.target) {
          //     const follow = primitiveActions.followPlayer;
          //
          //     try {
          //       console.log('Iniciando randomAction de seguir jugador...');
          //       const result = await follow.execute(this.bot, {
          //         playerName: 'Piero',
          //       });
          //       console.log('Resultado de randomAction:', result);
          //     } catch (error) {
          //       console.error('Error en randomAction:', error);
          //     }
          //     break;
          //   }
          // }


        }, 3000);

      });
      // La mirada al jugador cercano que había acá pasó a la capa social
      // (src/layers/social.js). Corría en cada physicsTick — 20 veces por
      // segundo — y no se podía silenciar durante una acción.

      this.bot.on('path_update', (results) => {
        // console.log(` Path update: ${results.status}`); // outputs 'noPath', 'success', 'partial'
        this.agent.setIsMoving(true)
      });

      this.bot.on('path_stop', () => {
        this.agent.setIsMoving(false)
      });

      this.bot.on('onCorrelateAttack', (attacker, victim, weapon) => {
        if (this.agent && victim.displayName === config.BOT_USERNAME) {
          this.agent.executeRegisteredAttack(attacker.username, victim.username, weapon?.displayName, true);
        } else {
          this.agent.executeRegisteredAttack(attacker.username, victim.username, weapon?.displayName, false);
        }

        if (weapon) {
          console.log("Entity: " + (victim.displayName || victim.username) +
            " attacked by: " + (attacker.displayName || attacker.username) +
            " with: " + weapon.displayName);
        } else {
          console.log("Entity: " + (victim.displayName || victim.username) +
            " attacked by: " + (attacker.displayName || attacker.username));
        }
      });


      this.bot.on('stoppedAttacking', () => {
        console.log(' El bot ha dejado de atacar');
      })

      this.bot.on('error', (err) => {
        console.error(' Error del bot:', err);
        if (!this.isReady) {
          reject(err);
        }
      });

      this.bot.on('kicked', (reason) => {
        console.log(' Bot expulsado:', reason);
      });

      // this.bot.on('end', () => {
      //   console.log(' Conexión terminada');
      //   this.isReady = false;
      // });

      this.bot.on('death', () => {
        console.log(' Bot murió');
        // this.bot.chat('Me morí ...');
      });

      // this.bot.on('health', () => {
      //   console.log(`  Vida crítica: ${this.bot.health}`);
      //
      // });

      // Timeout de conexión
      setTimeout(() => {
        if (!this.isReady) {
          reject(new Error('Timeout al conectar con el servidor'));
        }
      }, 30000);
    });
  }

  getBot() {
    return this.bot;
  }

  isConnected() {
    return this.isReady && this.bot !== null;
  }

  disconnect() {
    if (this.bot) {
      this.bot.quit();
    }
  }
}

export default MinecraftBot;
