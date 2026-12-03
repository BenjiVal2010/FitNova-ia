'use strict';

/**
 * Calificación nutricional orientativa 1–10 de UN plato.
 * Criterios explicables y calculables solo con datos disponibles:
 *  - Distribución de macronutrientes frente a los rangos AMDR del Institute of Medicine
 *    (proteínas 10–35 %, carbohidratos 45–65 %, grasas 20–35 % de la energía).
 *  - Fibra frente a la referencia de 14 g por 1000 kcal (DRI).
 *  - Variedad de componentes (criterio simple y orientativo).
 * No es un diagnóstico, ni evalúa calidad de grasas, azúcares añadidos, sodio ni ultraprocesado.
 */

const AMDR = {
  protein: { lo: 10, hi: 35, label: 'Proteínas' },
  carbs: { lo: 45, hi: 65, label: 'Carbohidratos' },
  fat: { lo: 20, hi: 35, label: 'Grasas' },
};

function band(pct, lo, hi) {
  if (pct >= lo && pct <= hi) return 2;
  if (pct >= lo - 5 && pct <= hi + 5) return 1;
  return 0;
}

const fmt = (x) => String(Math.round(x * 10) / 10).replace('.', ',');

/**
 * @param {{protein_g:number, carbs_g:number, fat_g:number, fiber_g:number|null}} totals
 * @param {{foodCount:number, fiberComplete:boolean}} ctx
 */
function scorePlate(totals, ctx) {
  const macroKcal = 4 * totals.protein_g + 4 * totals.carbs_g + 9 * totals.fat_g;
  if (!(macroKcal >= 50)) {
    return { score: null, reason: 'El plato aporta muy pocas calorías para calificar su equilibrio.', criteria: [] };
  }

  const pct = {
    protein: (4 * totals.protein_g * 100) / macroKcal,
    carbs: (4 * totals.carbs_g * 100) / macroKcal,
    fat: (9 * totals.fat_g * 100) / macroKcal,
  };

  const criteria = [];
  for (const key of ['protein', 'carbs', 'fat']) {
    const { lo, hi, label } = AMDR[key];
    const points = band(pct[key], lo, hi);
    criteria.push({
      label: `${label} (% de la energía)`,
      points,
      max: 2,
      detail: `${fmt(pct[key])} % — rango de referencia ${lo}–${hi} %.`,
    });
  }

  if (ctx.fiberComplete && totals.fiber_g != null) {
    const per1000 = (totals.fiber_g / macroKcal) * 1000;
    const points = per1000 >= 14 ? 2 : per1000 >= 7 ? 1 : 0;
    criteria.push({
      label: 'Fibra',
      points,
      max: 2,
      detail: `${fmt(per1000)} g por 1000 kcal — referencia 14 g por 1000 kcal.`,
    });
  }

  const vPoints = ctx.foodCount >= 3 ? 2 : ctx.foodCount === 2 ? 1 : 0;
  criteria.push({
    label: 'Variedad de componentes',
    points: vPoints,
    max: 2,
    detail: `${ctx.foodCount} alimento(s) en el plato (criterio orientativo; un plato simple puede ser perfectamente adecuado).`,
  });

  const pts = criteria.reduce((a, c) => a + c.points, 0);
  const max = criteria.reduce((a, c) => a + c.max, 0);
  const score = Math.min(10, Math.max(1, Math.round(1 + (9 * pts) / max)));

  return {
    score,
    criteria,
    reason: null,
    note: ctx.fiberComplete && totals.fiber_g != null ? null : 'No se evaluó la fibra porque falta ese dato en algún alimento.',
  };
}

module.exports = { scorePlate };
