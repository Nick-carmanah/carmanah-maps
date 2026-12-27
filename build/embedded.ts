/**
 * The embedded build: the map page the Carmanah crew app ships at /maps/
 * (`npm run build:embedded` → dist-embedded/). Contract: rebuild plan §0;
 * hand-over notes: docs/crew-app-handoff.md.
 *
 * Differences from the website build (vite.config.ts):
 *  - base /maps/;
 *  - no service worker, no web app manifest, no registration script: the
 *    crew app's own sw.js caches these files, from precache-manifest.json;
 *  - <script src="/capacitor.js"> (the crew app's copy of Capacitor's core
 *    script) is the first script in index.html, so window.Capacitor exists
 *    before the app starts;
 *  - precache-manifest.json also carries what a Content-Security-Policy needs
 *    for the page's inline script (`inlineScripts`);
 *  - website-only files from public/ are left out;
 *  - remove-person.js: a small script of its own that the crew app loads from
 *    its own page to remove one person's map data (src/remove-person.ts).
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin, ResolvedConfig, Rollup } from 'vite'
import { NOTICES_FILE, shippedPackages } from './notices'

export const EMBEDDED_MODE = 'embedded'
export const EMBEDDED_BASE = '/maps/'
export const EMBEDDED_OUT_DIR = 'dist-embedded'
export const MANIFEST_NAME = 'precache-manifest.json'
export const CAPACITOR_SCRIPT = '/capacitor.js'
/** The crew app's person-removal script, next to index.html. */
export const REMOVE_PERSON_SCRIPT = 'remove-person.js'
export const REMOVE_PERSON_ENTRY = 'src/remove-person.ts'

/** In public/ for the website only: the PWA's home-screen icons (its web
 * manifest isn't in this build) and the demo fire for `?kml=test-fire.kml`. */
export const WEBSITE_ONLY_FILES = ['pwa-192.png', 'pwa-512.png', 'test-fire.kml']

export interface PrecacheEntry {
  /** What the page requests, percent-encoded the way browsers send it. */
  url: string
  /** Path inside the build folder (and inside the crew app's public/maps/). */
  path: string
  bytes: number
  sha256: string
}

export interface PrecacheManifest {
  /** Format of this file. */
  version: 1
  base: string
  /** package.json version of this app. */
  appVersion: string
  /** sha256 of every path and hash below (first 16 hex digits): changes
   * whenever any file does. */
  revision: string
  /** Total of every file's bytes. */
  bytes: number
  /**
   * One entry for each script written into index.html itself (no `src`), in
   * page order: what a Content-Security-Policy lists in `script-src` to let
   * that script run, quotes and all (`'sha256-…'`). Today there is one, the
   * script that picks Dark or Sunlight before the first paint. It changes
   * whenever that script does, so read it from here at every build.
   */
  inlineScripts: string[]
  /** Every file in the build except this manifest, sorted by path. */
  files: PrecacheEntry[]
}

/**
 * The `script-src` source for each inline script of a page, in page order:
 * `'sha256-<base64>'` of exactly the characters between its tags, which is
 * what a browser hashes. Scripts with a `src` are not inline.
 */
export function inlineScriptSources(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(([, attrs]) => !/(^|\s)src\s*=/i.test(attrs))
    .map(([, , text]) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`)
}

/** Every file under dir, as sorted `/`-separated relative paths. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) out.push(path)
    }
  }
  walk('')
  return out.sort()
}

export function precacheManifest(outDir: string, base: string, appVersion: string): PrecacheManifest {
  const files = listFiles(outDir)
    .filter((path) => path !== MANIFEST_NAME)
    .map((path): PrecacheEntry => {
      const bytes = readFileSync(join(outDir, path))
      return {
        url: new URL(path, `https://localhost${base}`).pathname,
        path,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }
    })
  const revision = createHash('sha256')
    .update(files.map((f) => `${f.path}\0${f.sha256}\n`).join(''))
    .digest('hex')
    .slice(0, 16)
  return {
    version: 1,
    base,
    appVersion,
    revision,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
    inlineScripts: inlineScriptSources(readFileSync(join(outDir, 'index.html'), 'utf8')),
    files,
  }
}

/**
 * Build src/remove-person.ts as one classic script with nothing to import, so
 * the crew app can load it from any of its pages with a plain <script src>
 * (or import() it): no map page, no signal, no module graph. Same browser
 * floor as the page itself (Vite's default target). Returns the modules in it.
 */
export async function bundleRemovePerson(root: string, outDir: string): Promise<string[]> {
  // Loaded here, not at the top: this file is also read by tests that run in
  // a browser-like environment, where Vite itself can't load.
  const { build } = await import('vite')
  const result = (await build({
    configFile: false,
    root,
    logLevel: 'warn',
    mode: 'production',
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      copyPublicDir: false,
      sourcemap: false,
      modulePreload: false,
      rollupOptions: {
        input: resolve(root, REMOVE_PERSON_ENTRY),
        output: { format: 'iife', entryFileNames: REMOVE_PERSON_SCRIPT, inlineDynamicImports: true },
      },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[]
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output)
  const written = outputs.map((o) => o.fileName)
  if (written.join() !== REMOVE_PERSON_SCRIPT) throw new Error(`${REMOVE_PERSON_SCRIPT}: expected one file, got ${written.join(', ')}`)
  return outputs.flatMap((o) => (o.type === 'chunk' ? Object.keys(o.modules) : []))
}

/** The packages in remove-person.js must already be in the notices file, which the main build wrote. */
async function buildRemovePerson(root: string, outDir: string): Promise<void> {
  const ids = await bundleRemovePerson(root, outDir)
  const notices = readFileSync(join(outDir, NOTICES_FILE), 'utf8')
  const unlisted = shippedPackages(ids, root).filter((p) => !notices.includes(`\n  ${p.name} `) && !notices.includes(`\n  ${p.name}:`))
  if (unlisted.length) throw new Error(`${REMOVE_PERSON_SCRIPT} ships ${unlisted.map((p) => p.name).join(', ')}, missing from ${NOTICES_FILE}`)
}

export function embeddedBuild(): Plugin {
  let config: ResolvedConfig
  return {
    name: 'carmanah-embedded-build',
    apply: 'build',
    configResolved(resolved) {
      config = resolved
    },
    // After Vite's own HTML work, so the address stays exactly /capacitor.js
    // (served by the crew app at its root, not under /maps/).
    transformIndexHtml: {
      order: 'post',
      handler: () => [{ tag: 'script', attrs: { src: CAPACITOR_SCRIPT }, injectTo: 'head-prepend' }],
    },
    closeBundle: {
      order: 'post',
      async handler(error?: Error) {
        // Rollup runs this even when the build failed: leave its error to be seen.
        if (error) return
        const outDir = resolve(config.root, config.build.outDir)
        for (const file of WEBSITE_ONLY_FILES) rmSync(join(outDir, file), { force: true })
        await buildRemovePerson(config.root, outDir)
        const { version } = JSON.parse(readFileSync(resolve(config.root, 'package.json'), 'utf8')) as {
          version: string
        }
        const manifest = precacheManifest(outDir, config.base, version)
        writeFileSync(join(outDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n')
        config.logger.info(
          `\n${MANIFEST_NAME}: ${manifest.files.length} files, ` +
            `${(manifest.bytes / 1024 / 1024).toFixed(2)} MB, revision ${manifest.revision}` +
            `\nindex.html has ${manifest.inlineScripts.length} inline script(s); for a Content-Security-Policy, script-src: ` +
            (manifest.inlineScripts.join(' ') || '(none)'),
        )
      },
    },
  }
}
