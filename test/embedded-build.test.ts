/**
 * The embedded build (build/embedded.ts): the map page the Carmanah crew app
 * ships at /maps/. The crew app's service worker caches exactly the files in
 * precache-manifest.json, so the manifest must list every file the build
 * writes, with the right sizes and hashes, and nothing else. Also checks the
 * rest of the integration contract (rebuild plan §0): no service worker of
 * our own, /capacitor.js first, nothing loaded from outside, label fonts and
 * icons in the bundle.
 *
 * Runs a real `vite build --mode embedded` into a temporary folder. The
 * built-in layers' packs are checked in the same build (last block), so the
 * tests make one crew app build between them.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CAPACITOR_SCRIPT,
  EMBEDDED_BASE,
  EMBEDDED_MODE,
  MANIFEST_NAME,
  REMOVE_PERSON_SCRIPT,
  WEBSITE_ONLY_FILES,
  inlineScriptSources,
  type PrecacheManifest,
} from '../build/embedded'
import { NOTICES_FILE, OTHER_PARTS } from '../build/notices'
import { sampleWanted } from '../build/reference'
import { themeBootScript } from '../build/theme-boot'
import { GLYPH_RANGES, MAP_FONTSTACKS, MAP_STYLE } from '../src/map/basemap'
import { COMMITTED, expectMedicalPacks } from './helpers/reference-build'

const ROOT = resolve(import.meta.dirname, '..')
const SPRITE_FILES = ['ofm.json', 'ofm.png', 'ofm@2x.json', 'ofm@2x.png']

/** Every file under dir, as `/`-separated relative paths (written separately
 * from build/embedded.ts's listFiles on purpose). */
function walk(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name
    return statSync(join(dir, path)).isDirectory() ? walk(dir, path) : [path]
  })
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

let out: string
let manifest: PrecacheManifest
let files: string[]
let html: string
let scripts: string

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'carmanah-embedded-'))
  await build({
    root: ROOT,
    configFile: resolve(ROOT, 'vite.config.ts'),
    mode: EMBEDDED_MODE,
    logLevel: 'error',
    build: { outDir: out, emptyOutDir: true },
  })
  manifest = JSON.parse(readFileSync(join(out, MANIFEST_NAME), 'utf8'))
  files = walk(out)
  html = readFileSync(join(out, 'index.html'), 'utf8')
  scripts = files
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(out, f), 'utf8'))
    .join('\n')
}, 180_000)

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true })
})

describe('precache-manifest.json', () => {
  it('lists every file in the build exactly once, and nothing else', () => {
    const listed = manifest.files.map((f) => f.path)
    expect(new Set(listed).size).toBe(listed.length)
    expect([...listed].sort()).toEqual(files.filter((f) => f !== MANIFEST_NAME).sort())
    expect(listed).toEqual([...listed].sort())
  })

  it('has each file’s size and sha256', () => {
    for (const entry of manifest.files) {
      const bytes = readFileSync(join(out, entry.path))
      expect(entry.bytes, entry.path).toBe(bytes.length)
      expect(entry.sha256, entry.path).toBe(sha256(bytes))
    }
    expect(manifest.bytes).toBe(manifest.files.reduce((n, f) => n + f.bytes, 0))
  })

  it('gives each file its address under /maps/, encoded the way browsers request it', () => {
    expect(manifest.base).toBe(EMBEDDED_BASE)
    for (const entry of manifest.files) {
      expect(decodeURIComponent(entry.url), entry.path).toBe(EMBEDDED_BASE + entry.path)
      expect(new URL(entry.url, 'https://localhost').pathname).toBe(entry.url)
      expect(new URL(EMBEDDED_BASE + entry.path, 'https://localhost').pathname).toBe(entry.url)
    }
  })

  it('has a revision that follows the files', () => {
    expect(manifest.version).toBe(1)
    expect(manifest.revision).toMatch(/^[0-9a-f]{16}$/)
    const expected = createHash('sha256')
      .update(manifest.files.map((f) => `${f.path}\0${f.sha256}\n`).join(''))
      .digest('hex')
      .slice(0, 16)
    expect(manifest.revision).toBe(expected)
  })

  it('uses only file names the crew app can list and serve', () => {
    for (const entry of manifest.files) expect(entry.path).toMatch(/^[A-Za-z0-9 ._@/-]+$/)
  })
})

describe('what a Content-Security-Policy needs for inline scripts', () => {
  it('is the hash a browser works out: the example in the CSP specification', () => {
    expect(inlineScriptSources("<script>alert('Hello, world.');</script>")).toEqual(["'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng='"])
  })

  it('covers every script without a src, in page order, to the character', () => {
    const page =
      '<head><script src="/capacitor.js"></script><script>a()</script>\n' +
      '<script type="module" crossorigin src="/maps/assets/index-abc.js"></script></head>' +
      '<body><SCRIPT type="text/javascript">\n  b()\n</SCRIPT ></body>'
    const of = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
    expect(inlineScriptSources(page)).toEqual([of('a()'), of('\n  b()\n')])
    expect(of('a()')).not.toBe(of('a() '))
    expect(inlineScriptSources('<p>no scripts</p>')).toEqual([])
    // An attribute that only ends in "src" is not a src.
    expect(inlineScriptSources('<script data-src="x">c()</script>')).toEqual([of('c()')])
  })
})

describe('the embedded page', () => {
  it('has no service worker, web app manifest or registration script', () => {
    for (const f of files) expect(f).not.toMatch(/(^|\/)(sw\.js|registerSW\.js|workbox-[^/]*\.js|manifest\.webmanifest)$/)
    expect(html).not.toMatch(/registerSW|manifest\.webmanifest|rel="manifest"/)
    expect(scripts).not.toContain('serviceWorker')
  })

  it('loads /capacitor.js first, then only its own files under /maps/', () => {
    const tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
    expect(tags[0]).toBe(`<script src="${CAPACITOR_SCRIPT}">`)
    expect(html).toContain(`<script src="${CAPACITOR_SCRIPT}"></script>`)
    const urls = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1])
    expect(urls.length).toBeGreaterThan(2)
    for (const url of urls.filter((u) => u !== CAPACITOR_SCRIPT)) {
      expect(url, url).toMatch(/^\/maps\/assets\/[\w.-]+-[\w-]{8}\.(js|css)$/)
    }
  })

  // The look (Dark or Sunlight) is set before anything is drawn: src/lib/theme-boot.ts.
  it('picks the look in <head> with one inline script, exactly the one in the source', () => {
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(inline).toEqual([themeBootScript(ROOT)])
    // A Content-Security-Policy can let exactly this script run: the manifest says how (docs/crew-app-handoff.md §7).
    const source = `'sha256-${createHash('sha256').update(themeBootScript(ROOT), 'utf8').digest('base64')}'`
    expect(manifest.inlineScripts).toEqual([source])
    expect(manifest.inlineScripts).toEqual(inlineScriptSources(html))
    const at = html.indexOf('<script>')
    expect(at).toBeGreaterThan(html.indexOf(`<script src="${CAPACITOR_SCRIPT}">`))
    expect(at).toBeLessThan(html.indexOf('</head>'))
    expect(html.slice(0, html.indexOf('<body'))).toContain('<meta name="theme-color" content="#1a1a1a"')
  })

  it('leaves out the website-only files', () => {
    for (const f of WEBSITE_ONLY_FILES) expect(files).not.toContain(f)
  })

  it('ships the basemap’s label fonts and icons, and asks nobody else for them', () => {
    for (const font of MAP_FONTSTACKS) {
      for (const range of GLYPH_RANGES) expect(files).toContain(`basemap/fonts/${font}/${range}.pbf`)
    }
    for (const sprite of SPRITE_FILES) expect(files).toContain(`basemap/sprites/${sprite}`)
    expect(scripts).not.toMatch(/openfreemap\.org\/(fonts|sprites)/)
  })
})

describe('basemap style', () => {
  it('draws labels and icons from the files in public/basemap/', () => {
    expect(MAP_STYLE.glyphs).toBe('/basemap/fonts/{fontstack}/{range}.pbf')
    expect(MAP_STYLE.sprite).toBe('/basemap/sprites/ofm')
    for (const font of MAP_FONTSTACKS) {
      for (const range of GLYPH_RANGES) {
        expect(existsSync(join(ROOT, 'public/basemap/fonts', font, `${range}.pbf`)), `${font} ${range}`).toBe(true)
      }
    }
    for (const sprite of SPRITE_FILES) expect(existsSync(join(ROOT, 'public/basemap/sprites', sprite))).toBe(true)
    expect(existsSync(join(ROOT, 'public/basemap/fonts/OFL.txt'))).toBe(true)
  })
})

// Built-in layers (docs/built-in-layers.md). The website build's side of
// this is test/reference-build.test.ts.
describe('built-in layers in the crew app build', () => {
  const listed = () => manifest.files.filter((f) => f.path.startsWith('reference/'))

  it('has the index and the five medical centre packs', () => {
    for (const file of COMMITTED) expect(files, file).toContain(file)
  })

  it('lists them for the crew app to keep offline, at their /maps/ addresses, with their sizes', () => {
    // There is no service worker in this build: the manifest is how the crew app knows.
    for (const file of COMMITTED) {
      const entry = listed().find((f) => f.path === file)
      expect(entry?.url, file).toBe(`${EMBEDDED_BASE}${file}`)
      expect(entry?.bytes, file).toBe(statSync(join(out, file)).size)
    }
    // Anything else under reference/ (private packs of the machine that built
    // it, in public/reference/local/) is listed too: nothing ships unlisted.
    expect(listed().map((f) => f.path).sort()).toEqual(files.filter((f) => f.startsWith('reference/')).sort())
  })

  it('finds every pack under /maps/ with the app’s own loader, unchanged', async () => {
    expect(EMBEDDED_BASE).toBe('/maps/')
    await expectMedicalPacks(out, EMBEDDED_BASE, ['index.json'])
  })

  it('ships the invented sample pack only when the build was asked for it', () => {
    expect(files.some((f) => f.startsWith('reference/sample/'))).toBe(sampleWanted())
  })
})

// Open-source notices (build/notices.ts). The website build's side, and the
// rules, are in test/notices.test.ts.
describe('open-source notices in the crew app build', () => {
  it('ships the notices file, listed for the crew app to keep offline', () => {
    expect(files).toContain(NOTICES_FILE)
    const entry = manifest.files.find((f) => f.path === NOTICES_FILE)
    expect(entry?.url).toBe(`${EMBEDDED_BASE}${NOTICES_FILE}`)
  })

  it('names every dependency and what maplibre-gl and pdf.js have compiled in, with no service worker packages', () => {
    const notices = readFileSync(join(out, NOTICES_FILE), 'utf8')
    const { dependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const versionOf = (name: string) =>
      (JSON.parse(readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version
    for (const name of Object.keys(dependencies)) expect(notices, name).toContain(`\n  ${name} ${versionOf(name)}: `)
    for (const name of ['earcut', 'kdbush', '@maplibre/maplibre-gl-style-spec']) {
      expect(notices, name).toContain(`\n  ${name} (compiled into maplibre-gl): `)
    }
    expect(notices).toContain('\n  core-js (compiled into pdfjs-dist): MIT')
    expect(notices).not.toContain('workbox')
  })

  it('accounts for every folder of the build that isn’t the app’s own code or data', () => {
    const covered = OTHER_PARTS.flatMap((p) => p.covers ?? [])
    const folders = new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/').slice(0, f.startsWith('basemap/') ? 2 : 1).join('/')))
    // assets/: the scripts (the packages in them are listed); reference/: Carmanah's own built-in layers.
    for (const folder of folders) if (folder !== 'assets' && folder !== 'reference') expect(covered, folder).toContain(folder)
  })
})

// Removing a person from the crew app's own page (src/remove-person.ts). What
// it does is in test/remove-person.test.ts.
describe('remove-person.js in the crew app build', () => {
  it('is next to index.html, listed for the crew app to keep offline, and defines one function', () => {
    expect(files).toContain(REMOVE_PERSON_SCRIPT)
    expect(manifest.files.find((f) => f.path === REMOVE_PERSON_SCRIPT)?.url).toBe(`${EMBEDDED_BASE}${REMOVE_PERSON_SCRIPT}`)
    const script = readFileSync(join(out, REMOVE_PERSON_SCRIPT), 'utf8')
    expect(script).toContain('carmanahMapsRemovePerson')
    expect(script).not.toMatch(/\bimport\s*\(|\bimport\s*["'{]/)
    // The page itself never loads it.
    expect(html).not.toContain(REMOVE_PERSON_SCRIPT)
  })
})
