// Check that the tile bucket answers the way the app needs, from outside,
// with no credentials: the catalog, byte ranges, ETags, cache headers, and
// CORS for every origin the map page runs on.
//
//   node scripts/packs/check-hosting.ts https://tiles.example.com/ [--key basemap/bc/<build>.pmtiles]
//
// With --key, a file the catalog lists under "sources" (base map, terrain,
// satellite imagery) must also be served at the size the catalog lists. A
// satellite imagery key (imagery/...) is checked to prove a publish, so
// catalog.json must list it in sources.imagery: not listed, or no
// catalog.json at all, fails. (A base map or terrain file the catalog
// doesn't list is only noted: the previous build is kept, unlisted, for a
// month on purpose.)
//
// A key is given as the bucket names it: imagery/s2-quarterly/bc/2026-q3.pmtiles,
// never as an address, with a leading / or ./, or empty. Written any other way it
// would still fetch the file, but match nothing in catalog.json.
//
// Exit code 0 when everything passes.

import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { loadCorsPolicy } from './cors.ts'
import { objectHeaders } from './layout.ts'

export interface CheckResult {
  ok: boolean
  lines: string[]
}

/** The origins the map page runs on (dev servers aren't checked). */
export function appOrigins(): string[] {
  return loadCorsPolicy()
    .flatMap((r) => r.AllowedOrigins)
    .filter((o) => o !== '*' && !/^http:\/\/localhost/.test(o))
}

/**
 * Why a key isn't written the way the bucket names it, or null when it is.
 * The file is fetched with new URL(key, base), which reads /imagery/…,
 * ./imagery/… and a whole address as the same file, while catalog.json lists
 * it only as imagery/…: a key written so would pass unlisted.
 */
export function keyProblem(key: string): string | null {
  if (!key.trim()) return 'it is empty (an unset variable?)'
  if (/^[a-z][a-z0-9+.-]*:/i.test(key)) return 'it is an address; give the file as the bucket names it, e.g. imagery/s2-quarterly/bc/2026-q3.pmtiles'
  if (/^\.{0,2}\//.test(key)) return 'it starts with / or ./; give the file as the bucket names it, e.g. imagery/s2-quarterly/bc/2026-q3.pmtiles'
  if (key.split('/').some((part) => part === '' || part === '.' || part === '..')) return 'it has an empty, . or .. part'
  // %: an escaped letter (%69magery/… is imagery/…) would fetch the file and match nothing in catalog.json.
  if (/[\s?#\\%]/.test(key)) return 'it has a space, ?, #, % or \\ in it'
  return null
}

interface CatalogLike {
  sources?: Record<string, { url?: string; bytes?: number }[] | undefined>
  packs?: { url?: string }[]
}

export async function checkHosting(
  baseUrl: string,
  opts: { key?: string; origins?: string[]; fetch?: typeof fetch } = {},
): Promise<CheckResult> {
  const get = opts.fetch ?? fetch
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const lines: string[] = []
  let ok = true
  const pass = (msg: string) => lines.push(`  ok    ${msg}`)
  const fail = (msg: string) => {
    ok = false
    lines.push(`  FAIL  ${msg}`)
  }
  const note = (msg: string) => lines.push(`  note  ${msg}`)

  const keyWrong = opts.key === undefined ? null : keyProblem(opts.key)
  if (keyWrong) {
    fail(`--key ${JSON.stringify(opts.key)}: ${keyWrong}`)
    return { ok, lines }
  }

  // 1. The catalog.
  let key = opts.key
  /** The catalog's entry for the key given, in which list: undefined when the catalog wasn't read. */
  let listed: { list: string; bytes?: number } | null | undefined
  /** A satellite imagery key given: catalog.json must list it (see the top of this file). */
  const mustBeListed = !!opts.key && opts.key.startsWith('imagery/')
  let noCatalog = false
  const cat = await get(`${base}catalog.json`).catch((err: Error) => err)
  if (cat instanceof Error) {
    fail(`catalog.json: can't reach ${base} (${cat.message})`)
    return { ok, lines }
  }
  if (cat.status === 404) {
    noCatalog = true
    note('catalog.json: not uploaded yet (the app needs it before it can download fire packs)')
  } else if (!cat.ok) {
    fail(`catalog.json: HTTP ${cat.status}`)
  } else {
    try {
      const catalog = (await cat.json()) as CatalogLike
      pass('catalog.json: readable JSON')
      const cc = cat.headers.get('cache-control') ?? ''
      if (/max-age=\d+/.test(cc) && !/immutable/.test(cc)) pass(`catalog.json: Cache-Control "${cc}"`)
      else fail(`catalog.json: Cache-Control should be short and not immutable, got "${cc}"`)
      if (key) {
        listed = null
        for (const [name, list] of Object.entries(catalog.sources ?? {})) {
          const entry = Array.isArray(list) ? list.find((s) => s?.url === key) : undefined
          // An imagery key counts only in sources.imagery.
          if (entry && (!mustBeListed || name === 'imagery')) listed ??= { list: `sources.${name}`, bytes: entry.bytes }
        }
      }
      key ??= Object.values(catalog.sources ?? {}).flat().find((s) => s?.url)?.url
      key ??= catalog.packs?.find((p) => p.url)?.url?.replace(/pack\.json$/, 'basemap.pmtiles')
    } catch {
      fail('catalog.json: not valid JSON')
    }
  }
  if (!key) {
    note('no .pmtiles file to test ranges on yet (pass --key <path>)')
    return { ok, lines }
  }
  const fileUrl = new URL(key, base).href

  // 2. Ranges, ETag and cache headers, with no Origin (like the Mac builder).
  const head = await get(fileUrl, { method: 'HEAD' }).catch((err: Error) => err)
  if (head instanceof Error || !head.ok) {
    fail(`${key}: HEAD ${head instanceof Error ? head.message : `HTTP ${head.status}`}`)
    return { ok, lines }
  }
  const size = Number(head.headers.get('content-length'))
  pass(`${key}: ${(size / 1e6).toFixed(1)} MB`)
  if (listed && typeof listed.bytes === 'number' && listed.bytes > 0) {
    if (listed.bytes === size) pass(`${key}: listed in catalog.json (${listed.list}), at the size it lists`)
    else fail(`${key}: catalog.json (${listed.list}) lists ${listed.bytes} bytes, and the bucket serves ${size}`)
  } else if (listed) pass(`${key}: listed in catalog.json (${listed.list})`)
  else if (mustBeListed && noCatalog) fail(`${key}: not listed: there is no catalog.json, and a published imagery file must be listed in its sources.imagery`)
  else if (mustBeListed && listed === null) fail(`${key}: not listed in catalog.json's sources.imagery, as a published imagery file must be`)
  else if (listed === null && /^(basemap|terrain)\//.test(key)) note(`${key}: not listed in catalog.json`)
  const etag = head.headers.get('etag')
  if (etag) pass(`${key}: ETag ${etag}`)
  else fail(`${key}: no ETag (the app needs it to resume safely)`)
  const cc = head.headers.get('cache-control') ?? ''
  const expected = objectHeaders(key)?.cacheControl
  if (!expected) note(`${key}: not a key in the bucket layout (docs/hosting-r2.md §2)`)
  else if (cc === expected) pass(`${key}: Cache-Control "${cc}"`)
  else fail(`${key}: Cache-Control should be "${expected}", got "${cc}"`)
  const isPmtiles = key.endsWith('.pmtiles')
  const last = Math.min(127, size) - 1

  // 3. CORS from every origin the map page runs on.
  for (const origin of opts.origins ?? appOrigins()) {
    const pre = await get(fileUrl, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' },
    }).catch((err: Error) => err)
    if (pre instanceof Error || !pre.ok) {
      fail(`${origin}: preflight ${pre instanceof Error ? pre.message : `HTTP ${pre.status}`}`)
      continue
    }
    if (pre.headers.get('access-control-allow-origin') !== origin && pre.headers.get('access-control-allow-origin') !== '*') {
      fail(`${origin}: preflight doesn't allow this origin`)
      continue
    }
    if (!/\brange\b/i.test(pre.headers.get('access-control-allow-headers') ?? '')) {
      fail(`${origin}: preflight doesn't allow the Range header`)
      continue
    }
    const res = await get(fileUrl, { headers: { Origin: origin, Range: `bytes=0-${last}` } }).catch((err: Error) => err)
    if (res instanceof Error) {
      fail(`${origin}: range GET ${res.message}`)
      continue
    }
    const body = new Uint8Array(await res.arrayBuffer())
    const problems: string[] = []
    if (res.status !== 206) problems.push(`status ${res.status}, not 206`)
    if (res.headers.get('content-range') !== `bytes 0-${last}/${size}`) problems.push(`Content-Range "${res.headers.get('content-range')}"`)
    if (body.length !== last + 1) problems.push(`${body.length} bytes, not ${last + 1}`)
    if (isPmtiles && (new TextDecoder().decode(body.subarray(0, 7)) !== 'PMTiles' || body[7] !== 3)) problems.push('not a PMTiles v3 file')
    const acao = res.headers.get('access-control-allow-origin')
    if (acao !== origin && acao !== '*') problems.push('no Access-Control-Allow-Origin')
    const exposed = (res.headers.get('access-control-expose-headers') ?? '').toLowerCase()
    for (const h of ['etag', 'content-range']) if (!exposed.includes(h)) problems.push(`${h} not exposed`)
    if (problems.length) fail(`${origin}: ${problems.join('; ')}`)
    else pass(`${origin}: preflight + range read OK`)
  }
  return { ok, lines }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const usage = (why?: string): never => {
    if (why) console.error(why)
    console.error('usage: node scripts/packs/check-hosting.ts <public bucket URL> [--key <path in bucket>]')
    process.exit(2)
  }
  let parsed
  try {
    parsed = parseArgs({ allowPositionals: true, options: { key: { type: 'string' } } })
  } catch (err) {
    usage((err as Error).message)
  }
  const { values, positionals } = parsed!
  const base = positionals[0]
  if (positionals.length !== 1 || !/^https?:\/\//.test(base)) usage()
  const keyWrong = values.key === undefined ? null : keyProblem(values.key)
  if (keyWrong) usage(`--key ${JSON.stringify(values.key)}: ${keyWrong}. Nothing was checked.`)
  const result = await checkHosting(base, { key: values.key })
  console.log(`Checking ${base}`)
  console.log(result.lines.join('\n'))
  console.log(result.ok ? 'All checks passed.' : 'Some checks failed: see docs/hosting-r2.md.')
  process.exit(result.ok ? 0 : 1)
}
