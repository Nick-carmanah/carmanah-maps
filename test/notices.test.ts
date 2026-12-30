/**
 * Open-source notices (build/notices.ts): one text file in every build with
 * the licence of everything the app ships.
 *
 *  - The rules, on a made-up node_modules: which packages count as shipped
 *    (including ones compiled into another package's file), and the build
 *    failing on a package with no licence text or a licence not on the list.
 *  - The website build, for real, with sourcemaps on: every package any
 *    built script came from (read from the sourcemaps Rollup wrote, a
 *    different route from the module list the plugin reads) is in the
 *    notices, and the service worker keeps the file for offline use.
 *    (The crew app's build is checked in test/embedded-build.test.ts.)
 *  - The link in Profile and settings opens the file.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ALLOWED_LICENCES,
  NOTICES_FILE,
  OTHER_PARTS,
  buildNotices,
  licenceAllowed,
  packageOfPath,
  shippedCode,
  type OtherPart,
} from '../build/notices'
import { browserCheckScript } from '../build/browser-check'
import { SHARING_MARKS, STANDIN_MARKS } from '../build/crew-share-dev'
import { NOTICES_FILE as APP_NOTICES_FILE } from '../src/components/AboutSettings'
import { WEBSITE_WORKER_PACKAGES } from '../vite.config'
import { selectorsTheFloorLacks } from './helpers/css-floor'

const ROOT = resolve(import.meta.dirname, '..')

describe('licence rules', () => {
  it('allows only what is on the list, reading OR and AND', () => {
    expect(licenceAllowed('MIT')).toBe(true)
    expect(licenceAllowed('(MIT OR Apache-2.0)')).toBe(true)
    expect(licenceAllowed('(MIT AND Zlib)')).toBe(true)
    expect(licenceAllowed('(GPL-3.0 OR MIT)')).toBe(true)
    expect(licenceAllowed('(MIT AND GPL-3.0)')).toBe(false)
    expect(licenceAllowed('GPL-3.0-only')).toBe(false)
    expect(licenceAllowed('UNLICENSED')).toBe(false)
    expect(licenceAllowed('')).toBe(false)
    expect(ALLOWED_LICENCES.length).toBeLessThan(15)
  })

  it('names the package a file belongs to, scoped and nested too', () => {
    expect(packageOfPath('/r/node_modules/react/index.js')).toEqual({ name: 'react', dir: '/r/node_modules/react' })
    expect(packageOfPath('/r/node_modules/@maplibre/mlt/dist/a.js')?.name).toBe('@maplibre/mlt')
    expect(packageOfPath('/r/node_modules/a/node_modules/b/x.js')).toEqual({ name: 'b', dir: '/r/node_modules/a/node_modules/b' })
    expect(packageOfPath('../node_modules/earcut/src/earcut.js')?.name).toBe('earcut')
    expect(packageOfPath('/r/src/App.tsx')).toBeNull()
  })
})

describe('on a made-up node_modules', () => {
  let root: string
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const pkg = (dir: string, json: object, licenceText?: string) => {
    write(`${dir}/package.json`, JSON.stringify(json))
    write(`${dir}/index.js`, 'export default 1\n')
    if (licenceText !== undefined) write(`${dir}/LICENSE`, licenceText)
  }
  const id = (path: string) => join(root, path)
  const parts: OtherPart[] = [{ name: 'A font', what: 'labels', licence: 'OFL-1.1', textFile: 'fonts/OFL.txt' }]
  // What the real build reads from build/notices.ts, made up for these packages.
  const tables = {
    ownSources: { bundler: ['src/'], stranger: ['src/'] },
    noSourcemap: { plain: 'read', '@scope/kit': 'read', nolicence: 'read', copyleft: 'read', claimed: 'read' },
    compiledIn: {
      bundler: [
        { name: 'Zlib port', what: 'inflate', licence: 'Zlib', textFile: 'licences/zlib.txt', paths: ['external/zlib/'] },
        { name: 'Old hash', what: 'a hash', licence: 'MIT', textFile: 'licences/hash.txt', mark: 'Hash Author' },
      ],
    },
  }
  const notices = (moduleIds: string[], more: Partial<Parameters<typeof buildNotices>[0]> = {}) =>
    buildNotices({ appName: 'T', appVersion: '1', moduleIds, root, otherParts: parts, tables, ...more })

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'carmanah-notices-'))
    write('fonts/OFL.txt', 'SIL Open Font License 1.1 text\n')
    write('licences/zlib.txt', 'Copyright (C) 1995 Jean-loup Gailly and Mark Adler\nZlib text\n')
    write('licences/hash.txt', 'Copyright (c) 2001 Hash Author\nMIT text\n')
    pkg('node_modules/plain', { name: 'plain', version: '1.2.3', license: 'MIT' }, 'Copyright (c) Plain Person\nMIT text\n')
    pkg('node_modules/@scope/kit', { name: '@scope/kit', version: '0.1.0', license: '(MIT OR Apache-2.0)' }, 'Kit licence\n')
    // A prebuilt file with two packages and a third-party folder compiled in,
    // and a file of its own that carries someone else's code; only the
    // minified file is imported, so its unminified twin's sourcemap is read.
    pkg('node_modules/bundler', { name: 'bundler', version: '2.0.0', license: 'BSD-3-Clause' }, 'Bundler licence\n')
    write('node_modules/bundler/dist/b.min.js', 'x')
    write(
      'node_modules/bundler/dist/b.js.map',
      JSON.stringify({
        version: 3,
        sources: ['../src/own.ts', '../src/hash.ts', '../node_modules/inner/index.js', '../node_modules/@deep/inner2/a.js', '../external/zlib/inflate.js'],
        sourcesContent: ['own()', '/* Copyright (c) 2001 Hash Author */ hash()', 'inner()', 'inner2()', '/* Copyright (C) 1995 Jean-loup Gailly */ inflate()'],
      }),
    )
    pkg('node_modules/bundler/node_modules/inner', { name: 'inner', version: '9.9.9', license: 'ISC' }, 'Inner licence\n')
    pkg('node_modules/@deep/inner2', { name: '@deep/inner2', version: '1.0.0', license: 'MIT' }, 'Inner2 licence\n')
    pkg('node_modules/nolicence', { name: 'nolicence', version: '1.0.0', license: 'MIT' })
    pkg('node_modules/copyleft', { name: 'copyleft', version: '1.0.0', license: 'GPL-3.0-only' }, 'GPL text\n')
    // A prebuilt file whose sourcemap names a folder nobody has read.
    pkg('node_modules/stranger', { name: 'stranger', version: '1.0.0', license: 'MIT' }, 'Stranger licence\n')
    write('node_modules/stranger/dist/s.js', 'x')
    write('node_modules/stranger/dist/s.js.map', JSON.stringify({ version: 3, sources: ['../src/s.ts', '../vendor/thing/thing.js'] }))
    // A script with no sourcemap that nobody has read; one naming a sourcemap that isn't there.
    pkg('node_modules/unread', { name: 'unread', version: '1.0.0', license: 'MIT' }, 'Unread licence\n')
    pkg('node_modules/pointer', { name: 'pointer', version: '1.0.0', license: 'MIT' }, 'Pointer licence\n')
    write('node_modules/pointer/index.js', 'export default 1\n//# sourceMappingURL=index.js.map\n')
    // Read, no sourcemap, but someone else's copyright inside that no notice answers.
    pkg('node_modules/claimed', { name: 'claimed', version: '1.0.0', license: 'MIT' }, 'Claimed licence\n')
    write('node_modules/claimed/index.js', '/* Copyright 2019 Mystery Person */\nexport default 1\n')
    write('src/main.ts', 'x')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const base = () => [
    id('src/main.ts'),
    id('node_modules/plain/index.js'),
    `\0${id('node_modules/@scope/kit/index.js')}?commonjs-exports`,
    id('node_modules/bundler/dist/b.min.js'),
  ]

  it('lists every package a module came from, what is compiled into them, and Vite’s own helpers', () => {
    const names = shippedCode([...base(), '\0vite/preload-helper.js'], root, [], tables).packages.map((p) => [p.name, p.inside ?? ''])
    expect(names).toEqual([
      ['@deep/inner2', 'bundler'],
      ['@scope/kit', ''],
      ['bundler', ''],
      ['inner', 'bundler'],
      ['plain', ''],
      ['vite', ''],
    ])
  })

  it('finds third-party code in a package by where its sourcemap puts it, and by the copyright line that marks it', () => {
    const code = shippedCode(base(), root, [], tables)
    expect(code.problems).toEqual([])
    expect(code.parts.map((p) => [p.part.name, p.inside])).toEqual([
      ['Old hash', ['bundler']],
      ['Zlib port', ['bundler']],
    ])
    expect([...code.holders.keys()].sort()).toEqual(['Hash Author', 'Jean-loup Gailly'])
  })

  it('writes each one with its licence text: packages, the code inside them, then the other parts', () => {
    const { text, packages } = notices(base(), { appName: 'Test app', appVersion: '1.0' })
    expect(packages.map((p) => p.name)).toEqual(['@deep/inner2', '@scope/kit', 'bundler', 'inner', 'plain'])
    expect(text).toMatch(/^Test app 1\.0\nOpen-source notices\n/)
    expect(text).toContain('  plain 1.2.3: MIT')
    expect(text).toContain('  inner (compiled into bundler): ISC')
    expect(text).toContain('  Zlib port (in bundler): Zlib')
    expect(text).toContain('Copyright (C) 1995 Jean-loup Gailly and Mark Adler')
    expect(text).toContain('Copyright (c) Plain Person')
    expect(text).toContain('Inner licence')
    expect(text).toContain('  A font: OFL-1.1')
    expect(text).toContain('SIL Open Font License 1.1 text')
    expect(text.indexOf('Zlib text')).toBeGreaterThan(text.indexOf('Inner licence'))
  })

  it('fails the build on code in a sourcemap that is neither the package’s own nor listed', () => {
    expect(() => notices([id('node_modules/stranger/dist/s.js')])).toThrow(/sourcemap names "vendor\/thing\/thing\.js"/)
  })

  it('fails the build on a script with no sourcemap that nobody has read', () => {
    expect(() => notices([id('node_modules/unread/index.js')])).toThrow(/unread\/index\.js has no sourcemap/)
  })

  it('fails the build on a sourcemap that is named but missing, instead of skipping it', () => {
    expect(() => notices([id('node_modules/pointer/index.js')])).toThrow(/names a sourcemap that isn't there/)
  })

  it('fails the build on a copyright line in shipped code that no notice answers', () => {
    expect(() => notices([id('node_modules/claimed/index.js')])).toThrow(/copyright of "Mystery Person"/)
  })

  it('fails the build on a package with no licence text', () => {
    expect(() => notices([id('node_modules/nolicence/index.js')])).toThrow(/nolicence: no licence text/)
  })

  it('fails the build on a licence that is not on the list', () => {
    expect(() => notices([id('node_modules/copyleft/index.js')])).toThrow(/copyleft: licence "GPL-3\.0-only" isn't on the allowed list/)
  })

  it('fails the build on a package that is not installed and has no supplied text', () => {
    expect(() => notices([], { extraPackages: ['missing-pkg'] })).toThrow(/missing-pkg/)
  })
})

describe('the parts that are not npm packages', () => {
  it('each has an allowed licence, and its text where the licence asks for one', () => {
    for (const part of OTHER_PARTS) {
      expect(licenceAllowed(part.licence), part.name).toBe(true)
      if (['MIT', 'BSD-3-Clause', 'OFL-1.1', 'Apache-2.0'].includes(part.licence)) {
        expect(part.textFile, part.name).toBeTruthy()
        expect(readFileSync(join(ROOT, part.textFile!), 'utf8').length, part.name).toBeGreaterThan(400)
      }
    }
  })

  it('the app looks for the file the build writes', () => {
    expect(APP_NOTICES_FILE).toBe(NOTICES_FILE)
  })
})

// ---------- The website build ----------

function walk(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name
    return statSync(join(dir, path)).isDirectory() ? walk(dir, path) : [path]
  })
}

/**
 * What a sourcemap says a shipped file holds, read here with this test's own
 * code (not build/notices.ts's): for each source, the npm package it's from,
 * or the third-party folder it's in (pdf.js's `external/<name>/`, webpack's
 * runtime), and every copyright line in the sources' text.
 */
function readMap(mapFile: string) {
  const map = JSON.parse(readFileSync(mapFile, 'utf8')) as { sources: string[]; sourcesContent?: (string | null)[] }
  const packages = new Set<string>()
  const folders = new Set<string>()
  map.sources.forEach((source) => {
    const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(source)?.[1]
    if (pkg) return void packages.add(pkg)
    const path = source.replace(/^webpack:\/\/[^/]*\//, '').replace(/^(\.\.?\/)+/, '')
    if (path.startsWith('external/')) folders.add(path.split('/')[1])
    if (path.startsWith('webpack/')) folders.add('webpack')
  })
  return { packages, folders, texts: (map.sourcesContent ?? []).filter((t): t is string => typeof t === 'string') }
}

/** The first name in each copyright line with a year or (c): "Copyright 2017 Google Inc." gives "Google". */
function copyrightNames(text: string): string[] {
  return [...text.matchAll(/Copyright\s*(?:\(c\)|\(C\)|©)?\s*(\d{4}[\d\s,–-]*)?\s*([A-Z][\w&]+)/g)]
    .filter((m) => m[1] || /\(c\)|©/i.test(m[0]))
    .map((m) => m[2])
}

describe('the website build', () => {
  let out: string
  let notices: string

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'carmanah-website-'))
    // Vitest sets NODE_ENV=test, which would build React's development copy.
    const nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      await build({
        root: ROOT,
        configFile: resolve(ROOT, 'vite.config.ts'),
        mode: 'production',
        logLevel: 'error',
        build: { outDir: out, emptyOutDir: true, sourcemap: true },
      })
    } finally {
      process.env.NODE_ENV = nodeEnv
    }
    notices = readFileSync(join(out, NOTICES_FILE), 'utf8')
  }, 180_000)
  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  const listed = () =>
    new Set(
      notices
        .split('\n')
        .filter((l) => /^ {2}\S.*: \S/.test(l))
        .map((l) => l.trim().replace(/ (\d[^ ]*|\(compiled into [^)]+\))?: .*$/, '').replace(/ \d\S*$/, '')),
    )

  it('has the same Content-Security-Policy as the crew app build, but for links from any https website', async () => {
    const { contentSecurityPolicy, hostSettings, inlineScriptSources, policyOf } = await import('../build/csp')
    const { pageHosts } = await import('../src/lib/hosts')
    const html = readFileSync(join(out, 'index.html'), 'utf8')
    const hosts = pageHosts(await hostSettings('production', ROOT), { embedded: false })
    expect(policyOf(html)).toBe(contentSecurityPolicy({ hosts, inlineScripts: inlineScriptSources(html) }))
    expect(policyOf(html)).toContain(' https:;')
    // Above every script, the service worker's registration included.
    expect(html.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(html.indexOf('<script'))
    expect(html).toMatch(/<script id="vite-plugin-pwa:register-sw" src="[^"]+registerSW\.js"><\/script>/)
  })

  it('starts the page with the old-browser check, as the crew app build does', () => {
    // src/lib/browser-check.ts; the rest of it is in test/browser-check.test.ts and test/embedded-build.test.ts.
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain(`<script>${browserCheckScript(ROOT)}</script>`)
  })

  // "Share with crew" is the crew app's build only: the public test site never asks for the crew app's script.
  it('has no sharing: never asks for /crew-share.js, and has none of the stand-in', () => {
    const built = (dir: string): string[] =>
      readdirSync(join(out, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? built(join(dir, e.name)) : /\.(js|html|json|css)$/.test(e.name) ? [join(dir, e.name)] : [],
      )
    const everything = built('').map((f) => readFileSync(join(out, f), 'utf8')).join('\n')
    expect(everything).not.toContain('crew-share.js')
    // Not the loader alone: none of the sharing code (the session, the sheets) is in it either.
    for (const mark of SHARING_MARKS) expect(everything, mark).not.toContain(mark)
    for (const mark of STANDIN_MARKS) expect(everything, mark).not.toContain(mark)
  })

  // Chrome 87 and iOS 15.0 drop a whole rule over one selector they can't read
  // (test/helpers/css-floor.ts); the crew app's build is checked the same way.
  it('has no selector Chrome 87 or iOS 15.0 can’t read, in any style sheet it ships', () => {
    const sheets = walk(out).filter((f) => f.endsWith('.css'))
    expect(sheets.length).toBeGreaterThan(0)
    expect(sheets.flatMap((f) => selectorsTheFloorLacks(readFileSync(join(out, f), 'utf8')).map((x) => `${f}: ${x}`))).toEqual([])
  })

  it('has the notices file next to index.html, and the service worker keeps it offline', () => {
    expect(existsSync(join(out, NOTICES_FILE))).toBe(true)
    expect(readFileSync(join(out, 'sw.js'), 'utf8')).toContain(`"${NOTICES_FILE}"`)
  })

  it('names everything any built script is made of: every package, every third-party folder, every copyright', () => {
    const packages = new Set<string>()
    const folders = new Set<string>()
    const names = new Map<string, string>()
    const take = (read: ReturnType<typeof readMap>, where: string) => {
      read.packages.forEach((p) => packages.add(p))
      read.folders.forEach((f) => folders.add(f))
      for (const text of read.texts) for (const name of copyrightNames(text)) names.set(name, where)
    }
    // What the sourcemaps the build wrote say the scripts are made of...
    const shippedFiles = new Set<string>()
    for (const map of walk(out).filter((f) => f.endsWith('.js.map'))) {
      take(readMap(join(out, map)), map)
      const { sources } = JSON.parse(readFileSync(join(out, map), 'utf8')) as { sources: string[] }
      // The build ran outside the repo: take each package file from the repo's own node_modules.
      for (const source of sources) {
        if (source.includes('node_modules/')) shippedFiles.add(join(ROOT, 'node_modules', source.slice(source.lastIndexOf('node_modules/') + 13)))
      }
    }
    expect(shippedFiles.size).toBeGreaterThan(20)
    // ...and what each of those files is made of: its text, and its own sourcemap or its unminified twin's.
    for (const file of shippedFiles) {
      if (!existsSync(file)) continue
      const where = file.split('node_modules/').pop()!
      for (const name of copyrightNames(readFileSync(file, 'utf8'))) names.set(name, where)
      const map = [`${file}.map`, `${file.replace(/\.min(\.m?js)$/, '$1')}.map`].find((f) => existsSync(f))
      if (map) take(readMap(map), where)
    }
    for (const name of ['maplibre-gl', 'react', 'pdfjs-dist', 'earcut', 'core-js', 'jsqr']) expect(packages).toContain(name)
    expect([...folders].sort()).toEqual(['brotli', 'jbig2', 'openjpeg', 'qcms', 'webpack'])
    const inNotices = listed()
    expect([...packages].filter((name) => !inNotices.has(name))).toEqual([])
    const lower = notices.toLowerCase()
    expect([...folders].filter((folder) => !lower.includes(folder))).toEqual([])
    expect([...names].filter(([name]) => !lower.includes(name.toLowerCase())).map(([name, where]) => `${name} (${where})`)).toEqual([])
    for (const name of ['Google', 'Glyph', 'Bernie', 'Niklas', 'Devon', 'Opera']) expect([...names.keys()]).toContain(name)
  })

  it('lists every dependency in package.json and the service worker’s own packages', () => {
    const { dependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const inNotices = listed()
    for (const name of [...Object.keys(dependencies), ...WEBSITE_WORKER_PACKAGES]) expect(inNotices, name).toContain(name)
  })

  it('carries a licence text for each, and the fonts, style and symbols', () => {
    expect(notices).toContain('Licence: Apache-2.0') // pdf.js
    expect(notices).toContain('SIL OPEN FONT LICENSE')
    expect(notices).toContain('Copyright (c) 2013–2025 Denis Pushkarev (zloirock.ru)')
    expect(notices).toContain('Copyright 2021 Protomaps LLC')
    expect(notices).toContain('Copyright (c) Charles Karney')
    expect(notices).toContain('Copyright (c) 2023 Zsolt Ero')
    for (const part of OTHER_PARTS) expect(notices).toContain(`  ${part.name}: ${part.licence}`)
  })
})
