export default {
  // Minecraft
  MINECRAFT_HOST: 'localhost',
  MINECRAFT_PORT: 5050,
  BOT_USERNAME: 'Nila',
  OBSERVATION_DISTANCE: 32, // Debe ser múltiplo de 16
  // WebSocket
  PYTHON_AGENT_PORT: 8081,
  PYTHON_AGENT_HOST: 'localhost',

  // Configuraciones
  ENVIRONMENT_UPDATE_INTERVAL: 10000, // 10 segundos
  MAX_ACTIONS_PER_REQUEST: 10,
  OBSERVATION_RADIUS: {
    x: 8,
    y: 2,
    z: 8
  },
  NEARBY_BLOCKS_RADIUS: 16,
  MAX_RETRIES: 3,
  ACTION_TIMEOUT: 60000, // 30 segundos
  ATTACKED_INTERVAL: 3000, // 4 segundos
  CLEAR_CONTEXT_N: 10, // Mantener últimos N eventos en el contexto
};