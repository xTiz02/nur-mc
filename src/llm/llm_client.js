/**
 * Contrato de los clientes LLM.
 *
 * Misma regla que del lado de Python: **nunca se hardcodea un proveedor**.
 * Todo consumidor pide un cliente a la fábrica y habla con esta interfaz.
 *
 *   complete({systemPrompt, userPrompt, temperature, maxOutputTokens, jsonOutput})
 *     → Promise<string>
 *
 * Contrato importante: **una implementación NUNCA lanza**. Si la llamada
 * falla, devuelve `''` y loguea. Quien la usa decide qué hacer con el vacío;
 * que un problema de red tumbe el bucle del agente sería peor que un turno
 * perdido.
 */

/** Saca los ``` que los modelos meten aunque se les pida que no. */
export function stripCodeFence(raw) {
  if (!raw) return '';
  let text = String(raw).trim();
  text = text.replace(/^```(?:json|javascript|js)?\s*/i, '');
  text = text.replace(/\s*```$/, '');
  return text.trim();
}

/**
 * Parseo tolerante de JSON.
 *
 * Los modelos devuelven JSON con prosa alrededor bastante seguido. Se
 * intenta directo y, si falla, se recorta al primer objeto balanceado.
 * Devuelve `null` si no hay nada rescatable.
 */
export function parseJsonLoose(raw) {
  const text = stripCodeFence(raw);
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    // sigue abajo
  }

  // Se prueba desde cada `{`, no sólo desde el primero.
  //
  // Algunos gateways siembran la respuesta con una llave y el modelo emite
  // la suya, dejando salidas como `{\n "{"clave": ...}` o `{\n{"clave": ...}`.
  // Arrancando desde la segunda llave eso se recupera solo.
  for (let inicio = 0; inicio < text.length; inicio++) {
    if (text[inicio] !== '{') continue;
    const objeto = balancearDesde(text, inicio);
    if (objeto && Object.keys(objeto).length > 0) return objeto;
  }
  return null;
}

function balancearDesde(text, inicio) {
  let nivel = 0;
  let enString = false;
  let escape = false;

  for (let i = inicio; i < text.length; i++) {
    const ch = text[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') { enString = !enString; continue; }
    if (enString) continue;

    if (ch === '{') nivel++;
    else if (ch === '}') {
      nivel--;
      if (nivel === 0) {
        try {
          return JSON.parse(text.slice(inicio, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
