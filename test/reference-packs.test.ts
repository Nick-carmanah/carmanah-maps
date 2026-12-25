// @vitest-environment jsdom
/**
 * Every built-in pack on THIS machine (docs/built-in-layers.md): each index
 * under public/reference/ must be valid, list every pack file beside it, and
 * every pack must load. That covers the committed index, the synthetic
 * sample, and public/reference/local/ when this machine has one, so real
 * packs that aren't in the repo are checked where they live, by `npm test`,
 * before a build ships them.
 *
 * And the rule that keeps real packs out of the public repo and the public
 * website: outside local/, public/reference/ holds an index with no packs
 * and the synthetic sample, nothing else, and git ignores local/.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMMITTED_FILES,
  COMMITTED_INDEX,
  committedReferenceProblems,
  LOCAL_INDEX,
  REFERENCE_DIR,
  SAMPLE_INDEX,
} from '../build/reference'
import { parseKmlBytes } from '../src/lib/kml'
import { parseReferenceIndex, toReferenceFeatures } from '../src/lib/reference-layers'

const ROOT = join(__dirname, '..')
const DIR = join(ROOT, 'public', REFERENCE_DIR)
const present = [COMMITTED_INDEX, LOCAL_INDEX, SAMPLE_INDEX].filter((index) => existsSync(join(DIR, index)))

/** `git <args>` in this checkout: its output, or null when git says no (or this isn't a checkout). */
function git(...args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}
const inGit = git('rev-parse', '--is-inside-work-tree')?.trim() === 'true'

describe('real packs stay out of the public repo and the public website', () => {
  it('has only the empty index and the sample pack in the public part of public/reference/', () => {
    // What the build itself refuses to run without (build/reference.ts).
    expect(committedReferenceProblems(join(ROOT, 'public'))).toEqual([])
  })

  it('lists no pack in the committed index', () => {
    expect(JSON.parse(readFileSync(join(DIR, COMMITTED_INDEX), 'utf8'))).toEqual({ version: 1, packs: [] })
  })

  it('keeps the sample pack invented: a credit that says so, and only 555 phone numbers', () => {
    const index = JSON.parse(readFileSync(join(DIR, SAMPLE_INDEX), 'utf8')) as { packs: { credit?: string }[] }
    expect(index.packs).toHaveLength(1)
    expect(index.packs[0].credit).toMatch(/^Invented sample data/)
    const kml = readFileSync(join(DIR, 'sample/sample-medical-centres.kml'), 'utf8')
    const phones = kml.match(/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/g) ?? []
    expect(phones.length).toBeGreaterThan(0)
    expect(phones.filter((n) => !/^\d{3}[-. ]555[-. ]/.test(n))).toEqual([])
  })

  it('has .gitignore cover public/reference/local/', () => {
    const ignored = readFileSync(join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/)
    expect(ignored).toContain('public/reference/local/')
  })

  // The PR check runs in a git checkout; a copy of the source without .git can't ask git.
  it.runIf(inGit || !!process.env.CI)('has git ignore every file under local/, and track nothing there', () => {
    expect(inGit).toBe(true)
    // `git check-ignore -q` succeeds only for an ignored path, so `git add -A` can't pick these up.
    for (const file of ['index.json', 'Any pack .kml', 'deeper/x.kml']) {
      expect(git('check-ignore', '-q', `public/${REFERENCE_DIR}/local/${file}`), file).not.toBeNull()
    }
    // .gitignore doesn't hide a file that is already tracked: the repo must track exactly these.
    const tracked = (git('ls-files', '-z', `public/${REFERENCE_DIR}`) ?? '').split('\0').filter(Boolean)
    expect(tracked.sort()).toEqual(COMMITTED_FILES.map((f) => `public/${REFERENCE_DIR}/${f}`).sort())
  })
})

describe('built-in layer files in this checkout', () => {
  it('has the committed index and the sample pack', () => {
    expect(present).toContain(COMMITTED_INDEX)
    expect(present).toContain(SAMPLE_INDEX)
  })

  for (const index of present) {
    describe(index, () => {
      const folder = dirname(join(DIR, index))
      const { packs, problems } = parseReferenceIndex(JSON.parse(readFileSync(join(DIR, index), 'utf8')), '/reference/')

      it('is a valid index', () => {
        expect(problems).toEqual([])
      })

      it('lists every .kml file in its folder, and only files that are there', () => {
        const onDisk = readdirSync(folder).filter((name) => /\.kml$/i.test(name))
        expect(packs.map((p) => p.file).sort()).toEqual(onDisk.sort())
      })

      for (const pack of packs) {
        it(`${pack.id}: loads, and every pin has a name and a place`, () => {
          const bytes = new Uint8Array(readFileSync(join(folder, pack.file)))
          const pins = toReferenceFeatures(pack, parseKmlBytes(bytes, { fileName: pack.file, format: 'kml' }).features)
          expect(pins.length).toBeGreaterThan(0)
          if (pack.pins !== undefined) expect(pins.length, '"pins" in the index').toBe(pack.pins)
          for (const pin of pins) {
            expect(pin.name).not.toBe('')
            expect(pin.name).toBe(pin.name.trim())
            const [lng, lat] = pin.coordinates
            expect(Math.abs(lng)).toBeLessThanOrEqual(180)
            expect(Math.abs(lat)).toBeLessThanOrEqual(90)
          }
        })
      }
    })
  }
})
