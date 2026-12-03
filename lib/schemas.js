'use strict';

const { z } = require('zod');

/* ---------- Esquemas JSON enviados al modelo (salida estructurada) ---------- */
// Se mantienen en JSON Schema simple (compatible con OpenAI strict; se adapta para Gemini).
const VISION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    is_food: { type: 'boolean', description: 'true si la imagen muestra comida o bebida' },
    overall_confidence: { type: 'number', description: 'Confianza global 0-1 en la identificación' },
    foods: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name_es: { type: 'string', description: 'Nombre del alimento en español' },
          usda_query_en: { type: 'string', description: 'Término de búsqueda genérico en inglés para USDA FoodData Central' },
          grams: { type: 'number', description: 'Peso estimado de la porción comestible tal como se consume, en gramos' },
          portion_description_es: { type: 'string', description: 'Medida comprensible, p. ej. "1 taza", "1 filete mediano"' },
          confidence: { type: 'number', description: 'Confianza 0-1 en este alimento' },
          hidden_ingredient_risk_es: { type: 'string', description: 'Posibles ingredientes ocultos (aceite, salsa, azúcar…) o cadena vacía' },
        },
        required: ['name_es', 'usda_query_en', 'grams', 'portion_description_es', 'confidence', 'hidden_ingredient_risk_es'],
        additionalProperties: false,
      },
    },
    questions_es: { type: 'array', items: { type: 'string' }, description: 'Preguntas para el usuario si algo no es claro' },
    uncertainty_notes_es: { type: 'array', items: { type: 'string' }, description: 'Límites de la estimación' },
  },
  required: ['is_food', 'overall_confidence', 'foods', 'questions_es', 'uncertainty_notes_es'],
  additionalProperties: false,
};

const TRANSLATE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'number' },
          usda_query_en: { type: 'string' },
        },
        required: ['index', 'usda_query_en'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

/* ---------- Validación de lo que devuelve el modelo ---------- */
const visionOutput = z.object({
  is_food: z.boolean(),
  overall_confidence: z.number(),
  foods: z
    .array(
      z.object({
        name_es: z.string(),
        usda_query_en: z.string(),
        grams: z.number(),
        portion_description_es: z.string(),
        confidence: z.number(),
        hidden_ingredient_risk_es: z.string(),
      })
    )
    .max(30),
  questions_es: z.array(z.string()).max(20),
  uncertainty_notes_es: z.array(z.string()).max(20),
});

const translateOutput = z.object({
  items: z.array(z.object({ index: z.number(), usda_query_en: z.string() })).max(30),
});

/* ---------- Validación de la petición de recálculo ---------- */
const recalcInput = z.object({
  foods: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        grams: z.number().finite().min(1).max(2000),
        usda_query: z.string().trim().max(120).optional().nullable(),
        fdcId: z.number().int().positive().optional().nullable(),
      })
    )
    .min(1)
    .max(12),
});

module.exports = {
  VISION_JSON_SCHEMA,
  TRANSLATE_JSON_SCHEMA,
  visionOutput,
  translateOutput,
  recalcInput,
};
