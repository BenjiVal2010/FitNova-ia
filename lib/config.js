'use strict';

require('dotenv').config({ quiet: true });

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

const config = {
  port: num(process.env.PORT, 3000),
  trustProxy: process.env.TRUST_PROXY === '1',

  provider: (process.env.VISION_PROVIDER || 'gemini').trim().toLowerCase(),
  gemini: {
    key: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  },
  openai: {
    key: process.env.OPENAI_API_KEY || '',
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  },

  fdcKey: process.env.FDC_API_KEY || '',

  maxImageBytes: Math.round(num(process.env.MAX_IMAGE_MB, 8) * 1024 * 1024),
  minConfidence: Math.min(1, num(process.env.MIN_CONFIDENCE, 0.6)),
  aiTimeoutMs: num(process.env.AI_TIMEOUT_MS, 45000),
  fdcTimeoutMs: num(process.env.FDC_TIMEOUT_MS, 10000),
  rateLimitPerWindow: num(process.env.RATE_LIMIT_MAX, 20),
};

function visionConfigured() {
  if (config.provider === 'gemini') return Boolean(config.gemini.key);
  if (config.provider === 'openai') return Boolean(config.openai.key);
  return false;
}

function nutritionConfigured() {
  return Boolean(config.fdcKey);
}

module.exports = { config, visionConfigured, nutritionConfigured };
