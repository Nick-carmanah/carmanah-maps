import type { FeatureCollection } from 'geojson'
import { bboxRing, coverZoom, ringsFromGeoJSON, ringsHectares, simplifyArea, type LonLat, type PackArea } from './area.ts'
import { isPackId, manifestJson, parseManifest, perimeterOf, type PackManifest } from './manifest.ts'
import type { AreaRequest } from './download'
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
      extraTiles: number
      extraBytes: number
      fireOutside: boolean
      /** The latest perimeter as BC Wildfire Service drew it (what an update is cut around), outer rings. */
      outline: LonLat[][]
      asOf: number
    }
  /** BC Wildfire Service no longer lists the fire: it is out. */
  | { kind: 'out'; fireNumber: string; bytes: number; asOf: number }
  /** Not known: no recent fire data, or the fire is listed without a perimeter. */
  | { kind: 'unknown'; fireNumber: string; asOf: number | null }

export interface FiresNow {
  points: FeatureCollection
  perimeters: FeatureCollection
  /** When the data was last confirmed current. */
  checkedAt: number
}

/** Fire data older than this can't say a fire is out. */
const OUT_NEEDS_DATA_WITHIN_MS = 48 * 3600_000

const sameFire = (a: unknown, b: string) => typeof a === 'string' && a.trim().toUpperCase() === b.trim().toUpperCase()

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
  // The new tiles weigh, on average, what the map's own do.
  const extraBytes = Math.round((pack.bytes * extraTiles) / Math.max(1, saved.size))
  return { kind: 'grown', fireNumber, haSaved: pack.areaHa, haNow, extraTiles, extraBytes, fireOutside, outline, asOf }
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
  }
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

/**
 * Remove an old map that a complete newer one replaces, for the same fire.
 * Its pack.json goes first, so it leaves the list at once; then its folder.
 * A stop between the two leaves a folder that is no longer listed, which
 * finishReplacements removes at the next start (the newer map still names it).
 */
export async function removeReplaced(store: FileStore, next: PackManifest): Promise<boolean> {
  const old = next.replaces
  if (!old || !isPackId(old) || old === next.id || old.startsWith('_') || !next.fireNumber) return false
  if (!(await complete(store, next))) return false
  // A download in that folder, or a pack.json being rewritten (my-area.ts): not ours to touch.
  if ((await store.size(`${old}/${JOB}`)) !== null || (await store.size(`${old}/${MANIFEST}.writing`)) !== null) return false
  const m = await readPack(store, old)
  if (m) {
    // Same fire, and not newer than the map that replaces it (a folder name used again later is left alone).
    if (!m.fireNumber || !sameFire(m.fireNumber, next.fireNumber) || m.created > next.created) return false
    await store.remove(`${old}/${MANIFEST}`)
  } else if (!(await store.list(old)).length) {
    // Nothing there: the update finished before. Forget the old map, so nothing later is removed on its account.
    await forgetReplaced(store, next)
    return false
  }
  await store.removeDir(old)
  await forgetReplaced(store, next)
  return true
}

/**
 * The update is done: its pack.json no longer names the old map, so no later
 * start can remove a map that comes to have that name (a ready-made pack
 * downloaded again, a phone whose clock was set back). pack.json is written
 * whole (my-area.ts finishes a swap cut short); if this write doesn't
 * happen, the next start finds the old folder gone and does it then.
 */
async function forgetReplaced(store: FileStore, next: PackManifest): Promise<void> {
  const { replaces: _, ...rest } = next
  await store.write(`${next.id}/${MANIFEST}`, [manifestJson(rest)])
}

/**
 * At start: an update whose new map was complete when the app stopped, but
 * whose old map wasn't removed yet, is finished. Only folders a complete map
 * names in `replaces` are ever removed.
 */
export async function finishReplacements(store: FileStore): Promise<string[]> {
  const removed: string[] = []
  for (const id of (await store.list('')).filter((n) => isPackId(n))) {
    const m = await readPack(store, id)
    if (!m?.replaces) continue
    try {
      if (await removeReplaced(store, m)) removed.push(m.replaces)
    } catch (err) {
      console.warn(`Old offline map ${m.replaces} not removed yet:`, err)
    }
  }
  return removed
}
