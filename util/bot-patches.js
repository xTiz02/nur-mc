import {
  isSeatedInVehicle,
  reconcileVehiclePassengers,
  recordVehicleMovement,
  resetVehicleTracking,
  syncVehicleState,
} from './vehicle.js';

/* Esta funcion inyecta parches personalizados en el bot de mineflayer para agregar funcionalidades adicionales.
 como emitir eventos de chat, contar items en el inventario y emitir eventos de guardado. */

function inject(bot) {
  bot._chat = bot.chat;
  bot.chat = (message) => {
    bot.emit("chatEvent", "bot", message);
    bot._chat(message);
  };

  bot.inventoryUsed = () => {
    return bot.inventory.slots.slice(9, 45).filter(
        (item) => item !== null).length;
  };

  bot.save = function (eventName) {
    bot.emit("save", eventName);
  };

  installToolSafetyPatch(bot);
  installVehicleSafetyPatches(bot);
}

/**
 * Corrige tres huecos de Mineflayer 4.33 al ir sentado en un barco:
 * 1) `entityGone` se registra en `bot` (Mineflayer lo registró por error en `bot._client`).
 * 2) `set_passengers` sin `bot.entity.id` en el arreglo también limpia `bot.vehicle`.
 * 3) `bot.look` envía el paquete `'look'` aunque `shouldUsePhysics` esté en `false`, y
 *    `entityMoved` mantiene `bot.entity.position` sincronizada con la del barco.
 */
function installVehicleSafetyPatches(bot) {
  if (!bot || bot._nilaVehiclePatched) return;
  bot._nilaVehiclePatched = true;

  if (typeof bot.on === 'function') {
    bot.on('entityGone', (entity) => {
      if (bot.vehicle && entity === bot.vehicle) {
        bot.vehicle = null;
        resetVehicleTracking(bot);
      }
    });
    bot.on('death', () => {
      bot.vehicle = null;
      resetVehicleTracking(bot);
    });
    bot.on('entityMoved', (entity) => {
      if (bot.vehicle && entity === bot.vehicle) {
        recordVehicleMovement(bot, entity);
        syncVehicleState(bot);
      }
    });
  }

  if (typeof bot._client?.on === 'function') {
    bot._client.on('set_passengers', ({entityId, passengers}) => {
      reconcileVehiclePassengers(bot, entityId, passengers);
      if (
        bot.vehicle &&
        entityId === bot.vehicle.id &&
        Array.isArray(passengers) &&
        bot.entity?.id !== undefined &&
        !passengers.includes(bot.entity.id)
      ) {
        bot.vehicle = null;
        resetVehicleTracking(bot);
      }
    });
  }

  if (typeof bot.look === 'function' && !bot.look._nilaVehiclePatched) {
    const originalLook = bot.look.bind(bot);
    const wrappedLook = async function (yaw, pitch, force) {
      const seated = isSeatedInVehicle(bot);
      const res = await originalLook(yaw, pitch, seated ? true : force);
      if (seated && bot._client?.write && bot.entity) {
        bot._client.write('look', {
          yaw: Math.fround((Math.PI - bot.entity.yaw) * (180 / Math.PI)),
          pitch: Math.fround(-bot.entity.pitch * (180 / Math.PI)),
          onGround: Boolean(bot.entity.onGround),
          flags: {onGround: Boolean(bot.entity.onGround), hasHorizontalCollision: false},
        });
      }
      return res;
    };
    wrappedLook._nilaVehiclePatched = true;
    bot.look = wrappedLook;
  }
}

/**
 * Evita la recursión asíncrona infinita de `mineflayer-tool` (`equipForBlock`)
 * cuando `getFromChest` es `true` pero no hay cofres configurados (o ninguno
 * aporta herramienta válida) y el inventario no puede cosechar el bloque.
 */
function installToolSafetyPatch(bot) {
  const tool = bot?.tool;
  if (!tool?.equipForBlock || tool.equipForBlock._nilaPatched) return;

  const originalEquip = tool.equipForBlock.bind(tool);
  const safeEquip = function (block, options = {}, cb) {
    if (typeof options === 'function') {
      return originalEquip(block, {getFromChest: false}, options);
    }
    const opts = (options && typeof options === 'object') ? options : {};
    const tieneCofres = Array.isArray(tool.chestLocations) && tool.chestLocations.length > 0;
    const safeOpts = (!tieneCofres || opts.__nilaChestChecked)
      ? {...opts, getFromChest: false}
      : {...opts, __nilaChestChecked: true};
    return originalEquip(block, safeOpts, cb);
  };
  safeEquip._nilaPatched = true;
  tool.equipForBlock = safeEquip;
}

export {inject, installToolSafetyPatch, installVehicleSafetyPatches};
