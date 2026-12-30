/**
 * The page's Content-Security-Policy, written into index.html as a
 * `<meta http-equiv="Content-Security-Policy">` tag, first in <head>, above
 * every script: inside the store app no response header can carry one, and
 * GitHub Pages can't send one for the website. Both builds; not the dev
 * server, whose own scripts and styles are inline.
 *
 * What it allows, and why (docs/crew-app-handoff.md §7 item 9):
 *  - scripts: the page's own files ('self', which covers the crew app's
 *    /capacitor.js and /crew-share.js on the same address) and the inline
 *    scripts in <head> by their sha256, read from the finished page. No
 *    'unsafe-inline', no 'unsafe-eval', no WebAssembly on the page;
 *  - styles: the page's own stylesheets only. Styles set from code (CSSOM)
 *    are not inline styles; nothing writes `style="…"` markup;
 *  - images: own files, and data: and blob: (map icons, photos, imported
 *    pictures, pages of a PDF, all made on the phone);
 *  - connect-src: own files, blob: addresses (made by the page itself, as
 *    when another app hands over a file), and the list in src/lib/hosts.ts;
 *  - workers: own files (the PDF reader) and blob: (MapLibre makes its map
 *    workers from its own code in memory). child-src says the same for
 *    Safari before 15.5, which reads workers from it;
 *  - no plugins (object-src), no frames, and <base> only to the page's own
 *    address (base-uri). The website's service worker and app manifest come
 *    from its own files.
 */
import { createHash } from 'node:crypto'
import type { Plugin } from 'vite'
import { pageHosts, type HostSettings, type PageHost } from '../src/lib/hosts'

export const CSP_META_NAME = 'Content-Security-Policy'

/**
 * The `script-src` source for each inline script of a page, in page order:
 * `'sha256-<base64>'` of exactly the characters between its tags, which is
 * what a browser hashes. Scripts with a `src` are not inline.
 */
export function inlineScriptSources(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(([, attrs]) => !/(^|\s)src\s*=/i.test(attrs))
    .map(([, , text]) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`)
}

export interface PolicyInput {
  /** From pageHosts(). */
  hosts: readonly PageHost[]
  /** From inlineScriptSources() of the finished page. */
  inlineScripts: readonly string[]
}

/** Each directive and its sources, in the order written. */
export function policyDirectives({ hosts, inlineScripts }: PolicyInput): [string, string[]][] {
  return [
    ['default-src', ["'none'"]],
    ['script-src', ["'self'", ...inlineScripts]],
    ['style-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    // blob: is the page's own memory (a file handed over by another app may come as one: src/lib/receive-files.ts).
    ['connect-src', ["'self'", 'blob:', ...hosts.map((h) => h.source)]],
    ['worker-src', ["'self'", 'blob:']],
    ['child-src', ["'self'", 'blob:']],
    ['frame-src', ["'none'"]],
    ['manifest-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'none'"]],
  ]
}

export function contentSecurityPolicy(input: PolicyInput): string {
  return policyDirectives(input)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ')
}

/**
 * The build settings the host list is made from: the mode's .env files, then
 * the environment. Vite is loaded here, not at the top: build/embedded.ts
 * reads this file, and tests that run in a browser-like environment read
 * that one, where Vite itself can't load.
 */
export async function hostSettings(mode: string, root: string): Promise<HostSettings> {
  const { loadEnv } = await import('vite')
  return { ...pick(loadEnv(mode, root, ['VITE_', 'CARMANAH_MAPS_'])), ...pick(process.env) }
}

function pick(env: Record<string, string | undefined>): HostSettings {
  const out: HostSettings = {}
  for (const key of ['VITE_PACKS_URL', 'VITE_FEEDS_URL', 'VITE_SATELLITE_PMTILES_URL', 'CARMANAH_MAPS_LINK_HOSTS', 'CARMANAH_MAPS_CREW_HOSTS'] as const) {
    if (env[key] !== undefined) out[key] = env[key]
  }
  return out
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/**
 * The page with its policy tag first in <head>, above every script (the crew
 * app's /capacitor.js included): `<meta charset>`, which must stay in the
 * page's first 1024 bytes, then the policy, then the rest.
 */
export function withPolicy(html: string, hosts: readonly PageHost[]): string {
  if (html.includes(`http-equiv="${CSP_META_NAME}"`)) throw new Error('index.html already has a Content-Security-Policy')
  const policy = contentSecurityPolicy({ hosts, inlineScripts: inlineScriptSources(html) })
  const charset = /[ \t]*<meta\s+charset=["']?[\w-]+["']?\s*\/?>[ \t]*\n?/i.exec(html)
  if (!charset) throw new Error('index.html: no <meta charset>')
  const rest = html.slice(0, charset.index) + html.slice(charset.index + charset[0].length)
  const head = /<head\b[^>]*>/i.exec(rest)
  if (!head) throw new Error('index.html: no <head>')
  const at = head.index + head[0].length
  const tags = `\n    ${charset[0].trim()}\n    <meta http-equiv="${CSP_META_NAME}" content="${escapeAttr(policy)}" />`
  return rest.slice(0, at) + tags + rest.slice(at)
}

/** The policy, read back from a built page. */
export function policyOf(html: string): string | null {
  const m = new RegExp(`<meta http-equiv="${CSP_META_NAME}" content="([^"]*)"`).exec(html)
  return m ? m[1].replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null
}

/**
 * Writes the policy into the built index.html, after every other plugin has
 * changed it (so the inline scripts it hashes are the final ones).
 */
export function contentPolicy({ embedded }: { embedded: boolean }): Plugin {
  let hosts: PageHost[] = []
  let building = false
  return {
    name: 'carmanah-content-policy',
    enforce: 'post',
    // The same list for the page's own checks (src/lib/page-hosts.ts), dev server included.
    async config(user, { mode }) {
      hosts = pageHosts(await hostSettings(mode, user.root ?? process.cwd()), { embedded })
      return { define: { __PAGE_HOSTS__: JSON.stringify(hosts) } }
    },
    async configResolved(config) {
      building = config.command === 'build'
      hosts = pageHosts(await hostSettings(config.mode, config.root), { embedded })
    },
    transformIndexHtml: {
      order: 'post',
      handler: (html) => (building ? withPolicy(html, hosts) : html),
    },
  }
}
