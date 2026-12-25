/**
 * Built-in (reference) layers at build time. Folder layout, index format and
 * how to add a pack: docs/built-in-layers.md. The app side is
 * src/lib/reference-layers.ts.
 *
 * Packs are plain files under public/reference/, and Vite copies that folder
 * into every build as it is. This plugin decides what else a build ships:
 *
 *  - The committed packs (public/reference/index.json and the files it
 *    lists: the medical centres) are in every build, website and crew app.
 *  - Private packs live in public/reference/local/, which is not in the
 *    repo. Only the crew app's build (`npm run build:embedded`) on a machine
 *    that has that folder ships them. The website is public, so its build
 *    never does: the folder is taken out of its output even when the machine
 *    has it. The dev server shows them, so a pack can be looked at first.
 *  - The synthetic sample pack (invented places, for tests) is only in a
 *    dev server or build started with REFERENCE_SAMPLE=1.
 *  - It tells the app which index files this build has
 *    (`__REFERENCE_INDEXES__`), so the app never asks for one that isn't
 *    there.
 */
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import { EMBEDDED_MODE } from './embedded'

/** Folder under public/ (and under the build's base path). */
export const REFERENCE_DIR = 'reference'

/** The three places an index can be, relative to REFERENCE_DIR, in the order
 * the app merges them (a later pack replaces an earlier one with the same id). */
export const COMMITTED_INDEX = 'index.json'
export const LOCAL_INDEX = 'local/index.json'
export const SAMPLE_INDEX = 'sample/index.json'
export const LOCAL_DIR = 'local'
export const SAMPLE_DIR = 'sample'

/** Set to 1 to have the sample pack on the dev server or in a build (for testing). */
export const SAMPLE_ENV = 'REFERENCE_SAMPLE'

/** The sample's invented places never sit beside the real ones unless asked for. */
export function sampleWanted(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SAMPLE_ENV] === '1'
}

/** Private packs: the dev server shows them; of the builds, only the crew app's ships them. */
export function localWanted(command: 'serve' | 'build', mode: string): boolean {
  return command === 'serve' || mode === EMBEDDED_MODE
}

/** The index files this build has under `<publicDir>/reference/`, in merge order. */
export function referenceIndexes(publicDir: string, want: { local: boolean; sample: boolean }): string[] {
  const dir = join(publicDir, REFERENCE_DIR)
  return [COMMITTED_INDEX, ...(want.local ? [LOCAL_INDEX] : []), ...(want.sample ? [SAMPLE_INDEX] : [])].filter(
    (index) => existsSync(join(dir, index)),
  )
}

/** Take out of a build's output the packs this build doesn't ship (Vite copies all of public/). */
export function trimReferenceOutput(outDir: string, want: { local: boolean; sample: boolean }): void {
  if (!want.local) rmSync(join(outDir, REFERENCE_DIR, LOCAL_DIR), { recursive: true, force: true })
  if (!want.sample) rmSync(join(outDir, REFERENCE_DIR, SAMPLE_DIR), { recursive: true, force: true })
}

export function referencePacks(): Plugin {
  let config: ResolvedConfig
  let withLocal = false
  let withSample = false
  return {
    name: 'carmanah-reference-packs',
    config(userConfig, { command, mode }) {
      withLocal = localWanted(command, mode)
      withSample = sampleWanted()
      const root = resolve(userConfig.root ?? process.cwd())
      const publicDir = resolve(root, typeof userConfig.publicDir === 'string' ? userConfig.publicDir : 'public')
      const indexes = referenceIndexes(publicDir, { local: withLocal, sample: withSample })
      return { define: { __REFERENCE_INDEXES__: JSON.stringify(indexes) } }
    },
    configResolved(resolved) {
      config = resolved
    },
    // Vite has copied public/ by now; the service worker's file list
    // (vite-plugin-pwa) and precache-manifest.json (build/embedded.ts) are
    // both made later, in closeBundle, so neither lists what is removed here.
    writeBundle() {
      trimReferenceOutput(resolve(config.root, config.build.outDir), { local: withLocal, sample: withSample })
    },
  }
}
