/**
 * Built-in functions that MapLibre, pdf.js and the shapefile reader use and
 * Safari on iOS 15 doesn't have (hasOwn and at() came in 15.4, toReversed()
 * in 16). Without them the map never draws. Import this before any of them:
 * main.tsx does for the page, pdfjs-worker-setup.ts for the PDF worker, and
 * MapView calls fillInMapWorkers(). Our own code uses compat.ts instead.
 */

/** Adds what is missing. Refers to nothing outside itself: its text also runs in the map's workers. */
export function fillIn(): void {
  const add = (on: object, name: string, value: unknown) => {
    if (!(name in on)) Object.defineProperty(on, name, { value, writable: true, configurable: true })
  }
  const at = function (this: ArrayLike<unknown>, n: number) {
    const i = Math.trunc(n) || 0
    return this[i < 0 ? this.length + i : i]
  }
  add(Object, 'hasOwn', (o: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(o, key))
  add(Array.prototype, 'at', at)
  add(String.prototype, 'at', at)
  add(Object.getPrototypeOf(Int8Array.prototype) as object, 'at', at) // every typed array
  add(Array.prototype, 'toReversed', function (this: unknown[]) {
    return this.slice().reverse()
  })
}

const missing = !('hasOwn' in Object)
fillIn()

/** The same for MapLibre's workers, which start from its own code. Call before the first map. */
export function fillInMapWorkers(maplibre: { importScriptInWorkers(url: string): Promise<unknown> }): void {
  if (!missing) return
  const url = URL.createObjectURL(new Blob([`(${fillIn.toString()})()`], { type: 'text/javascript' }))
  maplibre.importScriptInWorkers(url).catch((e) => console.error('map workers on an old iPhone', e))
}
