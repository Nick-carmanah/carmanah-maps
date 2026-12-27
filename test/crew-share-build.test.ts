/**
 * The stand-in for the crew app's script (dev/crew-share-standin.ts) is for
 * the dev server and the tests only. A build that pulls in anything from
 * dev/ fails (build/crew-share-dev.ts crewStandinGuard), and the dev server's
 * /crew-share.js is a plain script that defines window.carmanahCrew.
 * test/embedded-build.test.ts and test/notices.test.ts check that neither real
 * build has any of it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import { crewStandinGuard, crewShareDev, standinScript, STANDIN_MARKS } from '../build/crew-share-dev'
import { wrapBridge } from '../src/lib/crew/bridge'

const ROOT = resolve(import.meta.dirname, '..')
const dirs: string[] = []
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

async function buildEntry(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'carmanah-guard-'))
  dirs.push(dir)
  const entry = join(dir, 'entry.ts')
  writeFileSync(entry, code)
  return build({
    configFile: false,
    root: ROOT,
    logLevel: 'silent',
    plugins: [crewStandinGuard()],
    build: { write: false, rollupOptions: { input: entry } },
  })
}

describe('the stand-in never ships', () => {
  it('a build that imports anything from dev/ fails, and says why', async () => {
    await expect(buildEntry(`import { createCrewStandin } from ${JSON.stringify(join(ROOT, 'dev/crew-share-standin.ts'))}\nconsole.log(createCrewStandin)`)).rejects.toThrow(
      /dev\/ is for the dev server and the tests, never a build/,
    )
  }, 60_000)

  it('the same build without it goes through (the guard looks at dev/ only)', async () => {
    await expect(buildEntry(`import { CREW_SCRIPT } from ${JSON.stringify(join(ROOT, 'src/lib/crew/bridge.ts'))}\nconsole.log(CREW_SCRIPT)`)).resolves.toBeTruthy()
  }, 60_000)

  it('the dev server part applies to the dev server only, the guard to builds only', () => {
    expect(crewShareDev().apply).toBe('serve')
    expect(crewStandinGuard().apply).toBe('build')
  })
})

describe('the dev server’s /crew-share.js', () => {
  it('is one plain script that defines window.carmanahCrew, version 1, that the page can talk to', async () => {
    const code = await standinScript(ROOT)
    expect(code).not.toMatch(/^\s*(import|export)\b/m)
    const store = new Map<string, string>()
    const win: Record<string, unknown> = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => true,
    }
    win.window = win
    runInNewContext(code, {
      window: win,
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
      Event: class {},
      setTimeout,
      clearTimeout,
      console,
    })
    const bridge = wrapBridge(win.carmanahCrew, null)
    expect(bridge).not.toBeNull()
    expect(await bridge!.status()).toMatchObject({ canShare: true, audience: 'everyone on K00000 (stand-in)' })
    expect(STANDIN_MARKS.some((m) => code.includes(m))).toBe(true)
  })
})
