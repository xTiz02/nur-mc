import {tiempoLimite} from './registry.js';
import actionRegistry from '../action/index.js';
import config from '../../util/constants.js';
import {assertCanExecuteInVehicle} from '../../util/vehicle.js';
import {StopReason} from '../core/index.js';

/**
 * Corre acciones a través del slot único del core.
 *
 * Qué cambió respecto de la versión anterior:
 *
 *  - Ya no hay un booleano `isExecuting` propio ni un `Promise.race` de
 *    timeout. El slot es la única fuente de verdad sobre qué se está
 *    ejecutando, y su timeout SÍ cancela la acción en vez de dejarla viva.
 *  - Si una acción es interrumpida, se abortan las que quedaban. Antes se
 *    seguía con la siguiente, lo cual es exactamente lo que no se quiere:
 *    si algo pisó la acción es porque hay algo más importante pasando.
 *  - La narración de cada acción sube en el resultado. Es lo que después
 *    lee la capa de arriba para contarle a Nila qué pasó.
 */
class ActionExecutor {
  constructor(bot, cm, slot = null) {
    this.bot = bot;
    this.cm = cm;
    this.slot = slot || bot.actionSlot;
    this.currentRequestId = null;

    if (!this.slot) {
      throw new Error(
        'ActionExecutor necesita el core instalado (installCore(bot)) o un slot explícito',
      );
    }
  }

  /** Se lee como propiedad desde AgentManager y nila.js. */
  get isExecuting() {
    return this.slot.busy;
  }

  async executeActions(actions, requestId) {
    this.currentRequestId = requestId;

    const results = [];
    let allSuccessful = true;

    try {
      for (let i = 0; i < actions.length; i++) {
        const action = actions[i];
        console.log(
          `[${requestId}] Ejecutando acción ${i + 1}/${actions.length}: ${action.name}`,
        );

        const actionDef = actionRegistry.get(action.name);
        if (!actionDef) {
          allSuccessful = false;
          results.push({
            action: action.name,
            success: false,
            error: `La acción '${action.name}' no existe`,
          });
          console.error(`[${requestId}] ✗ ${action.name}: no existe`);
          continue;
        }

        // Validación contra el schema declarado. El error que sale de acá es
        // legible a propósito: es lo que va a leer el LLM para corregirse.
        const check = actionRegistry.validate(action.name, action.params || {});
        if (!check.ok) {
          allSuccessful = false;
          results.push({
            action: action.name,
            success: false,
            error: check.errors.join('; '),
          });
          console.error(`[${requestId}] ✗ ${action.name}: ${check.errors.join('; ')}`);
          continue;
        }
        for (const note of check.notes) {
          console.log(`[${requestId}]   ~ ${action.name}: ${note}`);
        }

        try {
          assertCanExecuteInVehicle(this.bot, actionDef);
        } catch (err) {
          allSuccessful = false;
          results.push({
            action: action.name,
            success: false,
            error: err.message,
          });
          console.error(`[${requestId}] ✗ ${action.name}: ${err.message}`);
          continue;
        }

        const outcome = await this.slot.run(
          `action:${action.name}`,
          (bot) => actionDef.execute(bot, check.args),
          {timeoutMs: tiempoLimite(actionDef)},
        );

        // La narración es el canal hacia arriba. El ContextManager es el log
        // persistente del stream y se alimenta de acá — las acciones ya no lo
        // tocan directamente.
        if (outcome.narration && this.cm) {
          this.cm.set({state: outcome.narration, time: new Date()});
        }

        results.push({
          action: action.name,
          success: outcome.status === 'ok',
          status: outcome.status,
          narration: outcome.narration,
          error: outcome.error,
          reportable: outcome.reportable,
        });

        if (outcome.status === 'ok') {
          console.log(`[${requestId}] ✓ ${action.name}${outcome.narration ? `: ${outcome.narration}` : ''}`);
        } else {
          allSuccessful = false;
          console.log(`[${requestId}] ✗ ${action.name} [${outcome.status}] ${outcome.error || ''}`);
        }

        // Interrumpida = algo más importante tomó el control. Seguir con el
        // resto de la lista sería pisarlo de vuelta.
        if (outcome.status === 'interrupted') {
          console.log(`[${requestId}] Interrumpido; se descartan ${actions.length - i - 1} acción(es) pendientes`);
          break;
        }

        await this.bot.waitForTicks(10);
      }

      return {
        success: allSuccessful,
        results,
        totalActions: actions.length,
        completedActions: results.filter(r => r.success).length,
      };
    } finally {
      this.currentRequestId = null;
    }
  }

  async stopExecution() {
    if (!this.slot.busy) return;
    const label = this.slot.label;
    await this.slot.stop(StopReason.ORDER);
    console.log(`[${this.currentRequestId}] Ejecución detenida manualmente (${label})`);
  }

  areExecuting() {
    return this.slot.busy;
  }
}

export default ActionExecutor;


