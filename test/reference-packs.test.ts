// @vitest-environment jsdom
/**
 * Every built-in pack on THIS machine (docs/built-in-layers.md): each index
 * under public/reference/ must be valid, list every pack file beside it, and
 * every pack must load. That covers the committed index (the medical centre
 * packs), the synthetic sample, and public/reference/local/ when this
 * machine has one, so a pack being tried there (not in the repo, and in no
 * build) is checked where it lives, by `npm test`, as the dev server shows it.
 *
 * Also: what the committed medical centre packs are, and that the local
 * folder can't be committed by accident.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMITTED_INDEX, LOCAL_INDEX, REFERENCE_DIR, SAMPLE_INDEX } from '../build/reference'
import { parseKmlBytes } from '../src/lib/kml'
import { parseReferenceIndex, toReferenceFeatures } from '../src/lib/reference-layers'
import { referenceGeoJSON } from '../src/map/reference-layers'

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

describe('the medical centre packs that ship with every build', () => {
  const { packs, problems } = parseReferenceIndex(
    JSON.parse(readFileSync(join(DIR, COMMITTED_INDEX), 'utf8')),
    '/reference/',
  )

  it('are the five fire centres, one group, as of October 2024, with no credit line', () => {
    expect(problems).toEqual([])
    expect(packs.map((p) => [p.id, p.title, p.file, p.pins])).toEqual([
      ['medical-cariboo', 'Cariboo Fire Centre', 'medical-cariboo.kml', 8],
      ['medical-coastal', 'Coastal Fire Centre', 'medical-coastal.kml', 31],
      ['medical-kamloops', 'Kamloops Fire Centre', 'medical-kamloops.kml', 23],
      ['medical-northwest', 'Northwest Fire Centre', 'medical-northwest.kml', 13],
      ['medical-southeast', 'Southeast Fire Centre', 'medical-southeast.kml', 17],
    ])
    for (const pack of packs) {
      expect(pack.group, pack.id).toBe('Medical centres')
      expect(pack.asOf, pack.id).toBe('2024-10')
      expect(pack.credit, pack.id).toBeUndefined()
    }
  })

  it('have 92 pins in all, every one drawn with the medical symbol', () => {
    const pins = packs.flatMap((pack) => {
      const bytes = new Uint8Array(readFileSync(join(DIR, pack.file)))
      return toReferenceFeatures(pack, parseKmlBytes(bytes, { fileName: pack.file, format: 'kml' }).features)
    })
    expect(pins).toHaveLength(92)
    expect(new Set(pins.map((p) => p.id)).size).toBe(92)
    const drawn = referenceGeoJSON(pins).features
    expect(drawn).toHaveLength(92)
    expect(drawn.filter((f) => f.properties?.symbol !== 'medical')).toEqual([])
  })

  it('are the files Avenza exported, untouched: its first-aid icon is what makes a pin medical', () => {
    for (const pack of packs) {
      const bytes = new Uint8Array(readFileSync(join(DIR, pack.file)))
      // Read without the index's symbol: the pins are medical from the file alone.
      const bare = toReferenceFeatures(
        { ...pack, symbol: undefined },
        parseKmlBytes(bytes, { fileName: pack.file, format: 'kml' }).features,
      )
      expect(referenceGeoJSON(bare).features.filter((f) => f.properties?.symbol !== 'medical'), pack.id).toEqual([])
    }
  })
})

describe('private packs stay out of the repo', () => {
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
    // .gitignore doesn't hide a file that is already tracked.
    const tracked = (git('ls-files', '-z', `public/${REFERENCE_DIR}/local`) ?? '').split('\0').filter(Boolean)
    expect(tracked).toEqual([])
  })
})

describe('the sample pack', () => {
  it('stays invented: a credit that says so, and only 555 phone numbers', () => {
    const index = JSON.parse(readFileSync(join(DIR, SAMPLE_INDEX), 'utf8')) as { packs: { credit?: string }[] }
    expect(index.packs).toHaveLength(1)
    expect(index.packs[0].credit).toMatch(/^Invented sample data/)
    const kml = readFileSync(join(DIR, 'sample/sample-medical-centres.kml'), 'utf8')
    const phones = kml.match(/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/g) ?? []
    expect(phones.length).toBeGreaterThan(0)
    expect(phones.filter((n) => !/^\d{3}[-. ]555[-. ]/.test(n))).toEqual([])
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
