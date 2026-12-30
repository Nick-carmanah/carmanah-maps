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

/**
 * The same for MapLibre's workers, which start from its own code. Call before
 * the first map. In a build the workers load the page's own copy of the
 * fill-in, a file the page's Content-Security-Policy lets them run (they take
 * the page's policy); the dev server, which has no policy, makes one in memory.
 */
export function fillInMapWorkers(maplibre: { importScriptInWorkers(url: string): Promise<unknown> }): void {
  if (!missing) return
  const url = import.meta.env.DEV
    ? URL.createObjectURL(new Blob([`(${fillIn.toString()})()`], { type: 'text/javascript' }))
    : new URL(`${import.meta.env.BASE_URL}${OLD_SAFARI_WORKERS_SCRIPT}`, location.href).href
  maplibre.importScriptInWorkers(url).catch((e) => console.error('map workers on an old iPhone', e))
}
