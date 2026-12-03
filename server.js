'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');

const { config, visionConfigured, nutritionConfigured } = require('./lib/config');
const { AppError } = require('./lib/errors');
const { analyzeImage, recalculate } = require('./lib/analyze');
const { recalcInput } = require('./lib/schemas');

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

// El index.html usa <script> y <style> en línea, por eso se permite 'unsafe-inline'.
// Los datos del modelo se pintan siempre con textContent, nunca con innerHTML.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
  })
);

app.use(express.static(path.join(__dirname, 'public')));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.rateLimitPerWindow,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, _res, next) =>
    next(new AppError(429, 'rate_limited', 'Demasiadas peticiones. Espera unos minutos e inténtalo de nuevo.')),
});

// Las imágenes se procesan solo en memoria: nunca se escriben en disco.
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImageBytes, files: 1, fields: 5, fieldSize: 2000, parts: 8 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(new AppError(415, 'bad_image_type', 'Formato no admitido. Usa una imagen JPG, PNG o WebP.'));
    }
    cb(null, true);
  },
});

/** Comprueba la firma real del archivo (no solo la cabecera MIME que declara el cliente). */
function sniffImageMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    provider: config.provider,
    visionConfigured: visionConfigured(),
    nutritionConfigured: nutritionConfigured(),
    maxImageMB: Math.round((config.maxImageBytes / 1024 / 1024) * 10) / 10,
  });
});

app.post('/api/analyze-food', apiLimiter, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) throw new AppError(400, 'no_image', 'No se recibió ninguna imagen.');
    const mime = sniffImageMime(req.file.buffer);
    if (!mime) throw new AppError(415, 'bad_image_type', 'El archivo no es una imagen JPG, PNG o WebP válida.');
    if (req.body && req.body.consent !== 'true') {
      throw new AppError(400, 'consent_required', 'Debes aceptar que la imagen se envíe al proveedor de IA para analizarla.');
    }
    const result = await analyzeImage({
      image: { mime, buffer: req.file.buffer },
      notes: req.body && typeof req.body.notes === 'string' ? req.body.notes : '',
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/api/recalculate', apiLimiter, express.json({ limit: '20kb' }), async (req, res, next) => {
  try {
    const parsed = recalcInput.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'invalid_input', 'Datos inválidos: revisa los nombres (1–80 caracteres), las cantidades (1–2000 g) y el máximo de 12 alimentos.');
    }
    const result = await recalculate(parsed.data.foods);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (err) {
    next(err);
  }
});

app.use('/api', (_req, _res, next) => next(new AppError(404, 'not_found', 'Ruta no encontrada.')));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  let status = 500;
  let code = 'internal_error';
  let message = 'Error interno del servidor.';

  if (err instanceof AppError) {
    ({ status, code, message } = err);
  } else if (err instanceof multer.MulterError) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'image_too_large' : 'bad_upload';
    message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `La imagen supera el tamaño máximo de ${Math.round(config.maxImageBytes / 1024 / 1024)} MB.`
        : 'La subida no es válida. Envía una sola imagen.';
  } else if (err && err.type === 'entity.parse.failed') {
    status = 400;
    code = 'invalid_json';
    message = 'El cuerpo de la petición no es JSON válido.';
  } else if (err && err.type === 'entity.too.large') {
    status = 413;
    code = 'payload_too_large';
    message = 'La petición es demasiado grande.';
  } else {
    console.error('[error]', err && err.stack ? err.stack.split('\n')[0] : 'desconocido');
  }
  res.status(status).json({ error: { code, message } });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`FitNova AI en http://localhost:${config.port}`);
    console.log(`  Proveedor de visión: ${config.provider} (${visionConfigured() ? 'configurado' : 'SIN clave'})`);
    console.log(`  Base nutricional USDA: ${nutritionConfigured() ? 'configurada' : 'SIN clave (FDC_API_KEY)'}`);
  });
}

module.exports = app;
