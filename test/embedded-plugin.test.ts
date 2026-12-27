/**
 * build/embedded.ts after a failed build: Rollup still runs its last step,
 * which must then do nothing, so the error that stopped the build (say, the
 * open-source notices naming code nobody has credited) is the one shown, not
 * a missing-file error of its own. The full crew app build is checked in
 * test/embedded-build.test.ts.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ResolvedConfig } from 'vite'
import { describe, expect, it } from 'vitest'
import { MANIFEST_NAME, embeddedBuild } from '../build/embedded'

const ROOT = resolve(import.meta.dirname, '..')

describe('the crew app build’s last step', () => {
  it('does nothing when the build has already failed, leaving its error to be seen', async () => {
    const out = mkdtempSync(join(tmpdir(), 'carmanah-failed-'))
    try {
      writeFileSync(join(out, 'index.html'), '<html></html>')
      const plugin = embeddedBuild()
      const config = { root: ROOT, base: '/maps/', build: { outDir: out }, logger: { info() {} } } as unknown as ResolvedConfig
      ;(plugin.configResolved as (c: ResolvedConfig) => void)(config)
      const last = plugin.closeBundle as { handler: (error?: Error) => Promise<void> }
      await expect(last.handler.call({} as never, new Error('Open-source notices: 1 problem(s)'))).resolves.toBeUndefined()
      // Nothing written: no manifest, no remove-person.js.
      expect(readdirSync(out)).toEqual(['index.html'])
      expect(readdirSync(out)).not.toContain(MANIFEST_NAME)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
