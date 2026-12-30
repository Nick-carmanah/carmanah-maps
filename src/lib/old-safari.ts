/**
 * Built-in functions that MapLibre, pdf.js and the shapefile reader use and
 * Safari on iOS 15 doesn't have (hasOwn and at() came in 15.4, toReversed()
 * in 16). Without them the map never draws. Import this before any of them:
 * main.tsx does for the page, pdfjs-worker-setup.ts for the PDF worker, and
 * MapView calls fillInMapWorkers(). Our own code uses compat.ts instead.
 */

import { fillIn } from './old-safari-fill'
import { OLD_SAFARI_WORKERS_SCRIPT } from './old-safari-name'

export { fillIn }

const missing = !('hasOwn' in Object)
fillIn()

/** Said when the map's workers can't load the fill-in: without it they can't draw on this phone. */
export const MAP_WORKERS_FILL_FAILED =
  "The map can't draw on this iPhone: a part the app needs for this version of iOS didn't load. Reload with signal, or update iOS to 15.4 or later."

/**
 * The same for MapLibre's workers, which start from its own code. Call before
 * the first map. The workers take the page's Content-Security-Policy, so they
 * load the page's own copy of the fill-in, a file next to index.html
 * (build/old-safari-workers.ts writes it, and the dev server serves it).
 * There is no other way in that the policy allows, so if it can't be loaded
 * the person is told (`onFail`), rather than left with a map that never draws.
 */
export function fillInMapWorkers(
  maplibre: { importScriptInWorkers(url: string): Promise<unknown> },
  onFail?: (message: string) => void,
  /** Does this browser lack what the map needs (tests say so for an old iPhone)? */
  needed = missing,
): void {
  if (!needed) return
  const url = new URL(`${import.meta.env.BASE_URL}${OLD_SAFARI_WORKERS_SCRIPT}`, location.href).href
  maplibre.importScriptInWorkers(url).catch((e) => {
    console.error('map workers on an old iPhone', e)
    onFail?.(MAP_WORKERS_FILL_FAILED)
  })
}
