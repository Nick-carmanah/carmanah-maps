// Publish what build-pack.ts made: upload the files, then update
// catalog.json last, so a phone never sees a catalog entry before its files.
//
//   node scripts/packs/publish.ts --pack samples/packs/<id>            a ready-made pack
//   node scripts/packs/publish.ts --area samples/packs/area-bc         the BC-wide archives
//   node scripts/packs/publish.ts --remove-pack <id>                   drop a pack from the catalog
//
// Satellite imagery is published by scripts/imagery/publish.ts, which reads,
// changes and writes the catalog with the functions exported here.
//
// Add --to <folder> to publish into a local folder laid out like the bucket
// (for scripts/packs/serve-local.ts) instead of R2. R2 uploads go through
// upload.ts (rclone; no credentials here).
//
// The catalog is changed as it is in the bucket, never as the app reads it:
// the app's reading (parseCatalog) leaves out what it can't use, and written
// back that would lose it. Only the entry being published, replaced or
// removed changes, and `updated`; every other entry, field and key goes back
// as it was. A catalog with anything the app couldn't read stops the publish.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { emptyCatalog, parseCatalog, parseManifest, type Catalog } from '../../src/lib/packs/manifest.ts'
import { objectHeaders } from './layout.ts'
import { BUCKET, REMOTE, listFolder, remoteSize, uploadOne, type BucketFile } from './upload.ts'

/** One entry of catalog.json as it is in the file, every field kept. */
export type StoredEntry = Record<string, unknown>

/** catalog.json as it is in the file, every field and key kept (checked by catalogFrom). */
export interface StoredCatalog {
  [key: string]: unknown
  sources?: Record<string, unknown>
  packs?: StoredEntry[]
}

export interface Target {
  describe: string
  /** catalog.json as it is there, or null when a listing shows there is none. Throws CatalogNotRead. */
  getCatalog(): StoredCatalog | null
  put(file: string, key: string): void
  /** Size of the file at a key, or null when a listing shows there is none. Throws when it can't look. */
  sizeOf(key: string): number | null
  /** A local folder laid out like the bucket (--to): its path. Not set for the bucket. */
  folder?: string
}

/**
 * The catalog there can't be used, said plainly. `broken`: it is there but
 * can't be read whole, and must be put right first. Otherwise rclone
 * couldn't look, or couldn't read it this time: publishing again may work.
 */
export class CatalogNotRead extends Error {
  // A plain field, not a constructor parameter property: Node runs these
  // scripts by stripping types, which allows only erasable TypeScript.
  readonly broken: boolean
  constructor(message: string, broken: boolean) {
    super(message)
    this.broken = broken
  }
}

type ListName = 'basemap' | 'terrain' | 'imagery' | 'packs'
const LISTS: ListName[] = ['basemap', 'terrain', 'imagery', 'packs']
const label = (l: ListName) => (l === 'packs' ? 'packs' : `sources.${l}`)
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A list as it is in the file: undefined when the file has none. */
function listIn(c: StoredCatalog, l: ListName): unknown {
  return l === 'packs' ? c.packs : c.sources?.[l]
}

/** A list's entries (catalogFrom has checked it is a list, or not there). */
export function entries(c: StoredCatalog, l: ListName): StoredEntry[] {
  return (listIn(c, l) as StoredEntry[] | undefined) ?? []
}

export function setEntries(c: StoredCatalog, l: ListName, list: StoredEntry[]): void {
  if (l === 'packs') c.packs = list
  else c.sources = { ...(c.sources ?? {}), [l]: list }
}

/** Would the app read this entry, in this list? (parseCatalog leaves out one it can't.) */
export function readable(l: ListName, entry: unknown): boolean {
  const empty = emptyCatalog()
  const one = l === 'packs' ? { ...empty, packs: [entry] } : { ...empty, sources: { ...empty.sources, [l]: [entry] } }
  const read = parseCatalog(one)
  return (l === 'packs' ? read.packs : (read.sources[l] ?? [])).length === 1
}

/** How an entry can be told apart in a message: its id or url, if it has one. */
function nameOf(entry: unknown): string {
  const e = isObject(entry) ? entry : {}
  const n = typeof e.id === 'string' ? e.id : typeof e.url === 'string' ? e.url : ''
  return n ? ` (${JSON.stringify(n.slice(0, 80))})` : ''
}

const freshCatalog = (): StoredCatalog => emptyCatalog() as unknown as StoredCatalog

/**
 * catalog.json from the bytes of one that is there, as it is in the file.
 * It must be JSON and a catalog, every list in it a list, and every entry
 * one the app reads: anything less and it can't be written back whole, so
 * the publish stops and the file is left as it is.
 */
export function catalogFrom(bytes: Uint8Array, where: string): StoredCatalog {
  const broken = (why: string) => new CatalogNotRead(`catalog.json in ${where} is there, but couldn't be read whole: ${why}`, true)
  if (!bytes.length) throw broken('it is empty (0 bytes)')
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw broken("it isn't JSON")
  }
  let read: Catalog
  try {
    read = parseCatalog(json)
  } catch (err) {
    throw broken(`it isn't a catalog this tool can read (${(err as Error).message})`)
  }
  const c = json as StoredCatalog
  if (c.sources !== undefined && !isObject(c.sources)) throw broken(`its "sources" isn't a set of lists`)
  for (const l of LISTS) {
    const list = listIn(c, l)
    if (list === undefined) continue
    if (!Array.isArray(list)) throw broken(`its "${label(l)}" isn't a list`)
    if ((l === 'packs' ? read.packs : (read.sources[l] ?? [])).length !== list.length) {
      const i = list.findIndex((e) => !readable(l, e))
      throw broken(`${label(l)}[${i}]${nameOf(list[i])} isn't an entry the app can read, and a catalog written from this one would lose it`)
    }
  }
  return c
}

export function localTarget(root: string): Target {
  return {
    describe: root,
    folder: root,
    getCatalog() {
      const path = join(root, 'catalog.json')
      return existsSync(path) ? catalogFrom(readFileSync(path), root) : null
    },
    put(file, key) {
      const headers = objectHeaders(key)
      if (!headers) throw new Error(`${key} isn't a key in the bucket layout`)
      const dest = join(root, ...key.split('/'))
      if (headers.immutable && existsSync(dest)) {
        if (statSync(dest).size === statSync(file).size) return
        throw new Error(`${key} already exists with a different size; immutable keys are never replaced`)
      }
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(file, dest)
      console.log(`copied  ${key}`)
    },
    sizeOf(key) {
      const path = join(root, ...key.split('/'))
      return existsSync(path) && statSync(path).isFile() ? statSync(path).size : null
    },
  }
}

export function r2Target(): Target {
  return {
    describe: `${REMOTE}:${BUCKET}`,
    getCatalog() {
      const where = `${REMOTE}:${BUCKET}`
      // Whether there is a catalog.json at all comes from a listing of the
      // bucket's top, never from `rclone cat`: rclone 1.76 answers a cat of a
      // file that isn't there with nothing, and success, just as it would an
      // empty file. A first publish to an empty bucket starts a new catalog;
      // one that is there must be read whole.
      let listed: BucketFile | undefined
      try {
        listed = listFolder('').find((o) => o.name === 'catalog.json')
      } catch (err) {
        throw new CatalogNotRead(`Couldn't see whether ${where} has a catalog.json yet (${(err as Error).message})`, false)
      }
      if (!listed) return null
      const out = spawnSync('rclone', ['cat', `${where}/catalog.json`], { maxBuffer: 64 * 1024 * 1024 })
      if (out.error || out.status !== 0) {
        const said = out.error?.message ?? (out.stderr.toString().trim().split('\n').pop() || `code ${out.status}`)
        throw new CatalogNotRead(`catalog.json in ${where} couldn't be read: rclone said ${said}`, false)
      }
      // All of it, or none of it is used: a read cut short (or the file
      // changing meanwhile) stops here.
      if (out.stdout.length !== listed.size) {
        throw new CatalogNotRead(`catalog.json in ${where} is ${listed.size} bytes, but rclone read ${out.stdout.length} of them`, false)
      }
      return catalogFrom(out.stdout, where)
    },
    put(file, key) {
      uploadOne(file, key)
    },
    sizeOf(key) {
      return remoteSize(key)
    },
  }
}

/**
 * The catalog, read before anything is uploaded: one that can't be used
 * stops the publish there, with nothing done. Null when there is none yet.
 * Only a check: it is read again right before it is changed (catalogToChange).
 */
export function checkCatalog(target: Target): StoredCatalog | null {
  try {
    return target.getCatalog()
  } catch (err) {
    if (!(err instanceof CatalogNotRead)) throw err
    throw new Error(
      err.broken
        ? `${err.message}. Nothing was published, and catalog.json was left as it is. Put it right (or, if it should list nothing yet, delete it), then publish again (docs/hosting-r2.md §6).`
        : `${err.message}. Nothing was published. Publish again; if it says the same each time, see docs/hosting-r2.md §6.`,
    )
  }
}

const UPLOADED_NOT_CHANGED = 'The files are uploaded, but catalog.json was not changed. Publishing again skips the files already up and finishes'

/**
 * The catalog as it is now, read again after the uploads and right before
 * it is changed and written: a publish that finished meanwhile is kept, and
 * only this last short step can overlap another. `before` is what the first
 * read found: a catalog that was there then and is gone now is not replaced
 * by a new one listing only this publish.
 */
export function catalogToChange(target: Target, before: StoredCatalog | null): StoredCatalog {
  let now: StoredCatalog | null
  try {
    now = target.getCatalog()
  } catch (err) {
    if (!(err instanceof CatalogNotRead)) throw err
    throw new Error(`${err.message}. ${UPLOADED_NOT_CHANGED}${err.broken ? ', once catalog.json is put right (docs/hosting-r2.md §6).' : '.'}`)
  }
  if (now) return now
  if (before) {
    // Not "publish again": that would find no catalog at either read, count
    // as a first publish, and write one listing only itself.
    throw new Error(
      `catalog.json in ${target.describe} was there before the uploads and isn't now, so no new one was written: it would list only this publish. ` +
        `The files are uploaded. Don't publish again until catalog.json is back: a publish now would start a new catalog listing only itself. ` +
        `See "catalog.json is missing" in docs/hosting-r2.md §6.`,
    )
  }
  return freshCatalog()
}

export function putCatalog(target: Target, catalog: StoredCatalog): void {
  catalog.updated = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const file = join(tmpdir(), `catalog-${process.pid}.json`)
  writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
  try {
    target.put(file, 'catalog.json')
  } finally {
    rmSync(file, { force: true })
  }
}

export function publishPack(target: Target, dir: string): void {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')))
  const before = checkCatalog(target)
  for (const f of manifest.files) {
    if (statSync(join(dir, f.name)).size !== f.bytes) throw new Error(`${f.name} isn't the size pack.json says`)
    target.put(join(dir, f.name), `packs/${manifest.id}/${f.name}`)
  }
  target.put(join(dir, 'pack.json'), `packs/${manifest.id}/pack.json`)
  const catalog = catalogToChange(target, before)
  setEntries(catalog, 'packs', [
    {
      id: manifest.id,
      name: manifest.name,
      ...(manifest.fireNumber ? { fireNumber: manifest.fireNumber } : {}),
      bbox: manifest.bbox,
      bytes: manifest.bytes,
      created: manifest.created,
      url: `packs/${manifest.id}/pack.json`,
    },
    ...entries(catalog, 'packs').filter((p) => p.id !== manifest.id),
  ])
  putCatalog(target, catalog)
}

export function publishArea(target: Target, dir: string): void {
  const sources = JSON.parse(readFileSync(join(dir, 'sources.json'), 'utf8')) as Partial<Record<'basemap' | 'terrain', StoredEntry[]>>
  const kinds = ['basemap', 'terrain'] as const
  // An entry the app couldn't read would be left out by every phone: stop before uploading its file.
  for (const kind of kinds) {
    ;(sources[kind] ?? []).forEach((s, i) => {
      if (!readable(kind, s)) throw new Error(`${join(dir, 'sources.json')}: ${kind}[${i}] isn't an entry the app can read. Nothing was published.`)
    })
  }
  const before = checkCatalog(target)
  for (const kind of kinds) for (const s of sources[kind] ?? []) target.put(join(dir, ...(s.url as string).split('/')), s.url as string)
  const catalog = catalogToChange(target, before)
  for (const kind of kinds) {
    for (const s of sources[kind] ?? []) {
      // One archive per area in the catalog: the newest. Phones that started
      // from the old one keep reading it until it's deleted (docs/hosting-r2.md §6).
      setEntries(catalog, kind, [s, ...entries(catalog, kind).filter((o) => o.area !== s.area)])
    }
  }
  putCatalog(target, catalog)
}

export function removePack(target: Target, id: string): void {
  // Nothing is uploaded first, so one read is both the check and the copy to change.
  const catalog = checkCatalog(target)
  if (!catalog) throw new Error(`There is no catalog.json in ${target.describe}, so no pack ${JSON.stringify(id)} to remove: nothing was changed.`)
  const packs = entries(catalog, 'packs')
  if (!packs.some((p) => p.id === id)) {
    throw new Error(`No pack with the id ${JSON.stringify(id)} is listed in ${target.describe}'s catalog.json: nothing was changed.`)
  }
  setEntries(catalog, 'packs', packs.filter((p) => p.id !== id))
  putCatalog(target, catalog)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: { pack: { type: 'string' }, area: { type: 'string' }, 'remove-pack': { type: 'string' }, to: { type: 'string' } },
  })
  if (values.to !== undefined && !values.to.trim()) {
    console.error('--to was given an empty value (an unset variable?). Nothing was published.')
    process.exit(2)
  }
  try {
    const target = values.to !== undefined ? localTarget(values.to) : r2Target()
    if (values.pack) publishPack(target, values.pack)
    else if (values.area) publishArea(target, values.area)
    else if (values['remove-pack']) removePack(target, values['remove-pack'])
    else {
      console.error('usage: node scripts/packs/publish.ts --pack <dir> | --area <dir> | --remove-pack <id>  [--to <local folder>]')
      process.exit(2)
    }
    console.log(`Published to ${target.describe}`)
  } catch (err) {
    console.error((err as Error).message)
    process.exit(1)
  }
}
