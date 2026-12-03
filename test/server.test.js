'use strict';

// Pruebas del servidor sin claves: nunca debe simular un análisis.
process.env.GEMINI_API_KEY = '';
process.env.OPENAI_API_KEY = '';
process.env.FDC_API_KEY = '';
process.env.VISION_PROVIDER = 'gemini';
process.env.RATE_LIMIT_MAX = '1000';

const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');

let server;
let base;
test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});
test.after(() => server.close());

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');

function form(buf, type, extra = {}) {
  const fd = new FormData();
  fd.append('consent', extra.consent ?? 'true');
  fd.append('image', new Blob([buf], { type }), 'x.png');
  return fd;
}

test('health no expone secretos y refleja que falta configuración', async () => {
  const r = await fetch(`${base}/api/health`);
  const j = await r.json();
  assert.equal(j.visionConfigured, false);
  assert.equal(j.nutritionConfigured, false);
  assert.ok(!JSON.stringify(j).toLowerCase().includes('key"'));
});

test('sirve index.html con cabeceras de seguridad', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('content-security-policy'));
  assert.ok((await r.text()).includes('FitNova'));
});

test('analyze-food sin claves devuelve 503 not_configured (no simula análisis)', async () => {
  const r = await fetch(`${base}/api/analyze-food`, { method: 'POST', body: form(PNG, 'image/png') });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, 'not_configured');
});

test('analyze-food rechaza sin imagen, MIME inválido, firma falsa y sin consentimiento', async () => {
  let r = await fetch(`${base}/api/analyze-food`, { method: 'POST', body: new FormData() });
  assert.equal(r.status, 400);

  r = await fetch(`${base}/api/analyze-food`, { method: 'POST', body: form(Buffer.from('hola'), 'text/plain') });
  assert.equal(r.status, 415);

  r = await fetch(`${base}/api/analyze-food`, { method: 'POST', body: form(Buffer.from('esto no es una imagen real!!'), 'image/png') });
  assert.equal(r.status, 415);

  r = await fetch(`${base}/api/analyze-food`, { method: 'POST', body: form(PNG, 'image/png', { consent: 'false' }) });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, 'consent_required');
});

test('recalculate valida entrada y exige configuración', async () => {
  let r = await fetch(`${base}/api/recalculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ foods: [{ name: 'Arroz', grams: 0 }] }),
  });
  assert.equal(r.status, 400);

  r = await fetch(`${base}/api/recalculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{mal',
  });
  assert.equal(r.status, 400);

  r = await fetch(`${base}/api/recalculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ foods: [{ name: 'Arroz', grams: 150 }] }),
  });
  assert.equal(r.status, 503);
});
