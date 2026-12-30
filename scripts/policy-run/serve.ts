/**
 * Serves a build for the policy run (./run.ts), the way the page is served
 * for real: no Content-Security-Policy header (the page's own <meta> tag is
 * the only policy), and for the crew app's build, an empty script at
 * `/capacitor.js`, at the root, standing in for the one the page loads there
 * (docs/crew-app-handoff.md §4). Nothing else is answered outside the build.
 */
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pbf': 'application/x-protobuf',
  '.txt': 'text/plain; charset=utf-8',
  '.kml': 'application/vnd.google-earth.kml+xml',
  '.wasm': 'application/wasm',
}

export interface Served {
  url: string
  close(): Promise<void>
}

/** `dir` at `base` ('/maps/' or '/') on 127.0.0.1. */
export async function serve(dir: string, base: string, { capacitorStub }: { capacitorStub: boolean }): Promise<Served> {
  const root = normalize(dir) + sep
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (capacitorStub && path === '/capacitor.js') {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' })
      res.end('')
      return
    }
    if (!path.startsWith(base)) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    let file = normalize(join(root, path.slice(base.length) || 'index.html'))
    if (!file.startsWith(root)) {
      res.writeHead(403)
      res.end()
      return
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    res.end(readFileSync(file))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}${base}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}
