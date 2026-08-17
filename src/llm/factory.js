import config from '../../util/constants.js';

export const SUPPORTED_PROVIDERS = ['openai', 'gemini'];

/**
 * Construye el cliente LLM del proveedor pedido.
 *
 * Ningún consumidor importa un proveedor concreto: piden acá y hablan contra
 * la interfaz de `llm_client.js`. Cambiar de modelo es cambiar
 * `LLM.PROVIDER` en `util/constants.js`.
 *
 * Los imports son dinámicos para no cargar el SDK del proveedor que no se
 * usa — y para que falte una dependencia de uno no rompa al otro.
 */
export async function buildLLMClient(provider = config.LLM.PROVIDER, opts = {}) {
  const name = String(provider).toLowerCase();

  if (!SUPPORTED_PROVIDERS.includes(name)) {
    throw new Error(
      `Proveedor LLM desconocido: '${provider}'. Soportados: ${SUPPORTED_PROVIDERS.join(', ')}`,
    );
  }

  if (name === 'openai') {
    const {OpenAILLMClient} = await import('./openai_client.js');
    return new OpenAILLMClient(opts);
  }

  const {GeminiLLMClient} = await import('./gemini_llm_client.js');
  return new GeminiLLMClient(opts);
}
