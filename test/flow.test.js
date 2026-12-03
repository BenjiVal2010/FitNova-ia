'use strict';

// Flujo completo con Gemini y USDA SIMULADOS (solo para probar la lógica; la app real nunca simula).
process.env.VISION_PROVIDER = 'gemini';
process.env.GEMINI_API_KEY = 'test-gemini';
process.env.FDC_API_KEY = 'test-fdc';
process.env.RATE_LIMIT_MAX = '1000';

const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');

const realFetch = globalThis.fetch;
let visionPayload;
let calls = [];

const nut = (kcal, p, c, f, fib) => [
  { nutrientId: 1008, value: kcal },
  { nutrientId: 1003, value: p },
  { nutrientId: 1005, value: c },
  { nutrientId: 1004, value: f },
  { nutrientId: 1079, value: fib },
];
const FOODS = {
  'rice white cooked': { fdcId: 1, description: 'Rice, white, cooked', dataType: 'SR Legacy', foodNutrients: nut(130, 2.7, 28.2, 0.3, 0.4) },
  'chicken breast roasted': { fdcId: 2, description: 'Chicken breast, roasted', dataType: 'SR Legacy', foodNutrients: nut(165, 31, 0, 3.6, 0) },
  'salad mixed': { fdcId: 3, description: 'Salad, mixed greens', dataType: 'Foundation', foodNutrients: nut(20, 1.5, 3.5, 0.2, 2) },
};

globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
  calls.push(u);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  if (u.includes('generativelanguage.googleapis.com')) {
    assert.equal(init.headers['x-goog-api-key'], 'test-gemini');
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    const text = body.contents[0].parts[0].text;
    if (text.includes('Convert each food name')) {
      return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ index: 0, usda_query_en: 'salad mixed' }] }) }] } }] });
    }
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(visionPayload) }] } }] });
  }
  if (u.includes('api.nal.usda.gov/fdc/v1/foods/search')) {
    assert.equal(init.headers['X-Api-Key'], 'test-fdc');
    const q = JSON.parse(init.body).query;
    const hit = FOODS[q];
    return json({ foods: hit ? [hit] : [] });
  }
  if (u.includes('api.nal.usda.gov/fdc/v1/food/')) {
    const id = Number(u.split('/food/')[1].split('?')[0]);
    const hit = Object.values(FOODS).find((f) => f.fdcId === id);
    return hit ? json({ ...hit, foodNutrients: hit.foodNutrients.map((n) => ({ nutrient: { id: n.nutrientId }, amount: n.value })) }) : json({}, 404);
  }
  throw new Error('URL inesperada ' + u);
};

let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      r();
    });
  });
});
test.after(() => server.close());

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const upload = () => {
  const fd = new FormData();
  fd.append('consent', 'true');
  fd.append('notes', 'plato casero');
  fd.append('image', new Blob([PNG], { type: 'image/png' }), 'plato.png');
  return fetch(`${base}/api/analyze-food`, { method: 'POST', body: fd });
};
const vf = (name, q, grams, confidence) => ({ name_es: name, usda_query_en: q, grams, portion_description_es: '1 ración', confidence, hidden_ingredient_risk_es: '' });

test('confianza alta: identifica, consulta USDA, calcula totales y puntúa', async () => {
  calls = [];
  visionPayload = {
    is_food: true,
    overall_confidence: 0.9,
    foods: [vf('Arroz blanco', 'rice white cooked', 150, 0.9), vf('Pollo asado', 'chicken breast roasted', 120, 0.85), vf('Ensalada', 'salad mixed', 80, 0.8)],
    questions_es: [],
    uncertainty_notes_es: ['El aceite de cocción no es visible.'],
  };
  const r = await upload();
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.status, 'ok');
  assert.equal(j.foods.length, 3);
  // arroz 150 g => 195 kcal ; pollo 120 g => 198 ; ensalada 80 g => 16
  assert.equal(j.foods[0].nutrients.kcal, 195);
  assert.equal(j.totals.kcal, 409);
  assert.ok(Math.abs(j.totals.protein_g - 42.45) < 0.2, `proteína ${j.totals.protein_g}`);
  assert.ok(j.score.score >= 1 && j.score.score <= 10);
  assert.ok(j.score.criteria.length >= 4);
  assert.ok(j.notes.some((n) => n.includes('estimaciones')));
  assert.ok(j.foods.every((f) => f.match && f.match.fdcId));
});

test('confianza baja: pide confirmación y NO consulta USDA ni inventa cifras', async () => {
  calls = [];
  visionPayload = {
    is_food: true,
    overall_confidence: 0.4,
    foods: [vf('Guiso oscuro', 'stew', 200, 0.3)],
    questions_es: ['¿Es carne o legumbres?'],
    uncertainty_notes_es: [],
  };
  const j = await (await upload()).json();
  assert.equal(j.status, 'needs_clarification');
  assert.equal(j.totals, null);
  assert.equal(j.score, null);
  assert.equal(j.foods[0].nutrients, null);
  assert.deepEqual(j.questions, ['¿Es carne o legumbres?']);
  assert.ok(!calls.some((u) => u.includes('usda.gov')), 'no debe llamar a USDA');
});

test('imagen sin comida: status not_food', async () => {
  visionPayload = { is_food: false, overall_confidence: 0.95, foods: [], questions_es: [], uncertainty_notes_es: [] };
  const j = await (await upload()).json();
  assert.equal(j.status, 'not_food');
  assert.equal(j.foods.length, 0);
});

test('salida del modelo inválida: 502 ai_bad_output', async () => {
  visionPayload = { hola: 'mundo' };
  const r = await upload();
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error.code, 'ai_bad_output');
});

test('recalcular: traduce nombres nuevos, respeta fdcId y reporta alimentos sin datos', async () => {
  calls = [];
  const r = await fetch(`${base}/api/recalculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      foods: [
        { name: 'Ensalada mixta', grams: 100 }, // sin usda_query -> traducción
        { name: 'Pollo', grams: 100, usda_query: 'chicken breast roasted', fdcId: 2 }, // por fdcId
        { name: 'Cosa inexistente', grams: 50, usda_query: 'zzz nothing' }, // sin datos
      ],
    }),
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.foods[0].usda_query, 'salad mixed');
  assert.equal(j.foods[0].found, true);
  assert.equal(j.foods[1].match.fdcId, 2);
  assert.equal(j.foods[2].found, false);
  assert.equal(j.partial, true);
  assert.equal(j.totals.kcal, 185); // 20 + 165
  assert.ok(j.notes.some((n) => n.includes('Cosa inexistente')));
});
