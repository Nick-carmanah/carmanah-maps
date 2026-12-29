import type { FeatureCollection } from 'geojson'
import { bboxRing, coverZoom, ringsFromGeoJSON, ringsHectares, simplifyArea, type LonLat, type PackArea } from './area.ts'
import { isPackId, keptMaps, parseManifest, perimeterOf, type KeptMap, type PackManifest } from './manifest.ts'
import { allTileIds, idsInZooms, openArchive } from './archive.ts'
import type { AreaRequest, KeepTiles } from './download'
import type { FileStore } from '../storage/files'
import { isFresh, whenLabel } from '../feeds/age'

/**
 * Offline maps that follow their fire (docs/daily-fire-data.md §3).
 *
 * A map saved from a fire carries the fire's number, the perimeter it was
 * cut around and its buffer (pack.json). When the fire's perimeter today
 * needs map the saved one doesn't have, the Offline maps sheet says so, with
 * how much more it is, and updates it on one tap. Nothing here downloads by
 * itself, and nothing deletes a map because its fire is out: it says the map
 * could go, and how much space that would free.
 *
 * An update is a new map, downloaded beside the old one, that names the old
 * one in its pack.json (`replaces`). The old map keeps drawing, offline too,
 * until the new one is complete and checked (its pack.json is written last,
 * after every file's sha256). Only then is the old one removed: right away,
 * or at the next start if the app was closed in between
 * (finishReplacements).
 */

/** Where the comparison is made: the deepest zoom a map has. */
const Z = 14
/**
 * The new perimeter's buffer is taken this much smaller than the map's,
 * so that moving a line a few metres (both are simplified to ~20 m) never
 * reads as the fire having grown.
 */
const SLACK_M = 100

/** Each state carries `asOf`: when the fire data it was worked out from was last confirmed current (null: none). */
export type FireAreaState =
  /** The latest perimeter, and its buffer, are inside the map. */
  | { kind: 'covered'; fireNumber: string; haSaved: number; haNow: number; asOf: number }
  /** The fire now needs map the saved one doesn't have. */
  | {
      kind: 'grown'
      fireNumber: string
      haSaved: number
      haNow: number
      /** Tiles at the deepest zoom the fire now needs that the map hasn't (not a size: see grownNotice). */
      extraTiles: number
      fireOutside: boolean
      /** The latest perimeter as BC Wildfire Service drew it (what an update is cut around), outer rings. */
      outline: LonLat[][]
      asOf: number
    }
  /** BC Wildfire Service no longer lists the fire: it is out. */
  | { kind: 'out'; fireNumber: string; bytes: number; asOf: number }
  /** Not known: no recent fire data, or the fire is listed without a perimeter. */
  | { kind: 'unknown'; fireNumber: string; asOf: number | null }
  /**
   * An update of this map is on the phone but couldn't hold all of it (part
   * lies outside the hosted maps), so this one was kept beside it. The newer
   * map is the one that follows the fire now: this one offers no Update and
   * raises no notice.
   */
  | { kind: 'kept'; fireNumber: string; bytes: number; byName: string; byCreated: string; asOf: number | null }

export interface FiresNow {
  points: FeatureCollection
  perimeters: FeatureCollection
  /** When the data was last confirmed current. */
  checkedAt: number
}

/** Fire data older than this can't say a fire is out. */
const OUT_NEEDS_DATA_WITHIN_MS = 48 * 3600_000

export const sameFire = (a: unknown, b: string) => typeof a === 'string' && a.trim().toUpperCase() === b.trim().toUpperCase()

function tilesOf(area: PackArea): Set<number> {
  return new Set(coverZoom(simplifyArea(area, Z), Z).keys)
}

/** The fire's outline as the map was cut around it, or the map's box. */
function savedArea(pack: PackManifest): PackArea {
  if (pack.perimeter) return { rings: pack.perimeter.coordinates.map((polygon) => polygon[0]), bufferM: pack.bufferKm * 1000 }
  return { rings: [bboxRing(pack.bbox)], bufferM: 0 }
}

/** Where a saved fire map stands against today's fire data. */
export function fireAreaState(pack: PackManifest, fires: FiresNow | null, now: number): FireAreaState | null {
  const fireNumber = pack.fireNumber
  if (!fireNumber) return null
  if (!fires) return { kind: 'unknown', fireNumber, asOf: null }
  const asOf = fires.checkedAt
  const perims = fires.perimeters.features.filter((f) => sameFire(f.properties?.FIRE_NUMBER, fireNumber))
  if (!perims.length) {
    const listed = fires.points.features.some((f) => sameFire(f.properties?.FIRE_NUMBER, fireNumber))
    if (!listed && now - fires.checkedAt < OUT_NEEDS_DATA_WITHIN_MS) return { kind: 'out', fireNumber, bytes: pack.bytes, asOf }
    return { kind: 'unknown', fireNumber, asOf }
  }
  const outline = ringsFromGeoJSON({ type: 'FeatureCollection', features: perims })
  // Simplified the way pack.json's perimeter was (manifest.ts perimeterOf), so the two compare like for like.
  const rings = perimeterOf(outline)?.coordinates.map((p) => p[0]) ?? []
  if (!rings.length) return { kind: 'unknown', fireNumber, asOf }
  // The size said is the fire's own, as the rest of the app says it.
  const haNow = Math.round(ringsHectares(outline))
  const saved = tilesOf(savedArea(pack))
  const bufferM = pack.bufferKm * 1000
  const needed = tilesOf({ rings, bufferM: Math.max(0, bufferM - SLACK_M) })
  let extraTiles = 0
  for (const t of needed) if (!saved.has(t)) extraTiles++
  if (!extraTiles) return { kind: 'covered', fireNumber, haSaved: pack.areaHa, haNow, asOf }
  let fireOutside = false
  for (const t of tilesOf({ rings, bufferM: 0 })) {
    if (!saved.has(t)) {
      fireOutside = true
      break
    }
  }
  return { kind: 'grown', fireNumber, haSaved: pack.areaHa, haNow, extraTiles, fireOutside, outline, asOf }
}

// ---------- In words ----------

/**
 * The line under a fire's map in Offline maps. "Now" only while the fire
 * data is fresh; otherwise the date it is from, so someone five days out
 * of signal reads that the comparison is five days old. `ha` formats an
 * area in the person's units, `mb` a size. null: nothing to say.
 */
export function followText(state: FireAreaState, now: number, ha: (hectares: number) => string, mb: (bytes: number) => string = (b) => `${(b / 1e6).toFixed(1)} MB`): { text: string; warn: boolean } | null {
  const fresh = state.asOf != null && isFresh(state.asOf, now)
  const then = state.asOf != null ? whenLabel(state.asOf) : ''
  switch (state.kind) {
    case 'covered':
      return {
        text: fresh
          ? `Covers fire ${state.fireNumber} as it is now (${ha(state.haNow)}).`
          : `Covered fire ${state.fireNumber} as it was on ${then} (${ha(state.haNow)}): the newest fire data on this phone.`,
        warn: false,
      }
    case 'grown':
      return {
        text:
          `Fire ${state.fireNumber} has grown: ${ha(state.haSaved)} when saved, ${ha(state.haNow)} ${fresh ? 'now' : `on ${then}`}.` +
          (state.fireOutside ? ' Part of the fire is outside this map.' : ' This map no longer reaches as far around it.'),
        warn: true,
      }
    case 'out':
      return { text: `Fire ${state.fireNumber} is out${fresh ? '' : ` (fire data of ${then})`}. You can delete this map to free ${mb(state.bytes)}; nothing is deleted unless you do.`, warn: false }
    case 'unknown':
      return state.asOf == null ? { text: 'No fire data on this phone yet to compare this map with.', warn: false } : null
    case 'kept':
      return {
        text:
          `Kept beside its update (${state.byName}, ${whenLabel(Date.parse(state.byCreated))}), which couldn't hold all of it: part of this map lies outside the hosted maps. ` +
          `The update follows the fire now. Delete this one to free ${mb(state.bytes)}; the ground only it holds goes with it.`,
        warn: false,
      }
  }
}

/** "as it is now" while the data is fresh, else "as it was on Dec 21, 14:05". */
function fireAsOf(asOf: number | null | undefined, now: number): string {
  return asOf != null && isFresh(asOf, now) ? 'as it is now' : asOf != null ? `as it was on ${whenLabel(asOf)}` : 'as last known'
}

/**
 * What an update really does, said before it starts: the whole map again,
 * its size, the space it needs, and whether the map you have stays (part of
 * it lies outside the hosted maps, so the new one can't hold it all).
 */
export function updateConfirmText(o: {
  bytes: number
  approx: boolean
  oldBytes: number
  /** Tiles of the old map the new one can't hold (outside the hosted maps). */
  keepMissing: number
  asOf: number | null
  now: number
  where: 'phone' | 'browser'
  mb: (bytes: number) => string
}): string {
  const size = `${o.approx ? 'about ' : ''}${o.mb(o.bytes)}`
  const head = `Downloads ${size}: the whole map again, around the fire ${fireAsOf(o.asOf, o.now)} and all this map covers.`
  return o.keepMissing > 0
    ? `${head} Part of the map you have lies outside the hosted maps, so the new one can't hold it all: the map you have (${o.mb(o.oldBytes)}) stays beside the new one. Needs ${size} free on the ${o.where}.`
    : `${head} It needs ${size} free on the ${o.where} while both are kept; this map (${o.mb(o.oldBytes)}) is removed once the new one is complete and holds all of it.`
}

/** Before an update is planned, what it downloads is not said as a figure (see UPDATE_LABEL). */
export const UPDATE_SIZE_FIRST = 'it shows the size before anything downloads'

/**
 * The Update button before its plan. No figure: what an update downloads
 * depends on the tiles at every zoom the map holds, which only the plan
 * counts (a small map's bytes are mostly its coarse tiles, which an update
 * barely adds to, so a figure from the deepest zoom alone was several times
 * too much). The first tap works it out; nothing downloads until the second.
 */
export const UPDATE_LABEL = 'Update: see the size first'

/** The message when a fire has outgrown a saved map, with the data's date once it is old. */
export function grownNotice(o: { fireNumber: string; mapName?: string; asOf: number | null; now: number }): string {
  const when = o.asOf != null && !isFresh(o.asOf, o.now) ? ` (fire data of ${whenLabel(o.asOf)})` : ''
  return `Fire ${o.fireNumber} has grown past the offline map${o.mapName ? ` “${o.mapName}”` : ''}${when}. Update it in Offline maps: ${UPDATE_SIZE_FIRST}.`
}

/** When the fire data has no perimeters: "right now" only while it is fresh. */
export function noPerimetersText(asOf: number | null, now: number): string {
  return asOf != null && isFresh(asOf, now) ? 'No active fire perimeters right now.' : asOf != null ? `No active fire perimeters in the fire data of ${whenLabel(asOf)}.` : 'No fire perimeters on this phone.'
}

// ---------- An update ----------

/**
 * Extra margin the update's cut adds around the old map's outline. The old
 * map's tiles were cut around its outline simplified to ~1/8 of a z14 tile
 * (≤ 200 m in BC), and pack.json keeps that outline simplified to 20 m; the
 * update is simplified the same way again. 2 × 200 + 20 m apart at most, so
 * 500 m more buffer around the old outline covers every tile the old map had.
 */
export const UPDATE_SLACK_M = 500

/**
 * What an update downloads: the fire as it is now, with the map's buffer,
 * AND everything the old map covered. The phone never ends up holding less
 * ground than before, even when a perimeter is redrawn smaller on one side
 * or the latest data is missing a part of the fire.
 */
export function updateRequest(pack: PackManifest, state: Extract<FireAreaState, { kind: 'grown' }>): Omit<AreaRequest, 'id'> {
  const bufferM = pack.bufferKm * 1000
  return {
    name: pack.name,
    fireNumber: state.fireNumber,
    area: { rings: [...state.outline, ...savedArea(pack).rings], bufferM: bufferM + UPDATE_SLACK_M },
    bufferKm: pack.bufferKm,
    areaHa: state.haNow,
    replaces: pack.id,
  }
}

// ---------- Finishing an update cut short ----------

const MANIFEST = 'pack.json'
const JOB = 'job.json'

async function readPack(store: FileStore, id: string): Promise<PackManifest | null> {
  try {
    const blob = await store.read(`${id}/${MANIFEST}`)
    if (!blob) return null
    const m = parseManifest(JSON.parse(await blob.text()))
    return m.id === id ? m : null
  } catch {
    return null
  }
}

async function complete(store: FileStore, m: PackManifest): Promise<boolean> {
  for (const f of m.files) if ((await store.size(`${m.id}/${f.name}`)) !== f.bytes) return false
  return true
}

/** Every tile a stored map's file holds, by its pack.json file name. */
async function fileTiles(store: FileStore, packId: string, name: string): Promise<number[]> {
  const path = `${packId}/${name}`
  const index = await openArchive(async (offset, length) => {
    const size = (await store.size(path)) ?? 0
    const len = Math.max(0, Math.min(length, size - offset))
    return len ? new Uint8Array(await store.readRange(path, offset, len)) : new Uint8Array(0)
  })
  return allTileIds(index)
}

/**
 * An update's `keep`: every tile the old map holds, by source, so the new
 * map is planned with all of them (download.ts) whatever outline each was
 * cut around and however each was simplified. Reads the map's directories
 * only (a few hundred kB at most).
 */
export async function keepTilesOf(store: FileStore, pack: PackManifest): Promise<KeepTiles> {
  const keep: KeepTiles = {}
  for (const f of pack.files) {
    if (f.source === 'basemap' || f.source === 'terrain') keep[f.source] = await fileTiles(store, pack.id, f.name)
  }
  return keep
}

/**
 * Does the new map hold every tile of the old one, at every zoom the new one
 * holds? Checked tile by tile from both maps' own directories before the old
 * one may go.
 */
export async function holdsAll(store: FileStore, next: PackManifest, old: PackManifest): Promise<boolean> {
  for (const f of old.files) {
    const g = next.files.find((x) => x.source === f.source)
    const oldIds = await fileTiles(store, old.id, f.name)
    if (!g) {
      if (oldIds.length) return false
      continue
    }
    const newIds = new Set(await fileTiles(store, next.id, g.name))
    for (const id of idsInZooms(oldIds, g.minzoom, g.maxzoom)) if (!newIds.has(id)) return false
  }
  return true
}

/** The file that says an update is done: the old map removed, or kept beside the new one. */
const DONE = 'replaced.json'
/**
 * The same, written first and kept: a stop while replaced.json is written
 * (a file being written can be there, empty, from the moment it is created)
 * still leaves one whole copy, none at all means the update isn't done, and
 * a replaced.json that is damaged later is read from this one.
 */
const DONE_FIRST = 'replaced.json.first'
/** The files an old map's folder keeps after its map files are given back: what its line kept beside it. */
const RECORD_FILES = new Set([DONE, DONE_FIRST])

export type { KeptMap }

/** How an update ended, as its replaced.json says. */
export interface ReplacedRecord {
  /** unknown: the file is there but can't be read, so how it ended isn't known (never "not kept"). */
  outcome: 'removed' | 'kept' | 'unknown'
  /** The map it replaced, as the file names it. */
  replaces?: string
  /**
   * Every map kept beside this update's line: the one it kept, and those the
   * map it replaced had kept beside it, generation after generation. null:
   * not said (an earlier version's file, or one that can't be read).
   */
  beside: KeptMap[] | null
}

/** At most this many maps are carried in one record. */
const BESIDE_MAX = 200

function parseRecord(raw: unknown): Omit<ReplacedRecord, 'outcome'> & { outcome: 'removed' | 'kept' } {
  const r = raw as Record<string, unknown> | null
  const outcome = r?.outcome
  if (outcome !== 'removed' && outcome !== 'kept') throw new Error('not a finished update')
  const beside = Array.isArray(r!.beside) ? keptMaps(r!.beside) : null
  return { outcome, ...(isPackId(r!.replaces) ? { replaces: r!.replaces } : {}), beside }
}

/** A record file: what it says, 'unreadable' (there but broken, or reading it failed), or null (not there). */
async function readRecordFile(store: FileStore, path: string): Promise<ReturnType<typeof parseRecord> | 'unreadable' | null> {
  let blob: Blob | null
  try {
    blob = await store.read(path)
  } catch {
    return 'unreadable'
  }
  if (!blob) return null
  try {
    return parseRecord(JSON.parse(await blob.text()))
  } catch {
    return 'unreadable'
  }
}

/**
 * How an update ended; null if it hasn't (no replaced.json). One that can't
 * be read (damaged, or reading it failed) is read from the copy written
 * before it, else "unknown". Nothing ever writes over one that can't be read.
 */
export async function readReplaced(store: FileStore, packId: string): Promise<ReplacedRecord | null> {
  const done = await readRecordFile(store, `${packId}/${DONE}`)
  if (done === null) return null
  if (done !== 'unreadable') return done
  const first = await readRecordFile(store, `${packId}/${DONE_FIRST}`)
  if (first && first !== 'unreadable') return first
  return { outcome: 'unknown', beside: null }
}

/** How an update ended: the old map removed, kept beside the new one, or not known; null if it hasn't. */
export async function replacedOutcome(store: FileStore, packId: string): Promise<ReplacedRecord['outcome'] | null> {
  return (await readReplaced(store, packId))?.outcome ?? null
}

/** Is the update done? Its replaced.json is there, whole or not: then no map is ever removed on its account. */
async function done(store: FileStore, next: PackManifest): Promise<boolean> {
  return (await store.size(`${next.id}/${DONE}`).catch(() => 0)) !== null
}

/**
 * Mark the update done, so no later start can remove a map on its account
 * (a map of the same fire put back under the old name: a ready-made pack
 * downloaded again, a clock set back). A file of its own: pack.json is never
 * rewritten, so the new map can't drop off the list. Written twice, both
 * kept: whenever the app stops, either there is no replaced.json (the next
 * start works the update out again and writes it) or one of the two is
 * whole; and either is enough if the other is damaged later.
 */
async function markDone(store: FileStore, next: PackManifest, outcome: 'removed' | 'kept', beside: KeptMap[]): Promise<void> {
  const text = JSON.stringify({ replaces: next.replaces, outcome, beside: beside.slice(0, BESIDE_MAX) })
  await store.write(`${next.id}/${DONE_FIRST}`, [text])
  await store.write(`${next.id}/${DONE}`, [text])
}

/**
 * The maps kept beside an old map's line (what its own update record says),
 * to travel on to the map that updates it, so a map kept beside its update
 * stays kept however many times that update is updated in turn. Only maps
 * still on the phone as they were, of the same fire. An earlier version's
 * record (or one that can't be read) names only the map it replaced (as the
 * record says, else as the old map's pack.json does: `oldReplaces`), taken
 * if it is no newer than `notAfter`.
 */
async function besideOf(store: FileStore, oldId: string, fireNumber: string, notAfter: string, oldReplaces?: string): Promise<KeptMap[]> {
  const rec = await readReplaced(store, oldId)
  if (!rec) return []
  let list: KeptMap[] = rec.beside ?? []
  const named = rec.replaces ?? oldReplaces
  if (!rec.beside && rec.outcome !== 'removed' && named) {
    const k = await readPack(store, named)
    list = k && k.created <= notAfter ? [{ id: k.id, created: k.created }] : []
  }
  return stillHere(store, list, fireNumber)
}

/** Of these maps, those still on the phone as they were (same id and date), of the same fire, each once. */
async function stillHere(store: FileStore, list: KeptMap[], fireNumber: string): Promise<KeptMap[]> {
  const out: KeptMap[] = []
  for (const e of list) {
    if (out.some((o) => o.id === e.id)) continue
    const m = await readPack(store, e.id)
    if (m && m.created === e.created && m.fireNumber && sameFire(m.fireNumber, fireNumber)) out.push(e)
  }
  return out
}

/**
 * What a map's line keeps beside it, for an update of it to carry from the
 * moment it is planned (AreaRequest.keptBeside, then its job and its
 * pack.json): so the update keeps that list whatever happens to this map
 * before it is complete (deleted meanwhile, say).
 */
export async function keptBesideLineOf(store: FileStore, pack: PackManifest): Promise<KeptMap[]> {
  return pack.fireNumber ? besideOf(store, pack.id, pack.fireNumber, pack.created, pack.replaces) : []
}

/**
 * Give back the space of an old map whose update couldn't be recorded (the
 * phone full): its map files go, and only its own small record of what its
 * line kept stays, for the next start to carry on. With no record, the
 * whole folder goes.
 */
async function giveBackOld(store: FileStore, old: string): Promise<void> {
  const names = await store.list(old)
  if (!names.some((n) => RECORD_FILES.has(n))) {
    await store.removeDir(old)
    return
  }
  for (const n of names) if (!RECORD_FILES.has(n)) await store.remove(`${old}/${n}`)
}

/** The old map's folder holds a download, or a pack.json being rewritten (my-area.ts): not ours to touch. */
async function busy(store: FileStore, old: string): Promise<boolean> {
  return (await store.size(`${old}/${JOB}`)) !== null || (await store.size(`${old}/${MANIFEST}.writing`)) !== null
}

const replacesOk = (next: PackManifest): next is PackManifest & { replaces: string; fireNumber: string } => {
  const old = next.replaces
  return !!old && isPackId(old) && old !== next.id && !old.startsWith('_') && !!next.fireNumber
}

/**
 * Remove an old map that a complete newer one replaces, for the same fire,
 * only if the new one holds every tile the old one does; otherwise both are
 * kept. Its pack.json goes first, so it leaves the list at once; then the
 * new map records the update done, with the maps the old one's line kept
 * beside it (read from the old map's folder, which still has them, and as
 * the new map carried them from when it was planned: `keptBeside`, which
 * holds even if the old map was deleted meanwhile); then the folder goes.
 * A stop before the record leaves a folder that is no longer listed, which
 * the next start finishes the same way; a stop after it, one that the next
 * start removes (finishReplacements). If the record can't be written (the
 * phone full), the old map's space is given back all the same (giveBackOld).
 */
export async function removeReplaced(store: FileStore, next: PackManifest): Promise<boolean> {
  if (!replacesOk(next)) return false
  const old = next.replaces
  if (!(await complete(store, next)) || (await done(store, next))) return false
  if (await busy(store, old)) return false
  const planned = next.keptBeside ?? []
  const m = await readPack(store, old)
  if (m) {
    // Same fire, and not newer than the map that replaces it (a folder name used again later is left alone).
    if (!m.fireNumber || !sameFire(m.fireNumber, next.fireNumber) || m.created > next.created) return false
    if (!(await complete(store, m))) return false
    const carried = await stillHere(store, [...(await besideOf(store, old, next.fireNumber, m.created, m.replaces)), ...planned], next.fireNumber)
    // Never less ground: if the new map lacks any tile of the old one (part of it outside the hosted maps), both stay.
    if (!(await holdsAll(store, next, m))) {
      // If this can't be written, both maps stay on the list, deletable, and the next start tries again.
      await markDone(store, next, 'kept', [{ id: m.id, created: m.created }, ...carried.filter((k) => k.id !== m.id)])
      return false
    }
    await store.remove(`${old}/${MANIFEST}`)
    await doneOrGiveBack(store, next, carried)
  } else {
    // There, but it can't be read: not ours to touch.
    if ((await store.size(`${old}/${MANIFEST}`).catch(() => 0)) !== null) return false
    if (!(await store.list(old)).length) {
      // Nothing there: the update finished before, or the old map was deleted while this one downloaded.
      await markDone(store, next, 'removed', await stillHere(store, planned, next.fireNumber))
      return false
    }
    // Cut short after the old map left the list: its folder still has what its line kept.
    await doneOrGiveBack(store, next, await stillHere(store, [...(await besideOf(store, old, next.fireNumber, next.created)), ...planned], next.fireNumber))
  }
  await store.removeDir(old)
  return true
}

/**
 * Record a "removed" update whose old map has left the list. If that can't
 * be written (the phone full), the old map's space is given back anyway, its
 * own record kept (giveBackOld), and the next start records it.
 */
async function doneOrGiveBack(store: FileStore, next: PackManifest & { replaces: string }, carried: KeptMap[]): Promise<void> {
  try {
    await markDone(store, next, 'removed', carried)
  } catch (err) {
    await giveBackOld(store, next.replaces).catch((e) => console.warn(`Old offline map ${next.replaces}: space not given back:`, e))
    throw err
  }
}

/**
 * An update recorded done whose old map's folder is still there without a
 * map in it (the app stopped between the record and removing the folder):
 * the folder goes now.
 */
async function removeLeftover(store: FileStore, next: PackManifest): Promise<boolean> {
  if (!replacesOk(next)) return false
  const old = next.replaces
  if ((await busy(store, old)) || (await store.size(`${old}/${MANIFEST}`).catch(() => 0)) !== null) return false
  if (!(await store.list(old)).length) return false
  await store.removeDir(old)
  return true
}

/**
 * At start: an update whose new map was complete when the app stopped, but
 * whose old map wasn't removed yet, is finished. A record that can't be read
 * is left as it is: nothing written over it, nothing removed on its
 * account. Only folders a complete map names in `replaces` are ever removed.
 */
export async function finishReplacements(store: FileStore): Promise<string[]> {
  const removed: string[] = []
  for (const id of (await store.list('')).filter((n) => isPackId(n))) {
    const m = await readPack(store, id)
    if (!m?.replaces) continue
    try {
      const rec = await readReplaced(store, id)
      if (!rec) {
        if (await removeReplaced(store, m)) removed.push(m.replaces)
      } else if (rec.outcome === 'removed' && (await removeLeftover(store, m))) {
        removed.push(m.replaces)
      }
    } catch (err) {
      console.warn(`Old offline map ${m.replaces} not removed yet:`, err)
    }
  }
  return removed
}
