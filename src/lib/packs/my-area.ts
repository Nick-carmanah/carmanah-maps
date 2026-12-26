import { areaBbox, bboxRing, ringsHectares, type Bbox, type LonLat, type PackArea } from './area.ts'
import { manifestJson, packIdFor, parseManifest, perimeterOf, type PackManifest } from './manifest.ts'
import type { FileStore } from '../storage/files'

/**
 * "Offline maps → My area": an offline map of one of the person's own areas.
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

// ---------- Packs saved before this ----------

const MANIFEST = 'pack.json'
const JOB = 'job.json'
/** In a pack folder that is being filled from an old one: `{ from, manifest }`. */
const MOVING = '.moving'

/** How the app names its own packs that hold nothing personal: a fire's, "This view"'s, and "My area"'s now. */
const NEUTRAL_NAME = /^(Area|Map view) -?\d{1,3}\.\d{3}, -?\d{1,3}\.\d{3}( \(\d+\))?$/

/**
 * Made on this phone from one of someone's own areas, before those were saved
 * as boxes: made by the app, not for a fire, and not named the neutral way.
 * (Ready-made packs are made by the builder; "This view" was always a box
 * named "Map view …".)
 */
export function isOldPersonalPack(m: { name: string; fireNumber?: string; madeBy?: string; kind?: string }): boolean {
  const byApp = m.madeBy === 'app' || m.kind === 'cut' || m.kind === 'small'
  return byApp && !m.fireNumber && !NEUTRAL_NAME.test(m.name)
}

async function readJson(store: FileStore, path: string): Promise<unknown> {
  try {
    const blob = await store.read(path)
    return blob ? (JSON.parse(await blob.text()) as unknown) : null
  } catch {
    return null
  }
}

/** Move a pack's files into its new folder, then its pack.json; drop the old folder. Safe to run again after a stop. */
async function finishMove(store: FileStore, id: string, marker: { from: string; manifest: PackManifest }): Promise<void> {
  for (const name of await store.list(marker.from)) {
    if (name !== MANIFEST && name !== JOB && name !== MOVING) await store.rename(`${marker.from}/${name}`, `${id}/${name}`)
  }
  await store.write(`${id}/${MANIFEST}`, [manifestJson(marker.manifest)])
  await store.removeDir(marker.from)
  await store.remove(`${id}/${MOVING}`)
}

/**
 * Packs made from someone's own area before this version keep the shape they
 * drew, the name they gave it, and that name in the folder's name. At start,
 * before the list is read, each becomes what "My area" saves now: the box
 * around the area, named by where it is, in a folder named the same way. Its
 * map files move with it, untouched, so it works offline as before.
 *
 * Crash-safe: the new folder first gets a note of where it comes from and its
 * new pack.json; then the files move; then the old folder goes. A stop at any
 * point is finished at the next start.
 *
 * A download of such an area that was paused or had failed is dropped
 * instead: it can't be turned into a box without planning it again, which
 * needs signal, and its partial files would no longer fit. Its tiles are
 * public map tiles; the person starts it again from Offline maps → My area.
 */
export async function tidyOldPersonalPacks(store: FileStore): Promise<{ converted: string[]; dropped: string[] }> {
  const converted: string[] = []
  const dropped: string[] = []
  const folders = async () => (await store.list('')).filter((id) => !id.startsWith('.') && !id.startsWith('_'))
  // A move a stop cut short.
  for (const id of await folders()) {
    const marker = (await readJson(store, `${id}/${MOVING}`)) as { from?: unknown; manifest?: unknown } | null
    if (!marker) continue
    let manifest: PackManifest | null = null
    try {
      manifest = parseManifest(marker.manifest)
    } catch {
      // A note that can't be read: nothing to finish with.
    }
    if (manifest && manifest.id === id && typeof marker.from === 'string') {
      await finishMove(store, id, { from: marker.from, manifest })
      converted.push(id)
    } else {
      await store.removeDir(id)
    }
  }
  const ids = await folders()
  const taken = new Set(ids)
  const names: string[] = []
  const old: { id: string; m: PackManifest }[] = []
  for (const id of ids) {
    const raw = await readJson(store, `${id}/${MANIFEST}`)
    if (raw) {
      let m: PackManifest
      try {
        m = parseManifest(raw)
      } catch {
        continue
      }
      if (m.id !== id) continue
      if (isOldPersonalPack(m)) old.push({ id, m })
      else names.push(m.name)
      continue
    }
    const job = (await readJson(store, `${id}/${JOB}`)) as { id?: unknown; name?: unknown; fireNumber?: unknown; kind?: unknown } | null
    if (job && job.id === id && typeof job.name === 'string') {
      if (isOldPersonalPack({ name: job.name, fireNumber: job.fireNumber as string | undefined, kind: String(job.kind) })) {
        await store.removeDir(id)
        dropped.push(id)
      } else names.push(job.name)
    }
  }
  for (const { id: from, m } of old) {
    const rings: LonLat[][] = m.perimeter ? m.perimeter.coordinates.map((polygon) => polygon[0]) : [bboxRing(m.bbox)]
    const box = areaBbox({ rings, bufferM: 0 })
    const ring = bboxRing(box)
    const name = uniqueName(areaName(box), names)
    names.push(name)
    const base = packIdFor(name, m.created)
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    taken.add(id)
    const manifest: PackManifest = { ...m, id, name, perimeter: perimeterOf([ring]), areaHa: Math.round(ringsHectares([ring])) }
    await store.write(`${id}/${MOVING}`, [JSON.stringify({ from, manifest })])
    await finishMove(store, id, { from, manifest })
    converted.push(id)
  }
  return { converted, dropped }
}
