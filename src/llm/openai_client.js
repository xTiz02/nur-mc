import OpenAI from 'openai';
import config from '../../util/constants.js';
import {stripCodeFence} from './llm_client.js';

/**
 * Cliente OpenAI. Habla contra la API oficial o contra cualquier gateway
 * compatible, según `OPENAI_BASE_URL` del .env.
 */
export class OpenAILLMClient {
  constructor(opts = {}) {
    const cfg = {...config.LLM.openai, ...opts};

    if (!cfg.apiKey) {
      throw new Error('Falta OPENAI_API_KEY en el .env');
    }

    this._model = cfg.model;
    this._jsonMode = cfg.jsonMode === true;
    this._client = new OpenAI({
      apiKey: cfg.apiKey,
      // Sin baseURL definida se usa la de OpenAI.
      ...(cfg.baseURL ? {baseURL: cfg.baseURL} : {}),
      timeout: config.LLM.TIMEOUT_MS,
    });
  }

  get model() {
    return this._model;
  }

  async complete({
    systemPrompt = '',
    userPrompt = '',
    temperature = config.LLM.TEMPERATURE,
    maxOutputTokens = config.LLM.MAX_OUTPUT_TOKENS,
    jsonOutput = false,
  } = {}) {
    try {
      const res = await this._client.chat.completions.create({
        model: this._model,
        temperature,
        reasoning_effort: "medium",
        max_tokens: maxOutputTokens,
        // Ver `jsonMode` en constants: contra este gateway el parámetro
        // ROMPE la salida en vez de arreglarla, así que por defecto se
        // confía en la instrucción del prompt.
        ...(jsonOutput && this._jsonMode ? {response_format: {type: 'json_object'}} : {}),
        messages: [
          ...(systemPrompt ? [{role: 'system', content: systemPrompt}] : []),
          {role: 'user', content: userPrompt},
        ],
      });
      console.log(`----------------------[llm/openai] completado: ${res.usage?.total_tokens || 0} tokens ------------------------------`);
      return stripCodeFence(res.choices?.[0]?.message?.content || '');
    } catch (err) {
      // Contrato: no lanzar. Un problema de red no puede tumbar el bucle.
      console.error(`[llm/openai] falló la llamada: ${err.message}`);
      return '';
    }
  }
}

export default OpenAILLMClient;
