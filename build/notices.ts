/**
 * Open-source notices: one text file, written into every build
 * (`open-source-notices.txt`), with the licence of everything the app ships:
 * the npm packages in its scripts (and the packages bundled inside them), and
 * the fonts, map style, icons and symbols it carries. The app shows it from
 * Profile and settings; the crew app's own notices page can include it
 * (docs/crew-app-handoff.md).
 *
 * The build fails when a shipped package has no licence text, or a licence
 * that isn't on ALLOWED_LICENCES. Fix it by reading that licence, then adding
 * it to the list or supplying its text in build/licences/ (SUPPLIED below).
 *
 * How a package counts as shipped:
 *  - any module of it is in a script the build writes, the main bundle or a
 *    worker (Rollup's module list for each chunk);
 *  - or it is listed in the sourcemap of such a module: maplibre-gl and
 *    pdf.js ship prebuilt files with other packages compiled in (earcut,
 *    core-js, …). Where only a minified file is imported, the sourcemap of its
 *    unminified twin is read (`pdf.worker.min.mjs` → `pdf.worker.mjs.map`).
 *
 * No new dependency: plain Node and Vite's plugin hooks.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

export const NOTICES_FILE = 'open-source-notices.txt'

/**
 * Licences a shipped part may carry. Each was read and asks only for its
 * notice (and, for Apache-2.0, its text) to travel with the app, which this
 * file does. Anything else stops the build until someone reads it.
 * `Public-Domain` is for United States Government works (NWCG symbols, the
 * World Magnetic Model), which carry no licence at all.
 */
export const ALLOWED_LICENCES = [
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'Zlib',
  'CC0-1.0',
  'OFL-1.1',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'Public-Domain',
] as const

/** Where SUPPLIED's texts are, under the repo root. */
export const LICENCES_DIR = 'build/licences'

/**
 * Licence texts this repo supplies, for packages whose npm copy carries none
 * (or that aren't installed at all because they come compiled into another
 * package). The texts are the upstream licence files.
 */
export const SUPPLIED: Record<string, { licence: string; file: string; why: string }> = {
  pmtiles: {
    licence: 'BSD-3-Clause',
    file: 'pmtiles.txt',
    why: 'its npm package has no licence file; text from github.com/protomaps/PMTiles',
  },
  'murmurhash-js': {
    licence: 'MIT',
    file: 'murmurhash-js.txt',
    why: 'its npm package has its licence in its README only',
  },
  vite: {
    licence: 'MIT',
    file: 'vite.txt',
    why: 'Vite adds small helpers of its own to every build; its LICENSE.md also lists tools that never ship, so only the parts that do are kept',
  },
  'core-js': {
    licence: 'MIT',
    file: 'core-js.txt',
    why: 'compiled into pdf.js, not installed itself; text from github.com/zloirock/core-js (v3.49.0)',
  },
}

/** A part of the app that isn't an npm package. */
export interface OtherPart {
  name: string
  /** What it is and where it is in the app, in a few words. */
  what: string
  licence: string
  /** Licence text: a file under the repo root. Omit when the licence asks for nothing. */
  textFile?: string
  /** Credit or note printed above the text. */
  note?: string
  /** Folders of the build it accounts for (test/notices.test.ts checks every folder is). */
  covers?: string[]
}

export const OTHER_PARTS: OtherPart[] = [
  {
    name: 'Noto Sans (Regular, Bold, Italic)',
    what: 'map label fonts, basemap/fonts/',
    licence: 'OFL-1.1',
    textFile: 'public/basemap/fonts/OFL.txt',
    covers: ['basemap/fonts'],
  },
  {
    name: 'OpenFreeMap "Liberty" map style',
    what: 'the street map style, src/map/openfreemap-liberty.json (github.com/hyperknot/openfreemap-styles)',
    licence: 'MIT',
    textFile: 'build/licences/openfreemap-styles.txt',
  },
  {
    name: 'OSM Liberty and OSM Bright',
    what: 'the style Liberty is forked from (github.com/maputnik/osm-liberty, derived from OSM Bright by Mapbox)',
    licence: 'BSD-3-Clause',
    textFile: 'build/licences/osm-liberty.txt',
  },
  {
    name: 'OpenMapTiles map design',
    what: 'the design of the street map',
    licence: 'CC-BY-4.0',
    note:
      '© OpenMapTiles (https://openmaptiles.org/), licensed under CC BY 4.0 ' +
      '(https://creativecommons.org/licenses/by/4.0/). OSM Bright, which the design comes from, ' +
      'is licensed under CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). ' +
      'The map shows this credit in its corner.',
  },
  {
    name: 'Maki icons',
    what: 'the street map icons, basemap/sprites/ (OpenFreeMap sprite), and outlines of 16 pin symbols',
    licence: 'CC0-1.0',
    note: 'github.com/mapbox/maki. CC0 1.0 Universal: no conditions.',
    covers: ['basemap/sprites'],
  },
  {
    name: 'Temaki icons',
    what: 'outlines of 14 pin symbols (src/lib/symbol-set/adapted.ts)',
    licence: 'CC0-1.0',
    note: 'github.com/rapideditor/temaki. CC0 1.0 Universal: no conditions.',
  },
  {
    name: 'NWCG GeoOps point symbols',
    what: 'fire-operations pin symbols, nwcg/',
    licence: 'Public-Domain',
    note: 'National Wildfire Coordinating Group, a United States Government work.',
    covers: ['nwcg'],
  },
  {
    name: 'GeographicLib',
    what: 'the geodesic formulas behind every length and area, ported in src/lib/geodesic.ts',
    licence: 'MIT',
    textFile: 'build/licences/geographiclib.txt',
    note: 'C. F. F. Karney, https://geographiclib.sourceforge.io/',
  },
  {
    name: 'World Magnetic Model 2025',
    what: 'magnetic declination, src/lib/magnetic.ts',
    licence: 'Public-Domain',
    note: 'U.S. National Oceanic and Atmospheric Administration (NCEI) and the British Geological Survey, a United States Government work.',
  },
]

/** Credits for the map data the app shows. The data isn't shipped in the app; it is listed so the notices are complete. */
export const MAP_DATA_CREDITS = [
  'Street map: OpenStreetMap contributors, under the Open Database License (https://www.openstreetmap.org/copyright). Tiles by OpenFreeMap (https://openfreemap.org).',
  'Terrain: Mapzen terrain tiles on AWS Open Data. 3DEP, SRTM and GMTED2010 courtesy of the U.S. Geological Survey; ETOPO1: U.S. National Oceanic and Atmospheric Administration; Canada terrain data contains information licensed under the Open Government Licence – Canada; ArcticDEM terrain data were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691 and 1542736; and others (https://github.com/tilezen/joerd/blob/master/docs/attribution.md).',
  'Live fires: BC Wildfire Service. Contains information licensed under the Open Government Licence – British Columbia (https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc).',
  'Satellite (online only): Powered by Esri. Imagery: Esri, Vantor, Earthstar Geographics, and the GIS User Community.',
]

// ---------- Licence expressions ----------

/** True when an SPDX expression such as `(MIT OR Apache-2.0)` or `(MIT AND Zlib)` is allowed. */
export function licenceAllowed(expression: string, allowed: readonly string[] = ALLOWED_LICENCES): boolean {
  const text = expression.replace(/[()]/g, ' ').trim()
  if (!text) return false
  return text
    .split(/\s+OR\s+/i)
    .some((alternative) => alternative.split(/\s+AND\s+/i).every((id) => allowed.includes(id.trim())))
}

// ---------- Which packages ship ----------

/** The package a file belongs to: the part after its last `node_modules/`. */
export function packageOfPath(file: string): { name: string; dir: string } | null {
  const path = file.replace(/\\/g, '/')
  const at = path.lastIndexOf('node_modules/')
  if (at < 0) return null
  const parts = path.slice(at + 'node_modules/'.length).split('/')
  const name = parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1] ?? ''}` : parts[0]
  if (!name || name.endsWith('/')) return null
  return { name, dir: path.slice(0, at + 'node_modules/'.length) + name }
}

/** A module id from Rollup as a file path: no `\0` prefix, no `?query`. */
const fileOfId = (id: string) => id.replace(/^\0/, '').replace(/[?#].*$/, '')

/** Code Vite writes into the bundle itself (no file of its own): the
 * module preload polyfill and helpers, and the CommonJS helpers. */
const VITE_HELPER = /^\0(vite\/|commonjsHelpers)/

/** Sourcemap files that describe a shipped file: its own, else its unminified twin's. */
function sourcemapsOf(file: string): string[] {
  const twin = file.replace(/\.min(\.m?js)$/, '$1')
  return [`${file}.map`, `${twin}.map`].filter((f, i, all) => all.indexOf(f) === i && existsSync(f))
}

export interface ShippedPackage {
  name: string
  /** Its installed folder, when it is installed. */
  dir?: string
  version?: string
  /** For a package compiled into another one: that one. */
  inside?: string
}

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>

/**
 * Every package the given module files belong to, plus every package compiled
 * into them (read from their sourcemaps), sorted by name.
 */
export function shippedPackages(moduleIds: Iterable<string>, root: string, extraPackages: string[] = []): ShippedPackage[] {
  const found = new Map<string, ShippedPackage>()
  const files = new Set<string>()
  const ids = [...moduleIds]
  const named = [...extraPackages, ...(ids.some((id) => VITE_HELPER.test(id)) ? ['vite'] : [])]
  for (const name of named) {
    const dir = join(root, 'node_modules', name)
    const version = existsSync(join(dir, 'package.json')) ? (readJson(join(dir, 'package.json')).version as string) : undefined
    found.set(name, { name, dir: existsSync(dir) ? dir : undefined, version })
  }
  for (const id of ids) {
    const file = fileOfId(id)
    const pkg = packageOfPath(file)
    if (!pkg || !existsSync(file)) continue
    files.add(file)
    if (!found.has(pkg.name)) {
      const version = existsSync(join(pkg.dir, 'package.json')) ? (readJson(join(pkg.dir, 'package.json')).version as string) : undefined
      found.set(pkg.name, { name: pkg.name, dir: pkg.dir, version })
    }
  }
  for (const file of files) {
    const outer = packageOfPath(file)!
    for (const map of sourcemapsOf(file)) {
      let sources: unknown
      try {
        sources = readJson(map).sources
      } catch {
        continue
      }
      if (!Array.isArray(sources)) continue
      for (const source of sources) {
        const inner = typeof source === 'string' ? packageOfPath(source) : null
        if (!inner || inner.name === outer.name || found.has(inner.name)) continue
        // Its licence is read from an installed copy, nested first.
        const dir = [join(outer.dir, 'node_modules', inner.name), join(root, 'node_modules', inner.name)].find((d) =>
          existsSync(join(d, 'package.json')),
        )
        found.set(inner.name, { name: inner.name, dir, inside: outer.name })
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ---------- Licence texts ----------

const LICENCE_FILE = /^(licen[cs]e|copying|unlicen[cs]e)(\.(md|txt|markdown))?$/i

function packageLicence(pkg: ShippedPackage, root: string): { licence: string; text: string; homepage?: string } {
  const supplied = SUPPLIED[pkg.name]
  const meta = pkg.dir && existsSync(join(pkg.dir, 'package.json')) ? readJson(join(pkg.dir, 'package.json')) : {}
  const repo = meta.repository as string | { url?: string } | undefined
  const homepage =
    (typeof meta.homepage === 'string' && meta.homepage) ||
    (typeof repo === 'string' ? repo : repo?.url)?.replace(/^git\+/, '').replace(/\.git$/, '') ||
    undefined
  if (supplied) {
    return { licence: supplied.licence, text: readFileSync(join(root, LICENCES_DIR, supplied.file), 'utf8'), homepage }
  }
  const declared = meta.license ?? (Array.isArray(meta.licenses) ? (meta.licenses as { type?: string }[]).map((l) => l.type).join(' OR ') : undefined)
  const licence = typeof declared === 'string' ? declared : typeof declared === 'object' && declared ? String((declared as { type?: unknown }).type ?? '') : ''
  const file = pkg.dir ? readdirSync(pkg.dir).find((f) => LICENCE_FILE.test(f)) : undefined
  const text = file ? readFileSync(join(pkg.dir!, file), 'utf8') : ''
  return { licence, text, homepage }
}

export interface NoticesInput {
  appName: string
  appVersion: string
  /** Module ids of every script the build writes (main bundle and workers). */
  moduleIds: Iterable<string>
  /** Repo root: where node_modules and the files of OTHER_PARTS are. */
  root: string
  /** Packages that ship without being in the module graph (the website's
   * service worker runtime). */
  extraPackages?: string[]
  /** Defaults to OTHER_PARTS (tests pass their own). */
  otherParts?: OtherPart[]
}

export interface NoticesResult {
  text: string
  packages: (ShippedPackage & { licence: string })[]
}

const RULE = '='.repeat(72)
const THIN = '-'.repeat(72)

/** The notices file's text. Throws, naming every problem, when a shipped part can't be listed properly. */
export function buildNotices({
  appName,
  appVersion,
  moduleIds,
  root,
  extraPackages = [],
  otherParts = OTHER_PARTS,
}: NoticesInput): NoticesResult {
  const problems: string[] = []
  const packages = shippedPackages(moduleIds, root, extraPackages).map((pkg) => {
    const { licence, text, homepage } = packageLicence(pkg, root)
    if (!licence) problems.push(`${pkg.name}: no licence named in its package.json`)
    else if (!licenceAllowed(licence)) problems.push(`${pkg.name}: licence "${licence}" isn't on the allowed list (build/notices.ts)`)
    if (!text.trim()) problems.push(`${pkg.name}: no licence text (add it to build/licences/ and SUPPLIED in build/notices.ts)`)
    return { ...pkg, licence, text, homepage }
  })
  const others = otherParts.map((part) => {
    if (!licenceAllowed(part.licence)) problems.push(`${part.name}: licence "${part.licence}" isn't on the allowed list`)
    const text = part.textFile ? readFileSync(join(root, part.textFile), 'utf8') : ''
    if (part.textFile && !text.trim()) problems.push(`${part.name}: ${part.textFile} is empty`)
    return { ...part, text }
  })
  if (problems.length) throw new Error(`Open-source notices: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`)

  const label = (p: (typeof packages)[number]) =>
    `${p.name}${p.version && !p.inside ? ` ${p.version}` : ''}${p.inside ? ` (compiled into ${p.inside})` : ''}`
  const lines: string[] = [
    `${appName} ${appVersion}`,
    'Open-source notices',
    '',
    `${appName} is built with the software, fonts, map style and symbols listed`,
    'below. Each is used under the licence shown. The licence texts follow the',
    'lists, in the same order.',
    '',
    'SOFTWARE',
    ...packages.map((p) => `  ${label(p)}: ${p.licence}`),
    '',
    'FONTS, MAP STYLE, ICONS AND SYMBOLS',
    ...others.map((o) => `  ${o.name}: ${o.licence}`),
    '',
    'MAP DATA (shown by the app, not part of it)',
    ...MAP_DATA_CREDITS.map((c) => `  ${c}`),
    '',
  ]
  for (const p of packages) {
    lines.push(RULE, label(p), `Licence: ${p.licence}`, ...(p.homepage ? [p.homepage] : []), THIN, p.text.trimEnd(), '')
  }
  for (const o of others) {
    lines.push(RULE, o.name, `What: ${o.what}`, `Licence: ${o.licence}`, ...(o.note ? [o.note] : []))
    if (o.text) lines.push(THIN, o.text.trimEnd())
    lines.push('')
  }
  return { text: lines.join('\n').replace(/\r\n?/g, '\n'), packages }
}

// ---------- The Vite plugins ----------

/**
 * One per build. `worker()` goes in `worker.plugins` (it only collects the
 * worker scripts' modules); `plugin()` goes in `plugins` and writes the file.
 * Workers are bundled while the main bundle is still being put together, so
 * their modules are in by the time the main bundle is generated.
 */
export function openSourceNotices(opts: { appName?: string; extraPackages?: string[] } = {}) {
  const moduleIds = new Set<string>()
  const collect = (bundle: Record<string, { type: string; modules?: Record<string, unknown> }>) => {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === 'chunk' && chunk.modules) for (const id of Object.keys(chunk.modules)) moduleIds.add(id)
    }
  }
  return {
    worker(): Plugin {
      return {
        name: 'carmanah-notices-worker',
        generateBundle(_options, bundle) {
          collect(bundle as never)
        },
      }
    },
    plugin(): Plugin {
      let root = process.cwd()
      return {
        name: 'carmanah-notices',
        apply: 'build',
        configResolved(config) {
          root = config.root
        },
        generateBundle(_options, bundle) {
          collect(bundle as never)
          const { version, name } = readJson(join(root, 'package.json')) as { version: string; name: string }
          let text: string
          try {
            ;({ text } = buildNotices({ appName: opts.appName ?? name, appVersion: version, moduleIds, root, extraPackages: opts.extraPackages }))
          } catch (err) {
            this.error((err as Error).message)
          }
          this.emitFile({ type: 'asset', fileName: NOTICES_FILE, source: text })
        },
      }
    },
  }
}
