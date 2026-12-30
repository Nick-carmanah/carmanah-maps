/**
 * The scripts Node runs directly (`node scripts/...`: npm run packs:*, the
 * daily fire data job, the satellite build) are TypeScript that Node only
 * strips of its types. Syntax that needs compiling (a constructor parameter
 * property, an enum, a namespace) passes every Vitest test, since Vitest
 * compiles fully, and the type-check, unless `erasableSyntaxOnly` is on, yet
 * stops the script before it starts. So does an import Node can't find
 * as written (no `.ts` on the end).
 *
 * tsconfig.node.json (erasableSyntaxOnly) covers scripts/packs, feeds and
 * heat in the build's type-check; scripts/imagery has its own tsconfig with
 * the same option, but needs its own packages, which CI doesn't install.
 * This test reads every one of these files, and every file they import
 * from the repo, the way Node does.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')
const FOLDERS = ['scripts/packs', 'scripts/feeds', 'scripts/heat', 'scripts/imagery', 'scripts/imagery/lib', 'scripts/policy-run']

const tsIn = (dir: string) =>
  readdirSync(join(ROOT, dir))
    .filter((n) => n.endsWith('.ts') && statSync(join(ROOT, dir, n)).isFile())
    .map((n) => join(ROOT, dir, n))

/** Relative imports in a file (static, re-exports, side-effect and dynamic), as written. */
function importsOf(code: string): string[] {
  const out: string[] = []
  for (const m of code.matchAll(/(?:^|[\s;])(?:import|export)\s[^'";]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|(?:^|[\s;])import\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm)) {
    out.push(m[1] ?? m[2] ?? m[3])
  }
  return out
}

describe('scripts Node runs directly', () => {
  it('are erasable TypeScript, as is every file of the repo they import, and every import is found as written', () => {
    const seen = new Set<string>()
    const problems: string[] = []
    const queue = FOLDERS.flatMap(tsIn)
    const quiet = process.emitWarning
    // stripTypeScriptTypes warns that it is experimental: not a problem here.
    process.emitWarning = () => {}
    try {
      while (queue.length) {
        const file = queue.pop()!
        if (seen.has(file)) continue
        seen.add(file)
        const code = readFileSync(file, 'utf8')
        const name = relative(ROOT, file)
        try {
          stripTypeScriptTypes(code, { mode: 'strip' })
        } catch (err) {
          problems.push(`${name}: ${(err as Error).message.split('\n')[0]}`)
        }
        for (const spec of importsOf(code)) {
          const target = resolve(dirname(file), spec)
          if (!existsSync(target)) problems.push(`${name}: imports ${spec}, which Node can't find as written`)
          else if (target.endsWith('.ts')) queue.push(target)
        }
      }
    } finally {
      process.emitWarning = quiet
    }
    expect(problems).toEqual([])
    // It did read them: the scripts, and what they use from src/.
    expect([...seen].map((f) => relative(ROOT, f))).toEqual(expect.arrayContaining(['scripts/packs/publish.ts', 'scripts/feeds/daily.ts', 'src/lib/packs/manifest.ts', 'scripts/policy-run/run.ts', 'test/fixtures/hostile-files.ts']))
  })

  it('a parameter property is what this catches', () => {
    expect(() => stripTypeScriptTypes('class A { constructor(readonly b: boolean) {} }', { mode: 'strip' })).toThrow()
  })

  it('the daily fire data job starts under plain node (its usage, with no arguments)', () => {
    const r = spawnSync(process.execPath, ['scripts/feeds/daily.ts'], { cwd: ROOT, encoding: 'utf8' })
    expect(r.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|ERR_MODULE_NOT_FOUND/)
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/usage: node scripts\/feeds\/daily\.ts/)
  })
})
