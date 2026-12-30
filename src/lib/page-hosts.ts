import { listAllows, sourceAllows, type PageHost } from './hosts'

/**
 * The host list of this very build (src/lib/hosts.ts), written in by the
 * build (build/csp.ts) and by the tests' config (vitest.config.ts), so the
 * page checks a link against the same list its Content-Security-Policy was
 * made from. Only the list travels: the code that makes it stays out of the
 * page.
 */
export function builtHosts(): readonly PageHost[] {
  return __PAGE_HOSTS__ ?? []
}

/** May the page fetch `url` at all? */
export function pageMayFetch(url: string, hosts: readonly PageHost[] = builtHosts()): boolean {
  return listAllows(hosts, url)
}

/** May a link, a fire's QR code or a `?kml=` link download a map file from `url`? */
export function linkMayFetch(url: string, hosts: readonly PageHost[] = builtHosts()): boolean {
  return hosts.some((h) => h.links && sourceAllows(h.source, url))
}
