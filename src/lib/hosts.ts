/**
 * Every address outside the page's own files that the page may fetch from,
 * with what each is for: the one list. The page's Content-Security-Policy
 * (`connect-src`, build/csp.ts) and the crew app's `precache-manifest.json`
 * (`hosts`, build/embedded.ts) are both made from it at build time, never
 * typed in twice. test/page-hosts.test.ts fails when code in src/ names an
 * address that isn't on it (or on its list of addresses that are never
 * fetched, such as credit links and XML namespaces).
 *
 * Fixed addresses are here. The rest come from the build's settings
 * (`VITE_PACKS_URL`, `VITE_FEEDS_URL`, `VITE_SATELLITE_PMTILES_URL`,
 * docs/crew-app-handoff.md §1) and are worked out when the page is built.
 *
 * A source is either an origin and a folder (`https://host/folder/`: that
 * folder and everything under it), or one file's exact address. Shared hosts
 * (Amazon S3, ArcGIS Online) are named down to the one folder the page uses,
 * so the policy doesn't open the whole host to whoever else keeps files there.
 *
 * Nothing in this file may touch the browser or `import.meta.env`: the build
 * reads it in Node.
 */

/** Where an entry's address comes from. */
export type HostOrigin =
  | 'fixed'
  | 'website'
  | 'VITE_PACKS_URL'
  | 'VITE_FEEDS_URL'
  | 'VITE_SATELLITE_PMTILES_URL'
  | 'CARMANAH_MAPS_LINK_HOSTS'
  | 'CARMANAH_MAPS_CREW_HOSTS'

export interface PageHost {
  /** As written in `connect-src`: an origin and folder ending in `/`, one file's address, or the scheme `https:`. */
  source: string
  /** What the page fetches there, in plain words. */
  for: string
  /** Fixed in code, or which build setting gave it. */
  from: HostOrigin
  /** A link, a fire's QR code or a `?kml=` link may download a map file from here. */
  links?: true
}

/** The build settings the list is made from (`process.env` at build time, `import.meta.env` in the page). */
export interface HostSettings {
  VITE_PACKS_URL?: string
  VITE_FEEDS_URL?: string
  VITE_SATELLITE_PMTILES_URL?: string
  /**
   * Crew app build only: more websites a link or QR code may download a map
   * file from, as https addresses separated by commas or spaces (e.g. the
   * folder a fire's QR codes point into). `https:` alone means any https
   * website, which also lets the page talk to any of them.
   */
  CARMANAH_MAPS_LINK_HOSTS?: string
  /**
   * Crew app build only: the addresses the crew app's own `/crew-share.js`
   * calls from inside the map page, if it calls any (docs/crew-app-handoff.md §16).
   */
  CARMANAH_MAPS_CREW_HOSTS?: string
}

/** OpenFreeMap: the street map's TileJSON and vector tiles (src/map/basemap.ts, src/lib/packs/). */
export const OPENFREEMAP = 'https://tiles.openfreemap.org/'
/** Terrain tiles on Amazon S3 (Mapzen's terrarium set): hills and heights (src/map/basemap.ts, src/lib/elevation.ts). */
export const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/'
/** Esri World Imagery: satellite, online only, when our own Sentinel-2 file isn't set or can't be read (src/map/satellite-source.ts). */
export const ESRI_IMAGERY = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/'
/** BC Wildfire Service's fire data on ArcGIS Online (src/lib/feeds/fires.ts): only its own organisation's folder. */
export const BCWS_DATA = 'https://services6.arcgis.com/ubm4tcTYICKBpist/'

export const FIXED_HOSTS: readonly PageHost[] = [
  { source: OPENFREEMAP, for: 'Street map: tile list and map tiles (OpenFreeMap)', from: 'fixed' },
  { source: TERRAIN_TILES, for: 'Terrain: hill shading and heights (Mapzen terrain tiles on Amazon S3)', from: 'fixed' },
  { source: ESRI_IMAGERY, for: 'Satellite, online only, when our own satellite file is not set or not reachable (Esri World Imagery)', from: 'fixed' },
  { source: BCWS_DATA, for: 'Live fires: fire locations and perimeters straight from BC Wildfire Service, when our copy is missing or old', from: 'fixed' },
]

/** A build setting's address as a policy source: https only (plain http only for this computer, for local testing). */
export function hostSource(url: string, setting: string, { folder }: { folder: boolean }): string {
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    throw new Error(`${setting}: "${url}" is not an address`)
  }
  // A policy reads "*" in a host as "any": a setting names hosts, never patterns.
  if (url.includes('*')) throw new Error(`${setting}: "${url}" must name one host: no "*"`)
  const local = u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)
  if (u.protocol !== 'https:' && !local) throw new Error(`${setting}: "${url}" must be an https address`)
  if (u.username || u.password) throw new Error(`${setting}: "${url}" must not carry a user name or password`)
  // Characters that end a source or a directive in a policy are written encoded.
  let path = u.pathname.replace(/;/g, '%3B').replace(/,/g, '%2C')
  if (folder && !path.endsWith('/')) path += '/'
  return `${u.origin}${path}`
}

/** Addresses separated by commas or white space. */
function listOf(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,]+/).filter(Boolean)
}

/**
 * The whole list for a build with these settings: the fixed hosts, then the
 * ones the settings give, each once. `embedded` says whether this is the crew
 * app's build, the only one that reads the CARMANAH_MAPS_* settings. The
 * crew app's build lets links download only from the hosts on its list; the
 * website lets them download from any https website.
 */
export function pageHosts(settings: HostSettings, { embedded = false }: { embedded?: boolean } = {}): PageHost[] {
  const out: PageHost[] = [...FIXED_HOSTS]
  const add = (host: PageHost) => {
    const same = out.find((h) => h.source === host.source)
    if (!same) out.push(host)
    else if (host.links && !same.links) out[out.indexOf(same)] = { ...same, links: true }
  }
  // A path alone ("/carmanah-maps/", as the website's deploy gives its own
  // copy of the fire data) is on the page's own address: 'self' covers it.
  const outside = (value: string | undefined) => {
    const v = (value ?? '').trim()
    return v.startsWith('/') && !v.startsWith('//') ? '' : v
  }
  const packs = outside(settings.VITE_PACKS_URL)
  const feeds = outside(settings.VITE_FEEDS_URL)
  const satellite = outside(settings.VITE_SATELLITE_PMTILES_URL)
  if (packs) {
    add({
      source: hostSource(packs, 'VITE_PACKS_URL', { folder: true }),
      for: 'Our map bucket: offline map packs and their list' + ((settings.VITE_FEEDS_URL ?? '').trim() ? '' : ', and the daily fire data and heat detections'),
      from: 'VITE_PACKS_URL',
      links: true,
    })
  }
  if (feeds) {
    add({ source: hostSource(feeds, 'VITE_FEEDS_URL', { folder: true }), for: 'Our copy of the daily fire data and heat detections', from: 'VITE_FEEDS_URL', links: true })
  }
  if (satellite) {
    add({ source: hostSource(satellite, 'VITE_SATELLITE_PMTILES_URL', { folder: false }), for: 'Our satellite file (Copernicus Sentinel-2)', from: 'VITE_SATELLITE_PMTILES_URL' })
  }
  if (!embedded) {
    // The website: a link or QR code may point at a map file on any website
    // that lets apps download it. This entry lets the website's page talk to
    // any https host, so on the website the named hosts above add nothing to
    // its policy; they stay listed to say what the page uses them for.
    add({ source: 'https:', for: 'Links and QR codes (website only): a map file from any https website', from: 'website', links: true })
  } else {
    for (const link of listOf(settings.CARMANAH_MAPS_LINK_HOSTS)) {
      if (link === 'https:') add({ source: 'https:', for: 'Links and QR codes: a map file from any https website', from: 'CARMANAH_MAPS_LINK_HOSTS', links: true })
      else add({ source: hostSource(link, 'CARMANAH_MAPS_LINK_HOSTS', { folder: true }), for: 'Links and QR codes: map files kept here', from: 'CARMANAH_MAPS_LINK_HOSTS', links: true })
    }
    for (const crew of listOf(settings.CARMANAH_MAPS_CREW_HOSTS)) {
      add({ source: hostSource(crew, 'CARMANAH_MAPS_CREW_HOSTS', { folder: true }), for: "The crew app's own sharing script (/crew-share.js)", from: 'CARMANAH_MAPS_CREW_HOSTS' })
    }
  }
  return out
}

/**
 * Whether a policy source lets the page fetch `url`, read the way a browser
 * does (same scheme, host and port; a folder covers everything under it, a
 * file only itself; the query is ignored). Only the forms this file writes.
 */
export function sourceAllows(source: string, url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (source === 'https:') return u.protocol === 'https:'
  let s: URL
  try {
    s = new URL(source)
  } catch {
    return false
  }
  if (s.origin !== u.origin) return false
  const path = u.pathname.replace(/;/g, '%3B').replace(/,/g, '%2C')
  return s.pathname.endsWith('/') ? path.startsWith(s.pathname) : path === s.pathname
}

/** Is `url` on the list? */
export function listAllows(hosts: readonly PageHost[], url: string): boolean {
  return hosts.some((h) => sourceAllows(h.source, url))
}
