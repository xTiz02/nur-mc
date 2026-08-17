import {getEnvironmentData} from "../action/parse_observation.js";
import ActionExecutor from '../action/executor.js';
import {interactiveActions} from "../action/interaction_action.js";
import AttackManager from "./attacked.js";

class AgentManager {
  constructor(bot, llmClient, context, executor) {
    this.bot = bot;
    this.llmClient = llmClient;
    this.attacktManager = null;
    this.executor = executor
    this.cm = context;
    this.isMoving = false;
    this.isDefendingOfMobs = false;
  }
  setIsMoving(value) {
    this.isMoving = value;
  }

  botIsDefendingOfMobs() {
    return this.isDefendingOfMobs;
  }

  setIsDefendingOfMobs(value) {
    this.isDefendingOfMobs = value;
  }

  botIsMoving() {
    return this.isMoving;
  }

  setAttackManager(value) {
    this.attacktManager = value;
  }

  async executeActionPrompt(prompt, requestId) {
    // 1. Obtener estado del entorno
    const environmentData = getEnvironmentData(this.bot);
    // console.log("Datos del Mundo: ", environmentData)
    // 2. Consultar a Gemini
    console.log(' Consultando a Gemini...');
    const llmResponse = await this.llmClient.decideActions(prompt,
        environmentData,this.cm.getContextSummary());

    console.log(` Gemini decidió: ${llmResponse.reasoning}`);

    if (llmResponse.actions.length > 0) {
      console.log(
          ` Acciones a ejecutar: ${llmResponse.actions.map(a => a.name).join(
              ', ')}`);
    }

    // 3. Ejecutar acciones
    if (llmResponse.actions.length === 0) {
      return {
        requestId,
        success: true,
        actions: [],
        reasoning: llmResponse.reasoning,
        results: [],
        environment: environmentData
      };
    }

    const executionResult = await this.executor.executeActions(
        llmResponse.actions,
        requestId
    );

    console.log(
        ` Petición [${requestId}] completada: ${executionResult.completedActions}/${executionResult.totalActions} acciones exitosas\n`);

    // 4. Enviar resultado
    return {
      requestId,
      success: executionResult.success,
      actions: llmResponse.actions.map(a => a.name),
      reasoning: llmResponse.reasoning,
      results: executionResult.results,
      completedActions: executionResult.completedActions,
      totalActions: executionResult.totalActions,
      environment: getEnvironmentData(this.bot)
    };
  }

  async executeViewPlayerFace(playerName, requestId) {
    await interactiveActions.lookAtNearbyPlayer.execute(this.bot,playerName,this.cm)
  }

  async executeRegisteredAttack(attackerName, victimName, weaponName, isPlayer) {
    if (!this.attacktManager) {
      throw new Error("AttackManager no está configurado");
    }
    console.log(`Ejecutando ataque registrado: ${attackerName} ataca a ${victimName} con ${weaponName}`);
    if (isPlayer) {
      this.attacktManager.registerAttack(attackerName, victimName, weaponName);
    } else {
      await this.attacktManager.registerMobAttack(attackerName, victimName, weaponName);
    }
  }

  async stopExecution() {
    await this.executor.stopExecution();
  }

  isExecuting() {
    return this.executor.isExecuting;
  }
}

export default AgentManager;