// The satellite build's arguments, and the name its file gets: here, with no
// dependencies, so the root tests check them (build-satellite.ts itself needs
// sharp and geotiff, which only this folder installs).

import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { imageryKey, periodWithRevision } from './catalog.ts'

/** build-satellite.ts's arguments, defaults filled in. A --revision that isn't one stops here, before anything is read. */
export function readBuildArgs(argv: string[], repo: string) {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string', default: 'cdse' },
      area: { type: 'string', default: 'bc' },
      bbox: { type: 'string' },
      name: { type: 'string' },
      quarter: { type: 'string', default: 'latest' },
      'fill-quarters': { type: 'string', default: '1' },
      dates: { type: 'string', default: '2026-07-01T00:00:00Z/2026-09-30T23:59:59Z' },
      'max-cloud': { type: 'string', default: '5' },
      'max-zoom': { type: 'string', default: '13' },
      format: { type: 'string', default: 'webp' },
      quality: { type: 'string', default: '80' },
      out: { type: 'string', default: join(repo, 'samples/bucket') },
      concurrency: { type: 'string' },
      'cache-mb': { type: 'string', default: '1500' },
      resume: { type: 'boolean', default: false },
      estimate: { type: 'boolean', default: false },
      'tile-kb': { type: 'string', default: '10' },
      revision: { type: 'string' },
    },
  })
  periodWithRevision('', values.revision)
  return values
}

/**
 * The bucket key a build's file gets (docs/hosting-r2.md):
 * imagery/<product>/<area>/<period>.pmtiles. Immutable once uploaded: a new
 * quarter is a new key, and so is a second build of the same quarter
 * (--revision 2: 2026-q3-r2).
 */
export function outputKey(o: {
  source: string
  area: string
  /** cdse: the mosaic's quarter, 2026-Q3. */
  quarter?: string
  /** aws-l2a: the scenes' dates; the newest names the file. */
  sceneDates?: string[]
  revision?: string
}): { product: string; period: string; key: string } {
  const product = o.source === 'cdse' ? 's2-quarterly' : 's2-l2a'
  const base = o.source === 'cdse' ? o.quarter!.toLowerCase() : [...(o.sceneDates ?? [])].sort().at(-1)!
  const period = periodWithRevision(base, o.revision)
  return { product, period, key: imageryKey(product, o.area, period) }
}
