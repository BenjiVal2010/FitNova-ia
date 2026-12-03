'use strict';

const { config } = require('./config');
const { AppError } = require('./errors');

const BASE = 'https://api.nal.usda.gov/fdc/v1';
const DATA_TYPES = ['Foundation', 'SR Legacy', 'Survey (FNDDS)'];

async function fdc(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'X-Api-Key': config.fdcKey,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(config.fdcTimeoutMs),
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new AppError(504, 'nutrition_timeout', 'La base nutricional tardó demasiado en responder.');
    }
    throw new AppError(502, 'nutrition_unreachable', 'No se pudo contactar con la base nutricional (USDA FoodData Central).');
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    console.error(`[usda] HTTP ${res.status}`);
    if (res.status === 429) {
      throw new AppError(503, 'nutrition_rate_limited', 'La base nutricional está limitando las peticiones. Inténtalo de nuevo en unos minutos.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError(502, 'nutrition_auth', 'La base nutricional rechazó la clave FDC_API_KEY configurada en el servidor.');
    }
    throw new AppError(502, 'nutrition_error', `La base nutricional devolvió un error (HTTP ${res.status}).`);
  }
  try {
    return await res.json();
  } catch {
    throw new AppError(502, 'nutrition_error', 'Respuesta inválida de la base nutricional.');
  }
}

async function searchFoods(query) {
  const data = await fdc('/foods/search', {
    method: 'POST',
    body: { query, dataType: DATA_TYPES, pageSize: 6 },
  });
  return (data && Array.isArray(data.foods) ? data.foods : []);
}

async function getFood(fdcId) {
  return fdc(`/food/${encodeURIComponent(fdcId)}?nutrients=203,204,205,208,291,957,958`);
}

/**
 * Lee nutrientes por 100 g. Admite el formato de /foods/search
 * ({nutrientId, value}) y el de /food/{id} ({nutrient:{id}, amount}).
 */
function extractPer100(foodNutrients) {
  const byId = {};
  for (const n of Array.isArray(foodNutrients) ? foodNutrients : []) {
    const id = n.nutrientId ?? (n.nutrient && n.nutrient.id);
    const val = n.value ?? n.amount;
    if (id == null || typeof val !== 'number' || !Number.isFinite(val)) continue;
    if (byId[id] === undefined) byId[id] = val;
  }
  const protein = byId[1003] ?? null;
  const fat = byId[1004] ?? null;
  const carbs = byId[1005] ?? null;
  const fiber = byId[1079] ?? null;
  // 1008 = energía (kcal). 2047/2048 = energía Atwater (kcal) en datos Foundation.
  let kcal = byId[1008] ?? byId[2047] ?? byId[2048] ?? null;
  let energyEstimated = false;
  if (kcal == null && protein != null && carbs != null && fat != null) {
    kcal = 4 * protein + 4 * carbs + 9 * fat;
    energyEstimated = true;
  }
  if (kcal == null || protein == null || carbs == null || fat == null) return null;
  return { kcal, protein, carbs, fat, fiber, energyEstimated };
}

const r1 = (x) => Math.round(x * 10) / 10;

function scale(per100, grams) {
  const k = grams / 100;
  return {
    kcal: Math.round(per100.kcal * k),
    protein_g: r1(per100.protein * k),
    carbs_g: r1(per100.carbs * k),
    fat_g: r1(per100.fat * k),
    fiber_g: per100.fiber == null ? null : r1(per100.fiber * k),
  };
}

const brief = (f) => ({ fdcId: f.fdcId, description: String(f.description || '').slice(0, 120), dataType: f.dataType || '' });

/**
 * Resuelve un alimento contra USDA: por fdcId (elección explícita) o por búsqueda.
 * Nunca inventa valores: si no hay coincidencia con datos completos, found=false.
 */
async function resolveFood({ name, grams, usdaQuery, fdcId }) {
  const base = { name, grams, usda_query: usdaQuery || '', match: null, alternatives: [], nutrients: null, found: false };

  if (fdcId) {
    const [detail, results] = await Promise.all([
      getFood(fdcId),
      usdaQuery ? searchFoods(usdaQuery) : Promise.resolve([]),
    ]);
    const per100 = detail ? extractPer100(detail.foodNutrients) : null;
    base.alternatives = results.filter((f) => f.fdcId !== fdcId).slice(0, 5).map(brief);
    if (detail && per100) {
      base.match = brief(detail);
      base.nutrients = scale(per100, grams);
      base.energy_estimated = per100.energyEstimated;
      base.found = true;
    }
    return base;
  }

  if (!usdaQuery) return base;
  const results = await searchFoods(usdaQuery);
  let chosenIdx = -1;
  let per100 = null;
  for (let i = 0; i < results.length; i++) {
    const p = extractPer100(results[i].foodNutrients);
    if (p) {
      chosenIdx = i;
      per100 = p;
      break;
    }
  }
  if (chosenIdx === -1) {
    base.alternatives = results.slice(0, 5).map(brief);
    return base;
  }
  base.match = brief(results[chosenIdx]);
  base.nutrients = scale(per100, grams);
  base.energy_estimated = per100.energyEstimated;
  base.found = true;
  base.alternatives = results.filter((_, i) => i !== chosenIdx).slice(0, 5).map(brief);
  return base;
}

module.exports = { resolveFood, extractPer100, scale, searchFoods, getFood };
