/**
 * Built-in (reference) layers at build time. Folder layout, index format and
 * how to add a pack: docs/built-in-layers.md. The app side is
 * src/lib/reference-layers.ts.
 *
 * Packs are plain files under public/reference/, and Vite copies that folder
 * into every build as it is. This plugin decides what a build may ship:
 *
 *  - The real packs (the medical centres) are for the crew app only. They
 *    live in public/reference/local/, which is not in the repo, and only the
 *    crew app's build (`npm run build:embedded`) on a machine that has that
 *    folder ships them. The website build never does: the folder is taken
 *    out of its output even when the machine has it. The dev server shows
 *    them, so a pack can be looked at before it ships.
 *  - The rest of public/reference/ is in the public repo, so it may hold
 *    only an index that lists no packs and the synthetic sample pack. Any
 *    other file there stops the build (and the dev server), so the website
 *    built from the repo can't carry a real pack.
 *  - The sample pack is for the dev server and for builds made with
 *    REFERENCE_SAMPLE=1.
 *  - It tells the app which index files this build has
 *    (`__REFERENCE_INDEXES__`), so the app never asks for one that isn't
 *    there.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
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

/**
 * Every file the repo holds under public/reference/. Nothing else may be
 * there outside local/: the repo and the website built from it are public.
 * Adding a pack to this list publishes it, so only do that on purpose.
 */
export const COMMITTED_FILES: readonly string[] = [
  COMMITTED_INDEX,
  SAMPLE_INDEX,
  `${SAMPLE_DIR}/sample-medical-centres.kml`,
]

/** Files an operating system drops into folders by itself. */
const OS_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

/** Set to 1 to keep the sample pack in a build (for testing a real build). */
export const SAMPLE_ENV = 'REFERENCE_SAMPLE'

/** The dev server always shows the sample; a build only when asked. */
export function sampleWanted(command: 'serve' | 'build', env: NodeJS.ProcessEnv = process.env): boolean {
  return command === 'serve' || env[SAMPLE_ENV] === '1'
}

/** Local packs: the dev server shows them; of the builds, only the crew app's ships them. */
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

function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name
    if (statSync(join(dir, path)).isDirectory()) return filesUnder(dir, path)
    return OS_FILES.has(name) ? [] : [path]
  })
}

/**
 * What is wrong with the public part of `<publicDir>/reference/` (everything
 * outside local/): a file that isn't one of COMMITTED_FILES, or a committed
 * index that lists a pack. Empty when all is well.
 */
export function committedReferenceProblems(publicDir: string): string[] {
  const dir = join(publicDir, REFERENCE_DIR)
  if (!existsSync(dir)) return []
  const problems = filesUnder(dir)
    .filter((file) => !file.startsWith(`${LOCAL_DIR}/`) && !COMMITTED_FILES.includes(file))
    .sort()
    .map(
      (file) =>
        `public/${REFERENCE_DIR}/${file} must not be here: this folder is public. ` +
        `A pack goes in public/${REFERENCE_DIR}/${LOCAL_DIR}/`,
    )
  const index = join(dir, COMMITTED_INDEX)
  if (existsSync(index)) {
    let packs: unknown
    try {
      packs = (JSON.parse(readFileSync(index, 'utf8')) as { packs?: unknown }).packs
    } catch {
      packs = undefined
    }
    if (!Array.isArray(packs)) problems.push(`public/${REFERENCE_DIR}/${COMMITTED_INDEX} is not a built-in layers index`)
    else if (packs.length) {
      problems.push(
        `public/${REFERENCE_DIR}/${COMMITTED_INDEX} must list no packs: it is public. ` +
          `List a pack in public/${REFERENCE_DIR}/${LOCAL_INDEX}`,
      )
    }
  }
  return problems
}

export function referencePacks(): Plugin {
  let config: ResolvedConfig
  let withLocal = false
  let withSample = false
  return {
    name: 'carmanah-reference-packs',
    config(userConfig, { command, mode }) {
      withLocal = localWanted(command, mode)
      withSample = sampleWanted(command)
      const root = resolve(userConfig.root ?? process.cwd())
      const publicDir = resolve(root, typeof userConfig.publicDir === 'string' ? userConfig.publicDir : 'public')
      const problems = committedReferenceProblems(publicDir)
      if (problems.length) {
        throw new Error(`Built-in layers (docs/built-in-layers.md):\n- ${problems.join('\n- ')}`)
      }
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
      const outDir = resolve(config.root, config.build.outDir)
      if (!withLocal) rmSync(join(outDir, REFERENCE_DIR, LOCAL_DIR), { recursive: true, force: true })
      if (!withSample) rmSync(join(outDir, REFERENCE_DIR, SAMPLE_DIR), { recursive: true, force: true })
    },
  }
}
