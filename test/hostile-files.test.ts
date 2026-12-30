// @vitest-environment jsdom
/**
 * Text from files is shown only as text. Crafted files (test/fixtures/
 * hostile-files.ts: script tags, event-handler attributes, `javascript:` and
 * `data:` links, an SVG with a script, styles, frames, very long text,
 * control and right-to-left override characters) go through the real import
 * code of every importer, then through what the page draws them with: the
 * layer list, the pin's read view and edit sheet, the layer sheet, and the
 * icons. Nothing in the page may be made from them: no element, no event
 * handler, no link or picture address, no style; nothing runs and nothing
 * is fetched. The same files go through the built page in headless Chrome
 * in scripts/policy-run/run.ts.
 *
 * Also here: BC Wildfire Service's words in a live fire's popup, a file sent
 * by QR, the links the page downloads from, and exports, which must carry
 * the text out as the same text.
 */
import 'fake-indexeddb/auto'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import FeatureReadView from '../src/components/FeatureReadView'
import FeatureSheet from '../src/components/FeatureSheet'
import LayerSheet from '../src/components/LayerSheet'
import LayerTree from '../src/components/LayerTree'
import SymbolIcon from '../src/components/SymbolIcon'
import { featuresToGpx, featuresToKml } from '../src/lib/export'
import { featuresToGeoJSON, MAP_LABEL_MAX, mapLabel } from '../src/lib/features'
import { fetchFires, parseFires } from '../src/lib/feeds/fires'
import { phoneGetJson } from '../src/lib/feeds/client'
import { readGeoPdfInfo, parseGeoPdfRegions } from '../src/lib/geopdf'
import { fetchFileFromUrl, linkRefusal, ownFileLink, parseImportedFile } from '../src/lib/importers'
import { decodeHtmlEntities, htmlToText } from '../src/lib/kml'
import type { ImportResult } from '../src/lib/layers'
import { pageHosts, listAllows } from '../src/lib/hosts'
import { linkMayFetch } from '../src/lib/page-hosts'
import { packFile, unpackFile } from '../src/lib/qr/transfer'
import { firePopupNode, liveFirePopupContent } from '../src/map/fire-popup'
import { ATTACKER, BIDI, craftedFiles, hostileKml, hostileMarkup, NAME, PWNED, type CraftedFile } from './fixtures/hostile-files'
import { fakeBcws } from './helpers/fake-bcws'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** Elements no file may ever add to the page. */
const NEVER = 'script, iframe, frame, object, embed, base, style, link, meta, form, foreignObject, image, use, animate, set'

/**
 * Everything in `root` that could only be there because text from a file was
 * taken as markup or as an address. Empty when nothing was.
 */
function madeFromFiles(root: Element): string[] {
  const out: string[] = []
  if ((window as unknown as Record<string, unknown>)[PWNED]) out.push(`a script from a file ran: ${String((window as unknown as Record<string, unknown>)[PWNED])}`)
  for (const el of root.querySelectorAll(NEVER)) out.push(`<${el.localName}> element`)
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const name of el.getAttributeNames()) {
      const value = el.getAttribute(name) ?? ''
      if (/^on/i.test(name)) out.push(`${name} handler on <${el.localName}>`)
      if (/^(href|src|xlink:href|action|formaction|data|srcdoc|poster|background|ping)$/i.test(name)) {
        const ok =
          (el.localName === 'a' && /^(tel:\+?[\d]+$|\/$)/.test(value)) ||
          (el.localName === 'img' && /^(blob:|\/?nwcg\/[\w-]+\.png$)/.test(value))
        if (!ok) out.push(`${name}="${value.slice(0, 60)}" on <${el.localName}>`)
      }
      if (name === 'style' && /url\(|expression|attacker|javascript/i.test(value)) out.push(`style="${value.slice(0, 60)}" on <${el.localName}>`)
      if (value.includes(ATTACKER) && !/^(title|aria-label|value|placeholder)$/.test(name)) out.push(`${ATTACKER} in ${name} on <${el.localName}>`)
    }
  }
  return out
}

let root: Root
let container: HTMLDivElement
const fetched: string[] = []

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  let n = 0
  URL.createObjectURL = () => `blob:http://localhost/${++n}`
  URL.revokeObjectURL = () => {}
  // Anything a file makes the page fetch would land here.
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fetched.push(String(input))
    return new Response('', { status: 404 })
  }))
})
afterAll(() => vi.unstubAllGlobals())
afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

async function show(element: ReactElement): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(element))
  return container
}

const noop = () => {}

/** Draw an import the ways the page does, and check each. */
async function drawEverything(result: ImportResult): Promise<string> {
  const seen: string[] = []
  const check = (where: string, el: Element) => {
    expect(madeFromFiles(el), where).toEqual([])
    seen.push(el.textContent ?? '')
  }
  const photos = (featureId: string) => result.photos.filter((p) => p.featureId === featureId).map((p, i) => ({ id: String(i), url: URL.createObjectURL(p.blob) }))

  check(
    'the layer list',
    await show(
      createElement(LayerTree, {
        layers: result.layers,
        features: result.features,
        hiddenLayerIds: new Set<string>(),
        onToggleLayer: noop,
        onEditLayer: noop,
        onShareLayer: noop,
        onFocusLayer: noop,
        onEditFeature: noop,
        onFocusFeature: noop,
        onNewLayer: noop,
        onExport: noop,
      }),
    ),
  )
  act(() => root.unmount())
  container.remove()

  for (const layer of result.layers) {
    check(
      `the layer sheet of ${layer.name.slice(0, 40)}`,
      await show(
        createElement(LayerSheet, {
          layer,
          layers: result.layers,
          featureCount: result.features.filter((f) => f.layerId === layer.id).length,
          ownFeatures: result.features.filter((f) => f.layerId === layer.id),
          onChange: noop,
          onRenameField: noop,
          onDelete: noop,
          onClose: noop,
        }),
      ),
    )
    act(() => root.unmount())
    container.remove()
  }

  for (const feature of result.features) {
    const layer = result.layers.find((l) => l.id === feature.layerId)
    check(`the read view of ${feature.name.slice(0, 40)}`, await show(createElement(FeatureReadView, { feature, layer, photos: photos(feature.id), onClose: noop })))
    act(() => root.unmount())
    container.remove()
    check(
      `the edit sheet of ${feature.name.slice(0, 40)}`,
      await show(
        createElement(FeatureSheet, {
          feature,
          layers: result.layers,
          photos: photos(feature.id),
          onClose: noop,
          startInEdit: true,
          onEnsureLayer: () => feature.layerId,
          onChange: noop,
          onDelete: noop,
          onAddPhotos: noop,
          onDeletePhoto: noop,
        }),
      ),
    )
    act(() => root.unmount())
    container.remove()
    check(`the icon of ${feature.name.slice(0, 40)}`, await show(createElement(SymbolIcon, { symbol: feature.symbol, color: feature.color, title: feature.name })))
    act(() => root.unmount())
    container.remove()
  }
  return seen.join('\n')
}

let files: CraftedFile[]
beforeAll(async () => {
  files = await craftedFiles()
})

describe('the check itself', () => {
  it('sees each thing a crafted file tries to add, once it is put into the page as markup', async () => {
    const el = await show(createElement('div', { dangerouslySetInnerHTML: { __html: hostileMarkup('control') } }))
    const found = madeFromFiles(el).join('\n')
    for (const what of ['<script> element', 'onerror handler', 'onload handler', 'href="javascript:', '<iframe> element', '<style> element', 'style="background:url', '<object> element', '<base> element', '<meta> element', 'ontoggle handler']) {
      expect(found).toContain(what)
    }
  })
})

describe('every importer, with a crafted file', () => {
  for (const kind of ['kml', 'kmz', 'gpx', 'geojson', 'csv', 'shapefile'] as const) {
    it(`${kind}: its names, notes, attributes, colours, icons and links are drawn as text, and nothing of it runs or is fetched`, async () => {
      const file = files.find((f) => f.kind === kind)!
      fetched.length = 0
      const result = await parseImportedFile(new File([file.bytes], file.name))
      expect(result.features.length, 'something was imported').toBeGreaterThan(0)
      const text = await drawEverything(result)
      // Shown, as the very characters the file holds.
      expect(text).toContain(NAME)
      if (kind !== 'shapefile') expect(text).toContain(`<script>window.${PWNED}='${kind}-name'</script>`)
      // Only what the page fetches anyway (a pin's height, from the terrain
      // tiles): from the hosts on the list, never an address from the file.
      expect(fetched.filter((u) => !listAllows(pageHosts({}, { embedded: true }), u) || u.includes(ATTACKER)), 'fetched from a file').toEqual([])
      expect((window as unknown as Record<string, unknown>)[PWNED]).toBeUndefined()
      // Colours from the file are colours or nothing: never a url(), never more CSS.
      for (const f of result.features) {
        if (f.color !== undefined) expect(f.color).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i)
        if (f.fill !== undefined) expect(f.fill).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i)
      }
      for (const l of result.layers) if (l.style?.color !== undefined) expect(l.style.color).toMatch(/^#[0-9a-f]{6}$/i)
      // Pictures from the file are pictures: never a page, never an SVG to put into the page.
      for (const p of result.photos) expect(p.blob.type).toMatch(/^(image\/(png|jpeg|gif|webp|heic)|application\/octet-stream)?$/)
      for (const i of result.icons) expect(i.blob.type).not.toMatch(/svg|html|xml|javascript/)
    })
  }

  it('kmz: an SVG icon inside the file is kept only as bytes that are never markup, and the link icons are never fetched', async () => {
    const file = files.find((f) => f.kind === 'kmz')!
    const result = await parseImportedFile(new File([file.bytes], file.name))
    const icons = await Promise.all(result.icons.map(async (i) => ({ type: i.blob.type, text: await i.blob.text() })))
    expect(icons.some((i) => i.text.includes('<svg'))).toBe(true)
    for (const i of icons) expect(i.type).toBe('application/octet-stream')
    const hrefs = result.features.map((f) => f.iconHref).filter(Boolean)
    // Kept to write back out (Google Earth reads them); never fetched, never a link.
    expect(hrefs.join(' ')).toContain(`https://${ATTACKER}/icon.png`)
  })

  it('geopdf: the importer reads its place on the ground and nothing of its title, keywords, scripts or links', async () => {
    const file = files.find((f) => f.kind === 'geopdf')!
    const regions = await parseGeoPdfRegions(file.bytes)
    expect(regions.length).toBe(1)
    const info = await readGeoPdfInfo(file.bytes)
    const said = JSON.stringify({ regions, info })
    expect(said).not.toContain(PWNED)
    expect(said).not.toContain(ATTACKER)
    expect(said).not.toContain('<')
  })

  it('a long name or one full of right-to-left overrides stays whole as text', async () => {
    const result = await parseImportedFile(new File([files.find((f) => f.kind === 'kml')!.bytes], 'plain.kml'))
    const text = await drawEverything(result)
    expect(text).toContain(BIDI)
    expect(text).toContain('Long name Long name Long name')
  })

  it('a very long name is drawn on the map as a short label, and kept whole everywhere else', async () => {
    const result = await parseImportedFile(new File([files.find((f) => f.kind === 'kml')!.bytes], 'plain.kml'))
    const long = result.features.find((f) => f.name.startsWith('Long name'))!
    expect(long.name.length).toBeGreaterThan(10_000)
    const label = featuresToGeoJSON([long]).features[0].properties!.name as string
    expect(Array.from(label).length).toBe(MAP_LABEL_MAX)
    expect(label.endsWith('…')).toBe(true)
    expect(mapLabel('Short name')).toBe('Short name')
  })
})

describe('a description written in HTML', () => {
  it('becomes plain text, and the browser\u2019s reader only ever sees text that holds no tag', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString')
    const text = htmlToText(`<p>Water &amp; road&nbsp;access</p><base href="https://${ATTACKER}/"><style>p{}</style><script>x()</script><a title="a>b" href="javascript:x()">Gate</a> 3 &lt; 4 &#233;t&#xE9; &bogus; &#0;`)
    expect(text).toBe(`Water & road\u00a0access\nGate 3 < 4 été &bogus; \ufffd`)
    expect(parse.mock.calls.length).toBeGreaterThan(0)
    for (const [given] of parse.mock.calls) expect(given).not.toContain('<')
    parse.mockRestore()
    expect(decodeHtmlEntities('&Eacute;&deg;&euro;&#x1F525;')).toBe('É°€🔥')
  })

  it('decodes by its own table, where there is no browser reader, as a browser does for the numbers and the names it knows', async () => {
    const { decodeByTable } = await import('../src/lib/html-text')
    const browser = (text: string) => new DOMParser().parseFromString(text, 'text/html').body.textContent ?? ''
    const refs = [
      // Windows-1252's punctuation for 128 to 159, and the five numbers it leaves as they are.
      ...Array.from({ length: 32 }, (_, i) => `&#${128 + i};`),
      ...Array.from({ length: 32 }, (_, i) => `&#x${(128 + i).toString(16)};`),
      // Nothing, surrogates, past Unicode.
      '&#0;', '&#xD800;', '&#55296;', '&#xDFFF;', '&#1114112;', '&#x110000;',
      // Ordinary numbers and the names in the table.
      '&#233;', '&#x1F525;', '&#65;', '&amp;', '&lt;', '&gt;', '&quot;', '&apos;', '&nbsp;', '&eacute;', '&Eacute;', '&deg;', '&euro;', '&ndash;', '&mdash;', '&rsquo;', '&hellip;', '&trade;', '&yuml;', '&THORN;',
    ]
    for (const ref of refs) expect(decodeByTable(ref), ref).toBe(browser(ref))
    // Names it doesn't know stay as written (the browser's reader, where there is one, knows them all).
    expect(decodeByTable('&rarr; &bogus;')).toBe('&rarr; &bogus;')
  })

  // The same descriptions through main's reader before this change (which let the browser read the whole HTML).
  const MAIN = (html: string): string => {
    if (!/[<&]/.test(html)) return html.trim()
    const marked = html.replace(/<img\b[^>]*>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    const text = new DOMParser().parseFromString(marked, 'text/html').body.textContent ?? ''
    return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  }

  it('reads as main read it, for descriptions as Avenza, Google Earth and other tools write them', () => {
    const descriptions = [
      // Avenza Maps
      '<b>Name:</b> Spot fire 3<br><b>Date:</b> 2026-08-14 14:32<br><b>Notes:</b> Crew of 4 on scene&#44; holding',
      '<html><body><table border="1"><tr><th>Field</th><th>Value</th></tr><tr><td>Type</td><td>Hazard</td></tr><tr><td>Notes</td><td>Snag &gt; 30 m</td></tr></table></body></html>',
      '<div>Helipad: H1</div><div>Water: creek 200&nbsp;m N</div><div></div><div>Access: 4x4 only</div>',
      '<p>Line built 5&#150;10 m wide</p><p>Owner&#146;s gate locked</p>',
      'Elevation &#8776; 1,240 m &#x2013; slope 35&#37;',
      // Google Earth
      '<![CDATA[]]><h3>Station 12</h3><ul><li>Wind: 15 km/h</li><li>RH: 22%</li></ul>',
      '<font color="#ff0000"><b>DANGER</b></font> &mdash; do not enter',
      '<a href="https://example.test/station">Station page</a> &rarr; weather',
      '<table><tr><td>Temp</td><td>&le; 25 &deg;C</td></tr><tr><td>Wind</td><td>&ge; 10 km/h</td></tr></table>',
      'Range: 10 &minus; 20 m, not &ne; 15, about &asymp; 12',
      'Greek: &alpha;&beta;&Gamma;&delta; &dagger; &Dagger; &AMP; &LT;tag&GT;',
      // Old tools: names without a semicolon, Windows-style numbers
      'Copy&copy 2026 &amp so on &nbspand &lt3',
      '&#128;5 &#133; &#145;quoted&#146; &#147;double&#148; &#151; &#153;',
      'Bad numbers: &#0; &#55296; &#1114112; &#x110000; &#xD800;',
      // Line breaks of all kinds
      'Line one\r\nLine two\rLine three\n\n\n\nLine four<br>',
      'Trailing spaces   \t<br>next line   <br>   ',
      // Stray and odd tags: when in doubt, the text shows
      'Before<svg/>after',
      'Before<object data="x">fallback text after',
      '<!-->shown after an empty comment',
      '<!--->also shown',
      '<!-- a comment --!>shown after a bang comment',
      '<!-- note -->kept <!-- another -->words',
      '<textarea>raw <b>tags</b> &amp; text</textarea> after',
      '<noscript>shown with no scripts</noscript>',
      '<xmp>&amp; <b>literal</b></xmp> done',
      'Unclosed at the end <b',
      'A < B and C > D, 3 <4',
      '</> nothing </3 or here',
      '<a title="x>y">quoted bracket</a> fine',
      '&am<b></b>p; and &amp<i></i>; split references',
      '<span style="color:red">red</span><span>plain</span>',
      '<P>Upper</P><DIV>case</DIV><BR>tags',
      '<img src="files/photo.jpg"><br>Photo above',
    ]
    for (const html of descriptions) expect(htmlToText(html), JSON.stringify(html)).toBe(MAIN(html))
  })
})

describe('a file made to be slow to read', () => {
  /** Run `work` and say how long it took, in ms. */
  const timed = async (work: () => unknown) => {
    const start = performance.now()
    await work()
    return performance.now() - start
  }

  it('a document type full of bracket pairs is refused at once', async () => {
    const { parseXml } = await import('../src/lib/kml')
    for (const pairs of [24, 28, 60, 5000]) {
      const kml = `<!DOCTYPE k ${'[]'.repeat(pairs)}[ ><kml/>`
      expect(await timed(() => expect(() => parseXml(kml, 'KML')).toThrow('Not a valid KML file')), `${pairs} pairs`).toBeLessThan(200)
    }
    const file = new File([`<?xml version="1.0"?><!DOCTYPE kml ${'[]'.repeat(60)}[ ><kml xmlns="http://www.opengis.net/kml/2.2"/>`], 'slow.kml')
    expect(await timed(() => parseImportedFile(file).catch(() => null))).toBeLessThan(1000)
  })

  /** A document type with a long attribute list, behind a decoy in a comment or an instruction. */
  const attlistKml = (count: number, decoy: string) =>
    `${decoy}<!DOCTYPE kml [<!ATTLIST a ${Array.from({ length: count }, (_, i) => `z${i} CDATA "v"`).join(' ')}>]>` +
    `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${'<a/>'.repeat(count)}</Document></kml>`

  it('a document type with an internal part is refused wherever it stands in the prolog, behind any decoy, at once', async () => {
    const { parseXml, withoutDocumentType } = await import('../src/lib/kml')
    for (const decoy of ['<!-- <!DOCTYPE x> -->', '<?x <!DOCTYPE y> ?>', '<?xml version="1.0"?>\n<!-- a -->\n', '\ufeff  ', '<!DOCTYPE kml>']) {
      for (const count of [500, 1000, 2000, 4000]) {
        const kml = attlistKml(count, decoy)
        expect(withoutDocumentType(kml), `${JSON.stringify(decoy)} ${kml.length} chars`).toBeNull()
        expect(await timed(() => expect(() => parseXml(kml, 'KML')).toThrow('Not a valid KML file')), `${JSON.stringify(decoy)} ${count}`).toBeLessThan(200)
      }
    }
    // Through the whole reader, as a picked file (55 kB took 14 s before).
    const file = new File([attlistKml(4000, '<!-- <!DOCTYPE x> -->')], 'slow.kml')
    expect(file.size).toBeGreaterThan(55_000)
    expect(await timed(() => expect(parseImportedFile(file)).rejects.toThrow())).toBeLessThan(1000)
    for (const declaration of ['<!ENTITY e "x">', '<!ELEMENT a ANY>', '<!NOTATION n SYSTEM "x">']) {
      expect(withoutDocumentType(`<?xml version="1.0"?><!DOCTYPE kml [${declaration}]><kml/>`), declaration).toBeNull()
    }
  })

  it('an honest file that only mentions a document type in its text, or names one plainly, is read', async () => {
    const { withoutDocumentType } = await import('../src/lib/kml')
    const placemark = `<Placemark><name>Gate</name><description><![CDATA[Saved from a page: <!DOCTYPE html> <!ENTITY x "y"> [notes]]]></description><Point><coordinates>-123.37,48.43</coordinates></Point></Placemark>`
    for (const kml of [
      `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${placemark}</Document></kml>`,
      `<?xml version="1.0"?><!-- made by a tool [v2] --><!DOCTYPE kml PUBLIC "x" "y"><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${placemark}<!-- <!DOCTYPE z [ ] > --></Document></kml>`,
    ]) {
      expect(withoutDocumentType(kml)).not.toBeNull()
      const result = await parseImportedFile(new File([kml], 'honest.kml'))
      expect(result.features[0].notes).toBe('Saved from a page:   [notes]')
    }
    expect(withoutDocumentType('<!DOCTYPE a><!DOCTYPE b><kml/>')).toBeNull()
  })

  // The walk is tested on its own: a parse in jsdom may not show what another engine does with what is handed on.
  describe('the prolog walk (withoutDocumentType)', () => {
    const DECL = '<?xml version="1.0" encoding="UTF-8"?>'
    const EVIL = '<!DOCTYPE kml [<!ENTITY e "X"><!ATTLIST kml pwn CDATA "X">]>'
    const BODY = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>&e;</name></Document></kml>'
    const PLAIN = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Gate</name></Document></kml>'

    it('refuses a document type behind a byte-order mark after the declaration, however it is dressed', async () => {
      const { withoutDocumentType } = await import('../src/lib/kml')
      for (const prolog of [
        `${DECL}\ufeff`,
        `${DECL}\ufeff \n\t`,
        `${DECL}\n\ufeff\n`,
        `\ufeff${DECL}\ufeff`,
        `<?xml version="1.1"?>\ufeff`,
        `${DECL}<!DOCTYPE kml>\ufeff`,
        `${DECL}<!-- a -->\ufeff<?pi x?>\ufeff`,
      ]) {
        expect(withoutDocumentType(`${prolog}${EVIL}${BODY}`), JSON.stringify(prolog)).toBeNull()
      }
      // The same files without the document type are read, with every mark gone and no declaration left.
      expect(withoutDocumentType(`\ufeff${DECL}\ufeff\n<!-- a -->\ufeff${PLAIN}`)).toBe(`\n<!-- a -->${PLAIN}`)
    })

    it('refuses anything it can\u2019t read, wherever in the prolog it stands, so it never hands on what it skipped', async () => {
      const { withoutDocumentType } = await import('../src/lib/kml')
      const parts = [DECL, '\n', '<!-- made by a tool -->', '<?xml-stylesheet href="x"?>', '<!DOCTYPE kml SYSTEM "kml.dtd">', ' ']
      for (let at = 0; at <= parts.length; at++) {
        // A whole declaration can only stand first.
        if (at === 0) continue
        for (const odd of ['x', '\u00a0', '\u0000', '\u200b', '\u2028', '>', '&', ']', '<!', '<!-', '</', '< kml', '<1']) {
          const text = [...parts.slice(0, at), odd, ...parts.slice(at)].join('') + PLAIN
          expect(withoutDocumentType(text), `${JSON.stringify(odd)} after part ${at}`).toBeNull()
        }
        const marked = [...parts.slice(0, at), '\ufeff', ...parts.slice(at)].join('') + PLAIN
        const read = withoutDocumentType(marked)
        expect(read, `U+FEFF after part ${at}`).not.toBeNull()
        expect(read).not.toMatch(/\ufeff|<!DOCTYPE|<\?xml /)
        expect(read!.endsWith(PLAIN)).toBe(true)
      }
      // The declaration anywhere but first is refused; nothing at all after the prolog is refused.
      expect(withoutDocumentType(`<!-- a -->${DECL}${PLAIN}`)).toBeNull()
      expect(withoutDocumentType(`${DECL}<!-- only a prolog -->`)).toBeNull()
      expect(withoutDocumentType('')).toBeNull()
    })

    it('takes as the first element only a "<" and a character XML lets a name start with', async () => {
      const { withoutDocumentType } = await import('../src/lib/kml')
      // Signs, spaces, marks, surrogates and non-characters that lie between XML's ranges.
      const notNameStarts = ['\ufeff', '\u00d7', '\u00f7', '\u2028', '\u2029', '\ufffe', '\uffff', '\ud800', '\udc00', '\u037e', '\u2000', '\u200b', '\u3000', '\ufdd0', '\u00b7', '\u0300', '-', '.', '9']
      for (const c of notNameStarts) {
        for (const after of ['!DOCTYPE kml [<!ENTITY e "X">]><kml/>', '?xml version="1.0"?><kml/>', '!-- x --><kml/>', 'kml/>']) {
          expect(withoutDocumentType(`${DECL}\n<${c}${after}`), `U+${c.charCodeAt(0).toString(16).padStart(4, '0')} before ${after.slice(0, 9)}`).toBeNull()
        }
      }
      // Names in other scripts, and a letter beyond U+FFFF, are elements as XML says.
      for (const name of ['kml', '_k', ':k', 'é', 'Ωmega', 'карта', '地図', 'ᚠ', '\u{10000}x', 'k\u00b7']) {
        expect(withoutDocumentType(`${DECL}\n<${name}/>`), name).toBe(`\n<${name}/>`)
      }
    })

    it('drops the declaration, so an encoding it names never reaches the parser', async () => {
      const { withoutDocumentType } = await import('../src/lib/kml')
      for (const encoding of ['UTF-16BE', 'UTF-16LE', 'UTF-7', 'ISO-2022-JP', 'utf-8']) {
        const read = withoutDocumentType(`<?xml version="1.0" encoding="${encoding}" standalone="yes"?>\n${PLAIN}`)
        expect(read, encoding).toBe(`\n${PLAIN}`)
      }
    })

    it('reads a ">" or "[" inside a quoted public or system id as part of it, and drops that document type', async () => {
      const { withoutDocumentType } = await import('../src/lib/kml')
      for (const doctype of [
        '<!DOCTYPE kml PUBLIC "-//Made Up//[KML] 2.2>//EN" "kml[1].dtd">',
        "<!DOCTYPE kml SYSTEM 'a>b[c].dtd'>",
        '<!DOCTYPE kml PUBLIC \'x"y\' "p\'q">',
      ]) {
        expect(withoutDocumentType(`${DECL}${doctype}${PLAIN}`), doctype).toBe(PLAIN)
      }
      expect(withoutDocumentType(`${DECL}<!DOCTYPE kml SYSTEM "x.dtd" [<!ENTITY e "X">]>${PLAIN}`)).toBeNull()
      expect(withoutDocumentType(`${DECL}<!DOCTYPE kml SYSTEM "unclosed.dtd>${PLAIN}`)).toBeNull()
    })
  })

  it('descriptions of half-written tags, quotes, comments and spaces are read in a time that grows with their length only', async () => {
    const shapes = [
      '<a "'.repeat(40_000),
      '<a'.repeat(40_000),
      '<a b="'.repeat(40_000),
      "<a b='x".repeat(40_000),
      '<img src="'.repeat(40_000),
      '<img src=x '.repeat(40_000),
      '<script>'.repeat(40_000),
      '<style>x</styl'.repeat(20_000),
      '<!--'.repeat(40_000),
      '<!'.repeat(80_000),
      '</'.repeat(80_000),
      '</a'.repeat(60_000),
      '&#'.repeat(80_000),
      '&amp'.repeat(40_000),
      `${' '.repeat(200_000)}x`,
      `${'\t \t'.repeat(60_000)}\n`,
      '<br>'.repeat(40_000),
      '<!-- --!'.repeat(30_000),
      '<!-- -- >'.repeat(30_000),
      '<textarea>'.repeat(40_000),
      '<script>x</scrip'.repeat(20_000),
      '<xmp><b>'.repeat(40_000),
      `${'a\r\n'.repeat(60_000)}`,
    ]
    for (const html of shapes) {
      expect(await timed(() => htmlToText(html)), JSON.stringify(html.slice(0, 12))).toBeLessThan(500)
    }
    // Through the whole KML reader too, where the description is also searched for pictures.
    for (const html of shapes.slice(0, 6)) {
      const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>x</name><description>${cdataOf(html)}</description><Point><coordinates>-123.37,48.43</coordinates></Point></Placemark></kml>`
      expect(await timed(() => parseImportedFile(new File([kml], 'slow.kml'))), JSON.stringify(html.slice(0, 12))).toBeLessThan(2000)
    }
  })
})

/** Text as a CDATA section. */
const cdataOf = (s: string) => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`

describe('the XML of a KML or GPX file', () => {
  it('never sets a base address and never expands an entity into markup', async () => {
    const { parseXml } = await import('../src/lib/kml')
    const dom = parseXml(
      `<kml xmlns="http://www.opengis.net/kml/2.2"><x:base xmlns:x="http://www.w3.org/1999/xhtml" href="https://${ATTACKER}/"/><base href="https://${ATTACKER}/"></base><Document/></kml>`,
      'KML',
    )
    expect(dom.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'base').length).toBe(0)
    expect(dom.getElementsByTagName('base').length).toBe(0)
    expect(() => parseXml(`<!DOCTYPE kml [<!ENTITY e "&#60;x:base xmlns:x='http://www.w3.org/1999/xhtml' href='https://${ATTACKER}/'/>">]><kml>&e;</kml>`, 'KML')).toThrow('Not a valid KML file')
    expect(parseXml('<!DOCTYPE kml><kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>', 'KML').documentElement.localName).toBe('kml')
  })
})

describe('the same text going out again', () => {
  it('KML and GPX exports carry every name and note out as the same text, and read back the same', async () => {
    const result = await parseImportedFile(new File([hostileKml('round-trip')], 'round-trip.kml'))
    const input = { layers: result.layers, features: result.features }
    const opts = (format: 'kml' | 'gpx') => ({ format, layerIds: result.layers.map((l) => l.id), includePhotos: false, tracksAsLines: false, docName: result.name })
    const kml = featuresToKml(input, opts('kml'))
    const back = await parseImportedFile(new File([kml], 'back.kml'))
    const names = (r: { features: { name: string }[] }) => r.features.map((f) => f.name).sort()
    expect(names(back)).toEqual(names(result))
    const notes = (r: { features: { notes: string }[] }) => r.features.map((f) => f.notes).sort()
    expect(notes(back)).toEqual(notes(result))
    const gpx = featuresToGpx(input, opts('gpx'))
    const fromGpx = await parseImportedFile(new File([gpx], 'back.gpx'))
    for (const f of result.features.filter((f) => f.kind === 'pin')) expect(fromGpx.features.map((g) => g.name)).toContain(f.name)
  })
})

describe('a file sent by QR', () => {
  it('arrives with its name as text and goes through the same importer', async () => {
    const kml = new TextEncoder().encode(hostileKml('qr'))
    const name = `${NAME} <img src=x onerror="window.${PWNED}='qr-file-name'">${BIDI}.kml`
    const got = unpackFile(packFile(name, 'application/vnd.google-earth.kml+xml', kml))
    const result = await parseImportedFile(new File([got.bytes], got.name, { type: got.mime }))
    await drawEverything(result)
  })
})

describe("BC Wildfire Service's words in a live fire's popup", () => {
  it('are text in the popup, with no inline style, however they are written', async () => {
    const bcws = fakeBcws([
      {
        number: 'K10001',
        name: `${hostileMarkup('fire-name')} ${BIDI}`,
        lon: -123.37,
        lat: 48.42,
        extra: { FIRE_CAUSE: hostileMarkup('fire-cause'), GEOGRAPHIC_DESCRIPTION: `${hostileMarkup('fire-place')}${'x'.repeat(2000)}`, FIRE_STATUS: '<b>Out of Control</b>' },
      },
    ])
    const data = parseFires(await fetchFires(phoneGetJson('BC Wildfire Service', bcws.fetch as typeof fetch, 1 << 24)), 0)
    const point = data.points.features[0]
    const node = firePopupNode(liveFirePopupContent(point.properties as Record<string, unknown>))
    container = document.createElement('div')
    container.append(node)
    document.body.append(container)
    expect(madeFromFiles(container)).toEqual([])
    expect(node.querySelector('[style]')).toBeNull()
    expect(node.textContent).toContain(`<script>window.${PWNED}='fire-name'</script>`)
    expect(node.textContent).toContain('<b>Out of Control</b>')
  })
})

describe('links the page downloads a map from', () => {
  it('only a whole https address: never javascript:, data:, blob:, file:, plain http or a path on the page itself', () => {
    for (const url of [
      `javascript:window.${PWNED}=1`,
      'JaVaScRiPt:alert(1)',
      ` javascript:alert(1)`,
      'data:application/vnd.google-earth.kml+xml,<kml/>',
      'blob:https://example.test/0e0c',
      'file:///etc/passwd',
      `http://${ATTACKER}/map.kml`,
      '/maps/index.html',
      '../other/file.json',
      'precache-manifest.json',
    ]) {
      expect(linkRefusal(url), url).not.toBeNull()
    }
    expect(linkRefusal('https://example.test/fire/K61067.kmz')).toBeNull()
  })

  // The crew app's build: links only from its bucket and one folder it adds.
  const crew = pageHosts({ VITE_PACKS_URL: 'https://bucket.example.test/', CARMANAH_MAPS_LINK_HOSTS: 'https://qr.example.test/fires/' }, { embedded: true })

  it('in the crew app, downloads from its bucket and the folder it adds, written plainly', () => {
    for (const url of [
      'https://bucket.example.test/fires/K10001.kmz',
      'https://qr.example.test/fires/K10001.kml',
      'https://QR.Example.TEST/fires/K10001.kml',
      '  https://qr.example.test/fires/K10001.kml\n',
      'https://qr.example.test/fires/sub/K10001.kml?v=2#top',
    ]) {
      expect(linkRefusal(url, crew), url).toBeNull()
    }
  })

  it('in the crew app, refuses every other address however it is written, before asking anything', () => {
    for (const url of [
      'https://elsewhere.example.test/fires/K10001.kml',
      // A user name that names the allowed host, or sits in front of it.
      'https://qr.example.test@elsewhere.example.test/fires/x.kml',
      'https://elsewhere.example.test@qr.example.test/fires/x.kml',
      'https://user:pass@qr.example.test/fires/x.kml',
      // Backslashes, which a browser reads as slashes.
      'https:\\\\elsewhere.example.test\\fires\\x.kml',
      'https://qr.example.test\\@elsewhere.example.test/fires/x.kml',
      'https:/\\elsewhere.example.test/x.kml',
      // Tabs and line breaks inside, which a browser drops.
      'https://qr.exa\tmple.test/fires/x.kml',
      'https://qr.example.test/fi\nres/x.kml',
      'https://elsewhere\r.example.test/fires/x.kml',
      // A trailing dot, another port, no scheme.
      'https://qr.example.test./fires/x.kml',
      'https://qr.example.test:8443/fires/x.kml',
      '//elsewhere.example.test/fires/x.kml',
      // Out of the folder, plainly or encoded.
      'https://qr.example.test/fires/../other.kml',
      'https://qr.example.test/fires/%2e%2e/other.kml',
      'https://qr.example.test/fires/%2E%2E/other.kml',
      'https://qr.example.test/fires/..%2fother.kml',
      'https://qr.example.test/fires/..%2Fother.kml',
      'https://qr.example.test/fires/..%5cother.kml',
      'https://qr.example.test/firesx/other.kml',
      'https://qr.example.test/other.kml',
      // A look-alike letter (Cyrillic a), and hosts that only start or end the same.
      'https://qr.ex\u0430mple.test/fires/x.kml',
      'https://qr.example.test.elsewhere.example/fires/x.kml',
      'https://evilqr.example.test/fires/x.kml',
      'https://qr.example.testx/fires/x.kml',
      'https://bucket.example.test.attacker.invalid/x.kml',
      'http://qr.example.test/fires/x.kml',
      'ftp://qr.example.test/fires/x.kml',
    ]) {
      expect(linkRefusal(url, crew), JSON.stringify(url)).not.toBeNull()
    }
    expect(linkMayFetch('https://elsewhere.example.test/x.kml', crew)).toBe(false)
    expect(linkMayFetch('https://qr.example.test/fires/x.kml', crew)).toBe(true)
    // Hosts that are on the list but not for links: the map tiles.
    expect(linkMayFetch('https://tiles.openfreemap.org/planet', crew)).toBe(false)
    expect(linkRefusal('https://tiles.openfreemap.org/planet', crew)).not.toBeNull()
  })

  it('a refused link is never asked for', async () => {
    fetched.length = 0
    // As in the crew app's build, which has no files a short address may name.
    await expect(fetchFileFromUrl(`data:text/plain,<script>window.${PWNED}=1</script>`, { ownFiles: null })).rejects.toThrow("That isn't a web link")
    await expect(fetchFileFromUrl('/maps/precache-manifest.json', { ownFiles: null })).rejects.toThrow("That isn't a web link")
    await expect(fetchFileFromUrl('test-fire.kml', { ownFiles: null })).rejects.toThrow("That isn't a web link")
    expect(fetched).toEqual([])
  })

  it("on the website, a ?kml= link may name one of the website's own files by a short address, and nothing outside its folder", () => {
    const site = { href: 'https://site.example.test/carmanah-maps/?kml=test-fire.kml', base: '/carmanah-maps/' }
    expect(ownFileLink('test-fire.kml', site)).toBe('https://site.example.test/carmanah-maps/test-fire.kml')
    expect(ownFileLink('/carmanah-maps/reference/x.kml', site)).toBe('https://site.example.test/carmanah-maps/reference/x.kml')
    for (const url of [
      '../other/file.json',
      '/other/file.json',
      '%2e%2e/other/file.json',
      '..%2fother/file.json',
      '//elsewhere.example.test/carmanah-maps/x.kml',
      'https://elsewhere.example.test/carmanah-maps/x.kml',
      'https://user@site.example.test/carmanah-maps/x.kml',
      `javascript:window.${PWNED}=1`,
      'data:text/plain,x',
      'blob:https://site.example.test/0e0c',
      'test\tfire.kml',
      'a\\b.kml',
    ]) {
      expect(ownFileLink(url, site), url).toBeNull()
    }
    expect(ownFileLink('test-fire.kml', null)).toBeNull()
  })
})
