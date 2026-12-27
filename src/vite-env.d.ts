/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Our Sentinel-2 satellite PMTiles file (src/map/satellite-source.ts). */
  readonly VITE_SATELLITE_PMTILES_URL?: string
  /** The tile bucket's public base URL (src/lib/packs/catalog.ts, docs/hosting-r2.md §8). */
  readonly VITE_PACKS_URL?: string
  /** Where the daily fire data is read from; unset, VITE_PACKS_URL (src/lib/feeds/client.ts, docs/daily-fire-data.md §2). */
  readonly VITE_FEEDS_URL?: string
  /** Where the heat detections file is (docs/heat-detections.md). Unset: the layer isn't offered. */
  readonly VITE_HEAT_DETECTIONS_URL?: string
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
