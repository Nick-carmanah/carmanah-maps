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
  shippedPackages,
  type OtherPart,
} from '../build/notices'
import { browserCheckScript } from '../build/browser-check'
import { NOTICES_FILE as APP_NOTICES_FILE } from '../src/components/AboutSettings'
import { WEBSITE_WORKER_PACKAGES } from '../vite.config'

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

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'carmanah-notices-'))
    write('fonts/OFL.txt', 'SIL Open Font License 1.1 text\n')
    pkg('node_modules/plain', { name: 'plain', version: '1.2.3', license: 'MIT' }, 'Copyright (c) Plain Person\nMIT text\n')
    pkg('node_modules/@scope/kit', { name: '@scope/kit', version: '0.1.0', license: '(MIT OR Apache-2.0)' }, 'Kit licence\n')
    // A prebuilt file with two packages compiled in; only the minified one is imported.
    pkg('node_modules/bundler', { name: 'bundler', version: '2.0.0', license: 'BSD-3-Clause' }, 'Bundler licence\n')
    write('node_modules/bundler/dist/b.min.js', 'x')
    write(
      'node_modules/bundler/dist/b.js.map',
      JSON.stringify({ version: 3, sources: ['../src/own.ts', '../node_modules/inner/index.js', '../node_modules/@deep/inner2/a.js'] }),
    )
    pkg('node_modules/bundler/node_modules/inner', { name: 'inner', version: '9.9.9', license: 'ISC' }, 'Inner licence\n')
    pkg('node_modules/@deep/inner2', { name: '@deep/inner2', version: '1.0.0', license: 'MIT' }, 'Inner2 licence\n')
    pkg('node_modules/nolicence', { name: 'nolicence', version: '1.0.0', license: 'MIT' })
    pkg('node_modules/copyleft', { name: 'copyleft', version: '1.0.0', license: 'GPL-3.0-only' }, 'GPL text\n')
    write('src/main.ts', 'x')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const base = () => [
    id('src/main.ts'),
    id('node_modules/plain/index.js'),
    `\0${id('node_modules/@scope/kit/index.js')}?commonjs-exports`,
    id('node_modules/bundler/dist/b.min.js'),
    '\0vite/preload-helper.js',
  ]

  it('lists every package a module came from, and what is compiled into them', () => {
    const names = shippedPackages(base(), root).map((p) => [p.name, p.inside ?? ''])
    expect(names).toEqual([
      ['@deep/inner2', 'bundler'],
      ['@scope/kit', ''],
      ['bundler', ''],
      ['inner', 'bundler'],
      ['plain', ''],
      ['vite', ''],
    ])
  })

  it('writes each one with its licence text, then the other parts', () => {
    // vite isn't installed in the made-up root: give its text through the extra parts instead.
    const ids = base().filter((i) => !i.startsWith('\0vite'))
    const { text, packages } = buildNotices({ appName: 'Test app', appVersion: '1.0', moduleIds: ids, root, otherParts: parts })
    expect(packages.map((p) => p.name)).toEqual(['@deep/inner2', '@scope/kit', 'bundler', 'inner', 'plain'])
    expect(text).toMatch(/^Test app 1\.0\nOpen-source notices\n/)
    expect(text).toContain('  plain 1.2.3: MIT')
    expect(text).toContain('  inner (compiled into bundler): ISC')
    expect(text).toContain('Copyright (c) Plain Person')
    expect(text).toContain('Inner licence')
    expect(text).toContain('  A font: OFL-1.1')
    expect(text).toContain('SIL Open Font License 1.1 text')
  })

  it('fails the build on a package with no licence text', () => {
    expect(() =>
      buildNotices({ appName: 'T', appVersion: '1', moduleIds: [id('node_modules/nolicence/index.js')], root, otherParts: parts }),
    ).toThrow(/nolicence: no licence text/)
  })

  it('fails the build on a licence that is not on the list', () => {
    expect(() =>
      buildNotices({ appName: 'T', appVersion: '1', moduleIds: [id('node_modules/copyleft/index.js')], root, otherParts: parts }),
    ).toThrow(/copyleft: licence "GPL-3\.0-only" isn't on the allowed list/)
  })

  it('fails the build on a package that is not installed and has no supplied text', () => {
    expect(() =>
      buildNotices({ appName: 'T', appVersion: '1', moduleIds: [], root, otherParts: parts, extraPackages: ['missing-pkg'] }),
    ).toThrow(/missing-pkg/)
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

/** Package names in a sourcemap's sources, with the folder each resolves to. */
function packagesInMap(mapFile: string): string[] {
  const { sources } = JSON.parse(readFileSync(mapFile, 'utf8')) as { sources: string[] }
  return sources.map((s) => packageOfPath(s)?.name).filter((n): n is string => !!n)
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

  it('starts the page with the old-browser check, as the crew app build does', () => {
    // src/lib/browser-check.ts; the rest of it is in test/browser-check.test.ts and test/embedded-build.test.ts.
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain(`<script>${browserCheckScript(ROOT)}</script>`)
  })

  it('has the notices file next to index.html, and the service worker keeps it offline', () => {
    expect(existsSync(join(out, NOTICES_FILE))).toBe(true)
    expect(readFileSync(join(out, 'sw.js'), 'utf8')).toContain(`"${NOTICES_FILE}"`)
  })

  it('lists every package any built script came from, and what is compiled into them', () => {
    const maps = walk(out).filter((f) => f.endsWith('.js.map'))
    expect(maps.length).toBeGreaterThan(1)
    const shipped = new Set<string>()
    for (const map of maps) {
      for (const name of packagesInMap(join(out, map))) shipped.add(name)
    }
    // Prebuilt files with other packages compiled in carry sourcemaps of their own.
    const prebuilt = [
      'node_modules/maplibre-gl/dist/maplibre-gl.js.map',
      'node_modules/pdfjs-dist/legacy/build/pdf.mjs.map',
      'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs.map',
    ]
    for (const map of prebuilt) for (const name of packagesInMap(join(ROOT, map))) shipped.add(name)
    for (const name of ['maplibre-gl', 'react', 'react-dom', 'pdfjs-dist', 'earcut', 'core-js']) expect(shipped).toContain(name)
    const inNotices = listed()
    const missing = [...shipped].filter((name) => !inNotices.has(name) && !(name === 'tslib' && inNotices.has('tslib')))
    expect(missing).toEqual([])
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
