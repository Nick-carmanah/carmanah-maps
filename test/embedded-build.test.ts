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
 * tests make one crew app build between them. It is built from a temporary
 * copy of public/ that never has this machine's own public/reference/local/
 * and has a made-up pack there instead, which the build must leave out.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, parseAst } from 'vite'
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
import { browserCheckScript } from '../build/browser-check'
import { themeBootScript } from '../build/theme-boot'
import { GLYPH_RANGES, MAP_FONTSTACKS, MAP_STYLE } from '../src/map/basemap'
import { addMadeUpLocalPack, COMMITTED, expectMedicalPacks, localTraces } from './helpers/reference-build'
import { SHARING_MARKS, STANDIN_MARKS } from '../build/crew-share-dev'
import { CREW_SCRIPT } from '../src/lib/crew/bridge'
import { contentSecurityPolicy, hostSettings, policyDirectives, policyOf } from '../build/csp'
import { pageHosts } from '../src/lib/hosts'
import { OLD_SAFARI_WORKERS_SCRIPT } from '../src/lib/old-safari-name'
import { selectorsTheFloorLacks } from './helpers/css-floor'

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
let publicDir: string
let manifest: PrecacheManifest
let files: string[]
let html: string
let scripts: string

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'carmanah-embedded-'))
  publicDir = mkdtempSync(join(tmpdir(), 'carmanah-embedded-public-'))
  cpSync(join(ROOT, 'public'), publicDir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(ROOT, 'public/reference/local')),
  })
  addMadeUpLocalPack(publicDir)
  await build({
    root: ROOT,
    configFile: resolve(ROOT, 'vite.config.ts'),
    mode: EMBEDDED_MODE,
    logLevel: 'error',
    publicDir,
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
  if (publicDir) rmSync(publicDir, { recursive: true, force: true })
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

describe('the page\u2019s Content-Security-Policy (build/csp.ts)', () => {
  it('is written into index.html, first in <head> after <meta charset>, above every script', () => {
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'))
    const tags = [...head.matchAll(/<(meta|script|link|title)\b[^>]*>/g)].map((m) => m[0])
    expect(tags[0]).toBe('<meta charset="UTF-8" />')
    expect(tags[1]).toMatch(/^<meta http-equiv="Content-Security-Policy" content="/)
    expect(tags[2]).toBe(`<script src="${CAPACITOR_SCRIPT}">`)
  })

  it('is the one made from the host list and the inline scripts, and the manifest carries both', async () => {
    const hosts = pageHosts(await hostSettings(EMBEDDED_MODE, ROOT), { embedded: true })
    expect(manifest.hosts).toEqual(hosts)
    expect(policyOf(html)).toBe(contentSecurityPolicy({ hosts, inlineScripts: manifest.inlineScripts }))
    expect(manifest.contentSecurityPolicy).toBe(policyOf(html))
  })

  it('lets scripts run only from the page\u2019s own address and by hash: no unsafe-inline, unsafe-eval, WebAssembly or blob: scripts', () => {
    const directives = new Map(policyDirectives({ hosts: manifest.hosts, inlineScripts: manifest.inlineScripts }))
    expect(directives.get('script-src')).toEqual(["'self'", ...manifest.inlineScripts])
    expect(manifest.contentSecurityPolicy).not.toMatch(/unsafe-|wasm|blob:[^;]*;\s*style|\*/)
    expect(manifest.contentSecurityPolicy).toContain("object-src 'none'")
    expect(manifest.contentSecurityPolicy).toContain("base-uri 'self'")
    expect(manifest.contentSecurityPolicy).toContain(`connect-src 'self' blob: ${manifest.hosts.map((h) => h.source).join(' ')};`)
  })

  it('has no inline style in index.html (the policy would refuse it; the run in scripts/policy-run checks the rest)', () => {
    expect(html).not.toMatch(/\sstyle=/)
  })
})

describe('old-safari-workers.js (build/old-safari-workers.ts)', () => {
  it('is next to index.html, listed, and fills in what iOS 15.0 to 15.3 lacks when run on its own, as a map worker runs it', async () => {
    const { runInContext, createContext } = await import('node:vm')
    expect(manifest.files.find((f) => f.path === OLD_SAFARI_WORKERS_SCRIPT)?.url).toBe(`${EMBEDDED_BASE}${OLD_SAFARI_WORKERS_SCRIPT}`)
    const ctx = createContext({})
    runInContext('delete Object.hasOwn; delete Array.prototype.at; delete String.prototype.at; delete Array.prototype.toReversed', ctx)
    runInContext(readFileSync(join(out, OLD_SAFARI_WORKERS_SCRIPT), 'utf8'), ctx)
    expect(runInContext('[[1,2,3].at(-1), "ab".at(0), Object.hasOwn({ a: 1 }, "a"), [1, 2].toReversed().join()]', ctx)).toEqual([3, 'a', true, '2,1'])
  })

  it('is what the map workers load: the page never makes a script in memory', () => {
    expect(scripts).toContain(OLD_SAFARI_WORKERS_SCRIPT)
    expect(scripts).not.toMatch(/createObjectURL\(new Blob\(\[`\(\$\{/)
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

  // The look (Dark or Sunlight) is set before anything is drawn: src/lib/theme-boot.ts. Then a
  // browser too old for the app gets a message instead of a blank page: src/lib/browser-check.ts.
  it('picks the look and checks the browser in <head> with two inline scripts, exactly the ones in the source', () => {
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(inline).toEqual([themeBootScript(ROOT), browserCheckScript(ROOT)])
    // A Content-Security-Policy can let exactly these scripts run: the manifest says how (docs/crew-app-handoff.md §7).
    const source = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
    expect(manifest.inlineScripts).toEqual([source(themeBootScript(ROOT)), source(browserCheckScript(ROOT))])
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

// "Share with crew" (docs/crew-app-handoff.md §16): the crew app's own script is
// loaded from /crew-share.js after the page has started. What a
// Content-Security-Policy must allow for scripts is then 'self' (§7 item 9).
describe('what the page loads: its own files, /capacitor.js and /crew-share.js, nothing else', () => {
  /** Every text in the built scripts that is an address of a script or a stylesheet outside the build's own relative paths. */
  const absoluteScriptAddresses = () => {
    const found = new Map<string, string>()
    const take = (text: unknown, file: string) => {
      if (typeof text !== 'string' || text.length > 400) return
      if (!/\.(m?js|css)([?#].*)?$/i.test(text)) return
      if (!/^(\/|[a-z][a-z0-9+.-]*:|\/\/)/i.test(text)) return
      found.set(text, file)
    }
    for (const file of files.filter((f) => f.endsWith('.js'))) {
      const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return
        const n = node as { type?: string; value?: unknown; quasis?: { value: { cooked?: string } }[] }
        if (n.type === 'Literal') take(n.value, file)
        if (n.type === 'TemplateLiteral') for (const q of n.quasis ?? []) take(q.value.cooked, file)
        for (const [key, value] of Object.entries(node)) {
          if (key === 'type') continue
          if (Array.isArray(value)) value.forEach(walk)
          else if (value && typeof value === 'object') walk(value)
        }
      }
      walk(parseAst(readFileSync(join(out, file), 'utf8')))
    }
    return found
  }

  it('asks for no script and no stylesheet from anywhere but its own files, except /capacitor.js and /crew-share.js', () => {
    const outside = [...absoluteScriptAddresses()].filter(([address]) => !address.startsWith(EMBEDDED_BASE))
    expect(outside.map(([address]) => address).sort()).toEqual([CREW_SCRIPT])
    // index.html: /capacitor.js, then the page's own files under /maps/ (the test above says how).
    const pageAddresses = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith(EMBEDDED_BASE))
    // (The old-browser check names /capacitor.js too, to find its tag.)
    expect([...new Set(pageAddresses)]).toEqual([CAPACITOR_SCRIPT])
    expect(CREW_SCRIPT).toBe('/crew-share.js')
  })

  it('pulls in no stylesheet or font from outside: no @import, and url() only of its own files or data', () => {
    for (const file of files.filter((f) => f.endsWith('.css'))) {
      const css = readFileSync(join(out, file), 'utf8')
      expect(css, file).not.toMatch(/@import/i)
      for (const [, url] of css.matchAll(/url\(\s*['"]?([^'")]+)/gi)) expect(url, file).toMatch(/^(data:|\/maps\/|\.{0,2}\/?[\w.-]+)/)
    }
  })

  it('has the sharing code in a chunk of its own, loaded only when the hand-off asks for sharing, never in the page’s own script', () => {
    const js = files.filter((f) => f.endsWith('.js'))
    const withSharing = js.filter((f) => SHARING_MARKS.some((m) => readFileSync(join(out, f), 'utf8').includes(m)))
    expect(withSharing).toHaveLength(1)
    expect(withSharing[0]).toMatch(/^assets\/page-[\w-]{8}\.js$/)
    for (const mark of SHARING_MARKS) expect(readFileSync(join(out, withSharing[0]), 'utf8'), mark).toContain(mark)
    const entry = html.match(/<script type="module"[^>]*src="\/maps\/(assets\/[^"]+\.js)"/)![1]
    expect(entry).not.toBe(withSharing[0])
    expect(html).not.toContain(withSharing[0])
  })

  it('has none of the stand-in for the crew app’s script (dev/ is for the dev server and the tests)', () => {
    const everything = files.filter((f) => /\.(js|html|json|css|txt)$/.test(f)).map((f) => readFileSync(join(out, f), 'utf8')).join('\n')
    for (const mark of STANDIN_MARKS) expect(everything, mark).not.toContain(mark)
    expect(files.some((f) => /standin|crew-share/i.test(f))).toBe(false)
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
    // Anything else under reference/ (the sample, when asked for) is listed too: nothing ships unlisted.
    expect(listed().map((f) => f.path).sort()).toEqual(files.filter((f) => f.startsWith('reference/')).sort())
  })

  it('ships nothing of public/reference/local/, though the folder it was built from has a pack there', () => {
    expect(existsSync(join(publicDir, 'reference/local/index.json'))).toBe(true)
    expect(files.filter((f) => f.startsWith('reference/local'))).toEqual([])
    expect(manifest.files.filter((f) => f.path.includes('local/'))).toEqual([])
    // The app is told of exactly the index files this build has: never local/index.json.
    const indexes = sampleWanted() ? ['index.json', 'sample/index.json'] : ['index.json']
    expect(scripts.includes(JSON.stringify(indexes))).toBe(true)
    expect(scripts.includes('local/index.json')).toBe(false)
    // Nor any name or pin from it, in any file: the page, the scripts, the manifest, the notices.
    expect(localTraces(out)).toEqual([])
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

// What the built scripts need from a browser. src/lib/browser-check.ts tests
// for Chrome 86 (Android System WebView 86) and shows a message below it; this
// keeps the app's own scripts at that floor. pdf.js (GeoPDF import, its own
// files) needs more, about Chrome 98, and is left out.
describe('the oldest browser the page runs on', () => {
  const app = () => files.filter((f) => f.endsWith('.js') && !/(^|\/)(pdf|pdfjs-worker)-[^/]*\.js$/.test(f))

  it('starts with a check, in old JavaScript any browser reads, that shows a message below that floor', () => {
    const banned = new Set([
      'ArrowFunctionExpression', 'TemplateLiteral', 'ClassDeclaration', 'ClassExpression', 'SpreadElement', 'RestElement',
      'ObjectPattern', 'ArrayPattern', 'AssignmentPattern', 'ChainExpression', 'ForOfStatement', 'AwaitExpression', 'MethodDefinition',
    ])
    const found: string[] = []
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return
      const n = node as { type?: string; kind?: string; operator?: string; shorthand?: boolean; regex?: { flags: string } }
      if (n.type && banned.has(n.type)) found.push(n.type)
      if (n.type === 'VariableDeclaration' && n.kind !== 'var') found.push(`${n.kind}`)
      if (n.type === 'LogicalExpression' && n.operator === '??') found.push('??')
      if (n.type === 'Property' && n.shorthand) found.push('shorthand property')
      if (n.regex && /[uysdv]/.test(n.regex.flags)) found.push(`regex /${n.regex.flags}`)
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(walk)
        else if (value && typeof value === 'object') walk(value)
      }
    }
    walk(parseAst(browserCheckScript(ROOT)))
    expect(found).toEqual([])
    expect(browserCheckScript(ROOT).startsWith('(function checkBrowser() {')).toBe(true)
    expect(browserCheckScript(ROOT)).not.toContain('//')
  })


  it('uses no syntax newer than Chrome 86', () => {
    const found = new Map<string, string>()
    for (const file of app()) {
      const walk = (node: unknown, inFunction: boolean): void => {
        if (!node || typeof node !== 'object') return
        const n = node as { type?: string; operator?: string; left?: { type?: string }; regex?: { flags: string } }
        const note = (what: string) => found.set(what, file)
        if (n.type === 'StaticBlock') note('class static block (Chrome 94)')
        if (n.type === 'BinaryExpression' && n.operator === 'in' && n.left?.type === 'PrivateIdentifier') note('#x in (Chrome 91)')
        if (n.type === 'AwaitExpression' && !inFunction) note('top-level await (Chrome 89)')
        if (n.regex && /[dv]/.test(n.regex.flags)) note(`regex /${n.regex.flags} (Chrome 90+)`)
        const fn = inFunction || /Function/.test(n.type ?? '')
        for (const [key, value] of Object.entries(node)) {
          if (key === 'type') continue
          if (Array.isArray(value)) value.forEach((v) => walk(v, fn))
          else if (value && typeof value === 'object') walk(value, fn)
        }
      }
      walk(parseAst(readFileSync(join(out, file), 'utf8')), false)
    }
    expect(Object.fromEntries(found)).toEqual({})
  })

  // Chrome 87 and iOS 15.0 drop a whole rule over one selector they can't
  // read: `.a .tool-bar, html:is(.k) .tool-bar` hid nothing there.
  it('has no selector Chrome 87 or iOS 15.0 can\u2019t read, in any style sheet it ships', () => {
    const sheets = files.filter((f) => f.endsWith('.css'))
    expect(sheets.length).toBeGreaterThan(0)
    expect(sheets.flatMap((f) => selectorsTheFloorLacks(readFileSync(join(out, f), 'utf8')).map((x) => `${f}: ${x}`))).toEqual([])
  })

  it('calls no built-in newer than Chrome 86 that it doesn\u2019t fill in or test for first', () => {
    // at(), Object.hasOwn and toReversed() are filled in by src/lib/old-safari.ts;
    // crypto.randomUUID, OPFS and DecompressionStream are tested for where used.
    const newer = [
      'structuredClone(', '.findLast(', '.findLastIndex(', '.toSorted(', '.toSpliced(', 'Object.groupBy', 'Map.groupBy',
      'Promise.withResolvers', 'AbortSignal.timeout', 'AbortSignal.any', 'Array.fromAsync', 'URL.canParse', 'URL.parse(',
      '.isWellFormed(', 'Intl.Segmenter', '.symmetricDifference(', 'Promise.try',
    ]
    const used = app().flatMap((file) => {
      const text = readFileSync(join(out, file), 'utf8')
      return newer.filter((api) => text.includes(api)).map((api) => `${api} in ${file}`)
    })
    expect(used).toEqual([])
  })
})
