// Publish what build-pack.ts made: upload the files, then update
// catalog.json last, so a phone never sees a catalog entry before its files.
//
//   node scripts/packs/publish.ts --pack samples/packs/<id>            a ready-made pack
//   node scripts/packs/publish.ts --area samples/packs/area-bc         the BC-wide archives
//   node scripts/packs/publish.ts --remove-pack <id>                   drop a pack from the catalog
//
// Add --to <folder> to publish into a local folder laid out like the bucket
// (for scripts/packs/serve-local.ts) instead of R2. R2 uploads go through
// upload.ts (rclone; no credentials here).

import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { emptyCatalog, parseCatalog, parseManifest, type Catalog, type CatalogSource } from '../../src/lib/packs/manifest.ts'
import { objectHeaders } from './layout.ts'
import { BUCKET, REMOTE, listFolder, uploadOne, type BucketFile } from './upload.ts'

export interface Target {
  describe: string
  getCatalog(): Catalog
  put(file: string, key: string): void
}

/** A catalog.json that is there but couldn't be read: the publish stops, and the file stays as it is. */
function catalogUnreadable(where: string, why: string): Error {
  return new Error(
    `catalog.json in ${where} is there, but couldn't be read: ${why}. Nothing was published and it was left as it is, ` +
      `since a new one in its place would drop every map it lists. Put it right (or, if it should list nothing yet, ` +
      `delete it), then publish again (docs/hosting-r2.md §6).`,
  )
}

/**
 * The catalog from the bytes of a catalog.json that is there. Empty, not
 * JSON, or not a catalog: the publish stops, and the file is left as it is.
 * Never an empty catalog in its place: written back, that would drop every
 * map the one there lists.
 */
function catalogFrom(bytes: Uint8Array, where: string): Catalog {
  const unreadable = (why: string) => catalogUnreadable(where, why)
  if (!bytes.length) throw unreadable('it is empty (0 bytes)')
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw unreadable("it isn't JSON")
  }
  try {
    return parseCatalog(json)
  } catch (err) {
    throw unreadable(`it isn't a catalog this tool can read (${(err as Error).message})`)
  }
}

export function localTarget(root: string): Target {
  return {
    describe: root,
    getCatalog() {
      const path = join(root, 'catalog.json')
      return existsSync(path) ? catalogFrom(readFileSync(path), root) : emptyCatalog()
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
        throw new Error(`Couldn't see whether ${where} has a catalog.json yet (${(err as Error).message}). Nothing was published.`)
      }
      if (!listed) return emptyCatalog()
      const out = spawnSync('rclone', ['cat', `${where}/catalog.json`], { maxBuffer: 64 * 1024 * 1024 })
      if (out.error) throw catalogUnreadable(where, `rclone couldn't read it (${out.error.message})`)
      if (out.status !== 0) {
        const said = out.stderr.toString().trim().split('\n').pop()
        throw catalogUnreadable(where, `rclone couldn't read it (${said || `code ${out.status}`})`)
      }
      // All of it, or none of it is used: a read cut short (or the file
      // changing meanwhile) stops here. Publishing again reads it afresh.
      if (out.stdout.length !== listed.size) {
        throw catalogUnreadable(where, `the listing says ${listed.size} bytes, but rclone read ${out.stdout.length}`)
      }
      return catalogFrom(out.stdout, where)
    },
    put(file, key) {
      uploadOne(file, key)
    },
  }
}

function putCatalog(target: Target, catalog: Catalog) {
  catalog.updated = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const file = join(tmpdir(), `catalog-${process.pid}.json`)
  writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
  target.put(file, 'catalog.json')
}

export function publishPack(target: Target, dir: string): void {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')))
  // Read first, as publishArea does: a catalog that can't be read stops the publish before anything is uploaded.
  const catalog = target.getCatalog()
  for (const f of manifest.files) {
    if (statSync(join(dir, f.name)).size !== f.bytes) throw new Error(`${f.name} isn't the size pack.json says`)
    target.put(join(dir, f.name), `packs/${manifest.id}/${f.name}`)
  }
  target.put(join(dir, 'pack.json'), `packs/${manifest.id}/pack.json`)
  catalog.packs = catalog.packs.filter((p) => p.id !== manifest.id)
  catalog.packs.unshift({
    id: manifest.id,
    name: manifest.name,
    ...(manifest.fireNumber ? { fireNumber: manifest.fireNumber } : {}),
    bbox: manifest.bbox,
    bytes: manifest.bytes,
    created: manifest.created,
    url: `packs/${manifest.id}/pack.json`,
  })
  putCatalog(target, catalog)
}

export function publishArea(target: Target, dir: string): void {
  const sources = JSON.parse(readFileSync(join(dir, 'sources.json'), 'utf8')) as Record<'basemap' | 'terrain', CatalogSource[]>
  const catalog = target.getCatalog()
  for (const kind of ['basemap', 'terrain'] as const) {
    for (const s of sources[kind] ?? []) {
      target.put(join(dir, ...s.url.split('/')), s.url)
      // One archive per area in the catalog: the newest. Phones that started
      // from the old one keep reading it until it's deleted (docs/hosting-r2.md §6).
      catalog.sources[kind] = [s, ...catalog.sources[kind].filter((o) => o.area !== s.area)]
    }
  }
  putCatalog(target, catalog)
}

export function removePack(target: Target, id: string): void {
  const catalog = target.getCatalog()
  catalog.packs = catalog.packs.filter((p) => p.id !== id)
  putCatalog(target, catalog)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: { pack: { type: 'string' }, area: { type: 'string' }, 'remove-pack': { type: 'string' }, to: { type: 'string' } },
  })
  try {
    const target = values.to ? localTarget(values.to) : r2Target()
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
