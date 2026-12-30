// Upload files to the tile bucket with the right headers (layout.ts), using
// rclone and the R2 remote Nick sets up on his Mac (docs/hosting-r2.md).
//
//   node scripts/packs/upload.ts <file> <key>          one object, e.g. catalog.json
//   node scripts/packs/upload.ts --pack <dir>          a built pack: packs/<id>/…, pack.json last
//
// Credentials come only from rclone's own config (or its RCLONE_CONFIG_*
// environment variables). This script never reads, asks for, prints or
// stores a key. Remote and bucket names can be changed with R2_REMOTE and
// R2_BUCKET (defaults carmanah-r2 and carmanah-maps).
//
// Immutable keys (everything but catalog.json, LICENSE.txt and imagery JSON)
// are never overwritten: if the key exists with the same size it's skipped,
// with a different size the upload stops, and so it does when its folder
// can't be listed. Publish a new build under a new key.

import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { objectHeaders } from './layout.ts'

export const REMOTE = process.env.R2_REMOTE || 'carmanah-r2'
export const BUCKET = process.env.R2_BUCKET || 'carmanah-maps'

export function rclone(args: string[], inherit = false): string {
  const out = spawnSync('rclone', args, { encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe' })
  if (out.error) throw new Error(`rclone isn't installed (brew install rclone): ${out.error.message}`)
  if (out.status !== 0) throw new Error(`rclone ${args[0]} failed${out.stderr ? `: ${out.stderr.trim().split('\n').pop()}` : ''}`)
  return out.stdout ?? ''
}

export function checkRemote(): void {
  // Defined by environment variables (the daily feeds workflow: repository
  // secrets, never a file): rclone reads them itself.
  if (process.env[`RCLONE_CONFIG_${REMOTE.toUpperCase()}_TYPE`]) return
  const remotes = rclone(['listremotes']).split('\n').map((s) => s.trim())
  if (!remotes.includes(`${REMOTE}:`)) {
    throw new Error(`No rclone remote "${REMOTE}". Set it up as in docs/hosting-r2.md §4 (or set R2_REMOTE).`)
  }
}

/** A file directly in one folder of the bucket. */
export interface BucketFile {
  name: string
  size: number
}

/**
 * The files directly in one folder of the bucket ('' for its top), from a
 * listing rclone finished. A folder that isn't there has nothing in it:
 * rclone 1.76 lists it as `[]`, older versions say "directory not found"
 * (exit code 3), which in a bucket means the same thing, since a folder is
 * only the start of file names. Anything else (rclone failing, or an answer
 * that isn't a list of files) throws: a listing that didn't work is never
 * taken to mean "nothing there".
 */
export function listFolder(dir: string): BucketFile[] {
  const where = `${REMOTE}:${BUCKET}/${dir}`
  const out = spawnSync('rclone', ['lsjson', '--files-only', '--no-modtime', '--no-mimetype', where], { encoding: 'utf8' })
  if (out.error) throw new Error(`rclone isn't installed (brew install rclone): ${out.error.message}`)
  if (out.status === 3) return []
  if (out.status !== 0) {
    const said = out.stderr?.trim().split('\n').pop()
    throw new Error(`couldn't list ${where}: ${said || `rclone stopped with code ${out.status}`}`)
  }
  let list: unknown
  try {
    list = JSON.parse(out.stdout)
  } catch {
    list = null
  }
  const files = Array.isArray(list) ? (list as { Name?: unknown; Size?: unknown }[]) : null
  if (!files || !files.every((o) => typeof o?.Name === 'string' && typeof o.Size === 'number')) {
    throw new Error(`couldn't list ${where}: rclone's answer wasn't a list of files`)
  }
  return files.map((o) => ({ name: o.Name as string, size: o.Size as number }))
}

/** Size of an object in the bucket, or null if its folder's listing shows there isn't one. Throws if the folder can't be listed. */
export function remoteSize(key: string): number | null {
  const slash = key.lastIndexOf('/')
  const name = key.slice(slash + 1)
  return listFolder(slash < 0 ? '' : key.slice(0, slash)).find((o) => o.name === name)?.size ?? null
}

export function uploadOne(file: string, key: string): 'uploaded' | 'skipped' {
  const headers = objectHeaders(key)
  if (!headers) throw new Error(`${key} isn't a key in the bucket layout (docs/hosting-r2.md §2)`)
  const size = statSync(file).size
  if (headers.immutable) {
    let there: number | null
    try {
      there = remoteSize(key)
    } catch (err) {
      throw new Error(`${key} wasn't uploaded: ${(err as Error).message}. An immutable file is only uploaded once a listing shows the name is free or holds the same size.`)
    }
    if (there === size) {
      console.log(`skip    ${key} (already uploaded, ${size} bytes)`)
      return 'skipped'
    }
    if (there !== null) {
      throw new Error(`${key} already exists with a different size (${there} bytes). Immutable keys are never replaced: publish under a new name.`)
    }
  }
  console.log(`upload  ${key} (${(size / 1e6).toFixed(1)} MB, ${headers.cacheControl})`)
  rclone(
    [
      'copyto',
      file,
      `${REMOTE}:${BUCKET}/${key}`,
      '--s3-no-check-bucket',
      '--header-upload',
      `Cache-Control: ${headers.cacheControl}`,
      '--header-upload',
      `Content-Type: ${headers.contentType}`,
      '--stats-one-line',
      '--stats=10s',
    ],
    true,
  )
  const there = remoteSize(key)
  if (there !== size) throw new Error(`${key}: the bucket has ${there === null ? 'no such file' : `${there} bytes`}, expected ${size}`)
  return 'uploaded'
}

/** Upload a built pack folder: its PMTiles first, pack.json last (a reader never sees a manifest before its files). */
export function uploadPack(dir: string): void {
  const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as { id?: string; files?: { name: string }[] }
  if (!manifest.id) throw new Error(`${dir}/pack.json has no id`)
  const names = manifest.files?.map((f) => f.name) ?? readdirSync(dir).filter((n) => n.endsWith('.pmtiles'))
  for (const name of names) uploadOne(join(dir, name), `packs/${manifest.id}/${basename(name)}`)
  uploadOne(join(dir, 'pack.json'), `packs/${manifest.id}/pack.json`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  try {
    execFileSync('rclone', ['version'], { stdio: 'ignore' })
  } catch {
    console.error('rclone not found. Install it with: brew install rclone')
    process.exit(2)
  }
  try {
    checkRemote()
    if (args[0] === '--pack' && args[1]) uploadPack(args[1])
    else if (args.length === 2) uploadOne(args[0], args[1])
    else {
      console.error('usage: node scripts/packs/upload.ts <file> <key>  |  --pack <pack folder>')
      process.exit(2)
    }
  } catch (err) {
    console.error((err as Error).message)
    process.exit(1)
  }
}
