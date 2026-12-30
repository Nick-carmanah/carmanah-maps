import { areaBbox, bboxRing, ringsHectares, type Bbox, type LonLat, type PackArea } from './area.ts'
import { manifestJson, parseManifest, type PackManifest } from './manifest.ts'
import type { FileStore } from '../storage/files'

/**
 * "Offline maps → A drawn area" (once "My area"): an offline map of one of the
 * person's own areas.
 *
 * Offline maps are shared by everyone on the phone (`maps/_packs/`) and stay
 * when a person is removed, so what is saved there must hold nothing of the
 * person's: not the shape they drew, which can be a private boundary, and not
 * the name they gave it. The pack covers the box around the area instead,
 * plus the buffer, and is named by where it is, like "This view". The person
 * sees their own area's name only while choosing it.
 *
 * The box is a little more to download than the shape, which is the price of
 * keeping the shape off the shared list.
 */

/** "Area 50.239, -121.583": the middle of a box, as a pack name. */
export function areaName(box: Bbox): string {
  return `Area ${((box[1] + box[3]) / 2).toFixed(3)}, ${((box[0] + box[2]) / 2).toFixed(3)}`
}

/**
 * A pack request for one of the person's areas: the box around it, named by
 * where it is. The area's own name and shape are read here and go no further.
 */
export function myAreaRequest(area: { name?: string; coordinates: LonLat[] }, bufferM: number): { name: string; area: PackArea } {
  const box = areaBbox({ rings: [area.coordinates], bufferM: 0 })
  return { name: areaName(box), area: { rings: [bboxRing(box)], bufferM } }
}

/** `name`, or `name (2)`, `name (3)`…: the first that no pack on the list has, so two areas with one middle can be told apart. */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const names = new Set(taken)
  if (!names.has(name)) return name
  for (let n = 2; ; n++) if (!names.has(`${name} (${n})`)) return `${name} (${n})`
}

/** The request for one of the person's areas, with a name no pack on the list has (`taken`). What the Offline maps sheet asks for. */
export function myAreaPackRequest(
  area: { name?: string; coordinates: LonLat[] },
  bufferM: number,
  taken: Iterable<string>,
): { name: string; area: PackArea } {
  const r = myAreaRequest(area, bufferM)
  return { ...r, name: uniqueName(r.name, taken) }
}

// ---------- Packs saved before this ----------

const MANIFEST = 'pack.json'
const JOB = 'job.json'

/** How the app names its own packs that hold nothing personal: "This view"'s, and "A drawn area"'s now. (A fire's carry its fire number.) */
const NEUTRAL_NAME = /^(Area|Map view) -?\d{1,3}\.\d{3}, -?\d{1,3}\.\d{3}( \(\d+\))?$/

/**
 * A finished pack made on this phone from one of someone's own areas before
 * those were saved as boxes: made by the app, not for a fire, and not named
 * the neutral way. (Ready-made packs are made by the builder; "This view" was
 * always a box named "Map view …".)
 */
export function isOldPersonalPack(m: { name: string; fireNumber?: string; madeBy?: string }): boolean {
  return m.madeBy === 'app' && !m.fireNumber && !NEUTRAL_NAME.test(m.name)
}

/** The pack.json of a folder, or null if there is none or it isn't a pack; throws if it can't be read. */
async function readPack(store: FileStore, id: string): Promise<PackManifest | null> {
  const blob = await store.read(`${id}/${MANIFEST}`)
  if (!blob) return null
  try {
    const m = parseManifest(JSON.parse(await blob.text()))
    return m.id === id ? m : null
  } catch {
    return null
  }
}

/** Every map file a pack.json lists is there, at its listed size. */
async function filesComplete(store: FileStore, id: string, m: PackManifest): Promise<boolean> {
  for (const file of m.files) if ((await store.size(`${id}/${file.name}`)) !== file.bytes) return false
  return true
}

/**
 * The phone's file store writes a file beside the old one, then deletes the
 * old one and renames the new one in (iOS can't rename over a file). A stop,
 * or a rename that fails, between the two leaves `pack.json.writing` and no
 * `pack.json` (the store keeps the copy then), and the map would drop off the
 * list with its files still there. Finish the swap, if the waiting copy is a
 * whole pack.json for this folder and every map file it lists is there at its
 * size; otherwise leave the folder as it is.
 */
async function finishSwap(store: FileStore, id: string): Promise<PackManifest | null> {
  try {
    const blob = await store.read(`${id}/${MANIFEST}.writing`)
    if (!blob) return null
    const m = parseManifest(JSON.parse(await blob.text()))
    if (m.id !== id || !(await filesComplete(store, id, m))) return null
    await store.rename(`${id}/${MANIFEST}.writing`, `${id}/${MANIFEST}`)
    return m
  } catch {
    return null
  }
}

/**
 * A download writes pack.json, then removes its job.json. A stop between the
 * two leaves job.json, with the name and outline it was started with, beside
 * a finished pack for good: remove it once the pack is complete.
 */
async function clearFinishedJob(store: FileStore, id: string, m: PackManifest): Promise<void> {
  try {
    if ((await store.size(`${id}/${JOB}`)) !== null && (await filesComplete(store, id, m))) await store.remove(`${id}/${JOB}`)
  } catch {
    // Left for the next start.
  }
}

/** The name in a folder's job.json, for a download still going (so a converted name doesn't take it). */
async function jobName(store: FileStore, id: string): Promise<string | null> {
  try {
    const blob = await store.read(`${id}/${JOB}`)
    const job = blob ? (JSON.parse(await blob.text()) as { name?: unknown }) : null
    return typeof job?.name === 'string' ? job.name : null
  } catch {
    return null
  }
}

/**
 * Packs made from someone's own area before this version keep, in their
 * pack.json, the shape that person drew and the name they gave it. When the
 * list is first read, each pack.json is rewritten in place: named by where
 * the area is ("Area 50.239, -121.583"), the outline dropped. Nothing else
 * changes, so this can never damage a saved map:
 *
 *  - Only pack.json is written, whole. The browser's store commits a file on
 *    close and IndexedDB writes in one transaction, so the old one stays until
 *    the new one is in. The phone's store writes a copy, deletes the old one,
 *    then renames the copy in; if a stop or an error comes between those, the
 *    copy is kept as `pack.json.writing` and put back at the next start
 *    (finishSwap). A map is either the old one or the new one, never half.
 *  - No map file is moved, renamed or deleted, and the folder keeps its name.
 *  - Each pack on its own: one that can't be read or written is left as it
 *    was, and the others carry on. Reading it again just before writing
 *    means a pack another tab has converted in the meantime is left alone;
 *    two tabs that both write it write a pack.json for the same map.
 *  - Downloads that are paused or still going are not touched. Their job file
 *    keeps the old name and shape until they finish; the pack they become is
 *    converted at the next start.
 *
 * Before that, a pack.json whose rewrite was cut short on the phone is put
 * back (finishSwap), whatever wrote it, and a finished download's leftover
 * job.json is removed (clearFinishedJob).
 *
 * What stays: the folder's name, which an older version made from the area's
 * name. Renaming the folder means moving the map's files, which can't be made
 * safe on the website when two tabs are open. Such packs exist only on the
 * test website, used by one person; the crew app has never shipped the map.
 *
 * The outline isn't replaced by the box: the map's tiles were cut to the
 * shape (plus the buffer), so the box would claim corners it doesn't have.
 * `perimeter` is null and `areaHa` is the box's.
 *
 * Returns what was renamed, so the page can say so once.
 */
export async function tidyOldPersonalPacks(store: FileStore): Promise<{ from: string; to: string }[]> {
  const renamed: { from: string; to: string }[] = []
  const ids = (await store.list('')).filter((id) => !id.startsWith('.') && !id.startsWith('_')).sort()
  const names: string[] = []
  const old: { id: string; m: PackManifest }[] = []
  for (const id of ids) {
    let m: PackManifest | null
    try {
      m = await readPack(store, id)
    } catch {
      continue // can't be read now: leave it as it is
    }
    if (!m) m = await finishSwap(store, id)
    if (m) await clearFinishedJob(store, id, m)
    if (m && isOldPersonalPack(m)) old.push({ id, m })
    else if (m) names.push(m.name)
    else {
      const job = await jobName(store, id)
      if (job) names.push(job)
    }
  }
  for (const { id, m } of old) {
    try {
      const rings: LonLat[][] = m.perimeter ? m.perimeter.coordinates.map((polygon) => polygon[0]) : [bboxRing(m.bbox)]
      const box = areaBbox({ rings, bufferM: 0 })
      const name = uniqueName(areaName(box), names)
      // Another tab may have converted it since the list was read.
      const now = await readPack(store, id)
      if (!now || !isOldPersonalPack(now)) {
        if (now) names.push(now.name)
        continue
      }
      const next: PackManifest = { ...now, name, perimeter: null, areaHa: Math.round(ringsHectares([bboxRing(box)])) }
      await store.write(`${id}/${MANIFEST}`, [manifestJson(next)])
      names.push(name)
      renamed.push({ from: m.name, to: name })
    } catch (err) {
      console.warn(`Offline map ${id} not renamed:`, err)
    }
  }
  return renamed
}

/** What the page says once, when tidyOldPersonalPacks renamed something. */
export function renamedMessage(renamed: { from: string; to: string }[]): string | null {
  if (!renamed.length) return null
  if (renamed.length === 1) {
    return `Offline maps: "${renamed[0].from}" is now listed as "${renamed[0].to}", named by where it is. The map itself is unchanged.`
  }
  return `Offline maps: ${renamed.length} maps of your own areas are now listed by where they are, like "${renamed[0].to}". The maps themselves are unchanged.`
}
