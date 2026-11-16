import {getItemId} from '../../../util/mcData.js';
import {DROPS_RADIO, NEAR, formatCoords, goTo, goalNear} from './_helpers.js';
import {
  asegurarMesa, barrerDrops, contar, ensureItem, ponerBloque, seFunde,
} from './_skills.js';

/**
 * Craftear y fundir, resolviendo la cadena entera.
 *
 * Estas acciones valen UN prompt del agente y adentro hacen todo lo que en
 * Minecraft se da por sentado: conseguir los materiales, armar la mesa,
 * encender el horno. Ver `_skills.js` para el razonamiento de dónde está el
 * límite entre lo que se automatiza y lo que sigue siendo del agente.
 */
export default [
  {
    name: 'craftItem',
    description:
      'Craftea un ítem consiguiendo sola lo que le falte: si no tiene los ' +
      'materiales los busca y los pica, y si hace falta una mesa la pone. ' +
      'Usala directo — no hace falta juntar madera antes.',
    params: {
      itemName: {type: 'ItemName', description: 'qué craftear, por ejemplo stone_pickaxe'},
      count: {type: 'int', domain: [1, 16], default: 1, description: 'cuántos'},
    },
    // Alto a propósito: adentro puede caminar hasta un árbol, talarlo y
    // volver. Es una acción larga, no una lenta.
    timeoutMs: 300000,
    execute: async (bot, {itemName, count}) => {
      if (getItemId(itemName) === null) throw new Error(`No sé qué es ${itemName}`);

      const crudo = seFunde(itemName);
      if (crudo) {
        throw new Error(`${itemName} sale del horno. Usá smeltItem({itemName:"${itemName}"}).`);
      }

      const antes = contar(bot, itemName);
      bot.narrate(`Me pongo a craftear ${count} ${itemName} en ${formatCoords(bot.entity?.position)}.`);

      bot.checkInterrupt();
      await ensureItem(bot, itemName, antes + count);

      bot.checkInterrupt();
      const hechos = contar(bot, itemName) - antes;
      bot.narrate(hechos > 0
        ? `Terminé de craftear: obtuve ${hechos} ${itemName} (total en inventario: ${contar(bot, itemName)}).`
        : `No conseguí hacer ${itemName}.`);

      // Si crafteó armadura, que se la ponga.
      await bot.armorManager?.equipAll?.();
    },
  },

  {
    name: 'smeltItem',
    description:
      'Funde algo en un horno: consigue el mineral, el combustible y el ' +
      'horno sola si le faltan. Para lingotes de hierro, oro, cobre o vidrio.',
    params: {
      itemName: {type: 'ItemName', description: 'qué querés obtener, por ejemplo iron_ingot'},
      count: {type: 'int', domain: [1, 16], default: 1, description: 'cuántos'},
    },
    timeoutMs: 300000,
    execute: async (bot, {itemName, count}) => {
      const crudo = seFunde(itemName);
      if (!crudo) {
        throw new Error(`${itemName} no sale del horno. Si se craftea, usá craftItem.`);
      }

      // Los tres insumos, cada uno resuelto solo si falta.
      await ensureItem(bot, crudo, count);
      bot.checkInterrupt();

      const combustible = elegirCombustible(bot);
      if (!combustible) {
        await ensureItem(bot, 'coal', 1);
      }
      bot.checkInterrupt();

      const {horno, puesto} = await asegurarHorno(bot);
      bot.narrate(`Fundiendo ${count} ${crudo}.`);

      const furnace = await bot.openFurnace(horno);
      try {
        const fuel = elegirCombustible(bot);
        if (!fuel) throw new Error('Me quedé sin combustible para el horno');
        await furnace.putFuel(fuel.type, null, Math.min(fuel.count, 8));

        const mineral = bot.inventory.items().find(i => i.name === crudo);
        if (!mineral) throw new Error(`No tengo ${crudo} para fundir`);
        await furnace.putInput(mineral.type, null, Math.min(mineral.count, count));

        // Fundir toma ~10s por unidad. Se espera mirando la salida en vez de
        // dormir a ciegas, así una interrupción corta de verdad.
        const limite = Date.now() + 15000 * count + 10000;
        let sacados = 0;
        while (Date.now() < limite && sacados < count) {
          await bot.safeWait(1000);
          if (furnace.outputItem()) {
            const salida = await furnace.takeOutput();
            if (salida) sacados += salida.count;
          }
        }
        bot.checkInterrupt();
        bot.narrate(sacados > 0
          ? `Fundí ${sacados} ${itemName}.`
          : `El horno no llegó a darme ${itemName} a tiempo.`);
      } finally {
        try { furnace.close(); } catch { /* ya cerrado */ }
      }

      if (puesto) {
        try {
          await bot.dig(bot.blockAt(horno.position));
          await barrerDrops(bot, {radio: 5, max: 3});
          bot.narrate(`Recogí mi horno de ${formatCoords(horno.position)}.`);
        } catch { /* queda puesto */ }
      }
    },
  },

  {
    name: 'explore',
    description:
      'Camina UNA vez hacia una dirección para moverse de zona. Sólo usar ' +
      'si el objetivo pide explícitamente explorar; prohibido repetir en bucle.',
    params: {
      blocks: {type: 'int', domain:[8, 40], default: 20, description: 'cuántos bloques alejarse'},
      direction: {
        type: 'string', default: 'cualquiera',
        description: 'norte, sur, este, oeste o "cualquiera"',
      },
    },
    timeoutMs: 180000,
    execute: async (bot, {blocks, direction}) => {
      const [dx, dz] = rumbo(direction);
      const desde = bot.entity.position.clone();
      const destino = desde.offset(dx * blocks, 0, dz * blocks);

      bot.narrate(`Camino ${blocks} bloques hacia ${nombreDelRumbo(dx, dz)} desde ${formatCoords(desde)}.`);
      try {
        await goTo(bot, goalNear(destino, 4));
      } catch (err) {
        if (bot.isInterrupted()) throw err;
        // Que no llegue exacto no importa: lo que sirve es haberse movido.
      }

      await barrerDrops(bot, {radio: DROPS_RADIO});
      const actual = bot.entity?.position;
      const avanzado = actual ? Math.round(actual.distanceTo(desde)) : 0;
      bot.narrate(avanzado > 8
        ? `Avancé ${avanzado} bloques hasta ${formatCoords(actual)}.`
        : `Casi no pude avanzar desde ${formatCoords(desde)}, hay obstáculos en el camino.`);
    },
  },
];

/**
 * Horno cercano, del inventario, o crafteado — y SIEMPRE al alcance.
 *
 * El `goalNear(…, 2)` y el `blockAt` de nuevo no son adorno: `openFurnace`
 * abre una ventana del servidor, y el servidor la rechaza en silencio si el
 * bot está fuera del alcance del brazo o si el bloque que le pasás es el que
 * devolvió `placeBlock` antes de que la colocación se confirmara. Cuando eso
 * pasa, mineflayer se queda esperando y salta
 * `Event windowOpen did not fire within timeout of 20000ms`, que no dice nada
 * de la causa real.
 */
async function asegurarHorno(bot) {
  const cerca = bot.findBlock({matching: b => b?.name === 'furnace', maxDistance: NEAR});
  if (cerca) {
    await goTo(bot, goalNear(cerca.position, 2));
    bot.narrate(`Uso horno existente en ${formatCoords(cerca.position)}.`);
    return {horno: bot.blockAt(cerca.position), puesto: false};
  }
  if (contar(bot, 'furnace') === 0) {
    await ensureItem(bot, 'furnace', 1);
  }
  const puesto = await ponerBloque(bot, 'furnace');
  await goTo(bot, goalNear(puesto.position, 2));
  // Un respiro para que el servidor confirme la colocación antes de abrirlo.
  await bot.safeWait(400);
  return {horno: bot.blockAt(puesto.position), puesto: true};
}

/** Lo que sirve de combustible, de lo que más rinde a lo que menos. */
function elegirCombustible(bot) {
  const orden = ['coal_block', 'coal', 'charcoal', 'oak_planks', 'oak_log', 'stick'];
  for (const nombre of orden) {
    const item = bot.inventory.items().find(i => i.name === nombre);
    if (item) return item;
  }
  // Cualquier tabla o tronco de otra madera.
  return bot.inventory.items().find(i => i.name.endsWith('_planks') || i.name.endsWith('_log')) || null;
}

function rumbo(direccion) {
  const d = String(direccion || '').toLowerCase();
  if (d.startsWith('n')) return [0, -1];
  if (d.startsWith('s')) return [0, 1];
  if (d.startsWith('e')) return [1, 0];
  if (d.startsWith('o') || d.startsWith('w')) return [-1, 0];
  const opciones = [[0, -1], [0, 1], [1, 0], [-1, 0]];
  return opciones[Math.floor(Math.random() * opciones.length)];
}

function nombreDelRumbo(dx, dz) {
  if (dz < 0) return 'el norte';
  if (dz > 0) return 'el sur';
  if (dx > 0) return 'el este';
  return 'el oeste';
}
