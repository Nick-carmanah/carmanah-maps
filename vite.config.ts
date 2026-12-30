import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { browserCheck } from './build/browser-check'
import { EMBEDDED_BASE, EMBEDDED_MODE, EMBEDDED_OUT_DIR, embeddedBuild } from './build/embedded'
import { NOTICES_FILE, openSourceNotices } from './build/notices'
import { referencePacks } from './build/reference'
import { themeBoot } from './build/theme-boot'
import { buildInfoPlugin } from './build/build-info'
import { crewShareDev, crewStandinGuard } from './build/crew-share-dev'
import { contentPolicy } from './build/csp'
import { oldSafariWorkers } from './build/old-safari-workers'

/** Tile hosts the service worker keeps (cache-first) for offline use. */
export const TILE_CACHE_PATTERN =
  /^https:\/\/(tiles\.openfreemap\.org|s3\.amazonaws\.com\/elevation-tiles-prod)\/.*/

/**
 * Map files the installed website offers to open ("Open with → Carmanah
 * Maps"). Chrome and Edge on a computer only; phones ignore it. The browser
 * hands the files to `launchQueue`, read in src/lib/receive-files.ts.
 * Left out on purpose: .zip and .csv, which are far more often not maps.
 * test/receive-files.test.ts checks these against the manifest rules.
 */
export const OPEN_WITH_TYPES: Record<string, string[]> = {
  'application/vnd.google-earth.kml+xml': ['.kml'],
  'application/vnd.google-earth.kmz': ['.kmz'],
  'application/gpx+xml': ['.gpx'],
  'application/geo+json': ['.geojson'],
  'application/pdf': ['.pdf'],
}

/**
 * What the website's service worker is built from (sw.js, workbox-*.js and
 * registerSW.js, written by vite-plugin-pwa outside the module graph): listed
 * in the website's open-source notices. The crew app's build has none.
 */
export const WEBSITE_WORKER_PACKAGES = [
  'vite-plugin-pwa',
  'workbox-cacheable-response',
  'workbox-core',
  'workbox-expiration',
  'workbox-precaching',
  'workbox-routing',
  'workbox-strategies',
]

// `vite build --mode embedded` (npm run build:embedded) makes the map page the
// crew app ships at /maps/, without a service worker: see build/embedded.ts.
export default defineConfig(({ mode }) => {
  // Open-source notices for every build (build/notices.ts): the worker half
  // collects the pdf.js worker's modules, the main half writes the file.
  const notices = openSourceNotices({
    appName: 'Carmanah Maps',
    extraPackages: mode === EMBEDDED_MODE ? [] : WEBSITE_WORKER_PACKAGES,
  })
  return {
    // GitHub Pages serves the app under /carmanah-maps/; local dev stays at /.
    base: mode === EMBEDDED_MODE ? EMBEDDED_BASE : process.env.GITHUB_ACTIONS ? '/carmanah-maps/' : '/',
    build: mode === EMBEDDED_MODE ? { outDir: EMBEDDED_OUT_DIR, emptyOutDir: true } : {},
    // The pdf.js worker (src/lib/pdfjs-worker.ts). If a real worker can't
    // start, pdf.js falls back to importing it on the page and reading its
    // WorkerMessageHandler export, so build it as an ES module and keep that
    // export (Vite drops worker exports by default).
    worker: {
      format: 'es',
      plugins: () => [
        {
          name: 'keep-worker-exports',
          options: (options) => ({ ...options, preserveEntrySignatures: 'strict' }),
        },
        notices.worker(),
      ],
    },
    plugins: [
      react(),
      // The look (Dark or Sunlight) is set before the first paint: build/theme-boot.ts.
      themeBoot(),
      // A plain message on a browser too old for the app: build/browser-check.ts.
      browserCheck(),
      // What iOS 15.0 to 15.3 lacks, as a file for MapLibre's workers: build/old-safari-workers.ts.
      oldSafariWorkers(),
      // Which build this is, shown in Profile and settings: build/build-info.ts.
      buildInfoPlugin(),
      // "Share with crew" on the dev server: a stand-in at /crew-share.js. Never in a build (the guard).
      crewShareDev(),
      crewStandinGuard(),
      // Built-in layers (build/reference.ts). Before the two below: each lists
      // the build's files, after this one has taken out what this build must
      // not ship (the sample pack, and in every build public/reference/local/).
      referencePacks(),
      notices.plugin(),
      // The page's Content-Security-Policy, written into index.html last of all: build/csp.ts.
      contentPolicy({ embedded: mode === EMBEDDED_MODE }),
      mode === EMBEDDED_MODE ? embeddedBuild() : VitePWA({
        registerType: 'autoUpdate',
        manifest: {
          name: 'Carmanah Maps',
          short_name: 'Carmanah Maps',
          description: 'Wildfire-focused offline field mapping',
          theme_color: '#1a1a1a',
          background_color: '#1a1a1a',
          display: 'standalone',
          orientation: 'any',
          icons: [
            { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
          ],
          // Relative to the manifest, so it follows the base path.
          file_handlers: [{ action: './', accept: OPEN_WITH_TYPES }]
        },
        workbox: {
          // The app's main script must be kept offline, or the app can't
          // start with no signal; it is about 2.1 MB (2,097,296 bytes on
          // 2026-12-26, just past workbox's 2 MiB default, which fails the
          // build). 3 MiB leaves room; splitting the map library into a
          // file of its own would be the lasting fix.
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          // The pdf.js worker (assets/pdfjs-worker-*.js) must be in here, or
          // GeoPDF import fails offline. mjs: in case a future build emits one.
          // pbf + json: the basemap's label fonts and icon sheets
          // (public/basemap/), so labels draw offline from the first visit.
          // reference/: the built-in layers' indexes and pack files
          // (docs/built-in-layers.md), so they work with no signal.
          globPatterns: [
            '**/*.{js,mjs,css,html,png,svg,woff2}',
            'basemap/**/*.{pbf,json}',
            'reference/**/*.{json,kml}',
            // Profile and settings → Open-source notices, offline too.
            NOTICES_FILE,
          ],
          runtimeCaching: [
            {
              // Basemap TileJSON: network-first so new weekly tile builds are
              // picked up; the cached copy lets the map start offline.
              urlPattern: /^https:\/\/tiles\.openfreemap\.org\/planet$/,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'map-tiles',
                networkTimeoutSeconds: 4,
                cacheableResponse: { statuses: [0, 200] },
                plugins: [
                  {
                    // The copy from this cache, when the network is slow: marked,
                    // as for tiles below (FROM_CACHE_HEADER in src/lib/net.ts).
                    cachedResponseWillBeUsed: async ({ cachedResponse }) => {
                      if (!cachedResponse || cachedResponse.type === 'opaque') return cachedResponse
                      const headers = new Headers(cachedResponse.headers)
                      headers.set('x-carmanah-from-cache', '1')
                      return new Response(cachedResponse.body, { status: cachedResponse.status, statusText: cachedResponse.statusText, headers })
                    },
                  },
                ],
              }
            },
            {
              // Basemap and terrain tiles: cache-first.
              // Never satellite: Esri World Imagery (server.arcgisonline.com)
              // may not be kept offline outside Esri software, so it stays
              // online only (src/lib/satellite-signal.ts). test/satellite-
              // online-only.test.ts checks this pattern.
              urlPattern: TILE_CACHE_PATTERN,
              handler: 'CacheFirst',
              options: {
                cacheName: 'map-tiles',
                // Sized for saved offline areas (~3000 tiles each), not just browsing.
                expiration: {
                  maxEntries: 15000,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                  purgeOnQuotaError: true,
                },
                cacheableResponse: { statuses: [0, 200] },
                plugins: [
                  {
                    // Same key as tileCacheKey() in src/lib/mappacks.ts: drop the
                    // weekly build version from basemap tile URLs so saved areas
                    // keep matching after it rolls over.
                    cacheKeyWillBeUsed: async ({ request }) =>
                      request.url.replace(
                        /^(https:\/\/tiles\.openfreemap\.org\/planet)\/[^/]+(\/\d+\/\d+\/\d+\.pbf)$/,
                        '$1$2',
                      ),
                    // An answer from this cache says nothing about the signal:
                    // mark it, so the app doesn't count it as hearing from the
                    // server (FROM_CACHE_HEADER in src/lib/net.ts).
                    cachedResponseWillBeUsed: async ({ cachedResponse }) => {
                      if (!cachedResponse || cachedResponse.type === 'opaque') return cachedResponse
                      const headers = new Headers(cachedResponse.headers)
                      headers.set('x-carmanah-from-cache', '1')
                      return new Response(cachedResponse.body, { status: cachedResponse.status, statusText: cachedResponse.statusText, headers })
                    },
                  },
                ],
              }
            }
          ]
        }
      })
    ]
  }
})
