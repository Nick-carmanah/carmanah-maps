// Publish a satellite imagery build (build-satellite.ts) to the tile bucket,
// or take its entry back out, so nobody edits the bucket's catalog.json by hand.
//
//   node scripts/imagery/publish.ts <built .pmtiles>                 dry run: checks it, shows what would change
//   node scripts/imagery/publish.ts <built .pmtiles> --publish       does it
//   node scripts/imagery/publish.ts --remove <imagery key>           dry run of taking its entry out
//   node scripts/imagery/publish.ts --remove <imagery key> --publish does that
//
// Add --to <folder> to publish into a local folder laid out like the bucket,
// instead of R2: the same steps, the same checks (the tests run it so).
// R2 is reached through scripts/packs/upload.ts (rclone and the Mac's own
// remote): no keys are read, asked for or printed here.
//
// A dry run is the default. It only reads: the file, the build's entry, the
// bucket's catalog.json and whether the file is in the bucket yet.
//
// A publish, in order, stopping at the first thing that is wrong:
//   1. The file must be a whole PMTiles archive of the kind the build makes,
//      and the entry the build wrote for it (sources.imagery in the
//      catalog.json beside it) must match it: name, size, zooms, bounds, tile
//      format and credit.
//   2. The bucket's own catalog.json is read, as scripts/packs/publish.ts reads
//      it: whole, every entry one the app reads, and listing the base map and
//      terrain the app needs. A bucket with no catalog.json stops it too.
//   3. The file is uploaded (skipped if it is there at its size), and must
//      then be in the bucket at its size.
//   4. catalog.json is read again. If it isn't what step 2 read (another
//      publish wrote it meanwhile), it stops: the file is up, the catalog not
//      changed, and running it again finishes.
//   5. Only the entry for the same area and product (or this file) changes,
//      in place, or is added at the end; `updated` is set. Every other key and
//      entry is written back as it was. It is then read back and checked.
//      (Should the catalog list more than one entry there, the dry run shows
//      each: all of them make way for the one.)
// Stopped after the upload, it says what to do next. Usually that is to run
// the same command again (the file is skipped), but when another publish has
// written catalog.json meanwhile, the dry run shows it first: a run would
// replace that publish's entry. A file in the bucket is never replaced under
// its name; a second build of a period goes up as a new one (the build's
// --revision).
//
// The catalog.json beside the build is only read, never uploaded: the
// bucket's lists the maps as they really are, and that one doesn't.

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { openArchive, type ArchiveIndex } from '../../src/lib/packs/archive.ts'
import { PmCompression, PmTileType } from '../../src/lib/pmtiles-writer.ts'
import { objectHeaders } from '../packs/layout.ts'
import {
  catalogToChange,
  checkCatalog,
  entries,
  localTarget,
  putCatalog,
  r2Target,
  readable,
  setEntries,
  type StoredCatalog,
  type StoredEntry,
  type Target,
} from '../packs/publish.ts'
import { BUCKET, checkRemote } from '../packs/upload.ts'
import { imageryKey } from './lib/catalog.ts'

/** Where the build puts a file, from the bucket's top: imagery/<product>/<area>/<period>.pmtiles. */
const IMAGERY_KEY = /^imagery\/[^/]+\/[^/]+\/[^/]+\.pmtiles$/
const TILE_TYPES: Record<string, number> = { webp: PmTileType.Webp, jpeg: PmTileType.Jpeg }

/** A finished build, checked: the file and the entry the build wrote for it. */
export interface Build {
  file: string
  /** The local copy of the bucket the build wrote into (its --out). */
  root: string
  key: string
  bytes: number
  /** Its entry in the catalog.json beside it, every field as the build wrote it. */
  entry: StoredEntry
  /** The archive in a line. */
  summary: string
}

/** What a publish or a removal changes: one sources.imagery entry, before and after. */
export interface ImageryPlan {
  /** Where: the bucket, or a local folder. */
  target: string
  key: string
  /** catalog.json as it was read, before any change. */
  catalog: StoredCatalog
  /** The entries it has now that go: for the same area and product (or this file); usually none or one. */
  before: StoredEntry[]
  /** The entry it has after: the build's, or null when it is taken out. */
  after: StoredEntry | null
  /** A publish: the size of the file already at the key, or null when it isn't there yet. */
  there?: number | null
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`
const message = (err: unknown) => (err as Error).message.replace(/\.$/, '')
/** After a publish stopped once the file was up: what to do next. */
const PUBLISH_NEXT =
  'Look at the dry run (the same command without --publish) before anything else. ' +
  'If it shows "catalog.json already lists it so: it is not changed.", the publish is done (this build\'s entry, bytes and all, and its file there). ' +
  'If it shows none, or the entry your first dry run showed there, run the same command again: the file is skipped, and the entry goes in. ' +
  'If it shows an entry for another build that your first dry run didn\'t show, another publish wrote catalog.json meanwhile: ' +
  'don\'t run this again until you have decided which build should be listed, since a run would replace that entry.'
/** After a removal's write, or its read-back, went wrong. */
const REMOVE_NEXT =
  'Run the same --remove command again: if it says there is nothing to take out, the entry is gone and nothing more is needed; otherwise it takes it out.'
/** A path as people read it: from the current folder when it is inside it, else whole. */
const shown = (p: string) => {
  const r = relative(process.cwd(), p)
  return r && !r.startsWith('..') ? r : p
}

/** The entry in sources.imagery a build's entry takes the place of: the same area and product, or the same file. */
const sameSlot = (e: StoredEntry, entry: StoredEntry) => (e.area === entry.area && e.product === entry.product) || e.url === entry.url

/**
 * Check a finished build before anything is read from or sent to the bucket:
 * the file is a whole PMTiles archive of the kind build-satellite.ts makes
 * (v3, tiles in tile order, WebP or JPEG, nothing compressed, as
 * scripts/imagery/lib/pmtiles-out.ts writes it), and its entry in the
 * catalog.json beside it matches it.
 */
export async function checkBuild(path: string): Promise<Build> {
  const file = resolve(path)
  const stop = (why: string) => new Error(`${path}: ${why}. Nothing was published.`)
  if (basename(file) === 'catalog.json') {
    throw stop('this tool publishes the .pmtiles file a build made, never a catalog.json: the entry goes into the bucket’s own catalog.json')
  }
  if (!existsSync(file) || !statSync(file).isFile()) throw stop("there's no such file")
  // The build writes <out>/imagery/<product>/<area>/<period>.pmtiles, and its entry into <out>/catalog.json.
  const root = resolve(file, '../../../..')
  const key = relative(root, file).split(sep).join('/')
  if (!IMAGERY_KEY.test(key) || !objectHeaders(key)?.immutable) {
    throw stop('isn’t where a satellite build writes its file: <out>/imagery/<product>/<area>/<period>.pmtiles')
  }
  const localCatalog = join(root, 'catalog.json')
  if (!existsSync(localCatalog)) throw stop(`there's no catalog.json beside it (${localCatalog}): the build writes the file's entry there`)
  let local: unknown
  try {
    local = JSON.parse(readFileSync(localCatalog, 'utf8'))
  } catch {
    throw stop(`${localCatalog} isn't JSON`)
  }
  const listed = isObject(local) && isObject(local.sources) ? local.sources.imagery : undefined
  const mine = (Array.isArray(listed) ? listed : []).filter((e): e is StoredEntry => isObject(e) && e.url === key)
  if (mine.length !== 1) {
    throw stop(
      mine.length
        ? `${localCatalog} lists ${mine.length} entries for ${key} in sources.imagery, not one`
        : `${localCatalog} has no entry for ${key} in sources.imagery: the build writes one when it finishes`,
    )
  }
  const entry = mine[0]
  const bytes = statSync(file).size

  const fd = openSync(file, 'r')
  let index: ArchiveIndex
  try {
    const read = async (offset: number, length: number) => {
      const buf = new Uint8Array(Math.max(0, Math.min(length, bytes - offset)))
      if (buf.length) readSync(fd, buf, 0, buf.length, offset)
      return buf
    }
    try {
      index = await openArchive(read)
    } catch (err) {
      throw stop(`it isn't a PMTiles v3 archive (${message(err)})`)
    }
  } finally {
    closeSync(fd)
  }
  const h = index.header
  const kind: string[] = []
  if (!h.clustered) kind.push('its tiles aren’t in tile order (not clustered)')
  if (h.tileCompression !== PmCompression.None) kind.push('its tiles are compressed')
  if (h.internalCompression !== PmCompression.None) kind.push('its directories are compressed')
  if (h.tileType !== PmTileType.Webp && h.tileType !== PmTileType.Jpeg) kind.push(`its tiles are PMTiles type ${h.tileType}, not WebP or JPEG`)
  if (!h.numAddressedTiles || !index.root.length) kind.push('it has no tiles')
  const end = h.tileDataOffset + (h.tileDataLength ?? 0)
  if (end > bytes) kind.push(`it is cut short: ${bytes} bytes, and its tiles end at ${end}`)
  else if (end < bytes) kind.push(`it has ${bytes - end} bytes after its tiles`)
  if (kind.length) throw stop(`it isn't a whole archive of the kind the build makes: ${kind.join('; ')}`)

  const off: string[] = []
  if (!readable('imagery', entry)) off.push('it isn’t an entry the app can read')
  const made = imageryKey(String(entry.product), String(entry.area), String(entry.period))
  if (made !== key) off.push(`its product, area and period make ${made}, not ${key}`)
  if (entry.bytes !== bytes) off.push(`it says ${JSON.stringify(entry.bytes)} bytes, and the file has ${bytes}`)
  if (TILE_TYPES[String(entry.format)] !== h.tileType) off.push(`its format is ${JSON.stringify(entry.format)}, and the file's tiles are ${h.tileType === PmTileType.Webp ? 'webp' : 'jpeg'}`)
  if (entry.minzoom !== h.minZoom || entry.maxzoom !== h.maxZoom) {
    off.push(`its zooms are ${JSON.stringify(entry.minzoom)}–${JSON.stringify(entry.maxzoom)}, and the file's ${h.minZoom}–${h.maxZoom}`)
  }
  const fileBounds = [h.minLon, h.minLat, h.maxLon, h.maxLat]
  const entryBounds = Array.isArray(entry.bounds) ? entry.bounds : []
  // The header keeps bounds to 1e-7 degree.
  if (entryBounds.length !== 4 || fileBounds.some((v, i) => typeof entryBounds[i] !== 'number' || Math.abs(v - entryBounds[i]) > 1e-6)) {
    off.push(`its bounds are ${JSON.stringify(entry.bounds)}, and the file's ${JSON.stringify(fileBounds)}`)
  }
  for (const f of ['attribution', 'licence']) if (typeof entry[f] !== 'string' || !(entry[f] as string).trim()) off.push(`it has no ${f}`)
  if (typeof entry.attribution === 'string' && index.metadata.attribution !== entry.attribution) {
    off.push(`its attribution isn't the credit in the file's metadata (${JSON.stringify(index.metadata.attribution)})`)
  }
  if (off.length) throw stop(`its entry in ${localCatalog} doesn't match it: ${off.join('; ')}`)
  return {
    file,
    root,
    key,
    bytes,
    entry,
    summary: `PMTiles v3, ${entry.format} tiles, zoom ${h.minZoom}–${h.maxZoom}, ${h.numAddressedTiles.toLocaleString('en')} tiles, ${mb(bytes)} (${bytes} bytes)`,
  }
}

/**
 * The bucket's catalog.json, read whole as scripts/packs/publish.ts reads it,
 * which must also list what the app reads it for: the base map and terrain.
 * Imagery is added to that catalog, never to a new one.
 */
function catalogForImagery(target: Target): StoredCatalog {
  const catalog = checkCatalog(target)
  if (!catalog) {
    throw new Error(
      `There is no catalog.json in ${target.describe}. Imagery is added to the catalog that lists the base map and terrain, never to a new one: ` +
        `publish those first (docs/hosting-r2.md §6). Nothing was published.`,
    )
  }
  const missing = (['basemap', 'terrain'] as const).filter((l) => !entries(catalog, l).length)
  if (missing.length) {
    throw new Error(
      `catalog.json in ${target.describe} lists no ${missing.map((l) => `sources.${l}`).join(' and no ')}, which the app needs: it isn't the catalog it should be. ` +
        `Nothing was published, and catalog.json was left as it is. See docs/hosting-r2.md §6.`,
    )
  }
  return catalog
}

/** The build takes --revision 2 to 99 (lib/catalog.ts periodWithRevision). */
const LAST_REVISION = 99

/** The next revision of an imagery key's period, and the key it gives (2026-q3 → 2026-q3-r2 → 2026-q3-r3), or null past the last. */
function nextRevision(key: string): { revision: number; key: string } | null {
  const m = /^(.*?)(?:-r(\d+))?\.pmtiles$/.exec(key)!
  const revision = m[2] ? Number(m[2]) + 1 : 2
  return revision > LAST_REVISION ? null : { revision, key: `${m[1]}-r${revision}.pmtiles` }
}

/** Publishing a build under a new name instead: the build's --revision, while there is one left. */
function reviseAdvice(key: string): string {
  const next = nextRevision(key)
  return next
    ? `build it again with --revision ${next.revision} (build-satellite.ts; or the next number free), which names it ${next.key}, ` +
        `and publish that: its entry takes the place of this one's`
    : `there is no --revision left for this period (the build takes 2 to ${LAST_REVISION}), so it can't go up under a new name`
}

/** How to delete a file at a key: in the folder a --to run used, or in the bucket's dashboard. */
function deleteHow(target: Target, key: string): string {
  return target.folder ? `delete ${join(target.folder, ...key.split('/'))}` : `delete it (Cloudflare dashboard: R2 → ${BUCKET} → Objects)`
}

/**
 * What to say of a file at an imagery key at another size than this build's,
 * found by a plan: catalog.json was read just before. Never advice to delete
 * a file that may be in use and put another under its name: phones and
 * caches keep a file there as unchanging for a year. A second build goes up
 * under a new name (the build's --revision) instead.
 */
function atOtherSize(target: Target, catalog: StoredCatalog, key: string, there: number, bytes: number): string {
  const listed = entries(catalog, 'imagery').some((e) => e.url === key)
  const revise = reviseAdvice(key)
  const head = `${key} is in ${target.describe} at ${there} bytes, not this file's ${bytes}, and a file there is never replaced. `
  if (listed) {
    return (
      head +
      `catalog.json lists that file: it is live. Leave it as it is: don't delete it, and don't put another file under its name ` +
      `(phones and caches keep it as unchanging for a year). To publish this build, ${revise}.`
    )
  }
  return (
    head +
    `catalog.json doesn't list it. It is either a broken or unfinished upload, or an earlier build whose entry a newer one replaced, ` +
    `kept on purpose (app builds made while it was listed have its address built in). ` +
    `Only if it was never published, no app build in use points at it (VITE_SATELLITE_PMTILES_URL) and no other publish is running ` +
    `(its file may be up and not yet listed), ${deleteHow(target, key)} and run this again. ` +
    `Otherwise leave it, and ${revise}.`
  )
}

/**
 * After an upload that stopped, or left another size at the key: what is
 * there now may be another publish's file, listed or about to be (object
 * storage shows an upload only once it is whole), so nothing here says it
 * may be deleted. The dry run reads what is there now and says.
 */
const lookFirst = (key: string) =>
  `Run the dry run (the same command without --publish) before anything else: it reads what is at ${key} now and says whether it may be deleted. ` +
  `Delete nothing on the strength of this message: another publish may have put a file there.`

/** The command that takes an entry out, for the target this run used: a dry run first. */
const removeCommand = (target: Target, key: string) => `node scripts/imagery/publish.ts --remove ${key}${target.folder ? ` --to ${target.folder}` : ''}`

/**
 * Another build of the same name was listed while this one uploaded. An
 * upload checks the name is free when it begins and then sends the whole
 * file; one that lands meanwhile can be replaced by it. So that build's file
 * may now hold this build's bytes, under its entry.
 */
function overwritten(target: Target, build: Build, theirs: StoredEntry): string {
  return (
    `catalog.json in ${target.describe} now lists ${build.key} for another build (${JSON.stringify(theirs.bytes)} bytes), published while this one was uploading ` +
    `under the same name. This upload may have replaced that build's file: the name was free when it began, and an upload doesn't stop for a file that lands meanwhile. ` +
    `catalog.json was not changed by this run. Don't run this again. Check: the dry run (the same command without --publish) shows the size of the file at ${build.key}; ` +
    `if it isn't the ${JSON.stringify(theirs.bytes)} bytes catalog.json lists, that entry no longer matches its file and phones would read this build's bytes as that build. ` +
    `Then take the entry out (${removeCommand(target, build.key)}, a dry run first, then the same with --publish) and publish one of the two builds again under a new name ` +
    `(--revision): this name has been served with two files. Never start a second publish until the first has ended.`
  )
}

/** What a publish of this build would do: reads only. */
export function planImagery(target: Target, build: Build): ImageryPlan {
  const catalog = catalogForImagery(target)
  let there: number | null
  try {
    there = target.sizeOf(build.key)
  } catch (err) {
    throw new Error(`Couldn't see whether ${build.key} is in ${target.describe} yet (${message(err)}). Nothing was published. Run it again.`)
  }
  if (there !== null && there !== build.bytes) {
    throw new Error(`${atOtherSize(target, catalog, build.key, there, build.bytes)} Nothing was published.`)
  }
  // A name listed for another build, its file gone: that name may have been served before.
  if (there === null && entries(catalog, 'imagery').some((e) => e.url === build.key && !same(e, build.entry))) {
    throw new Error(
      `catalog.json in ${target.describe} lists ${build.key} for another build, but no file is at that name. ` +
        `A listed name may have been served before (phones and caches keep a file there as unchanging for a year), so this build doesn't go up under it: ` +
        `${reviseAdvice(build.key)}. Nothing was published.`,
    )
  }
  const before = entries(catalog, 'imagery').filter((e) => sameSlot(e, build.entry))
  return { target: target.describe, key: build.key, catalog, before, after: build.entry, there }
}

/** sources.imagery with the build's entry in place of the ones it replaces (at the first's place), or at the end. */
function imageryWith(list: StoredEntry[], entry: StoredEntry): StoredEntry[] {
  const at = list.findIndex((e) => sameSlot(e, entry))
  if (at < 0) return [...list, entry]
  return [...list.slice(0, at), entry, ...list.slice(at).filter((e) => !sameSlot(e, entry))]
}

/** catalog.json, read back after it is written: it must list `entry` for `key` (or nothing, for a removal). */
function readBack(target: Target, key: string, entry: StoredEntry | null): void {
  let after: StoredCatalog | null
  try {
    after = target.getCatalog()
  } catch (err) {
    throw new Error(
      `catalog.json in ${target.describe} was written, but couldn't be read back to check it (${message(err)}). ${entry ? PUBLISH_NEXT : REMOVE_NEXT}`,
    )
  }
  const listed = after ? entries(after, 'imagery').filter((e) => e.url === key) : []
  if (entry ? !(listed.length === 1 && same(listed[0], entry)) : listed.length) {
    throw new Error(
      `catalog.json in ${target.describe} was written, but read back it ${entry ? `doesn't list ${key} as written` : `still lists ${key}`}: ` +
        `something else may have written it at the same moment. ${entry ? PUBLISH_NEXT : REMOVE_NEXT}`,
    )
  }
  console.log(`checked catalog.json read back: ${entry ? `sources.imagery lists ${key}` : `${key} is no longer listed`}`)
}

/** Write catalog.json; a write that fails may or may not have gone through, and says so. */
function writeCatalog(target: Target, catalog: StoredCatalog, next: string): void {
  try {
    putCatalog(target, catalog)
  } catch (err) {
    throw new Error(`Writing catalog.json in ${target.describe} stopped: ${message(err)}. It may or may not have been written. ${next}`)
  }
}

/** Publish a checked build: the file first, then its entry in the bucket's catalog.json. */
export function publishImagery(target: Target, build: Build, plan: ImageryPlan = planImagery(target, build)): void {
  if (plan.there === null) {
    try {
      target.put(build.file, build.key)
    } catch (err) {
      // upload.ts checks the size in the bucket after it uploads, and refuses a name another file already has.
      throw new Error(`Uploading ${build.key} stopped: ${message(err)}. catalog.json was not changed. ${lookFirst(build.key)}`)
    }
  } else {
    console.log(`skip    ${build.key} (already in ${target.describe}, ${build.bytes} bytes)`)
  }
  let there: number | null
  try {
    there = target.sizeOf(build.key)
  } catch (err) {
    throw new Error(`Couldn't see whether ${build.key} is in ${target.describe} after the upload (${message(err)}). catalog.json was not changed. ${lookFirst(build.key)}`)
  }
  if (there !== build.bytes) {
    throw new Error(
      there === null
        ? `${build.key} isn't in ${target.describe} after the upload. catalog.json was not changed. Run it again.`
        : `After the upload, ${build.key} is in ${target.describe} at ${there} bytes, not this file's ${build.bytes}. catalog.json was not changed. ${lookFirst(build.key)}`,
    )
  }
  console.log(`checked ${build.key} is in ${target.describe}: ${there} bytes, as built`)

  // Read again right before it is changed, as scripts/packs/publish.ts does:
  // unreadable or gone now stops here. Changed since the first read stops too.
  const now = catalogToChange(target, plan.catalog)
  if (!same(now, plan.catalog)) {
    // Another build listed under this very name meanwhile: its upload and this one wrote the same name.
    const theirs = entries(now, 'imagery').find((e) => e.url === build.key && !same(e, build.entry))
    if (theirs) throw new Error(overwritten(target, build, theirs))
    throw new Error(
      `catalog.json in ${target.describe} changed while the file was uploading (another publish wrote it). The file is up; catalog.json was not changed by this run. ` +
        PUBLISH_NEXT,
    )
  }
  if (plan.before.length === 1 && same(plan.before[0], build.entry)) {
    console.log(`catalog.json already lists ${build.key} as built: not changed`)
    return
  }
  setEntries(now, 'imagery', imageryWith(entries(now, 'imagery'), build.entry))
  writeCatalog(target, now, PUBLISH_NEXT)
  readBack(target, build.key, build.entry)
}

/** What taking an imagery file's entry out of catalog.json would do: reads only. */
export function planRemoval(target: Target, key: string): ImageryPlan {
  if (!IMAGERY_KEY.test(key) || !objectHeaders(key)?.immutable) {
    throw new Error(`${key} isn't an imagery file's key in the bucket: imagery/<product>/<area>/<period>.pmtiles. Nothing was changed.`)
  }
  const catalog = catalogForImagery(target)
  const before = entries(catalog, 'imagery').filter((e) => e.url === key)
  if (!before.length) throw new Error(`catalog.json in ${target.describe} lists no imagery entry for ${key}: there is nothing to take out. Nothing was changed.`)
  return { target: target.describe, key, catalog, before, after: null }
}

/**
 * Take an imagery file's entry out of catalog.json. Nothing is uploaded
 * first, so the plan's one read is both the check and the copy to change
 * (as removePack does). The file stays in the bucket.
 */
export function removeImagery(target: Target, plan: ImageryPlan): void {
  const catalog = structuredClone(plan.catalog)
  setEntries(catalog, 'imagery', entries(catalog, 'imagery').filter((e) => e.url !== plan.key))
  writeCatalog(target, catalog, REMOVE_NEXT)
  readBack(target, plan.key, null)
}

/** The plan, as a dry run shows it and a publish repeats it first. */
export function describePlan(plan: ImageryPlan, file?: string): string[] {
  const c = plan.catalog
  const count = (l: 'basemap' | 'terrain' | 'imagery' | 'packs') => entries(c, l).length
  const block = (list: StoredEntry[]) =>
    list.length ? list.flatMap((e) => JSON.stringify(e, null, 2).split('\n').map((l) => `      ${l}`)) : ['      none']
  // Listed so, and its file there: only then is nothing to do. A plan for a removal has no `after`.
  const listedSo = plan.after !== null && plan.before.length === 1 && same(plan.before[0], plan.after)
  const fileGone = listedSo && plan.there === null
  const lines = [`Target: ${plan.target}`]
  if (file !== undefined) {
    const headers = objectHeaders(plan.key)
    lines.push(
      plan.there === null
        ? `  File:  upload ${plan.key} from ${file} (${headers?.cacheControl})`
        : `  File:  ${plan.key} is already there at this file's size (${plan.there} bytes): skipped`,
    )
  }
  const which = plan.after
    ? `area ${JSON.stringify(plan.after.area)}, product ${JSON.stringify(plan.after.product)}`
    : plan.key
  lines.push(
    `  catalog.json: read whole; lists ${count('basemap')} base map, ${count('terrain')} terrain, ${count('imagery')} imagery and ${count('packs')} pack entries; updated ${JSON.stringify(c.updated)}`,
    `  Its sources.imagery entry for ${which}:`,
    plan.before.length > 1 ? `    before: ${plan.before.length} entries, every one of them goes:` : '    before:',
    ...block(plan.before),
    '    after:',
    ...block(plan.after ? [plan.after] : []),
    fileGone
      ? '  catalog.json already lists it so, but its file is not there: phones have no file until the publish puts it back. catalog.json is not changed.'
      : listedSo
        ? '  catalog.json already lists it so: it is not changed.'
        : '  Nothing else in catalog.json changes, apart from "updated".',
  )
  return lines
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const usage = () => {
    console.error(
      [
        'usage: node scripts/imagery/publish.ts <built .pmtiles> [--publish] [--to <local folder>]',
        '       node scripts/imagery/publish.ts --remove <imagery/<product>/<area>/<period>.pmtiles> [--publish] [--to <local folder>]',
        'Without --publish it is a dry run: it checks and shows what it would do, and changes nothing.',
      ].join('\n'),
    )
    process.exit(2)
  }
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { publish: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, remove: { type: 'string' }, to: { type: 'string' } },
    })
  } catch {
    usage()
  }
  const { values, positionals } = parsed!
  // An empty value (an unset shell variable, say) is never taken as "not given": --to "" would be the real bucket.
  for (const name of ['to', 'remove'] as const) {
    if (values[name] !== undefined && !values[name].trim()) {
      console.error(`--${name} was given an empty value (an unset variable?). Nothing was published.`)
      process.exit(2)
    }
  }
  if (values.publish && values['dry-run']) usage()
  if (values.remove !== undefined ? positionals.length : positionals.length !== 1) usage()
  const doIt = !!values.publish
  try {
    const target = values.to !== undefined ? localTarget(resolve(values.to)) : r2Target()
    if (values.to === undefined) checkRemote()
    let plan: ImageryPlan
    let build: Build | undefined
    if (values.remove !== undefined) {
      console.log(`${doIt ? 'Taking out' : 'Dry run: taking out'} the satellite imagery entry for ${values.remove}\n`)
      plan = planRemoval(target, values.remove)
    } else {
      console.log(`${doIt ? 'Publishing' : 'Dry run: publishing'} satellite imagery ${positionals[0]}\n`)
      build = await checkBuild(positionals[0])
      console.log(`Checked ${shown(build.file)}\n  ${build.summary}\n  matches its entry in ${shown(join(build.root, 'catalog.json'))} (sources.imagery): name, size, zooms, bounds, format, credit\n`)
      if (values.to !== undefined && resolve(values.to) === build.root) {
        throw new Error(`${values.to} is the folder the build wrote to: there is nothing to publish into it. Publish to the bucket (no --to), or to another folder. Nothing was published.`)
      }
      plan = planImagery(target, build)
    }
    console.log(describePlan(plan, build && shown(build.file)).join('\n'))
    if (!doIt) {
      const again = process.argv.slice(2).filter((a) => a !== '--dry-run').map((a) => (/^[\w./=:@-]+$/.test(a) ? a : JSON.stringify(a)))
      console.log(`\nDry run: nothing was uploaded and catalog.json wasn't changed. To do it, run:\n  node scripts/imagery/publish.ts ${again.join(' ')} --publish`)
    } else {
      console.log('')
      if (build) publishImagery(target, build, plan)
      else removeImagery(target, plan)
      console.log(
        build
          ? `\nPublished ${plan.key} to ${target.describe}.`
          : `\nTook ${plan.key} out of catalog.json in ${target.describe}. The file itself is still there; delete it once no app build in use points at it. ` +
              `Never publish another build under this name, even once the file is deleted: phones and caches may keep the old one as unchanging for a year. ` +
              `A fixed build goes up under a new name (build-satellite.ts --revision).`,
      )
      // After a publish only: a removed file is no longer listed, so the check would fail on it.
      if (build && values.to === undefined) {
        console.log(`Check it from outside, as phones see it:\n  npm run packs:check -- <the bucket's public address> --key ${plan.key}`)
      }
    }
  } catch (err) {
    console.error(`\n${(err as Error).message}`)
    process.exit(1)
  }
}
