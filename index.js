import 'dotenv/config';
import MinecraftBot from './nila.js';
import {buildLLMClient} from './src/llm/factory.js';
import {ObjectiveLoop} from './src/agent/objective_loop.js';
import {NilaBridge} from './src/bridge/nila_bridge.js';
import {EventFilter} from './src/bridge/event_filter.js';
import config from './util/constants.js';

/**
 * Arranque del agente de Minecraft.
 *
 * Orden de armado, que importa:
 *   1. bot + core (slot, interrupción, narración) + capas L0/L1
 *   2. LLM (L3 lo necesita)
 *   3. bucle de objetivo (L3)
 *   4. puente con Nila + filtro de eventos
 *
 * El agente funciona SOLO aunque Nila no esté: los reflejos y el
 * micromovimiento no dependen de nadie. Sin Nila simplemente no le llegan
 * objetivos.
 */
async function main() {
  console.log('═══ AGENTE DE MINECRAFT — NILA ═══\n');

  try {
    const minecraftBot = new MinecraftBot();
    await minecraftBot.connect();
    const bot = minecraftBot.getBot();
    const slot = minecraftBot.slot;

    console.log(`\n[llm] proveedor: ${config.LLM.PROVIDER}`);
    const llm = await buildLLMClient();
    console.log(`[llm] modelo: ${llm.model}`);

    // El puente se declara antes del bucle para poder pasarle el reporte,
    // y el bucle antes de conectar para que el puente lo tenga listo.
    let bridge = null;
    const loop = new ObjectiveLoop(bot, slot, llm, {
      onReport: (r) => bridge?.sendEvent({
        tipo: r.tipo,
        mensaje: r.mensaje,
        objetivo: r.objetivo || '',
        decision: r.tipo === 'objetivo_imposible' || r.tipo === 'objetivo_trabado' || r.tipo === 'objetivo_abandonado',
      }),
    });

    bridge = new NilaBridge(bot, slot, loop);
    bridge.connect();

    const filtro = new EventFilter(bot, bridge);

    minecraftBot.setAgent({
      // Compatibilidad con los handlers de nila.js, que preguntan si hay
      // algo ejecutándose antes de tocar la cámara.
      isExecuting: () => slot.busy,
      botIsMoving: () => bot.pathfinder?.isMoving?.() || false,
      setIsMoving: () => {},
      executeRegisteredAttack: () => {},
    });

    console.log('\n Sistema listo.');
    console.log(' Reflejos y micromovimiento andando; esperando a Nila para objetivos.\n');

    // Monitor preventivo de memoria en segundo plano
    const memInterval = setInterval(() => {
      const usage = process.memoryUsage();
      const heapMb = Math.round(usage.heapUsed / 1024 / 1024);
      if (heapMb > 800) {
        console.warn(`[mem] Heap elevado (${heapMb} MB).`);
        if (global.gc) {
          try { global.gc(); } catch {}
        }
      }
    }, 60000);
    memInterval.unref();

    process.on('SIGINT', async () => {
      console.log('\n\n Cerrando...');
      clearInterval(memInterval);
      filtro.stop();
      loop.stop();
      bot.layers?.stop();
      await slot.shutdown().catch(() => {});
      bridge.disconnect();
      bot.povProxy?.close?.();
      minecraftBot.disconnect();
      process.exit(0);
    });

  } catch (error) {
    console.error('\n Error fatal:', error);
    process.exit(1);
  }
}

process.on('unhandledRejection', (error) => {
  console.error(' Promesa rechazada no manejada:', error);
});

process.on('uncaughtException', (error) => {
  console.error(' Excepción no capturada:', error);
  process.exit(1);
});

main();
