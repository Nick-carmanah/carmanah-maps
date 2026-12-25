/**
 * Built-in (reference) layers at build time. Folder layout, index format and
 * how to add a pack: docs/built-in-layers.md. The app side is
 * src/lib/reference-layers.ts.
 *
 * Packs are plain files under public/reference/, so Vite copies them into
 * every build as they are. This plugin does the two things that depend on
 * the machine and the kind of build:
 *
 *  - It tells the app which index files this build has
 *    (`__REFERENCE_INDEXES__`), so the app never asks for one that isn't
 *    there. public/reference/local/ is not in the repo: a build made where
 *    that folder exists ships its packs, a build made anywhere else (CI, the
 *    public test site) has none and asks for nothing.
 *  - It leaves the synthetic sample pack out of real builds. The sample is
 *    for the dev server and for builds made with REFERENCE_SAMPLE=1.
 */
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'

/** Folder under public/ (and under the build's base path). */
export const REFERENCE_DIR = 'reference'

/** The three places an index can be, relative to REFERENCE_DIR, in the order
 * the app merges them (a later pack replaces an earlier one with the same id). */
export const COMMITTED_INDEX = 'index.json'
export const LOCAL_INDEX = 'local/index.json'
export const SAMPLE_INDEX = 'sample/index.json'
export const SAMPLE_DIR = 'sample'

/** Set to 1 to keep the sample pack in a build (for testing a real build). */
export const SAMPLE_ENV = 'REFERENCE_SAMPLE'

/** The dev server always shows the sample; a build only when asked. */
export function sampleWanted(command: 'serve' | 'build', env: NodeJS.ProcessEnv = process.env): boolean {
  return command === 'serve' || env[SAMPLE_ENV] === '1'
}

/** The index files that exist under `<publicDir>/reference/`, in merge order. */
export function referenceIndexes(publicDir: string, withSample: boolean): string[] {
  const dir = join(publicDir, REFERENCE_DIR)
  return [COMMITTED_INDEX, LOCAL_INDEX, ...(withSample ? [SAMPLE_INDEX] : [])].filter((index) =>
    existsSync(join(dir, index)),
  )
}

export function referencePacks(): Plugin {
  let config: ResolvedConfig
  let withSample = false
  return {
    name: 'carmanah-reference-packs',
    config(userConfig, { command }) {
      withSample = sampleWanted(command)
      const root = resolve(userConfig.root ?? process.cwd())
      const publicDir = resolve(root, typeof userConfig.publicDir === 'string' ? userConfig.publicDir : 'public')
      return { define: { __REFERENCE_INDEXES__: JSON.stringify(referenceIndexes(publicDir, withSample)) } }
    },
    configResolved(resolved) {
      config = resolved
    },
    // Vite has copied public/ by now; the service worker's file list
    // (vite-plugin-pwa) and precache-manifest.json (build/embedded.ts) are
    // both made later, in closeBundle, so neither lists the sample.
    writeBundle() {
      if (withSample) return
      const outDir = resolve(config.root, config.build.outDir)
      rmSync(join(outDir, REFERENCE_DIR, SAMPLE_DIR), { recursive: true, force: true })
    },
  }
}
