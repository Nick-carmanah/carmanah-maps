/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Our Sentinel-2 satellite PMTiles file (src/map/satellite-source.ts). */
  readonly VITE_SATELLITE_PMTILES_URL?: string
  /** The tile bucket's public base URL (src/lib/packs/catalog.ts, docs/hosting-r2.md §8). */
  readonly VITE_PACKS_URL?: string
  /**
   * Where the daily fire data and heat detections are read from; unset,
   * VITE_PACKS_URL (src/lib/feeds/client.ts, docs/daily-fire-data.md §2).
   * Both unset: no heat detections layer (docs/heat-detections.md).
   */
  readonly VITE_FEEDS_URL?: string
}

/** Index files of the built-in layers this build has, relative to
 * public/reference/, in merge order (build/reference.ts). Not set in the tests. */
declare const __REFERENCE_INDEXES__: string[] | undefined

/** Which build this is: build/build-info.ts. Not set in the tests. */
declare const __BUILD_INFO__: { version: string; date: string; commit: string } | undefined

// pdf.js ships no types for its worker bundle (imported by src/lib/pdfjs-worker.ts).
declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs' {
  export const WorkerMessageHandler: unknown
}

/** The hosts this build's page may fetch from (src/lib/hosts.ts), worked out at build time by build/csp.ts; the website's list in the tests (vitest.config.ts). */
declare const __PAGE_HOSTS__: import('./lib/hosts').PageHost[] | undefined
