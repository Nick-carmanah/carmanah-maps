// @vitest-environment jsdom
/**
 * Every built-in pack on THIS machine (docs/built-in-layers.md): each index
 * under public/reference/ must be valid, list every pack file beside it, and
 * every pack must load. That covers the committed index, the synthetic
 * sample, and public/reference/local/ when this machine has one, so real
 * packs that aren't in the repo are checked where they live, by `npm test`,
 * before a build ships them.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMITTED_INDEX, LOCAL_INDEX, REFERENCE_DIR, SAMPLE_INDEX } from '../build/reference'
import { parseKmlBytes } from '../src/lib/kml'
import { parseReferenceIndex, toReferenceFeatures } from '../src/lib/reference-layers'

const ROOT = join(__dirname, '..')
const DIR = join(ROOT, 'public', REFERENCE_DIR)
const present = [COMMITTED_INDEX, LOCAL_INDEX, SAMPLE_INDEX].filter((index) => existsSync(join(DIR, index)))

describe('built-in layer files in this checkout', () => {
  it('has the committed index and the sample pack', () => {
    expect(present).toContain(COMMITTED_INDEX)
    expect(present).toContain(SAMPLE_INDEX)
  })

  it('keeps public/reference/local/ out of the repo', () => {
    const ignored = readFileSync(join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/)
    expect(ignored).toContain('public/reference/local/')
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
