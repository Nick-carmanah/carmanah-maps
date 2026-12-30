/**
 * Writes `old-safari-workers.js` next to index.html, in both builds (and
 * serves it from the dev server): the
 * built-in functions Safari on iOS 15.0 to 15.3 lacks (src/lib/old-safari-fill.ts),
 * as one plain script for MapLibre's map workers to load on such a phone
 * (`fillInMapWorkers` in src/lib/old-safari.ts).
 *
 * A file of the page's own, not a script made in memory: MapLibre's workers
 * take the page's Content-Security-Policy (build/csp.ts), which runs scripts
 * from the page's own address only, never from `blob:`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { OLD_SAFARI_WORKERS_SCRIPT } from '../src/lib/old-safari-name'

export const OLD_SAFARI_FILL_SOURCE = 'src/lib/old-safari-fill.ts'

/** The script: fillIn() as plain JavaScript, called once. */
export async function oldSafariWorkersScript(root: string): Promise<string> {
  const source = readFileSync(resolve(root, OLD_SAFARI_FILL_SOURCE), 'utf8')
  if (/^\s*import\b/m.test(source)) throw new Error(`${OLD_SAFARI_FILL_SOURCE} must import nothing: it is written out as a script of its own`)
  const { transformWithEsbuild } = await import('vite')
  const { code } = await transformWithEsbuild(source.replace(/^export function fillIn\(/m, 'function fillIn('), OLD_SAFARI_FILL_SOURCE, {
    loader: 'ts',
    target: 'es2017',
  })
  return `(function () {\n${code}\nfillIn();\n})();\n`
}

export function oldSafariWorkers(): Plugin {
  let root = process.cwd()
  let base = '/'
  return {
    name: 'carmanah-old-safari-workers',
    configResolved(config) {
      root = config.root
      base = config.base
    },
    // The dev server serves the same script at the same address.
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== `${base}${OLD_SAFARI_WORKERS_SCRIPT}`) return next()
        oldSafariWorkersScript(root).then(
          (code) => {
            res.setHeader('Content-Type', 'text/javascript')
            res.end(code)
          },
          (err: Error) => next(err),
        )
      })
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: OLD_SAFARI_WORKERS_SCRIPT, source: await oldSafariWorkersScript(root) })
    },
  }
}
