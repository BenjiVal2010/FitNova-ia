'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { scorePlate } = require('../lib/scoring');
const { extractPer100, scale } = require('../lib/usda');
const { toGeminiSchema } = require('../lib/providers');
const { VISION_JSON_SCHEMA, recalcInput, visionOutput } = require('../lib/schemas');
const { buildResult } = require('../lib/analyze');

test('extractPer100 lee el formato de /foods/search', () => {
  const p = extractPer100([
    { nutrientId: 1008, value: 130 },
    { nutrientId: 1003, value: 2.7 },
    { nutrientId: 1005, value: 28.2 },
    { nutrientId: 1004, value: 0.3 },
    { nutrientId: 1079, value: 0.4 },
  ]);
  assert.deepEqual(p, { kcal: 130, protein: 2.7, carbs: 28.2, fat: 0.3, fiber: 0.4, energyEstimated: false });
});

test('extractPer100 lee el formato de /food/{id} y usa energía Atwater si falta 1008', () => {
  const p = extractPer100([
    { nutrient: { id: 2047 }, amount: 120 },
    { nutrient: { id: 1003 }, amount: 10 },
    { nutrient: { id: 1005 }, amount: 20 },
    { nutrient: { id: 1004 }, amount: 1 },
  ]);
  assert.equal(p.kcal, 120);
  assert.equal(p.fiber, null);
});

test('extractPer100 estima energía 4-4-9 y la marca; devuelve null si faltan macros', () => {
  const p = extractPer100([
    { nutrientId: 1003, value: 10 },
    { nutrientId: 1005, value: 10 },
    { nutrientId: 1004, value: 10 },
  ]);
  assert.equal(p.kcal, 170);
  assert.equal(p.energyEstimated, true);
  assert.equal(extractPer100([{ nutrientId: 1003, value: 10 }]), null);
  assert.equal(extractPer100(undefined), null);
});

test('scale escala por gramos', () => {
  const n = scale({ kcal: 200, protein: 10, carbs: 20, fat: 5, fiber: 2 }, 150);
  assert.deepEqual(n, { kcal: 300, protein_g: 15, carbs_g: 30, fat_g: 7.5, fiber_g: 3 });
});

test('scorePlate: plato equilibrado puntúa alto y explica criterios', () => {
  // 30 g P (120 kcal), 70 g C (280), 15 g G (135) => 22 % / 52 % / 25 %
  const r = scorePlate({ protein_g: 30, carbs_g: 70, fat_g: 15, fiber_g: 12 }, { foodCount: 3, fiberComplete: true });
  assert.equal(r.score, 10);
  assert.equal(r.criteria.length, 5);
  assert.ok(r.criteria.every((c) => c.detail.length > 0));
});

test('scorePlate: plato desequilibrado puntúa bajo', () => {
  const r = scorePlate({ protein_g: 2, carbs_g: 5, fat_g: 40, fiber_g: 0 }, { foodCount: 1, fiberComplete: true });
  assert.ok(r.score <= 3, `score ${r.score}`);
});

test('scorePlate: omite fibra si el dato está incompleto y no califica platos casi sin calorías', () => {
  const r = scorePlate({ protein_g: 30, carbs_g: 70, fat_g: 15, fiber_g: null }, { foodCount: 2, fiberComplete: false });
  assert.equal(r.criteria.length, 4);
  assert.ok(r.note);
  const tiny = scorePlate({ protein_g: 0, carbs_g: 1, fat_g: 0, fiber_g: 0 }, { foodCount: 1, fiberComplete: true });
  assert.equal(tiny.score, null);
});

test('toGeminiSchema pasa tipos a mayúsculas y quita additionalProperties', () => {
  const g = toGeminiSchema(VISION_JSON_SCHEMA);
  assert.equal(g.type, 'OBJECT');
  assert.equal(g.properties.foods.items.properties.grams.type, 'NUMBER');
  assert.ok(!JSON.stringify(g).includes('additionalProperties'));
});

test('recalcInput valida nombres, gramos y límite de alimentos', () => {
  assert.ok(recalcInput.safeParse({ foods: [{ name: 'Arroz', grams: 150 }] }).success);
  assert.ok(!recalcInput.safeParse({ foods: [{ name: '', grams: 150 }] }).success);
  assert.ok(!recalcInput.safeParse({ foods: [{ name: 'Arroz', grams: 0 }] }).success);
  assert.ok(!recalcInput.safeParse({ foods: [{ name: 'Arroz', grams: 5000 }] }).success);
  assert.ok(!recalcInput.safeParse({ foods: [] }).success);
  const many = Array.from({ length: 13 }, () => ({ name: 'x', grams: 10 }));
  assert.ok(!recalcInput.safeParse({ foods: many }).success);
});

test('visionOutput rechaza respuestas del modelo mal formadas', () => {
  assert.ok(!visionOutput.safeParse({ is_food: true }).success);
  assert.ok(
    visionOutput.safeParse({ is_food: false, overall_confidence: 1, foods: [], questions_es: [], uncertainty_notes_es: [] }).success
  );
});

test('buildResult suma solo alimentos con datos y avisa de los que faltan', () => {
  const r = buildResult([
    { name: 'Arroz', grams: 100, found: true, nutrients: { kcal: 130, protein_g: 2.7, carbs_g: 28.2, fat_g: 0.3, fiber_g: 0.4 } },
    { name: 'Pollo', grams: 100, found: true, nutrients: { kcal: 165, protein_g: 31, carbs_g: 0, fat_g: 3.6, fiber_g: 0 } },
    { name: 'Cosa rara', grams: 50, found: false, nutrients: null },
  ]);
  assert.equal(r.totals.kcal, 295);
  assert.equal(r.totals.protein_g, 33.7);
  assert.equal(r.partial, true);
  assert.ok(r.notes.some((n) => n.includes('Cosa rara')));
});
