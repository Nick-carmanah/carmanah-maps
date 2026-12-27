// Heat detections: turn a source's own CSV files into the small file the
// phone reads (src/lib/heat/format.ts). See docs/heat-detections.md.
//
//   node scripts/heat/convert.ts J1_VIIRS_C2_Canada_7d.csv J2_VIIRS_C2_Canada_7d.csv MODIS_C6_1_Canada_7d.csv
//   node scripts/heat/convert.ts 20260715.csv 20260716.csv               NRCan CWFIS daily files
//   … --out samples/heat-detections/heat.json                            where to write (this is the default)
//   … --now 2023-09-23T23:59:00Z                                          the window ends here (default: now)
//   … --hours 120 --bbox=-141,47.5,-112,61.5 --max 100000                 the defaults (note the =)
//
// Files are read from disk only: download them first (into the gitignored
// samples/ folder, each source in its own empty folder). What they hold is
// untrusted: each is capped in size, its header has to be FIRMS's or CWFIS's,
// and rows that don't make sense are skipped and counted.

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { convertFiles, MAX_INPUT_BYTES } from '../../src/lib/heat/convert.ts'
import { BC_WITH_MARGIN, encodeHeatFile, MAX_AGE_HOURS, MAX_DETECTIONS, type Bbox } from '../../src/lib/heat/format.ts'

const { values: args, positionals: files } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'samples/heat-detections/heat.json' },
    now: { type: 'string' },
    hours: { type: 'string' },
    bbox: { type: 'string' },
    max: { type: 'string' },
  },
})

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

if (!files.length) fail('Name one or more CSV files to convert. See the top of scripts/heat/convert.ts.')
const madeAt = args.now ? Date.parse(args.now) : Date.now()
if (!Number.isFinite(madeAt)) fail(`--now: not a time: ${args.now}`)
const hours = args.hours ? Number(args.hours) : MAX_AGE_HOURS
if (!(hours > 0 && hours <= 24 * 30)) fail('--hours: between 1 and 720')
const max = args.max ? Number(args.max) : MAX_DETECTIONS
if (!(Number.isInteger(max) && max > 0)) fail('--max: a whole number')
let bbox: Bbox = BC_WITH_MARGIN
if (args.bbox) {
  const b = args.bbox.split(',').map(Number)
  if (b.length !== 4 || !b.every(Number.isFinite) || b[0] >= b[2] || b[1] >= b[3]) fail('--bbox=west,south,east,north')
  bbox = b as Bbox
}

const texts = files.map((f) => {
  const path = resolve(f)
  const size = statSync(path).size
  if (size > MAX_INPUT_BYTES) fail(`${f}: ${Math.round(size / 1e6)} MB is more than this reads (${MAX_INPUT_BYTES / 1e6} MB).`)
  return readFileSync(path, 'utf8')
})

let result
try {
  result = convertFiles(texts, { madeAt, hours, bbox, max })
} catch (err) {
  fail((err as Error).message)
}
const { set, counts } = result
const text = encodeHeatFile(set)
const out = resolve(args.out!)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, text)

const newest = set.detections[0]?.t
console.log(
  [
    `Source: ${set.source}, window ${hours} h to ${new Date(madeAt).toISOString()}, bbox ${bbox.join(',')}`,
    `Rows read: ${counts.rows}. Left out: ${counts.outside} outside the area, ${counts.tooOld} too old, ${counts.tooNew} later than the window, ${counts.repeated} the same detection twice, ${counts.otherSensor} not VIIRS or MODIS, ${counts.bad} unreadable.`,
    `In the window: ${set.found}. Kept: ${set.detections.length} (${set.thinned === 'none' ? 'all' : set.thinned === 'repeats' ? 'repeats of one spot left out' : 'repeats and the oldest left out'}).`,
    `Newest detection: ${newest ? new Date(newest).toISOString() : 'none'}`,
    `Wrote ${out}: ${text.length} bytes, ${gzipSync(text).length} gzipped.`,
  ].join('\n'),
)
