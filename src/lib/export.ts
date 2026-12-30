/**
 * Exports for sharing My Data, written so Avenza Maps, Google Earth and QGIS
 * all read them:
 *
 * - KMZ: doc.kml + files/ (symbol icons) + images/ (photos). One <Folder> per
 *   layer (nested for sublayers), typed attributes as <Schema>/<SchemaData>,
 *   picklists as avenza:picklist, one shared <Style> per distinct look.
 *   Photos are referenced the way Avenza writes them: an <img> list in the
 *   "pdfmaps_photos" field, files under images/ — and in <description> too,
 *   for Google Earth.
 * - KML: the same without photos or icon files.
 * - GPX: placemarks as waypoints, lines/tracks (with times) and areas as tracks.
 * - CSV: placemarks only, one column per attribute.
 *
 * A track that was paused keeps its gaps: gx:MultiTrack (one gx:Track per
 * segment, no interpolation) in KML, one <trkseg> per segment in GPX.
 *
 * Plain KML 2.2 in XSD element order; the only extensions are gx:Track and
 * namespaced elements inside Document <ExtendedData> (allowed by KML 2.2).
 * Format notes and assumptions: docs/avenza-layers.md.
 */
import type { Position } from 'geojson'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { DEFAULT_FILL_OPACITY, DEFAULT_LINE_WIDTH, type UserFeature } from './features'
import { KML_TYPE, layersThatHold, layerTree, type AttrField, type Layer } from './layers'
import { AVENZA_NS, CARMANAH_NS, GX_NS, KML_NS, NOTES_FIELD, PHOTOS_FIELD } from './kml'
import { CSV_COLUMNS, dotPng, GPX_CREATOR, sharedSymbolKey } from './symbols'
import { isFirstSetSymbol, isImportedIcon, isSymbolKeyShaped } from './symbol-set'
import { toCsv } from './csv'
import { lowerFirst, plainError } from './plain-errors'
import { bytesToBase64, filesystemPlugin, nativeCapacitor, sharePlugin } from './storage/capacitor'
import { splitSegments } from './track'

export type ExportFormat = 'kmz' | 'kml' | 'gpx' | 'csv'

export interface ExportOptions {
  format: ExportFormat
  /** Layers to include. A layer's sublayers are only included if listed too. */
  layerIds: string[]
  /** KMZ: embed photos. */
  includePhotos: boolean
  /** Write recorded tracks as plain lines (KML LineString; GPX without times). */
  tracksAsLines: boolean
  docName: string
}

export interface ExportInput {
  layers: Layer[]
  features: UserFeature[]
  /** Photos per feature id, oldest first (KMZ). */
  photos?: Map<string, Blob[]>
  /** Picture for a pin symbol key (KMZ): a PNG for a field or NWCG symbol,
   * the stored picture for 'icon-<id>'. Null = none: a plain pin, or a key
   * this version of the app can't draw. */
  symbolPng?: (symbol: string) => Promise<Blob | null>
}

export interface ExportFile {
  filename: string
  mime: string
  content: string | Blob
}

// ---------- helpers ----------

const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g

function esc(s: string): string {
  return s
    .replace(BAD_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const cdata = (s: string) => `<![CDATA[${s.replace(BAD_XML, '').replace(/]]>/g, ']]]]><![CDATA[>')}]]>`

/** '#rrggbb' + opacity (0–1) → KML aabbggrr. */
export function kmlColor(hex: string, opacity = 1): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  const a = Math.max(0, Math.min(255, Math.round(opacity * 255)))
    .toString(16)
    .padStart(2, '0')
  return (m ? `${a}${m[3]}${m[2]}${m[1]}` : `${a}ffffff`).toLowerCase()
}

const num = (n: number) => String(n)
const coordStr = (p: Position) => p.slice(0, 3).map(num).join(',')
const iso = (t: number) => new Date(t).toISOString()

function asciiSlug(s: string, fallback: string): string {
  const out = s
    .normalize('NFKD')
    .replace(/[^\w-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60)
  return out || fallback
}

function extFor(blob: Blob, fallback = 'jpg'): string {
  const t = blob.type.toLowerCase()
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg'
  if (t.includes('png')) return 'png'
  if (t.includes('gif')) return 'gif'
  if (t.includes('webp')) return 'webp'
  if (t.includes('heic')) return 'heic'
  if (t.includes('heif')) return 'heif'
  return fallback
}

const isTrack = (f: UserFeature) =>
  f.kind === 'line' && !!f.times && f.times.length === (f.coordinates as Position[]).length

/** The exported layer tree: chosen layers, a layer at the top if its parent
 * wasn't chosen. Features of chosen layers only. A chosen layer that holds
 * nothing (no features, no attribute fields, no sublayer that holds
 * something: layersThatHold) is left out, so ticking every layer doesn't
 * send the receiver an empty "Placemarks" layer. */
export function exportSelection(input: Pick<ExportInput, 'layers' | 'features'>, layerIds: Iterable<string>) {
  const chosen = new Set(layerIds)
  const features = input.features.filter((f) => chosen.has(f.layerId))
  const picked = input.layers.filter((l) => chosen.has(l.id))
  const holding = layersThatHold(picked, features)
  const layers = picked
    .filter((l) => holding.has(l.id))
    .map((l) => (l.parentId && holding.has(l.parentId) ? l : { ...l, parentId: undefined }))
  const tree = layerTree(layers)
  return { layers, tree, features }
}

function pathsIn(tree: { layer: Layer; depth: number }[]): Map<string, string> {
  const byId = new Map(tree.map((t) => [t.layer.id, t.layer]))
  const out = new Map<string, string>()
  for (const { layer } of tree) {
    const names = [layer.name]
    let p = layer.parentId ? byId.get(layer.parentId) : undefined
    while (p) {
      names.unshift(p.name)
      p = p.parentId ? byId.get(p.parentId) : undefined
    }
    out.set(layer.id, names.join(' / '))
  }
  return out
}

// ---------- KML ----------

/** A symbol key our metadata can name: the shape of a key, and not a picture
 * that only lives on this phone ('icon-…', which travels as a file instead). */
const namedSymbol = (symbol: string | undefined): symbol is string =>
  isSymbolKeyShaped(symbol) && !isImportedIcon(symbol)

/**
 * The attribute our metadata names a symbol in. `symbol` for the ones every
 * version of the app can draw (the first field symbols and the NWCG set),
 * `sym` for all the rest. Versions from before the field symbol set take any
 * `symbol` as theirs and hide a pin whose symbol they have no picture for;
 * they don't read `sym`, so for a newer symbol they show the picture in the
 * file (KMZ) or a plain pin in the pin's colour (KML, QR). From this version
 * on, a reader takes either and falls back the same way for a key it doesn't
 * know (kml.ts, metaSymbolKey).
 */
function symbolAttribute(key: string): string {
  return `${isFirstSetSymbol(key) ? 'symbol' : 'sym'}="${esc(key)}"`
}

export interface KmlAssets {
  /** Icon file path in the KMZ for a symbol key, or 'dot' for a plain pin. */
  iconPath?: (symbol: string | 'dot') => string | undefined
  /** Photo paths (images/…) per feature id. */
  photoRefs?: Map<string, string[]>
}

export function featuresToKml(input: ExportInput, opts: ExportOptions, assets: KmlAssets = {}): string {
  const { tree, features } = exportSelection(input, opts.layerIds)
  const styles = new Map<string, string>() // body → id
  const styleId = (body: string) => {
    if (!styles.has(body)) styles.set(body, `style${styles.size}`)
    return styles.get(body)!
  }
  const iconStyle = (symbol: string | undefined, color: string, remoteHref?: string) => {
    // The remote icon an imported pin came with (also when the pin is drawn
    // as one of our symbols because of that icon's name: the symbol goes in
    // our metadata, the icon stays the file's own), or a symbol's own picture
    // (a KMZ carries one per symbol it can draw): these keep their own colours.
    const own = remoteHref ?? (symbol ? assets.iconPath?.(symbol) : undefined)
    // Everything else is a plain pin: a white dot tinted to the pin's colour.
    // That includes a symbol with no picture in this file (a KML has none; a
    // KMZ has none for a key this version can't draw): another app shows a
    // pin in the right colour, and ours reads the symbol from the metadata.
    const href = own ?? assets.iconPath?.('dot')
    const tint = own ? '' : `<color>${kmlColor(color)}</color>`
    const icon = href
      ? `<Icon><href>${esc(href)}</href></Icon><hotSpot x="0.5" y="0.5" xunits="fraction" yunits="fraction"/>`
      : ''
    return tint || icon ? `<IconStyle>${tint}${icon}</IconStyle>` : ''
  }
  const lineStyle = (color: string, width: number) =>
    `<LineStyle><color>${kmlColor(color)}</color><width>${num(width)}</width></LineStyle>`
  const polyStyle = (fill: string, opacity: number, outline: boolean) =>
    `<PolyStyle><color>${kmlColor(fill, opacity)}</color>${opacity === 0 ? '<fill>0</fill>' : ''}${
      outline ? '' : '<outline>0</outline>'
    }</PolyStyle>`

  const featureStyle = (f: UserFeature) => {
    const width = f.width ?? DEFAULT_LINE_WIDTH
    if (f.kind === 'pin') return styleId(iconStyle(f.symbol || undefined, f.color, f.iconHref))
    if (f.kind === 'line') return styleId(lineStyle(f.color, width))
    return styleId(
      lineStyle(f.color, width) +
        polyStyle(f.fill ?? f.color, f.fillOpacity ?? DEFAULT_FILL_OPACITY, width > 0),
    )
  }
  const layerStyle = (l: Layer) => {
    const s = l.style
    return styleId(
      iconStyle(s.symbol, s.color) +
        lineStyle(s.color, s.width ?? DEFAULT_LINE_WIDTH) +
        polyStyle(s.fill ?? s.color, s.fillOpacity ?? DEFAULT_FILL_OPACITY, true),
    )
  }

  // Schemas: one per layer, Avenza-style (built-in Description + Photos first).
  const schemaIds = new Map<string, string>()
  const schemaXml: string[] = []
  const picklists: string[] = []
  tree.forEach(({ layer }, i) => {
    const id = `schema${i}`
    schemaIds.set(layer.id, id)
    const fields = layer.schema.filter((f) => f.name && f.name !== NOTES_FIELD && f.name !== PHOTOS_FIELD)
    schemaXml.push(
      `    <Schema id="${id}" name="${id}">\n` +
        `      <SimpleField type="string" name="${NOTES_FIELD}"/>\n` +
        `      <SimpleField type="string" name="${PHOTOS_FIELD}"><displayName>Photos</displayName></SimpleField>\n` +
        fields.map((f) => `      <SimpleField type="${KML_TYPE[f.type]}" name="${esc(f.name)}"/>\n`).join('') +
        `    </Schema>`,
    )
    for (const f of fields) {
      if (!f.picklist?.length) continue
      picklists.push(
        `      <avenza:picklist schemaUrl="${id}" avenza:field="${esc(f.name)}">` +
          f.picklist.map((v) => `<avenza:picklistvalue>${cdata(v)}</avenza:picklistvalue>`).join('') +
          `</avenza:picklist>`,
      )
    }
  })

  const meta: string[] = []
  const placemarkIds = new Map(features.map((f, i) => [f.id, `f${i + 1}`]))
  const layerIds = new Map(tree.map(({ layer }, i) => [layer.id, `L${i + 1}`]))

  const placemark = (f: UserFeature, schema: AttrField[], indent: string) => {
    const pid = placemarkIds.get(f.id)!
    const photos = assets.photoRefs?.get(f.id) ?? []
    const imgs = photos.map((p) => `<img src="${esc(p)}" /><br />`).join('')
    const notesHtml = esc(f.notes).replace(/\r?\n/g, '<br/>')
    const desc = f.notes || photos.length
      ? `<description>${cdata([notesHtml, imgs].filter(Boolean).join('<br/>'))}</description>`
      : ''
    const attrs = (f.attributes ?? []).filter((a) => a.k && a.v !== '')
    // A layer field's first value goes in its <SchemaData>; any other value
    // under that name (a pin can hold a name twice) goes as a <Data> of its
    // own, so it isn't left behind.
    const first = new Map<string, { k: string; v: string }>()
    for (const s of schema) {
      const a = attrs.find((x) => x.k === s.name)
      if (a) first.set(s.name, a)
    }
    const data = attrs
      .filter((a) => first.get(a.k) !== a)
      .map((a) => `<Data name="${esc(a.k)}"><value>${esc(a.v)}</value></Data>`)
    const simple = [
      ...(f.notes ? [`<SimpleData name="${NOTES_FIELD}">${esc(f.notes)}</SimpleData>`] : []),
      ...(imgs ? [`<SimpleData name="${PHOTOS_FIELD}">${cdata(imgs)}</SimpleData>`] : []),
      ...[...first.values()].map((a) => `<SimpleData name="${esc(a.k)}">${esc(a.v)}</SimpleData>`),
    ]
    const ext =
      data.length || simple.length
        ? `<ExtendedData>${data.join('')}${
            simple.length ? `<SchemaData schemaUrl="#${schemaIds.get(f.layerId)}">${simple.join('')}</SchemaData>` : ''
          }</ExtendedData>`
        : ''
    // What plain KML can't carry: our symbol key (and the pin colour behind
    // it), and geofence settings.
    // (Imported icons travel as files/ images instead: their ids are local.)
    const symbolPin = f.kind === 'pin' && namedSymbol(f.symbol)
    if (symbolPin || f.geofence) {
      const a = [`ref="${pid}"`]
      if (symbolPin) a.push(symbolAttribute(f.symbol!), `color="${esc(f.color)}"`)
      if (f.geofence) {
        a.push(`fence="${f.geofence.radiusM ?? 0}"`, `fenceOn="${f.geofence.enabled ? 1 : 0}"`)
      }
      meta.push(`      <carmanah:feature ${a.join(' ')}/>`)
    }
    let geom: string
    if (f.kind === 'pin') {
      geom = `<Point><coordinates>${coordStr(f.coordinates as Position)}</coordinates></Point>`
    } else if (f.kind === 'line' && isTrack(f) && !opts.tracksAsLines) {
      const pts = f.coordinates as Position[]
      const track = (seg: number[]) =>
        `<gx:Track>` +
        seg.map((i) => `<when>${iso(f.times![i])}</when>`).join('') +
        seg.map((i) => `<gx:coord>${num(pts[i][0])} ${num(pts[i][1])} ${num(pts[i][2] ?? 0)}</gx:coord>`).join('') +
        `</gx:Track>`
      const segs = splitSegments(pts.map((_, i) => i), f.segmentStarts)
      geom =
        segs.length > 1
          ? `<gx:MultiTrack><gx:interpolate>0</gx:interpolate>${segs.map(track).join('')}</gx:MultiTrack>`
          : track(segs[0])
    } else if (f.kind === 'line') {
      const line = (c: Position[]) =>
        `<LineString><tessellate>1</tessellate><coordinates>${c.map(coordStr).join(' ')}</coordinates></LineString>`
      const segs = splitSegments(f.coordinates as Position[], f.segmentStarts)
      geom = segs.length > 1 ? `<MultiGeometry>${segs.map(line).join('')}</MultiGeometry>` : line(segs[0])
    } else {
      const ring = (r: Position[]) =>
        `<LinearRing><coordinates>${[...r, r[0]].map(coordStr).join(' ')}</coordinates></LinearRing>`
      geom =
        `<Polygon><tessellate>1</tessellate><outerBoundaryIs>${ring(f.coordinates as Position[])}</outerBoundaryIs>` +
        (f.holes ?? []).map((h) => `<innerBoundaryIs>${ring(h)}</innerBoundaryIs>`).join('') +
        `</Polygon>`
    }
    return (
      `${indent}<Placemark id="${pid}"><name>${esc(f.name)}</name>${desc}` +
      `<TimeStamp><when>${iso(f.createdAt)}</when></TimeStamp>` +
      `<styleUrl>#${featureStyle(f)}</styleUrl>${ext}${geom}</Placemark>`
    )
  }

  const byLayer = new Map<string, UserFeature[]>()
  for (const f of features) {
    if (!byLayer.has(f.layerId)) byLayer.set(f.layerId, [])
    byLayer.get(f.layerId)!.push(f)
  }
  const children = (parentId: string | undefined) => tree.filter((t) => t.layer.parentId === parentId)
  const folder = (layer: Layer, depth: number): string => {
    const ind = '    ' + '  '.repeat(depth)
    if (namedSymbol(layer.style.symbol)) {
      meta.push(`      <carmanah:layer ref="${layerIds.get(layer.id)}" ${symbolAttribute(layer.style.symbol)}/>`)
    }
    const items = [
      ...(byLayer.get(layer.id) ?? []).map((f) => placemark(f, layer.schema, ind + '  ')),
      ...children(layer.id).map((c) => folder(c.layer, depth + 1)),
    ]
    return (
      `${ind}<Folder id="${layerIds.get(layer.id)}">\n` +
      `${ind}  <name>${esc(layer.name)}</name>\n` +
      (layer.visible ? '' : `${ind}  <visibility>0</visibility>\n`) +
      `${ind}  <styleUrl>#${layerStyle(layer)}</styleUrl>\n` +
      `${ind}  <ExtendedData><SchemaData schemaUrl="#${schemaIds.get(layer.id)}"/></ExtendedData>\n` +
      items.map((s) => s + '\n').join('') +
      `${ind}</Folder>`
    )
  }
  const folders = children(undefined).map((t) => folder(t.layer, 0))

  const styleXml = [...styles.entries()].map(
    ([body, id]) => `    <Style id="${id}">${body}</Style>`,
  )
  const extended =
    picklists.length || meta.length ? `    <ExtendedData>\n${[...picklists, ...meta].join('\n')}\n    </ExtendedData>\n` : ''

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<kml xmlns="${KML_NS}" xmlns:gx="${GX_NS}" xmlns:avenza="${AVENZA_NS}" xmlns:carmanah="${CARMANAH_NS}">\n` +
    `  <Document>\n` +
    `    <name>${esc(opts.docName)}</name>\n` +
    styleXml.map((s) => s + '\n').join('') +
    extended +
    schemaXml.map((s) => s + '\n').join('') +
    folders.map((s) => s + '\n').join('') +
    `  </Document>\n` +
    `</kml>\n`
  )
}

/** KMZ: doc.kml first (Google Earth reads the first KML), then icons in
 * files/ and photos in images/. Images are stored, not re-compressed. */
export async function featuresToKmz(input: ExportInput, opts: ExportOptions): Promise<Blob> {
  const { tree, features } = exportSelection(input, opts.layerIds)
  const zip: Zippable = { 'doc.kml': new Uint8Array() }
  const store = async (path: string, blob: Blob) => {
    zip[path] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]
  }

  // Icons: one file per symbol used, named by its key, plus the tintable dot.
  // A key this version can't draw goes out with the picture it came in with
  // (symbolIcon), so the next phone has something to show for it too.
  const iconPaths = new Map<string, string>()
  const symbols = new Map<string, string | undefined>()
  const used = (symbol: string | undefined, picture: string | undefined) => {
    if (symbol && !symbols.get(symbol)) symbols.set(symbol, picture)
  }
  // (A pin that still has the web icon it came with goes out with that link, not a file.)
  for (const f of features) if (f.kind === 'pin' && !f.iconHref) used(f.symbol, f.symbolIcon)
  for (const { layer } of tree) used(layer.style.symbol, layer.style.symbolIcon)
  const taken = new Set<string>()
  for (const [sym, picture] of symbols) {
    const png = (await input.symbolPng?.(sym)) ?? (picture ? await input.symbolPng?.(picture) : null)
    if (!png) continue
    const base = `files/${asciiSlug(sym, 'icon').slice(0, 48)}`
    const ext = extFor(png, 'png')
    let path = `${base}.${ext}`
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base}_${n}.${ext}`
    taken.add(path.toLowerCase())
    await store(path, png)
    iconPaths.set(sym, path)
  }
  zip['files/dot.png'] = [dotPng(), { level: 0 }]
  iconPaths.set('dot', 'files/dot.png')

  // Photos: images/<feature name>.jpg, images/<feature name>_2.jpg …
  const photoRefs = new Map<string, string[]>()
  if (opts.includePhotos && input.photos) {
    const used = new Set<string>()
    for (const f of features) {
      const blobs = input.photos.get(f.id) ?? []
      const refs: string[] = []
      for (const blob of blobs) {
        const base = asciiSlug(f.name, 'photo')
        let path = `images/${base}.${extFor(blob)}`
        for (let n = 2; used.has(path.toLowerCase()); n++) path = `images/${base}_${n}.${extFor(blob)}`
        used.add(path.toLowerCase())
        await store(path, blob)
        refs.push(path)
      }
      if (refs.length) photoRefs.set(f.id, refs)
    }
  }

  zip['doc.kml'] = strToU8(
    featuresToKml(input, opts, { iconPath: (s) => iconPaths.get(s), photoRefs }),
  )
  const zipped = zipSync(zip)
  return new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/vnd.google-earth.kmz' })
}

// ---------- GPX ----------

export function featuresToGpx(input: ExportInput, opts: ExportOptions): string {
  const { features } = exportSelection(input, opts.layerIds)
  const pt = (tag: string, p: Position, time?: number, extra = '') =>
    `<${tag} lat="${num(p[1])}" lon="${num(p[0])}">` +
    (p[2] !== undefined ? `<ele>${num(p[2])}</ele>` : '') +
    (time !== undefined ? `<time>${iso(time)}</time>` : '') +
    extra +
    `</${tag}>`
  // GPX (and CSV below) carry a symbol as its key: exact, the same in every
  // version of the app, and what older versions match too. They can't carry
  // Avenza's icon link, so a pin drawn as one of our symbols by the alias
  // table is named by that symbol.
  const wpts = features
    .filter((f) => f.kind === 'pin')
    .map((f) =>
      '  ' +
      pt(
        'wpt',
        f.coordinates as Position,
        f.createdAt,
        `<name>${esc(f.name)}</name>` +
          (f.notes ? `<desc>${esc(f.notes)}</desc>` : '') +
          (sharedSymbolKey(f) ? `<sym>${esc(sharedSymbolKey(f))}</sym>` : ''),
      ),
    )
  const trks = features
    .filter((f) => f.kind !== 'pin')
    .map((f) => {
      const pts = f.coordinates as Position[]
      const ring = f.kind === 'area' ? [...pts, pts[0]] : pts
      const times = isTrack(f) && !opts.tracksAsLines ? f.times : undefined
      // A paused track: one <trkseg> per segment ("start a new Track Segment
      // for each continuous span", GPX 1.1).
      const segs = splitSegments(
        ring.map((_, i) => i),
        f.kind === 'line' ? f.segmentStarts : undefined,
      )
      const trksegs = segs
        .map((seg) => `    <trkseg>\n${seg.map((i) => `      ${pt('trkpt', ring[i], times?.[i])}`).join('\n')}\n    </trkseg>`)
        .join('\n')
      return (
        `  <trk><name>${esc(f.name)}</name>${f.notes ? `<desc>${esc(f.notes)}</desc>` : ''}\n` +
        `${trksegs}\n  </trk>`
      )
    })
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    // The reader knows its own files by this creator (symbols.ts, isOwnGpxCreator).
    `<gpx version="1.1" creator="${esc(GPX_CREATOR)}" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    `  <metadata><name>${esc(opts.docName)}</name></metadata>\n` +
    [...wpts, ...trks].join('\n') +
    `\n</gpx>\n`
  )
}

// ---------- CSV ----------

/** Placemarks only (like Avenza): one row each, one column per attribute.
 * The first columns are CSV_COLUMNS, always: the reader knows its own files
 * by them (symbols.ts, isOwnCsvHeader). A layer's fields are columns only if
 * it has placemarks here: a CSV has no room for a layer's form, so a layer
 * with no placemarks holds nothing for it. */
export function featuresToCsv(input: ExportInput, opts: ExportOptions): string {
  const { tree, features } = exportSelection(input, opts.layerIds)
  const paths = pathsIn(tree)
  const pins = features.filter((f) => f.kind === 'pin')
  const pinLayers = new Set(pins.map((f) => f.layerId))
  const names: string[] = []
  const named = (name: string) => {
    if (name.trim() && !names.includes(name)) names.push(name)
  }
  for (const { layer } of tree) {
    if (!pinLayers.has(layer.id)) continue
    for (const s of layer.schema) named(s.name)
  }
  for (const f of pins) for (const a of f.attributes ?? []) named(a.k)
  const columns = csvColumns(names, pins)
  const reserved = new Set(CSV_COLUMNS.map((c) => c.toLowerCase()))
  const header = [
    ...CSV_COLUMNS,
    ...columns.map(({ header: k }) => (reserved.has(k.trim().toLowerCase()) ? `${k} (attribute)` : k)),
  ]
  const rows = pins.map((f) => {
    const [lng, lat, alt] = f.coordinates as Position
    return [
      f.name,
      num(lat),
      num(lng),
      alt !== undefined ? num(alt) : '',
      f.notes,
      paths.get(f.layerId) ?? '',
      sharedSymbolKey(f),
      f.color,
      iso(f.createdAt),
      ...columns.map((c) => c.value(f.attributes ?? [])),
    ]
  })
  return toCsv([header, ...rows])
}

// ---------- One call for the UI ----------

type Attrs = { k: string; v: string }[]
const blank = (v: string) => v.trim() === ''

/**
 * The attribute columns of a CSV, from field names in order. A CSV's reader
 * trims headers, so names that differ only by spaces around them ("Crew" and
 * "Crew ", stored before names were trimmed, or from a file) share one
 * column, headed by the trimmed name, holding the value that isn't blank;
 * unless a pin holds two different values among them, when each name keeps a
 * column of its own (and a name a pin has more than once, one per value), so
 * nothing is left out.
 */
function csvColumns(names: string[], pins: UserFeature[]): { header: string; value: (attrs: Attrs) => string }[] {
  const groups = new Map<string, string[]>()
  for (const n of names) groups.set(n.trim(), [...(groups.get(n.trim()) ?? []), n])
  const filled = (attrs: Attrs, group: string[]) =>
    attrs.filter((a) => group.includes(a.k) && !blank(a.v)).map((a) => a.v)
  const columns: { header: string; value: (attrs: Attrs) => string }[] = []
  for (const [trimmed, group] of groups) {
    const apart = pins.some((f) => new Set(filled(f.attributes ?? [], group)).size > 1)
    if (!apart) {
      columns.push({ header: trimmed, value: (attrs) => filled(attrs, group)[0] ?? '' })
      continue
    }
    for (const name of group) {
      const most = Math.max(1, ...pins.map((f) => new Set(filled(f.attributes ?? [], [name])).size))
      for (let n = 0; n < most; n++) {
        columns.push({ header: name, value: (attrs) => [...new Set(filled(attrs, [name]))][n] ?? '' })
      }
    }
  }
  return columns
}

/** "2026-12-29": the phone's own date, as a person reads it (toISOString's is UTC's: the next day by evening in BC). */
export function localDay(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The layers picked hold nothing the format can carry: no file is made. The
 * message is for the person who asked for it. */
export class NothingToExport extends Error {
  constructor(format: ExportFormat) {
    super(
      format === 'csv'
        ? 'Nothing to export: the layers you picked have no placemarks, and a CSV holds placemarks only.'
        : 'Nothing to export: the layers you picked have no features.',
    )
    this.name = 'NothingToExport'
  }
}

/** What to tell the person when an export makes no file: nothing to export
 * in its own words (it isn't a failure), anything else as "Export failed: …". */
export function exportProblem(err: unknown): string {
  return err instanceof NothingToExport ? plainError(err) : `Export failed: ${lowerFirst(plainError(err))}`
}

export async function buildExport(input: ExportInput, opts: ExportOptions): Promise<ExportFile> {
  // Never an empty file: one with no features would only arrive as empty layers.
  const { features } = exportSelection(input, opts.layerIds)
  if (!features.some((f) => opts.format !== 'csv' || f.kind === 'pin')) throw new NothingToExport(opts.format)
  const stamp = localDay()
  const base = `${asciiSlug(opts.docName, 'carmanah-maps').toLowerCase().replace(/_/g, '-')}-${stamp}`
  switch (opts.format) {
    case 'kmz':
      return {
        filename: `${base}.kmz`,
        mime: 'application/vnd.google-earth.kmz',
        content: await featuresToKmz(input, opts),
      }
    case 'kml':
      return {
        filename: `${base}.kml`,
        mime: 'application/vnd.google-earth.kml+xml',
        content: featuresToKml(input, opts),
      }
    case 'gpx':
      return { filename: `${base}.gpx`, mime: 'application/gpx+xml', content: featuresToGpx(input, opts) }
    case 'csv':
      return { filename: `${base}.csv`, mime: 'text/csv', content: featuresToCsv(input, opts) }
  }
}

// ---------- Sharing ----------
//
// In the crew app's store build (rebuild plan §0) files go to the phone's own
// share sheet through Capacitor's Filesystem and Share plugins, so AirDrop,
// Quick Share and "Open in Avenza Maps" work there; Android's web view has no
// Web Share at all. The plugins are reached through window.Capacitor
// (src/lib/storage/capacitor.ts; the crew app loads its /capacitor.js before
// this page's scripts): there is no Capacitor package in this app.
// Everywhere else, the Web Share API.

/** Each share's copy lives in Cache `shared/maps-<id>/`, removed once the
 * share ends. The crew app clears Cache `shared/` as well when it starts and
 * when someone signs out, so nobody's files wait there for the next person. */
const SHARE_DIR = 'shared'
/** After a completed share the copy stays this long: on Android the app it
 * went to gets a link to the file and may read it after the person is back. */
const SHARE_COPY_KEEP_MS = 2 * 60 * 1000
/** Bytes per bridge call. A multiple of 3, so each piece is whole base64;
 * pieces keep a large map original from becoming one huge string. */
const SHARE_CHUNK = 3 * 1024 * 1024

function shareId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A name the share sheet and the phone's file system both take. */
function shareFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim().slice(0, 120) || 'Carmanah Maps file'
}

const isCancel = (err: unknown) => {
  const e = err as { name?: string; message?: string } | null
  return e?.name === 'AbortError' || /cancel/i.test(String(e?.message ?? err ?? ''))
}

/**
 * Share through the store app's share sheet: write the file to Cache with the
 * Filesystem plugin, hand its file:// URI to the Share plugin, then delete
 * the copy (at once if the share was cancelled or failed, a little later if
 * it went through). Null when this isn't the store app. Throws if the file
 * couldn't be written or shared.
 */
export async function shareNatively(file: File): Promise<'shared' | 'cancelled' | null> {
  const cap = nativeCapacitor()
  const filesystem = cap && filesystemPlugin(cap)
  const share = cap && sharePlugin(cap)
  if (!filesystem || !share) return null

  const folder = `${SHARE_DIR}/maps-${shareId()}`
  const path = `${folder}/${shareFileName(file.name)}`
  let outcome: 'shared' | 'cancelled' | 'failed' = 'failed'
  try {
    let uri = ''
    let offset = 0
    do {
      const data = bytesToBase64(new Uint8Array(await file.slice(offset, offset + SHARE_CHUNK).arrayBuffer()))
      if (offset === 0) {
        uri = (await filesystem.writeFile({ path, data, directory: 'CACHE', recursive: true })).uri
      } else {
        await filesystem.appendFile({ path, data, directory: 'CACHE' })
      }
      offset += SHARE_CHUNK
    } while (offset < file.size)
    try {
      // Unlike the Web Share API's, the Share plugin's title adds no item: it
      // is the subject line only (iOS: the share sheet's "subject", for Mail;
      // Android: EXTRA_SUBJECT). @capacitor/share 8.0.3, SharePlugin.swift
      // and SharePlugin.java.
      await share.share({ title: file.name, files: [uri] })
      outcome = 'shared'
    } catch (err) {
      if (!isCancel(err)) throw err
      outcome = 'cancelled'
    }
    return outcome
  } finally {
    const remove = () =>
      filesystem.rmdir({ path: folder, directory: 'CACHE', recursive: true }).catch(() => {
        // already gone (the crew app cleared it), or never written
      })
    if (outcome === 'shared') setTimeout(remove, SHARE_COPY_KEEP_MS)
    else void remove()
  }
}

/** Share via the OS share sheet when available (AirDrop to Avenza on
 * iPhone), otherwise download. In the store app: its own share sheet.
 * Closing the share sheet is a cancel: nothing is downloaded. */
export async function shareOrDownload(
  filename: string,
  mime: string,
  content: string | Blob,
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([content], filename, { type: mime })
  const native = await shareNatively(file)
  if (native) return native
  if (navigator.canShare?.({ files: [file] })) {
    try {
      // The file alone. Safari makes a title a second item: "Save to Files"
      // offered "Save as 2 Items" and wrote a text.txt holding the file's
      // name beside it, and other targets got that text with the file.
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (err) {
      // Only AbortError is the person closing the sheet. Every other failure
      // downloads instead: NotAllowedError when the tap's permission lapsed
      // while the file was made (photos in a KMZ), and Chrome on Android,
      // whose canShare says yes to a KMZ, KML or GPX and whose share then
      // answers "NotAllowedError: Permission denied" every time.
      if ((err as { name?: unknown } | null)?.name === 'AbortError') return 'cancelled'
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  return 'downloaded'
}
