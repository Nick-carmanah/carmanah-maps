/**
 * The crew app runs on iOS 15 and up, whose Safari can't be tried here. What
 * is known to break on it must not get into src/.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('iOS 15', () => {
  it('looks at the source', () => expect(files.length).toBeGreaterThan(50))

  // Safari before 16.4 throws on it when the file loads: a blank page.
  it('no regex lookbehind', () => {
    expect(found(/\.[cm]?[jt]sx?$/, /\(\?<[=!]/)).toEqual([])
  })

  // :has() needs 15.4, dvh/svh/lvh 15.4, container queries 16.0. They fail
  // quietly, so use something older, or give a fallback and allow it here.
  it('no newer CSS without a fallback', () => {
    expect(found(/\.css$/, /:has\(|@container|\d[dsl]v[hw]\b/)).toEqual([])
  })
})
