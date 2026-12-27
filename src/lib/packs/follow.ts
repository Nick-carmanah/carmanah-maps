import type { FeatureCollection } from 'geojson'
import { bboxRing, coverZoom, ringsFromGeoJSON, ringsHectares, simplifyArea, type LonLat, type PackArea } from './area.ts'
import { isPackId, parseManifest, perimeterOf, type PackManifest } from './manifest.ts'
import type { FileStore } from '../storage/files'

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

export type FireAreaState =
  /** Today's perimeter, and its buffer, are inside the map. */
  | { kind: 'covered'; fireNumber: string; haSaved: number; haNow: number }
  /** The fire now needs map the saved one doesn't have. */
  | { kind: 'grown'; fireNumber: string; haSaved: number; haNow: number; extraTiles: number; extraBytes: number; fireOutside: boolean; rings: LonLat[][] }
  /** BC Wildfire Service no longer lists the fire: it is out. */
  | { kind: 'out'; fireNumber: string; bytes: number }
  /** Not known: no recent fire data, or the fire is listed without a perimeter. */
  | { kind: 'unknown'; fireNumber: string }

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
  if (!fires) return { kind: 'unknown', fireNumber }
  const perims = fires.perimeters.features.filter((f) => sameFire(f.properties?.FIRE_NUMBER, fireNumber))
  if (!perims.length) {
    const listed = fires.points.features.some((f) => sameFire(f.properties?.FIRE_NUMBER, fireNumber))
    if (!listed && now - fires.checkedAt < OUT_NEEDS_DATA_WITHIN_MS) return { kind: 'out', fireNumber, bytes: pack.bytes }
    return { kind: 'unknown', fireNumber }
  }
  const outline = ringsFromGeoJSON({ type: 'FeatureCollection', features: perims })
  // Simplified the way pack.json's perimeter was (manifest.ts perimeterOf), so the two compare like for like.
  const rings = perimeterOf(outline)?.coordinates.map((p) => p[0]) ?? []
  if (!rings.length) return { kind: 'unknown', fireNumber }
  // The size said is the fire's own, as the rest of the app says it.
  const haNow = Math.round(ringsHectares(outline))
  const saved = tilesOf(savedArea(pack))
  const bufferM = pack.bufferKm * 1000
  const needed = tilesOf({ rings, bufferM: Math.max(0, bufferM - SLACK_M) })
  let extraTiles = 0
  for (const t of needed) if (!saved.has(t)) extraTiles++
  if (!extraTiles) return { kind: 'covered', fireNumber, haSaved: pack.areaHa, haNow }
  let fireOutside = false
  for (const t of tilesOf({ rings, bufferM: 0 })) {
    if (!saved.has(t)) {
      fireOutside = true
      break
    }
  }
  // The new tiles weigh, on average, what the map's own do.
  const extraBytes = Math.round((pack.bytes * extraTiles) / Math.max(1, saved.size))
  return { kind: 'grown', fireNumber, haSaved: pack.areaHa, haNow, extraTiles, extraBytes, fireOutside, rings }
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
    return false // nothing there
  }
  await store.removeDir(old)
  return true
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
