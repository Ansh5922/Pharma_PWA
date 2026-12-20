import { defineConfig, type ServerOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// GitHub Codespaces forwards ports through https://<name>-<port>.app.github.dev (port 443).
// The Vite client must open its HMR websocket on 443, not 5173.
const inCodespaces = process.env.CODESPACES === 'true';

// Opt-in cross-origin isolation (VITE_COI=1): enables SharedArrayBuffer so ONNX runtime can use
// threads. The app never requires it; the SQLite VFS (opfs-sahpool) works without it.
const crossOriginIsolation = process.env.VITE_COI === '1';
const coiHeaders: Record<string, string> = crossOriginIsolation
  ? { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' }
  : {};

// Vite rejects unknown Host headers (DNS-rebinding protection); allow the Codespaces proxy domains.
const allowedHosts = ['localhost', '127.0.0.1', '.app.github.dev', '.github.dev', '.githubpreview.dev'];

const server: ServerOptions = {
  host: '0.0.0.0',
  port: 5173,
  strictPort: true,
  allowedHosts,
  headers: coiHeaders,
  ...(inCodespaces ? { hmr: { clientPort: 443 } } : {}),
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  server,
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
    allowedHosts,
    headers: coiHeaders,
  },
  optimizeDeps: {
    // sqlite-wasm locates sqlite3.wasm via import.meta.url; pre-bundling breaks that.
    exclude: ['@sqlite.org/sqlite-wasm', '@huggingface/transformers', 'tesseract.js'],
  },
  worker: {
    format: 'es',
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt', // never swap versions underneath an open bill; the UI asks first
      injectRegister: false, // registered from React via virtual:pwa-register/react
      useCredentials: true, // private Codespaces ports need cookies on the manifest request
      includeAssets: ['robots.txt'], // manifest icons are added automatically
      manifest: {
        id: '/',
        name: 'ChemistVoice',
        short_name: 'ChemistVoice',
        description: 'Billing and stock for medical stores — by voice, invoice photo or keyboard. Works offline.',
        lang: 'en-IN',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f8fafc',
        theme_color: '#0f766e',
        categories: ['business', 'medical', 'productivity'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          {
            name: 'New Bill',
            short_name: 'New Bill',
            url: '/bill?new=1',
            icons: [{ src: '/icons/shortcut-bill.png', sizes: '96x96', type: 'image/png' }],
          },
          {
            name: 'Quick Sale',
            short_name: 'Quick Sale',
            url: '/quick-sale',
            icons: [{ src: '/icons/shortcut-quick.png', sizes: '96x96', type: 'image/png' }],
          },
          {
            name: 'Add Stock',
            short_name: 'Add Stock',
            url: '/purchases/new',
            icons: [{ src: '/icons/shortcut-stock.png', sizes: '96x96', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        // App shell + seed data (bundled into the DB worker chunk) + sqlite3.wasm.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,wasm,json}'],
        // Optional engines (OCR core, ONNX runtime) are fetched on demand and runtime-cached.
        globIgnores: ['**/html2canvas-*', '**/purify.es-*', '**/index.es-*', 'vendor/**', '**/ort-*.wasm', '**/ort-*.mjs', '**/*transformers*', '**/speech.worker-*', '**/llm.worker-*'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/vendor\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // OCR / ONNX runtime files and the optional AI worker chunks — cached on first use.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.startsWith('/vendor/') ||
                /\/assets\/(speech\.worker|llm\.worker|.*transformers).*\.(js|mjs)$/.test(url.pathname) ||
                /\/assets\/ort-.*\.(wasm|mjs)$/.test(url.pathname)),
            handler: 'CacheFirst',
            options: {
              cacheName: 'cv-optional-engines',
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Tesseract language data (fetched once when the user enables OCR).
            urlPattern: ({ url }) => url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('tessdata'),
            handler: 'CacheFirst',
            options: { cacheName: 'cv-ocr-lang', cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
});
