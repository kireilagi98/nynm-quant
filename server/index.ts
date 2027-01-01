import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import express from 'express';
import cors from 'cors';
import { getPairDetailChart, runMarketScan, SymbolNotFoundError } from './scanner.js';
import { BinanceHttpError, getLastUsedWeight1m } from './binance.js';

const PORT = Number(process.env.PORT || 4150);
const HOST = process.env.HOST || '0.0.0.0';
const app = express();

app.use(cors());
app.use(express.json());
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'nynm-binance-m15-quant-scanner',
    time: Date.now(),
    usedWeight1m: getLastUsedWeight1m(),
  });
});

app.get('/api/scan', async (req, res) => {
  try {
    const limit = Number(req.query.limit ?? 25);
    const minVolumeM = Number(req.query.minVolumeM ?? 20);
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';

    const result = await runMarketScan({ limit, minVolumeM, forceRefresh });
    res.json(result);
  } catch (err) {
    if (err instanceof BinanceHttpError && err.statusCode === 429) {
      res.status(429).json({ error: 'Rate limit Binance tercapai. Tunggu beberapa detik lalu coba lagi.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Gagal menjalankan scan Binance Futures.';
    res.status(502).json({ error: message });
  }
});

app.get('/api/pair/:symbol/chart', async (req, res) => {
  try {
    const symbol = req.params.symbol;
    if (!symbol || !/^[A-Za-z0-9]{4,20}$/.test(symbol)) {
      res.status(400).json({ error: 'Format simbol tidak valid.' });
      return;
    }
    const chart = await getPairDetailChart(symbol);
    res.json(chart);
  } catch (err) {
    if (err instanceof SymbolNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof BinanceHttpError && err.statusCode === 429) {
      res.status(429).json({ error: 'Rate limit Binance tercapai. Tunggu beberapa detik lalu coba lagi.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Gagal memuat chart M15.';
    res.status(502).json({ error: message });
  }
});

// Return proper JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
});

// Serve production Vite build when present with PWA-safe cache & content-type headers
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(
    express.static(distDir, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Service-Worker-Allowed', '/');
        } else if (filePath.endsWith('.webmanifest')) {
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, HOST, () => {
  console.log(`[NYNM API] Quant M15 Scanner Server running on http://127.0.0.1:${PORT}`);
  const nets = os.networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    for (const net of ifaces ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`[NYNM LAN] Mobile / Wi-Fi access: http://${net.address}:${PORT}`);
      }
    }
  }
});
