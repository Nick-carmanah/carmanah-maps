/**
 * The one list of hosts the page may fetch from (src/lib/hosts.ts), and the
 * Content-Security-Policy made from it (build/csp.ts).
 *
 * The first block reads every address written anywhere in src/ (string and
 * template text, comments left out) and fails on any whose host is neither on
 * the list nor among the addresses the page never fetches (credit links,
 * XML namespaces, what the daily job alone fetches). A new `fetch('https://…')`
 * to a host that isn't on the list fails here before it fails on a phone.
 * It reads addresses written out whole: one put together from pieces at run
 * time (a host in one string, its path in another) isn't seen here, and is
 * refused by the page's policy instead (scripts/policy-run finds that).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { contentSecurityPolicy, policyDirectives, withPolicy, policyOf, inlineScriptSources } from '../build/csp'
import { BCWS_DATA, ESRI_IMAGERY, FIXED_HOSTS, hostSource, listAllows, OPENFREEMAP, pageHosts, sourceAllows, TERRAIN_TILES } from '../src/lib/hosts'
import { heatSource } from '../src/lib/feeds/heat'
import { BCWS_BASE } from '../src/lib/feeds/fires'
import { ESRI_IMAGERY_TILE_URL } from '../src/map/satellite-source'
import { TILEJSON_URL } from '../src/map/basemap'

const ROOT = resolve(import.meta.dirname, '..')

/**
 * Addresses in src/ that the page never fetches, each with why. Matched as a
 * prefix of the address.
 */
const NEVER_FETCHED: [prefix: string, why: string][] = [
  ['http://www.w3.org/', 'XML namespace (SVG, XLink)'],
  ['http://www.opengis.net/kml/', 'KML namespace'],
  ['http://www.google.com/kml/ext/', 'KML extension namespace'],
  ['http://www.topografix.com/GPX/', 'GPX namespace'],
  ['http://www.avenza.com', 'Avenza KML namespace'],
  ['https://carmanahwildfire.com/ns/', "the app's own KML namespace"],
  ['https://www.google.com/maps/', 'a link the person opens in Google Maps (window.open), not a fetch'],
  ['https://openfreemap.org', 'credit link'],
  ['https://www.openmaptiles.org/', 'credit link'],
  ['https://www.openstreetmap.org/copyright', 'credit link'],
  ['https://www.esri.com', 'credit link'],
  ['https://github.com/tilezen/joerd/', 'credit link'],
  ['https://www2.gov.bc.ca/', 'licence link'],
  ['https://open.canada.ca/', 'licence link'],
  ['https://www.earthdata.nasa.gov/', 'disclaimer link'],
  ['https://firms.modaps.eosdis.nasa.gov/', "NASA FIRMS: a credit link, and the files only the daily job reads (heat's phoneFetch is false)"],
  ['https://x.invalid/', 'a base to read a host name against (net.ts); .invalid names never exist'],
  ['https://tiles.openfreemap.org/styles/liberty', 'where the bundled map style came from (not fetched: public/basemap)'],
]

/** Every .ts/.tsx file under src/. */
function sources(dir = join(ROOT, 'src')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

/** Every http(s) address with a host name in a file's strings and template text (not its comments; not placeholders like "https://…/map.pdf"). */
function addressesIn(path: string): string[] {
  const text = readFileSync(path, 'utf8')
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      for (const m of node.text.matchAll(/https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?[^\s'"`<>)\\]*/gi)) out.push(m[0])
    }
    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      for (const m of node.initializer.text.matchAll(/https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?[^\s'"`<>)\\]*/gi)) out.push(m[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

describe('every address written in src/', () => {
  const found = sources().flatMap((path) => addressesIn(path).map((url) => ({ file: relative(ROOT, path), url })))

  it('finds the addresses (the scan works)', () => {
    expect(found.map((f) => f.url)).toContain(TILEJSON_URL)
    expect(found.length).toBeGreaterThan(20)
  })

  it('is on the host list, or is one the page never fetches', () => {
    const unknown = found.filter(({ url }) => {
      // `${…}` was cut out: an address ends where its text does.
      const at = url.replace(/[.,;:]+$/, '')
      if (listAllows(FIXED_HOSTS, at) || listAllows(FIXED_HOSTS, at.endsWith('/') ? at : `${at}/`)) return false
      return !NEVER_FETCHED.some(([prefix]) => at.startsWith(prefix))
    })
    expect(unknown, 'add the host to src/lib/hosts.ts, or to NEVER_FETCHED here with why').toEqual([])
  })

  it('names the same hosts as the code that fetches them', () => {
    expect(TILEJSON_URL.startsWith(OPENFREEMAP)).toBe(true)
    expect(ESRI_IMAGERY_TILE_URL.startsWith(ESRI_IMAGERY)).toBe(true)
    expect(BCWS_BASE.startsWith(BCWS_DATA)).toBe(true)
    expect(found.filter((f) => f.url.includes('elevation-tiles-prod')).every((f) => f.url.startsWith(TERRAIN_TILES))).toBe(true)
    // The phone never fetches NASA FIRMS itself: only the daily job does.
    expect(heatSource.phoneFetch).toBe(false)
  })
})

/** Every place in a file that writes markup from a string, as "file: what". */
function sinksIn(name: string, code: string): string[] {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const visit = (node: ts.Node) => {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : // el['innerHTML'], el[`innerHTML`]
        ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : ts.isJsxAttribute(node)
          ? node.name.getText(file)
          : (ts.isIdentifier(node) || ts.isStringLiteral(node)) && ts.isPropertyAssignment(node.parent) && node.parent.name === node
            ? node.text
            : ''
    if (/^(setHTML|innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|srcdoc|dangerouslySetInnerHTML|write|writeln|parseFromString)$/.test(member)) {
      if (member === 'write' || member === 'writeln') {
        if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && node.expression.getText(file) === 'document') out.push(`${name}: document.${member}`)
      } else if (member === 'parseFromString') {
        const call = node.parent
        out.push(`${name}: parseFromString ${ts.isCallExpression(call) ? call.arguments[1]?.getText(file) : ''}`)
      } else out.push(`${name}: ${member}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

describe('what turns text into markup, in src/', () => {
  const sinks = sources().flatMap((path) => sinksIn(relative(ROOT, path), readFileSync(path, 'utf8')))

  it('sees each way of writing one (the scan itself)', () => {
    const code = "el.innerHTML = a; el['outerHTML'] = b; el[`insertAdjacentHTML`]('x', c); document.write(d); document['writeln'](d); popup.setHTML(e); x = { srcdoc: f, 'innerHTML': g }; w.write(h)"
    expect(sinksIn('x.ts', code).sort()).toEqual(
      ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'document.writeln', 'setHTML', 'srcdoc', 'innerHTML'].map((w) => `x.ts: ${w}`).sort(),
    )
  })

  it('is only these, each writing the app\u2019s own constants, reading XML, or decoding text with no tag in it', () => {
    expect(sinks.sort()).toEqual(
      [
        // A plain pin in a colour checked against #hex, and a field symbol drawn from the symbol set's own constants.
        'src/components/SymbolIcon.tsx: dangerouslySetInnerHTML',
        'src/components/SymbolIcon.tsx: dangerouslySetInnerHTML',
        // The compass needle and its north mark: fixed SVG.
        'src/map/compass-control.ts: innerHTML',
        'src/map/compass-control.ts: innerHTML',
        // KML and GPX read as XML (parseXml), never as HTML.
        "src/lib/kml.ts: parseFromString 'application/xml'",
        // A description's character references, decoded by the browser once its tags are gone and every "<" is "&lt;".
        "src/lib/html-text.ts: parseFromString 'text/html'",
      ].sort(),
    )
  })

  it('has no MapLibre popup made from a string: a live fire\u2019s is built from text nodes', () => {
    expect(sinks.filter((s) => s.endsWith('setHTML'))).toEqual([])
    const mapView = readFileSync(join(ROOT, 'src/map/MapView.tsx'), 'utf8')
    expect(mapView).toContain('.setDOMContent(firePopupNode(liveFirePopupContent(')
  })
})

describe('the host list', () => {
  it('is the four fixed hosts, each named down to the folder the page uses on a shared host', () => {
    expect(pageHosts({}, { embedded: true }).map((h) => h.source)).toEqual([
      'https://tiles.openfreemap.org/',
      'https://s3.amazonaws.com/elevation-tiles-prod/',
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/',
      'https://services6.arcgis.com/ubm4tcTYICKBpist/',
    ])
    for (const h of FIXED_HOSTS) expect(h.for.length).toBeGreaterThan(10)
  })

  it('adds the bucket, the feeds copy and the satellite file from the build settings, each once', () => {
    const hosts = pageHosts(
      {
        VITE_PACKS_URL: 'https://bucket.example.test',
        VITE_FEEDS_URL: 'https://bucket.example.test/',
        VITE_SATELLITE_PMTILES_URL: 'https://bucket.example.test/imagery/s2/bc/2026-q3.pmtiles',
      },
      { embedded: true },
    )
    expect(hosts.slice(4).map((h) => [h.source, h.from, h.links ?? false])).toEqual([
      ['https://bucket.example.test/', 'VITE_PACKS_URL', true],
      // The file sits in the bucket's folder, so it is covered already: one entry is enough.
      ['https://bucket.example.test/imagery/s2/bc/2026-q3.pmtiles', 'VITE_SATELLITE_PMTILES_URL', false],
    ])
  })

  it("leaves out a setting that is a path on the page's own address (the website's copy of the fire data): 'self' covers it", () => {
    expect(pageHosts({ VITE_FEEDS_URL: '/carmanah-maps/' }, { embedded: false }).map((h) => h.source)).toEqual([...FIXED_HOSTS.map((h) => h.source), 'https:'])
    expect(() => pageHosts({ VITE_FEEDS_URL: '//elsewhere.example.test/' })).toThrow('is not an address')
  })

  it('refuses a build setting that is not an https address', () => {
    expect(() => pageHosts({ VITE_PACKS_URL: 'http://bucket.example.test/' })).toThrow('VITE_PACKS_URL: "http://bucket.example.test/" must be an https address')
    expect(() => pageHosts({ VITE_FEEDS_URL: 'bucket' })).toThrow('is not an address')
    expect(() => pageHosts({ VITE_SATELLITE_PMTILES_URL: 'https://user:pw@example.test/x.pmtiles' })).toThrow('user name or password')
    // A policy reads "*" as "any host": a setting may only name one.
    for (const wild of ['https://*', 'https://*.example.test/', 'https://*/']) {
      expect(() => pageHosts({ CARMANAH_MAPS_LINK_HOSTS: wild }, { embedded: true }), wild).toThrow('no "*"')
    }
    expect(() => pageHosts({ VITE_PACKS_URL: 'https://*.r2.dev/' })).toThrow('no "*"')
    // This computer, for npm run packs:serve.
    expect(hostSource('http://localhost:8787/packs', 'VITE_PACKS_URL', { folder: true })).toBe('http://localhost:8787/packs/')
  })

  it('writes characters that would end a source or a directive encoded', () => {
    expect(hostSource('https://example.test/a;b,c/x.pmtiles', 'VITE_SATELLITE_PMTILES_URL', { folder: false })).toBe('https://example.test/a%3Bb%2Cc/x.pmtiles')
    expect(hostSource('https://example.test/a b/', 'VITE_PACKS_URL', { folder: true })).toBe('https://example.test/a%20b/')
  })

  it('lets links download from the bucket and the hosts the crew app adds, or, on the website, any https website', () => {
    const crew = pageHosts({ VITE_PACKS_URL: 'https://bucket.example.test/', CARMANAH_MAPS_LINK_HOSTS: 'https://qr.example.test/fires, https://other.example.test' }, { embedded: true })
    expect(crew.filter((h) => h.links).map((h) => h.source)).toEqual(['https://bucket.example.test/', 'https://qr.example.test/fires/', 'https://other.example.test/'])
    expect(pageHosts({}, { embedded: false }).filter((h) => h.links).map((h) => h.source)).toEqual(['https:'])
    // The crew app's own settings are for its build only.
    expect(pageHosts({ CARMANAH_MAPS_LINK_HOSTS: 'https:', CARMANAH_MAPS_CREW_HOSTS: 'https://crew.example.test' }, { embedded: false }).map((h) => h.source)).not.toContain('https://crew.example.test/')
    expect(pageHosts({ CARMANAH_MAPS_CREW_HOSTS: 'https://crew.example.test' }, { embedded: true }).map((h) => [h.source, h.links ?? false])).toContainEqual(['https://crew.example.test/', false])
  })
})

describe('reading a source the way a browser does', () => {
  it('a folder covers what is under it, a file only itself, on the same scheme, host and port; the query is ignored', () => {
    expect(sourceAllows(TERRAIN_TILES, 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/1/2/3.png')).toBe(true)
    expect(sourceAllows(TERRAIN_TILES, 'https://s3.amazonaws.com/someone-elses-bucket/x')).toBe(false)
    expect(sourceAllows(TERRAIN_TILES, 'https://s3.amazonaws.com/elevation-tiles-prod-not/x')).toBe(false)
    expect(sourceAllows(TERRAIN_TILES, 'http://s3.amazonaws.com/elevation-tiles-prod/x')).toBe(false)
    expect(sourceAllows(TERRAIN_TILES, 'https://s3.amazonaws.com:8443/elevation-tiles-prod/x')).toBe(false)
    expect(sourceAllows(BCWS_DATA, `${BCWS_BASE}/BCWS_ActiveFires_PublicView/FeatureServer/0/query?where=1%3D1&f=geojson`)).toBe(true)
    expect(sourceAllows('https://example.test/x.pmtiles', 'https://example.test/x.pmtiles?v=2')).toBe(true)
    expect(sourceAllows('https://example.test/x.pmtiles', 'https://example.test/x.pmtiles/more')).toBe(false)
    expect(sourceAllows('https:', 'https://anything.example.test/')).toBe(true)
    expect(sourceAllows('https:', 'http://anything.example.test/')).toBe(false)
    expect(sourceAllows(OPENFREEMAP, 'not a url')).toBe(false)
  })
})

describe('the policy', () => {
  const hosts = pageHosts({ VITE_PACKS_URL: 'https://bucket.example.test/' }, { embedded: true })
  const html = `<!doctype html>
<html lang="en">
  <head>
    <script src="/capacitor.js"></script>
    <meta charset="UTF-8" />
    <title>t</title>
    <script>one()</script>
    <script type="module" src="/maps/assets/index-abcdefgh.js"></script>
    <script>two()</script>
  </head>
  <body></body>
</html>`

  it('lets only its own files and the inline scripts by hash run: no unsafe-inline, no unsafe-eval, no WebAssembly, no blob: scripts', () => {
    const directives = new Map(policyDirectives({ hosts, inlineScripts: ["'sha256-a'"] }))
    expect(directives.get('script-src')).toEqual(["'self'", "'sha256-a'"])
    const policy = contentSecurityPolicy({ hosts, inlineScripts: ["'sha256-a'"] })
    expect(policy).not.toMatch(/unsafe|wasm|\*/)
    expect(directives.get('default-src')).toEqual(["'none'"])
    expect(directives.get('object-src')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'self'"])
    expect(directives.get('style-src')).toEqual(["'self'"])
    expect(directives.get('connect-src')).toEqual(["'self'", 'blob:', ...hosts.map((h) => h.source)])
  })

  it('goes first in <head>, after <meta charset> and above every script, with the hash of each inline script', () => {
    const out = withPolicy(html, hosts)
    const head = out.slice(out.indexOf('<head>'))
    expect(head.indexOf('<meta charset="UTF-8" />')).toBeLessThan(head.indexOf('http-equiv="Content-Security-Policy"'))
    expect(head.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(head.indexOf('<script'))
    expect(out.indexOf('<meta charset')).toBeLessThan(1024)
    const policy = policyOf(out)!
    expect(policy).toBe(contentSecurityPolicy({ hosts, inlineScripts: inlineScriptSources(html) }))
    expect(inlineScriptSources(html)).toHaveLength(2)
    for (const hash of inlineScriptSources(html)) expect(policy).toContain(hash)
    expect(() => withPolicy(out, hosts)).toThrow('already has')
  })
})
