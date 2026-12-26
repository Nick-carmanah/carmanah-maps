/**
 * The crew app runs on iOS 15 and up, whose Safari can't be tried here. What
 * is known to break on it must not get into src/.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { last, newId } from '../src/lib/compat'
import { fillIn } from '../src/lib/old-safari'

const root = join(import.meta.dirname, '..', 'src')
const files = readdirSync(root, { recursive: true, encoding: 'utf8' })

const found = (extension: RegExp, pattern: RegExp) =>
  files
    .filter((f) => extension.test(f))
    .flatMap((f) =>
      readFileSync(join(root, f), 'utf8')
        .split('\n')
        .flatMap((line, i) => (pattern.test(line) ? [`src/${f}:${i + 1}: ${line.trim()}`] : [])),
    )

describe('src/lib/compat.ts', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('makes random ids where crypto.randomUUID is missing', () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const ids = Array.from({ length: 500 }, newId)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(new Set(ids).size).toBe(500)
  })

  it('uses the browser’s own where there is one', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'its-own' })
    expect(newId()).toBe('its-own')
  })

  it('last of a list, or nothing', () => {
    expect(last([1, 2, 3])).toBe(3)
    expect(last([])).toBeUndefined()
  })
})

describe('src/lib/old-safari.ts', () => {
  // As text in a page of its own, the way the map's workers get it.
  const run = (code: string) =>
    runInNewContext(`delete Object.hasOwn; delete Array.prototype.at; delete String.prototype.at
      delete Object.getPrototypeOf(Int8Array.prototype).at; delete Array.prototype.toReversed;
      ${code}`) as unknown

  it('gives the packages what iOS 15 lacks', () => {
    expect(() => run(`Object.hasOwn({ a: 1 }, 'a')`)).toThrow()
    const got = run(`(${fillIn.toString()})()
      const list = [1, 2, 3], keys = []
      for (const k in list) keys.push(k)
      JSON.stringify([Object.hasOwn({ a: 1 }, 'a'), Object.hasOwn({}, 'toString'), list.at(-1), list.at(0),
        list.at(9) === undefined, 'abc'.at(-2), new Uint8Array([7, 8]).at(-1), list.toReversed(), list, keys])`)
    expect(JSON.parse(got as string)).toEqual([true, false, 3, 1, true, 'b', 8, [3, 2, 1], [1, 2, 3], ['0', '1', '2']])
  })

  it('leaves the browser’s own alone', () => {
    const before = [Object.hasOwn, Array.prototype.at, String.prototype.at]
    fillIn()
    expect([Object.hasOwn, Array.prototype.at, String.prototype.at]).toEqual(before)
  })
})

describe('iOS 15', () => {
  it('looks at the source', () => expect(files.length).toBeGreaterThan(50))

  // Safari before 16.4 throws on it when the file loads: a blank page.
  it('no regex lookbehind', () => {
    expect(found(/\.[cm]?[jt]sx?$/, /\(\?<[=!]/)).toEqual([])
  })

  // From 15.4 or later. src/lib/compat.ts has newId() and last() instead.
  // A canvas's roundRect (16.0) threw while the map's symbols were being
  // drawn; they are drawn from path data now (src/lib/symbol-set/draw.ts).
  it('no JavaScript it doesn’t have', () => {
    const newer =
      /randomUUID|\.at\(|Object\.(hasOwn|groupBy)|\.findLast|\.to(Sorted|Reversed|Spliced)\(|AbortSignal\.(timeout|any)|\.throwIfAborted\(|canParse|withResolvers|fromAsync|\.roundRect\(/
    expect(found(/\.[cm]?[jt]sx?$/, newer).filter((f) => !/^src\/lib\/(compat|old-safari)\.ts/.test(f))).toEqual([])
  })

  // :has() needs 15.4, dvh/svh/lvh 15.4, container queries 16.0. They fail
  // quietly, so use something older, or give a fallback and allow it here.
  it('no newer CSS without a fallback', () => {
    expect(found(/\.css$/, /:has\(|@container|\d[dsl]v[hw]\b/)).toEqual([])
  })

  // color-mix() needs 16.2, light-dark() 17.5, relative colours 16.4, nesting
  // 16.5, @layer 15.4. The two looks are plain variables (src/theme.css).
  it('no newer CSS colour functions, nesting or layers', () => {
    expect(found(/\.css$/, /color-mix\(|light-dark\(|\bok(lab|lch)\(|\b(rgb|hsl)a?\(from |^\s*&|@layer\b|@scope\b/)).toEqual([])
  })
})
