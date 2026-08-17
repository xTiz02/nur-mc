import pathfinder from 'mineflayer-pathfinder';
import {getBlockId} from "../../util/mcData.js";
import config from '../../util/constants.js';
import {utilActions} from "./util_action.js";
import {Weapons} from "minecrafthawkeye";

const {goals, Movements} = pathfinder;

// Acciones basicas que el bot tendra siempre en su contexto
const primitiveActions = {
  // ==================== MOVIMIENTO ====================
  walkTo: {
    name: "walkTo",
    description: "Camina hacia una posición de un player o hacia un tipo de bloque cercano",
    params: ["target (puede ser player como 'Piero' o nombre de bloque como 'oak_log')"],
    execute: async (bot, params, cm) => {
      const {target} = params;
      // Intentar encontrar jugador primero
      const player = bot.players[target];

      if (player && player.entity) {
        const players = utilActions.getNearbyPlayers.execute(bot, config.OBSERVATION_DISTANCE * 2);

        if (!players.includes(target)) {
          cm.set({
            state: `Intente caminar hacia el jugador ${target} pero no lo encontré`,
            time: new Date()
          });
          throw new Error(`No encontré al jugador ${target} cercano`);
        }

        const goal = new goals.GoalFollow(player.entity, 2);
        await bot.pathfinder.goto(goal);
        cm.set({
          state: `Caminando hacia el jugador ${target}`,
          time: new Date()
        })
      } else {
        // Intentar encontrar bloque
        const block = bot.findBlock({
          matching: (b) => b.name === target, maxDistance: config.OBSERVATION_DISTANCE
        });

        if (!block) {
          cm.set({
            state: `Intente caminar hacia un ${target} pero no lo encontré`,
            time: new Date()
          });
          throw new Error(`No encontré ningún player ni bloque ${target} cercano`);
        }

        const goal = new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2);
        await bot.pathfinder.goto(goal);
        cm.set({
          state: `Caminando hacia el bloque ${target} cercano`,
          time: new Date()
        });
      }
    }
  },

  followPlayer: {
    name: "followPlayer",
    description: "Sigue a un jugador específico",
    params: ["playerName"],
    execute: async (bot, params, cm) => {
      const {playerName} = params;
      const players = utilActions.getNearbyPlayers.execute(bot);
      if (!players.includes(playerName)) {
        cm.set({
          state: `Intente seguir al jugador ${playerName} pero no lo encontré`,
          time: new Date()
        });
        throw new Error(`No encontré al jugador ${playerName} cercano`);
      }
      const player = bot.players[playerName];
      const goal = new goals.GoalFollow(player.entity, 2);
      bot.pathfinder.setGoal(goal, true);
      cm.set({
        state: `Siguiendo al jugador ${playerName}`,
        time: new Date()
      });
    }
  },

  stopMoving: {
    name: "stopMoving",
    description: "Detiene cualquier movimiento actual",
    params: [], execute: async (bot, params, cm) => {
      bot.pathfinder.setGoal(null);
      cm.set({
        state: `Me detuve en una posición`,
        time: new Date()
      })
    }
  },

  // ==================== INTERACCIÓN CON BLOQUES ====================
  attackPlayer: {
    name: "attackPlayer",
    description: "Ataca a un jugador específico cuerpo a cuerpo por un tiempo determinado",
    params: ["playerName", "secondsTime (default: 4)"],
    execute: async (bot, params, cm) => {
      const {playerName, secondsTime = 4} = params;
      const playersAround = utilActions.getNearbyPlayers.execute(bot);

      if (!playersAround.includes(playerName)) {
        cm.set({
          state: `Intente atacar al jugador ${playerName} pero no lo encontré`,
          time: new Date()
        })
        throw new Error(`No encontré al jugador "${playerName}" cercano`);
      }

      // `bot.getPlayer` no existe en mineflayer — era un copy/paste de
      // `bot.hawkEye.getPlayer`, que sí existe pero es del plugin de arco.
      // pvp.attack espera la entidad, no el objeto player.
      const target = bot.players[playerName]?.entity;

      if (!target) {
        throw new Error(`No encontré al jugador "${playerName}"`);
      }

      // Iniciar ataque
      await bot.pvp.attack(target);
      cm.set({
        state: `Atacando a ${playerName} por ${secondsTime} segundos`,
        time: new Date()
      })
      try {
        // Esperar el tiempo solicitado o que termine por sí solo
        await utilActions.waitUntilPvpEnds.execute(bot, {secondsTime});
      } finally {
        // Siempre detener el ataque, pase lo que pase
        console.log("Deteniendo ataque PVP...");
        cm.set({
          state: `Deteniendo ataque a ${playerName}`,
          time: new Date()
        })
        await bot.pvp.stop();
      }

      return `Ataqué a ${playerName} durante ${secondsTime} segundos`;
    }
  },
  hitPlayerWhitBowForLoop: {
    name: "hitWhitBowForLoop",
    description: "Dispara flechas con arco en un bucle durante un tiempo hacia un player",
    params: ["playerName", "secondsTime (opcional, default: 6)"],
    execute: async (bot, params, cm) => {
      const {playerName, secondsTime = 6} = params;

      const playersAround = utilActions.getNearbyPlayers.execute(bot);

      if (!playersAround.includes(playerName)) {
        throw new Error(`No encontré al jugador ${playerName} cercano`);
      }

      const target = bot.hawkEye.getPlayer(playerName);
      if (!target) {
        throw new Error(`No encontré al jugador ${playerName}`);
      }

      console.log("Encontrado, atacando por tiempo limitado con arco a ", playerName);

      bot.hawkEye.autoAttack(target, Weapons.bow);
      cm.set({
        state: `Atacando con arco a ${playerName} por ${secondsTime} segundos`,
        time: new Date()
      });
      // Esperar el tiempo solicitado o detener si hay error
      try {
        await utilActions.waitUntilAirHitsEnds.execute(bot, {secondsTime});
      } finally {
        // Pase lo que pase, detener el ataque
        console.log("Deteniendo ataque automático...");
        cm.set({
          state: `Deteniendo ataque con arco a ${playerName}`,
          time: new Date()
        });
        bot.hawkEye.stop();
      }
    }
  },
  throwSnowballs: {
    name: "throwSnowballs",
    description: "Lanza una cantidad de bolas de nieve hacia una entidad móvil cercana",
    params: ["mobNameOrPlayerName", "count (opcional, default: 1, maximo: 16)"],
    execute: async (bot, params, cm) => {
      const {mobNameOrPlayerName, count = 1} = params;
      const playersAround = utilActions.getNearbyPlayers.execute(bot);
      let target = null;
      if (playersAround.includes(mobNameOrPlayerName)) {
        target = bot.hawkEye.getPlayer(mobNameOrPlayerName);
      } else {
        target = bot.nearestEntity(
          (entity) =>
            entity.name === mobNameOrPlayerName &&
            entity.position.distanceTo(bot.entity.position) < config.OBSERVATION_DISTANCE / 2
        );
      }

      if (!target) {
        throw new Error(`No encontré ninguna entidad ni jugador ${mobNameOrPlayerName} cercana`);
      }
      for (let i = 0; i < count; i++) {
        bot.hawkEye.oneShot(target, Weapons.snowball);
      }

      // Esperar el tiempo solicitado o detener si hay error
      try {
        let time = 3;
        if (count > 5) time = 4;
        if (count > 10) time = 6;
        cm.set({
          state: `Lancé ${count} bolas de nieve hacia ${mobNameOrPlayerName}`,
          time: new Date()
        });
        await utilActions.waitUntilAirHitsEnds.execute(bot, {secondsTime: time});
      } catch (e) {
        // Pase lo que pase, detener el ataque
        console.log("Deteniendo ataque automático...");
        cm.set({
          state: `Intente lanzar bolas de nieve a ${mobNameOrPlayerName} pero no pude`,
          time: new Date()
        });
        bot.hawkEye.stop();
      }
    }
  },
  hitOnceWithBow: {
    name: "hitOnceWithBow",
    description: "Dispara una flecha con arco solo una vez hacia una entidad móvil cercana de un tipo específico",
    params: ["mobNameOrPlayerName"],
    execute: async (bot, params, cm) => {
      const {mobNameOrPlayerName} = params;
      const playersAround = utilActions.getNearbyPlayers.execute(bot);
      let target = null;
      if (playersAround.includes(mobNameOrPlayerName)) {
        target = bot.hawkEye.getPlayer(mobNameOrPlayerName);
      } else {
        target = bot.nearestEntity(
          (entity) =>
            entity.name === mobNameOrPlayerName &&
            entity.position.distanceTo(bot.entity.position) < config.OBSERVATION_DISTANCE / 2
        );
      }
      console.log("Target for bow attack:", target);
      if (!target) {
        throw new Error(`No encontré ninguna entidad ni jugador ${mobNameOrPlayerName} cercana`);
      }
      bot.hawkEye.oneShot(target, Weapons.bow)
      try {
        cm.set({
          state: `Disparé una flecha con arco hacia ${mobNameOrPlayerName}`,
          time: new Date()
        })
        await utilActions.waitUntilAirHitsEnds.execute(bot, {secondsTime: 4});
      } catch (e) {
        // Pase lo que pase, detener el ataque
        console.log("Deteniendo ataque automático...");
        cm.set({
          state: `Intente disparar una flecha a ${mobNameOrPlayerName} pero no pude`,
          time: new Date()
        });
        bot.hawkEye.stop();
      }

    }
  },
  killMob: {
    name: "killMob",
    description: "Mata una entidad móvil cercana de un tipo específico",
    params: ["mobName"],
    execute: async (bot, params, cm) => {
      const {mobName} = params;

      const entity = bot.nearestEntity(
        (entity) =>
          entity.name === mobName &&
          entity.position.distanceTo(bot.entity.position) < config.OBSERVATION_DISTANCE / 2
      );

      if (!entity) {
        cm.set({
          state: `Intente matar al mob cercano ${mobName} pero no lo encontré`,
          time: new Date()
        });
        throw new Error(`No encontré ninguna entidad ${mobName} cercana`);
      }
      await bot.pathfinder.goto(
        new goals.GoalBlock(entity.position.x, entity.position.y, entity.position.z)
      );
      await bot.pvp.attack(entity);

      let droppedItem;
      try {
        droppedItem = await utilActions.waitForMobRemoved(bot, entity, 8);
        cm.set({
          state: `Maté al bot ${mobName}`,
          time: new Date()
        });
      } catch (err) {
        cm.set({
          state: `No pude matar al bot ${mobName}`,
          time: new Date()
        });
        bot.chat(` Error matando al mob: ${err.message}`);
        throw err;
      }

      if (droppedItem) {
        try {
          await bot.pathfinder.goto(
            new goals.GoalBlock(
              droppedItem.position.x,
              droppedItem.position.y,
              droppedItem.position.z
            )
          );
          cm.set({
            state: `Recogi ítem caído ${droppedItem.name} del mob ${mobName}`,
            time: new Date()
          });
        } catch (err) {
          bot.chat("No pude recoger el ítem");
        }
      }
    }
  },
  mineBlock: {
    name: "mineBlock",
    description: "Mina uno o varios bloques de un tipo específico cercano",
    params: ["blockType", "count (opcional default: 1, maximo 4)"],
    execute: async (bot, params, cm) => {
      let {blockType, count = 1} = params;
      if (count > 4) {
        count = 4;
      }
      const blockTypeId = getBlockId(blockType);
      if (blockTypeId === null) {
        bot.chat(`Tipo de bloque desconocido: ${blockType}`);
        return;
      } else {
        console.log(`Buscando bloques de tipo ${blockType} (ID: ${blockTypeId})`);
      }
      // const block = bot.findBlock({
      //   matching: blockTypeId,
      //   // maxDistance: config.OBSERVATION_DISTANCE*2,
      //   count: count
      // })
      const blocks = bot.findBlocks({
        matching: blockTypeId,
        maxDistance: config.OBSERVATION_DISTANCE*2,
        count: count
      })

      if (blocks.length === 0) {
        bot.chat("No encontré ningún bloque " + blockType + " cercano");
        cm.set({
          state: `Intente minar pero no encontré ningún bloque ${blockType} cercano`,
          time: new Date()
        });
        return
      }

      const targets = []
      for (let i = 0; i < Math.min(blocks.length, count); i++) {
        targets.push(bot.blockAt(blocks[i]))
      }

      console.log(`Encontré un total de ${targets.length} bloques de ${blockType} en la vena`);

      try {
        cm.set({
          state: `Minando ${Math.min(count, targets.length)} bloques de ${blockType}`,
          time: new Date()
        })
        await bot.collectBlock.collect(targets,{ignoreNoPath :true});
        bot.chat('Done')
      } catch (err) {
        bot.chat(err.message)
        cm.set({
          state: `Error minando bloques de ${blockType}`,
          time: new Date()
        })
        console.log(err)
      }

    }
  },
  // placeBlock: {
  //   name: "placeBlock",
  //   description: "Coloca un bloque del inventario en una posición relativa",
  //   params: ["blockType", "position (opcional default: frente al bot)"],
  //   execute: async (bot, params) => {
  //     const {blockType, position} = params;
  //     const item = bot.inventory.items().find(i => i.name === blockType);
  //
  //     if (!item) {
  //       throw new Error(`No tengo ${blockType} en mi inventario`);
  //     }
  //
  //     await bot.equip(item, 'hand');
  //
  //     let referenceBlock;
  //     if (position) {
  //       referenceBlock = bot.blockAt(position);
  //     } else {
  //       // Coloca frente al bot
  //       const frontPos = bot.entity.position.offset(0, -1, 1);
  //       referenceBlock = bot.blockAt(frontPos);
  //     }
  //
  //     if (!referenceBlock) {
  //       throw new Error("No puedo encontrar un bloque de referencia para colocar");
  //     }
  //
  //     await bot.placeBlock(referenceBlock, new bot.Vec3(0, 1, 0));
  //     return `Coloqué ${blockType}`;
  //   }
  // }, // ==================== ITEMS ====================
  // equipItem: {
  //   name: "equipItem",
  //   description: "Equipa un item del inventario",
  //   params: ["itemName", "destination ('hand', 'head', 'torso', 'legs', 'feet')"],
  //   execute: async (bot, params, cm) => {
  //     const {itemName, destination = 'hand'} = params;
  //     const item = bot.inventory.items().find(i => i.name === itemName);
  //
  //     if (!item) {
  //       throw new Error(`No tengo ${itemName} en mi inventario`);
  //     }
  //
  //     await bot.equip(item, destination);
  //     return `Equipé ${itemName} en ${destination}`;
  //   }
  // },

  dropItem: {
    name: "dropItem",
    description: "Suelta items del inventario",
    params: ["itemName", "quantity (opcional, default: todo)"],
    execute: async (bot, params, cm) => {
      const {itemName, quantity} = params;
      const item = bot.inventory.items().find(i => i.name === itemName);

      if (!item) {
        throw new Error(`No tengo ${itemName} en mi inventario`);
      }

      const amountToDrop = quantity || item.count;
      await bot.toss(item.type, null, amountToDrop);
      cm.set({
        state: `Solté ${amountToDrop} de ${itemName}`,
        time: new Date()
      });
    }
  },

  collectNearby: {
    name: "collectNearby",
    description: "Recoge items tirados del suelo cercanos",
    params: ["itemType (opcional)"],
    execute: async (bot, params, cm) => {
      const {itemType} = params;
      const items = Object.values(bot.entities).filter(e => {
        // (archivo superseded por src/action/catalog/) `objectType` es un
        // alias deprecado que loguea en cada acceso.
        return (e.name === 'item' || e.displayName === 'Item') &&
          e.position.distanceTo(bot.entity.position) < config.OBSERVATION_DISTANCE &&
          (!itemType || e.name === itemType);
      });

      if (items.length === 0) {
        return `No encontré items${itemType ? ` de tipo ${itemType}` : ''} cerca`;
      }

      for (const item of items.slice(0, 5)) {
        const goal = new goals.GoalNear(item.position.x, item.position.y, item.position.z, 1);
        await bot.pathfinder.goto(goal);
        await bot.waitForTicks(20);
      }
      cm.set({
        state: `Recogí ${items.length} items${itemType ? ` de tipo ${itemType}` : ''} cercanos`,
        time: new Date()
      });
    }
  },

  // ==================== COMUNICACIÓN ====================
  chat: {
    description: "Envía un mensaje al chat general",
    params: ["message"],
    execute: async (bot, params, cm) => {
      const {message} = params;
      bot.chat(message);
      cm.set({
        state: `Enviaste por el chat general de Minecraft: '${message}'`,
        time: new Date()
      });
    }
  },

  whisper: {
    description: "Envía un mensaje privado a un jugador, usar solo para cosas privadas",
    params: ["playerName", "message"],
    execute: async (bot, params, cm) => {
      const {playerName, message} = params;
      bot.whisper(playerName, message);
      cm.set({
        state: `Enviaste un mensaje privado a ${playerName}: '${message}'`,
        time: new Date()
      });
    }
  },
  nodHead: {
    description: "Asiente con la cabeza (mueve la cámara hacia arriba y abajo)",
    params: [],
    execute: async (bot, params) => {
      const originalPitch = bot.entity.pitch;
      const upPitch = Math.max(originalPitch - 0.5, -Math.PI / 2);
      const downPitch = Math.min(originalPitch + 0.5, Math.PI / 2);

      await bot.look(bot.entity.yaw, upPitch, true);
      await bot.waitForTicks(10);
      await bot.look(bot.entity.yaw, downPitch, true);
      await bot.waitForTicks(10);
      await bot.look(bot.entity.yaw, originalPitch, true);
    },
    shakeHead: {
      description: "Niega con la cabeza (mueve la cámara hacia izquierda y derecha)",
      params: [],
      execute: async (bot, params) => {
        const originalYaw = bot.entity.yaw;
        const leftYaw = originalYaw - 0.5;
        const rightYaw = originalYaw + 0.5;

        await bot.look(leftYaw, bot.entity.pitch, true);
        await bot.waitForTicks(10);
        await bot.look(rightYaw, bot.entity.pitch, true);
        await bot.waitForTicks(10);
        await bot.look(originalYaw, bot.entity.pitch, true);
      }
    }
  }
  // ==================== INFORMACIÓN ====================
  // getInventory: {
  //   description: "Obtiene el inventario actual (ya disponible en observations)",
  //   params: [],
  //   execute: async (bot, params) => {
  //     const items = bot.inventory.items().reduce((acc, item) => {
  //       if (acc[item.name]) {
  //         acc[item.name] += item.count;
  //       } else {
  //         acc[item.name] = item.count;
  //       }
  //       return acc;
  //     }, {});
  //     return JSON.stringify(items);
  //   }
  // },

  // getNearbyBlocks: {
  //   description: "Obtiene bloques cercanos de un tipo específico",
  //   params: ["blockType", "radius (opcional, default: 16)"],
  //   execute: async (bot, params) => {
  //     const {blockType, radius = 16} = params;
  //     const blocks = bot.findBlocks({
  //       matching: (b) => b.name === blockType, maxDistance: radius, count: 100
  //     });
  //     return `Encontré ${blocks.length} bloques de ${blockType} cerca`;
  //   }
  // },

  // getNearbyPlayers: {
  //   description: "Obtiene jugadores cercanos",
  //   params: ["radius (opcional, default: 32)"],
  //   execute: async (bot, params) => {
  //     const {radius = 32} = params;
  //     const players = Object.values(bot.players).filter(p => {
  //       return p.entity && p.entity.position.distanceTo(bot.entity.position) < radius;
  //     }).map(p => p.username);
  //     return `Jugadores cerca: ${players.join(', ')}`;
  //   }
  // }
};

export default primitiveActions;
