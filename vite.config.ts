import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Stamps dist/sw.js with a unique build cache version and injects hashed JS/CSS
 * and latin woff2 font URLs into PRECACHE_URLS so the installed PWA boots fast
 * and invalidates stale assets automatically after every build.
 */
function nynmPwaSwPlugin(): Plugin {
  return {
    name: 'nynm-pwa-sw-stamp',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      const assetsDir = path.join(distDir, 'assets');
      if (!fs.existsSync(swPath)) return;

      const buildVersion = `nynm-pwa-${Date.now().toString(36)}`;
      const baseUrls = [
        '/',
        '/manifest.webmanifest',
        '/favicon.svg',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/icons/apple-touch-icon.png',
      ];

      const extraUrls: string[] = [];
      if (fs.existsSync(assetsDir)) {
        for (const file of fs.readdirSync(assetsDir)) {
          const isBundle = file.endsWith('.js') || file.endsWith('.css');
          const isLatinFont = file.includes('-latin-') && file.endsWith('.woff2');
          if (isBundle || isLatinFont) {
            extraUrls.push(`/assets/${file}`);
          }
        }
      }

      const allUrls = [...baseUrls, ...extraUrls];
      let content = fs.readFileSync(swPath, 'utf8');
      content = content.replace(
        /const CACHE_NAME = '[^']+';/,
        `const CACHE_NAME = '${buildVersion}';`,
      );
      content = content.replace(
        /const PRECACHE_URLS = \[[\s\S]*?\];/,
        `const PRECACHE_URLS = ${JSON.stringify(allUrls, null, 2)};`,
      );
      fs.writeFileSync(swPath, content, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), nynmPwaSwPlugin()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4150',
        changeOrigin: true,
      },
    },
  },
});
