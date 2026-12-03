'use strict';

const { config } = require('./config');
const { AppError } = require('./errors');

/** Convierte un JSON Schema simple al subconjunto OpenAPI que usa Gemini. */
function toGeminiSchema(node) {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'additionalProperties') continue;
      if (k === 'type' && typeof v === 'string') {
        out.type = v.toUpperCase();
        continue;
      }
      out[k] = toGeminiSchema(v);
    }
    return out;
  }
  return node;
}

async function postJSON(url, headers, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.aiTimeoutMs),
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new AppError(504, 'ai_timeout', 'El proveedor de IA tardó demasiado en responder. Inténtalo de nuevo.');
    }
    throw new AppError(502, 'ai_unreachable', 'No se pudo contactar con el proveedor de IA.');
  }
   if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[ai] HTTP ${res.status}:`, errText);
    if (res.status === 429) {
      throw new AppError(503, 'ai_rate_limited', 'El proveedor de IA está limitando las peticiones. Espera un momento e inténtalo de nuevo.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError(502, 'ai_auth', 'El proveedor de IA rechazó las credenciales. Revisa la clave configurada en el servidor.');
    }
    throw new AppError(502, 'ai_error', `El proveedor de IA devolvió un error (HTTP ${res.status}).`);
  }
  try {
    return await res.json();
  } catch {
    throw new AppError(502, 'ai_bad_output', 'Respuesta inválida del proveedor de IA.');
  }
}

function parseModelJSON(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new AppError(502, 'ai_bad_output', 'El modelo no devolvió contenido utilizable.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(502, 'ai_bad_output', 'El modelo no devolvió JSON válido.');
  }
}

async function geminiGenerate({ prompt, image, schema }) {
  const parts = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: image.mime, data: image.buffer.toString('base64') } });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.gemini.model)}:generateContent`;
  const data = await postJSON(
    url,
    { 'x-goog-api-key': config.gemini.key },
    {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: toGeminiSchema(schema),
        temperature: 0.2,
      },
    }
  );
  if (data.promptFeedback && data.promptFeedback.blockReason) {
    throw new AppError(422, 'ai_blocked', 'El proveedor de IA no pudo procesar esta imagen. Prueba con otra fotografía.');
  }
  const text = (((data.candidates || [])[0] || {}).content || {}).parts;
  return parseModelJSON(Array.isArray(text) ? text.map((p) => p.text || '').join('') : '');
}

async function openaiGenerate({ prompt, image, schema, schemaName }) {
  const content = [{ type: 'text', text: prompt }];
  if (image) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${image.mime};base64,${image.buffer.toString('base64')}` },
    });
  }
  const data = await postJSON(
    'https://api.openai.com/v1/chat/completions',
    { Authorization: `Bearer ${config.openai.key}` },
    {
      model: config.openai.model,
      messages: [{ role: 'user', content }],
      response_format: {
        type: 'json_schema',
        json_schema: { name: schemaName, strict: true, schema },
      },
    }
  );
  const msg = ((data.choices || [])[0] || {}).message || {};
  if (msg.refusal) {
    throw new AppError(422, 'ai_blocked', 'El proveedor de IA no pudo procesar esta imagen. Prueba con otra fotografía.');
  }
  return parseModelJSON(msg.content);
}

/**
 * Pide al modelo configurado una respuesta JSON estructurada.
 * @param {{prompt:string, image?:{mime:string,buffer:Buffer}, schema:object, schemaName:string}} opts
 */
async function generateJSON(opts) {
  if (config.provider === 'gemini') return geminiGenerate(opts);
  if (config.provider === 'openai') return openaiGenerate(opts);
  throw new AppError(503, 'not_configured', `VISION_PROVIDER "${config.provider}" no es válido. Usa "gemini" u "openai".`);
}

module.exports = { generateJSON, toGeminiSchema };
