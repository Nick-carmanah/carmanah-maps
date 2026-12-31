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
import { dirname, join, relative, resolve, sep } from 'node:path'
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

/**
 * Credits for the map data the app shows. Each line holds every word and
 * link of the credit the map shows for it (links written out; terrain's is
 * the long list the map links to). The data isn't shipped in the app; it is
 * listed so the notices are complete. test/map-credits.test.ts checks that
 * every credit the map can show is here.
 */
export const MAP_DATA_CREDITS = [
  'Street map: OpenFreeMap (https://openfreemap.org). © OpenMapTiles (https://www.openmaptiles.org/). Data from OpenStreetMap, © OpenStreetMap contributors, under the Open Database License (https://www.openstreetmap.org/copyright).',
  'Terrain: Mapzen terrain tiles on AWS Open Data. 3DEP, SRTM and GMTED2010 courtesy of the U.S. Geological Survey; ETOPO1: U.S. National Oceanic and Atmospheric Administration; Canada terrain data contains information licensed under the Open Government Licence – Canada; ArcticDEM terrain data were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691 and 1542736; and others (https://github.com/tilezen/joerd/blob/master/docs/attribution.md).',
  'Live fires: BC Wildfire Service. Contains information licensed under the Open Government Licence – British Columbia (https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc).',
  'Heat detections: NASA FIRMS (https://firms.modaps.eosdis.nasa.gov/) (disclaimer: https://www.earthdata.nasa.gov/data/projects/lance/disclaimer).',
  'Heat detections, when they come from NRCan: Canadian Forest Service. Canadian Wildland Fire Information System (CWFIS), Natural Resources Canada, Canadian Forest Service, Northern Forestry Centre, Edmonton, Alberta. Contains information licensed under the Open Government Licence – Canada (https://open.canada.ca/en/open-government-licence-canada).',
  'Satellite, Esri World Imagery (online only): Powered by Esri (https://www.esri.com). Imagery: Esri, Vantor, Earthstar Geographics, and the GIS User Community.',
  'Satellite, our own imagery of BC (where the app has it): Contains modified Copernicus Sentinel data, with the year of the imagery, as the map’s credit gives it.',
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

// ---------- What a package's files hold ----------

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

/**
 * Code inside a package's shipped files that is neither the package's own
 * nor an npm package of its own: found by where it sits in the package's
 * sourcemap (`paths`, relative to the package), by the copyright line that
 * marks it inside the package's own files (`mark`), or, for a package that
 * ships no sourcemap, always (`always`).
 */
export interface CompiledPart {
  name: string
  what: string
  licence: string
  /** Its notice, under the repo root. */
  textFile: string
  paths?: string[]
  mark?: string
  always?: true
}

const WEBPACK_RUNTIME = {
  name: 'webpack runtime',
  what: 'the few lines webpack writes into a bundle to load its modules',
  licence: 'MIT',
  textFile: 'build/licences/webpack.txt',
}

/**
 * What each package's files carry that isn't its own code. Read from the
 * packages themselves (their sourcemaps and file headers) and from their
 * projects' licence files, 2026-12-26. pdf.js's parts are in its `external/`
 * folder (github.com/mozilla/pdf.js, tag v6.2.108).
 */
export const COMPILED_IN: Record<string, CompiledPart[]> = {
  'pdfjs-dist': [
    { ...WEBPACK_RUNTIME, paths: ['webpack/'] },
    {
      name: 'Brotli decoder',
      what: 'decompresses Brotli streams in PDF files (external/brotli)',
      licence: 'MIT',
      textFile: 'build/licences/pdfjs-brotli.txt',
      paths: ['external/brotli/'],
    },
    {
      name: 'qcms',
      what: 'colour management for PDF images (external/qcms; its WebAssembly part is not shipped)',
      licence: 'MIT AND BSD-2-Clause AND Apache-2.0',
      textFile: 'build/licences/pdfjs-qcms.txt',
      paths: ['external/qcms/'],
    },
    {
      name: 'OpenJPEG',
      what: 'JPEG 2000 image decoder for PDF files (external/openjpeg; its WebAssembly part is not shipped)',
      licence: 'BSD-2-Clause',
      textFile: 'build/licences/pdfjs-openjpeg.txt',
      paths: ['external/openjpeg/'],
    },
    {
      name: 'PDFium JBIG2 decoder',
      what: 'JBIG2 image decoder for PDF files (external/jbig2; its WebAssembly part is not shipped)',
      licence: 'BSD-3-Clause AND Apache-2.0',
      textFile: 'build/licences/pdfjs-jbig2.txt',
      paths: ['external/jbig2/'],
    },
    {
      name: 'Emscripten',
      what: 'generated the loader code of the JBIG2 and OpenJPEG decoders',
      licence: 'MIT',
      textFile: 'build/licences/emscripten.txt',
      paths: ['external/jbig2/', 'external/openjpeg/'],
    },
    {
      name: 'MurmurHash3 (Opera Software)',
      what: 'a hash function in pdf.js (src/shared/murmurhash3.js)',
      licence: 'Apache-2.0',
      textFile: 'build/licences/pdfjs-murmurhash3.txt',
      mark: 'Opera Software',
    },
  ],
  'maplibre-gl': [
    {
      name: 'grid-index',
      what: 'a spatial index copied into MapLibre (src/util/transferable_grid_index.ts)',
      licence: 'ISC',
      textFile: 'build/licences/grid-index.txt',
      paths: ['src/util/transferable_grid_index.ts'],
    },
  ],
  'pdf-lib': [
    {
      name: 'base64-arraybuffer',
      what: 'base64 code in pdf-lib (es/utils/base64.js)',
      licence: 'MIT',
      textFile: 'build/licences/base64-arraybuffer.txt',
      mark: 'Niklas von Hertzen',
    },
    {
      name: 'PDFKit path code',
      what: 'SVG path drawing in pdf-lib (es/api/svgPath.js)',
      licence: 'MIT',
      textFile: 'build/licences/pdfkit-path.txt',
      mark: 'Devon Govett',
    },
    {
      name: 'pdf.js and XPDF stream code',
      what: 'PDF stream decoding in pdf-lib (es/core/streams/)',
      licence: 'Apache-2.0',
      textFile: 'build/licences/pdf-lib-streams.txt',
      mark: 'Glyph & Cog',
    },
  ],
  proj4: [
    {
      name: 'Equal Earth projection',
      what: 'one map projection in proj4 (lib/projections/eqearth.js)',
      licence: 'Apache-2.0',
      textFile: 'build/licences/proj4-eqearth.txt',
      mark: 'Bernie Jenny',
    },
  ],
  jsqr: [{ ...WEBPACK_RUNTIME, always: true }],
}

/**
 * The folders of each package's own code, as its sourcemap names them
 * (relative to the package). A package whose shipped files have a
 * sourcemap must be here: anything its sourcemap names outside these, that
 * isn't an npm package or a part in COMPILED_IN, stops the build.
 */
export const OWN_SOURCES: Record<string, string[]> = {
  'maplibre-gl': ['src/', 'build/'],
  'pdfjs-dist': ['src/'],
  'pdf-lib': ['src/'],
  pmtiles: ['src/'],
  '@tmcw/togeojson': ['lib/'],
  mgrs: ['mgrs.js'],
}

/**
 * Packages whose shipped scripts carry no sourcemap, and what reading them
 * found. Without a sourcemap the build can't see what is compiled in, so a
 * new one stops the build until someone reads its files and adds it here
 * (and anything compiled in to COMPILED_IN, with `always`).
 */
export const NO_SOURCEMAP: Record<string, string> = {
  react: 'its own production build',
  'react-dom': 'its own production build',
  scheduler: 'its own production build',
  '@pdf-lib/standard-fonts': 'its own code and font metrics',
  '@pdf-lib/upng': "UPNG.js, the package's own code",
  'but-unzip': 'its own code, minified',
  fflate: 'its own code',
  idb: 'its own code',
  jsqr: "a webpack bundle of jsQR's own code (webpack runtime in COMPILED_IN)",
  mgrs: 'mgrs.js is its own source file',
  pako: 'its own code (a port of zlib, credited in its licence)',
  parsedbf: 'its own code',
  proj4: 'its own code; the one file from elsewhere is in COMPILED_IN',
  shpjs: 'its own code',
  tslib: 'its own code',
  'wkt-parser': 'its own code',
}

/** pdf.js's licence file is the bare Apache text: its own files' notice goes above it. */
const PACKAGE_HEADERS: Record<string, string> = {
  'pdfjs-dist': 'Copyright 2024 Mozilla Foundation (the notice at the top of pdf.js\'s own files)',
}

/** A module id from Rollup as a file path: no `\0` prefix, no `?query`. */
const fileOfId = (id: string) => id.replace(/^\0/, '').replace(/[?#].*$/, '')

/** Code Vite writes into the bundle itself (no file of its own): the
 * module preload polyfill and helpers, and the CommonJS helpers. */
const VITE_HELPER = /^\0(vite\/|commonjsHelpers)/

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>

interface SourceMap {
  file: string
  sources: string[]
  sourcesContent: (string | null)[]
  sourceRoot: string
}

/**
 * The sourcemap of a shipped script: the one its `sourceMappingURL` names,
 * else `<file>.map`, else (for a minified file) its unminified twin's, which
 * describes the same build. A named sourcemap that is missing or unreadable is
 * a problem, never skipped.
 */
function sourcemapOf(file: string, problems: string[], where: string): SourceMap | null {
  const text = readFileSync(file, 'utf8')
  const named = /[#@][ \t]*sourceMappingURL=([^\s*]+)[ \t]*(?:\*\/)?\s*$/.exec(text.slice(-1000))?.[1]
  const candidates: string[] = []
  if (named) {
    if (named.startsWith('data:')) {
      try {
        const data = named.slice(named.indexOf(',') + 1)
        const json = named.includes(';base64,') ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data)
        return asSourceMap(JSON.parse(json), file)
      } catch {
        problems.push(`${where}: its inline sourcemap can't be read`)
        return null
      }
    }
    const path = join(dirname(file), decodeURIComponent(named))
    if (!existsSync(path)) {
      problems.push(`${where}: names a sourcemap that isn't there (${named})`)
      return null
    }
    candidates.push(path)
  }
  candidates.push(`${file}.map`, `${file.replace(/\.min(\.m?js)$/, '$1')}.map`)
  const path = candidates.find((p) => existsSync(p))
  if (!path) return null
  try {
    return asSourceMap(readJson(path), path)
  } catch {
    problems.push(`${where}: its sourcemap ${path.split('node_modules/').pop()} can't be read`)
    return null
  }
}

function asSourceMap(json: Record<string, unknown>, file: string): SourceMap {
  if (!Array.isArray(json.sources)) throw new Error('no sources')
  return {
    file,
    sources: json.sources.map(String),
    sourcesContent: Array.isArray(json.sourcesContent) ? (json.sourcesContent as (string | null)[]) : [],
    sourceRoot: typeof json.sourceRoot === 'string' ? json.sourceRoot : '',
  }
}

/** A sourcemap source as a path inside its package (`src/core/x.js`), or outside it (`../x`). */
function sourceInPackage(map: SourceMap, source: string, pkgDir: string): string {
  if (/^webpack:\/\//.test(source)) return source.replace(/^webpack:\/\/[^/]*\//, '').replace(/^(\.\/)+/, '')
  return relative(pkgDir, resolve(dirname(map.file), map.sourceRoot, source)).split(sep).join('/')
}

/**
 * Who a copyright line names: `Copyright (c) 2012 Niklas von Hertzen` →
 * `Niklas von Hertzen`. Only lines with a year or (c)/©, so the word
 * "Copyright" in code or prose isn't read as one.
 */
export function copyrightHolders(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/\bCopyright\b[ \t]*(\(c\)|\(C\)|©)?[ \t]*((?:\d{4}(?:[ \t]*[-–][ \t]*\d{4})?[ \t]*,?[ \t]*)*)([A-Z][^\n\r*"'`]{1,100})/g)) {
    if (!m[1] && !m[2].trim()) continue
    const holder = m[3]
      .split(/,|\.(?:\s|$)| All [Rr]ights| and (?:other|its|the)\b| and affiliates|<|\(|https?:/)[0]
      .replace(/\s+/g, ' ')
      .trim()
    if (holder.length >= 3) out.push(holder)
  }
  return out
}

export interface ShippedPackage {
  name: string
  /** Its installed folder, when it is installed. */
  dir?: string
  version?: string
  /** For a package compiled into another one: that one. */
  inside?: string
}

export interface ShippedCode {
  packages: ShippedPackage[]
  /** Parts from COMPILED_IN found, with the packages they were found in. */
  parts: { part: CompiledPart; inside: string[] }[]
  /** Copyright holders named in the shipped code, with where. */
  holders: Map<string, string>
  problems: string[]
}

/**
 * Everything the given module files are made of: their packages, the
 * packages and other parts compiled into those (from their sourcemaps and
 * file headers), and every copyright holder their code names.
 */
export function shippedCode(
  moduleIds: Iterable<string>,
  root: string,
  extraPackages: string[] = [],
  tables: { compiledIn?: typeof COMPILED_IN; ownSources?: typeof OWN_SOURCES; noSourcemap?: typeof NO_SOURCEMAP } = {},
): ShippedCode {
  const compiledIn = tables.compiledIn ?? COMPILED_IN
  const ownSources = tables.ownSources ?? OWN_SOURCES
  const noSourcemap = tables.noSourcemap ?? NO_SOURCEMAP
  const found = new Map<string, ShippedPackage>()
  const filesOf = new Map<string, Set<string>>()
  // By name and notice, so a part found in two packages (webpack's runtime) is listed once.
  const parts = new Map<string, { part: CompiledPart; inside: Set<string> }>()
  const holders = new Map<string, string>()
  const problems: string[] = []
  const ids = [...moduleIds]
  const versionAt = (dir: string) => (existsSync(join(dir, 'package.json')) ? (readJson(join(dir, 'package.json')).version as string) : undefined)
  const named = [...extraPackages, ...(ids.some((id) => VITE_HELPER.test(id)) ? ['vite'] : [])]
  for (const name of named) {
    const dir = join(root, 'node_modules', name)
    found.set(name, { name, dir: existsSync(dir) ? dir : undefined, version: versionAt(dir) })
  }
  for (const id of ids) {
    const file = fileOfId(id)
    const pkg = packageOfPath(file)
    if (!pkg || !existsSync(file)) continue
    if (!found.has(pkg.name)) found.set(pkg.name, { name: pkg.name, dir: pkg.dir, version: versionAt(pkg.dir) })
    if (!filesOf.has(pkg.name)) filesOf.set(pkg.name, new Set())
    filesOf.get(pkg.name)!.add(file)
  }
  const note = (part: CompiledPart, pkg: string) => {
    const key = `${part.name}\n${part.textFile}`
    if (!parts.has(key)) parts.set(key, { part, inside: new Set() })
    parts.get(key)!.inside.add(pkg)
  }
  const readHolders = (text: string, where: string, pkg: string) => {
    for (const holder of copyrightHolders(text)) {
      if (!holders.has(holder)) holders.set(holder, where)
      for (const part of compiledIn[pkg] ?? []) if (part.mark && holder.includes(part.mark)) note(part, pkg)
    }
  }
  for (const [name, files] of filesOf) {
    const pkgDir = found.get(name)!.dir!
    for (const part of compiledIn[name] ?? []) if (part.always) note(part, name)
    for (const file of files) {
      const where = `${name}/${relative(pkgDir, file).split(sep).join('/')}`
      if (!/\.(m?js|cjs)$/.test(file)) continue
      readHolders(readFileSync(file, 'utf8'), where, name)
      const map = sourcemapOf(file, problems, where)
      if (!map) {
        if (!noSourcemap[name]) {
          problems.push(`${where} has no sourcemap, so what is compiled into it can't be seen: read it, then add ${name} to NO_SOURCEMAP (and what it carries to COMPILED_IN)`)
        }
        continue
      }
      map.sources.forEach((source, i) => {
        const content = map.sourcesContent[i]
        const inner = packageOfPath(source)
        if (inner) {
          if (content) readHolders(content, `${source} in ${where}`, name)
          if (inner.name === name || found.has(inner.name)) return
          // Its licence is read from an installed copy, nested first.
          const dir = [join(pkgDir, 'node_modules', inner.name), join(root, 'node_modules', inner.name)].find((d) =>
            existsSync(join(d, 'package.json')),
          )
          found.set(inner.name, { name: inner.name, dir, inside: name })
          return
        }
        const path = sourceInPackage(map, source, pkgDir)
        if (content) readHolders(content, `${path} in ${where}`, name)
        const listed = (compiledIn[name] ?? []).filter((p) => p.paths?.some((prefix) => path.startsWith(prefix)))
        for (const part of listed) note(part, name)
        if (listed.length) return
        if ((ownSources[name] ?? []).some((prefix) => path === prefix || path.startsWith(prefix))) return
        problems.push(
          `${where}: its sourcemap names "${path}", which is neither ${name}'s own code (OWN_SOURCES) nor a part in COMPILED_IN: read it, then list it`,
        )
      })
    }
  }
  return {
    packages: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)),
    parts: [...parts.values()]
      .map(({ part, inside }) => ({ part, inside: [...inside].sort() }))
      .sort((a, b) => a.part.name.localeCompare(b.part.name)),
    holders,
    problems,
  }
}

/** Every package the given module files are made of (shippedCode's packages). */
export function shippedPackages(moduleIds: Iterable<string>, root: string, extraPackages: string[] = []): ShippedPackage[] {
  return shippedCode(moduleIds, root, extraPackages).packages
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
  const header = PACKAGE_HEADERS[pkg.name] ? `${PACKAGE_HEADERS[pkg.name]}\n\n` : ''
  if (supplied) {
    return { licence: supplied.licence, text: header + readFileSync(join(root, LICENCES_DIR, supplied.file), 'utf8'), homepage }
  }
  const declared = meta.license ?? (Array.isArray(meta.licenses) ? (meta.licenses as { type?: string }[]).map((l) => l.type).join(' OR ') : undefined)
  const licence = typeof declared === 'string' ? declared : typeof declared === 'object' && declared ? String((declared as { type?: unknown }).type ?? '') : ''
  const file = pkg.dir ? readdirSync(pkg.dir).find((f) => LICENCE_FILE.test(f)) : undefined
  const text = file ? readFileSync(join(pkg.dir!, file), 'utf8') : ''
  return { licence, text: text ? header + text : '', homepage }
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
  /** Default to COMPILED_IN, OWN_SOURCES and NO_SOURCEMAP (tests pass their own). */
  tables?: Parameters<typeof shippedCode>[3]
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
  tables,
}: NoticesInput): NoticesResult {
  const shipped = shippedCode(moduleIds, root, extraPackages, tables)
  const problems = [...shipped.problems]
  const packages = shipped.packages.map((pkg) => {
    const { licence, text, homepage } = packageLicence(pkg, root)
    if (!licence) problems.push(`${pkg.name}: no licence named in its package.json`)
    else if (!licenceAllowed(licence)) problems.push(`${pkg.name}: licence "${licence}" isn't on the allowed list (build/notices.ts)`)
    if (!text.trim()) problems.push(`${pkg.name}: no licence text (add it to build/licences/ and SUPPLIED in build/notices.ts)`)
    return { ...pkg, licence, text, homepage }
  })
  const compiled = shipped.parts.map(({ part, inside }) => {
    if (!licenceAllowed(part.licence)) problems.push(`${part.name}: licence "${part.licence}" isn't on the allowed list`)
    const text = existsSync(join(root, part.textFile)) ? readFileSync(join(root, part.textFile), 'utf8') : ''
    if (!text.trim()) problems.push(`${part.name}: ${part.textFile} is missing or empty`)
    return { ...part, inside, text }
  })
  const others = otherParts.map((part) => {
    if (!licenceAllowed(part.licence)) problems.push(`${part.name}: licence "${part.licence}" isn't on the allowed list`)
    const text = part.textFile ? readFileSync(join(root, part.textFile), 'utf8') : ''
    if (part.textFile && !text.trim()) problems.push(`${part.name}: ${part.textFile} is empty`)
    return { ...part, text }
  })

  const label = (p: (typeof packages)[number]) =>
    `${p.name}${p.version && !p.inside ? ` ${p.version}` : ''}${p.inside ? ` (compiled into ${p.inside})` : ''}`
  const partLabel = (c: (typeof compiled)[number]) => `${c.name} (in ${c.inside.join(' and ')})`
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
    'CODE FROM OTHER PROJECTS INSIDE THE SOFTWARE ABOVE',
    ...compiled.map((c) => `  ${partLabel(c)}: ${c.licence}`),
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
  for (const c of compiled) {
    lines.push(RULE, partLabel(c), `What: ${c.what}`, `Licence: ${c.licence}`, THIN, c.text.trimEnd(), '')
  }
  for (const o of others) {
    lines.push(RULE, o.name, `What: ${o.what}`, `Licence: ${o.licence}`, ...(o.note ? [o.note] : []))
    if (o.text) lines.push(THIN, o.text.trimEnd())
    lines.push('')
  }
  const text = lines.join('\n').replace(/\r\n?/g, '\n')
  // Every copyright line in the shipped code must be answered by a notice.
  const lower = text.toLowerCase()
  for (const [holder, where] of shipped.holders) {
    if (!lower.includes(holder.toLowerCase())) {
      problems.push(`copyright of "${holder}" (${where}) isn't in any notice: find what that code is and credit it (COMPILED_IN)`)
    }
  }
  if (problems.length) throw new Error(`Open-source notices: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`)
  return { text, packages }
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
