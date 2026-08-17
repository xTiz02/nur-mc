import {GoogleGenAI} from '@google/genai';
import config from '../../util/constants.js';
import {stripCodeFence} from './llm_client.js';

/**
 * Cliente Gemini (Vertex AI), con la misma interfaz que el de OpenAI.
 *
 * Existe para que cambiar de proveedor sea cambiar `LLM.PROVIDER` en
 * constants y nada más.
 */
export class GeminiLLMClient {
  constructor(opts = {}) {
    const cfg = {...config.LLM.gemini, ...opts};

    if (!cfg.project) {
      throw new Error('Falta PROJECT_ID en el .env');
    }

    this._model = cfg.model;
    this._ai = new GoogleGenAI({
      vertexai: true,
      project: cfg.project,
      location: cfg.location,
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
      const res = await this._ai.models.generateContent({
        model: this._model,
        contents: userPrompt,
        config: {
          temperature,
          maxOutputTokens,
          ...(systemPrompt ? {systemInstruction: systemPrompt} : {}),
          ...(jsonOutput ? {responseMimeType: 'application/json'} : {}),
        },
      });

      return stripCodeFence(res.text || '');
    } catch (err) {
      console.error(`[llm/gemini] falló la llamada: ${err.message}`);
      return '';
    }
  }
}

export default GeminiLLMClient;
