import { useState } from 'react'
import type { UserFeature } from '../lib/features'
import { isFormField, layerTree, subtreeIds, type Layer } from '../lib/layers'
import { exportSelection, type ExportFormat, type ExportOptions } from '../lib/export'
import { qrSendFormatFor } from '../lib/qr/send'

interface ExportSheetProps {
  layers: Layer[]
  features: UserFeature[]
  /** Layers ticked when the sheet opens. */
  initialLayerIds: string[]
  busy: boolean
  onExport: (opts: ExportOptions) => void
  /** Play the chosen layers as QR codes for another phone's camera (docs/offline-sharing.md). */
  onSendByQr?: (opts: ExportOptions) => void
  onClose: () => void
}

const FORMATS: { format: ExportFormat; label: string; hint: string }[] = [
  {
    format: 'kmz',
    label: 'KMZ',
    hint: 'For Avenza Maps and Google Earth: layers, attributes, styles, icons and photos in one file.',
  },
  { format: 'kml', label: 'KML', hint: 'Like KMZ but without photos or icon files.' },
  { format: 'gpx', label: 'GPX', hint: 'Placemarks, lines and tracks (with times) for GPS units. No styles or attributes.' },
  { format: 'csv', label: 'CSV', hint: 'Placemarks only, one row each, with a column per attribute.' },
]

/** Avenza-style export settings: which layers, which format, photos, tracks. */
export default function ExportSheet({
  layers,
  features,
  initialLayerIds,
  busy,
  onExport,
  onSendByQr,
  onClose,
}: ExportSheetProps) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(initialLayerIds))
  const [format, setFormat] = useState<ExportFormat>('kmz')
  const [includePhotos, setIncludePhotos] = useState(true)
  const [tracksAsLines, setTracksAsLines] = useState(false)

  const tree = layerTree(layers)
  const picked = features.filter((f) => chosen.has(f.layerId))
  const count = format === 'csv' ? picked.filter((f) => f.kind === 'pin').length : picked.length
  const hasTracks = picked.some((f) => f.kind === 'line' && f.times?.length)
  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev)
      const ids = subtreeIds(layers, id)
      const on = !prev.has(id)
      for (const l of ids) {
        if (on) next.add(l)
        else next.delete(l)
      }
      return next
    })
  // What the file will hold: an empty layer ticked along goes nowhere, so it
  // neither names the file nor turns a KML into a KMZ for Send by QR.
  const going = exportSelection({ layers, features }, chosen)
  const goingIds = new Set(going.layers.map((l) => l.id))
  const roots = going.tree.filter(({ depth }) => depth === 0)
  const docName = roots.length === 1 ? roots[0].layer.name : 'Carmanah Maps export'
  /**
   * What a ticked row says when what the layer itself holds (the features it
   * counts, and its fields) won't all be in the file the Share button makes.
   * Its sublayers' rows speak for theirs. Send by QR is always KML or KMZ.
   */
  const rowNote = (layer: Layer): string | null => {
    if (!chosen.has(layer.id)) return null
    // Nothing in it: it stays on this phone, whatever the format.
    if (!goingIds.has(layer.id)) return 'empty, not sent'
    const own = going.features.filter((f) => f.layerId === layer.id)
    const fields = layer.schema.some((f) => isFormField(f.name))
    // Nothing of its own: a parent, in the file only through what its sublayers put there.
    const within = subtreeIds(going.layers, layer.id)
    const below = going.features.filter((f) => within.has(f.layerId))
    if (format === 'csv') {
      // Placemarks only, and a layer's fields are columns only with its own placemarks.
      const pins = own.filter((f) => f.kind === 'pin').length
      if (!pins && (own.length || fields)) return 'not in a CSV'
      if (pins < own.length) return 'lines and areas not in a CSV'
      if (!own.length && !below.some((f) => f.kind === 'pin')) return 'not in a CSV'
    }
    if (format === 'gpx') {
      // Every feature, but no fields: not the layer's, not a pin's own, not Avenza's.
      const values = own.some((f) => (f.attributes ?? []).some((a) => a.k.trim() !== '' && a.v !== ''))
      if (fields || values) return own.length ? 'fields not in a GPX' : 'not in a GPX'
      if (!below.length) return 'not in a GPX'
    }
    // Only forms (fields, no features yet) ticked: a KML or KMZ has no feature to take them with.
    if ((format === 'kml' || format === 'kmz') && !going.features.length) return 'sent only along with features'
    return null
  }

  return (
    <div className="feature-sheet export-sheet">
      <div className="sheet-header">
        <span className="kind-icon">⇪</span>
        <span className="sheet-title">Export layers</span>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
      <div className="sheet-scroll">
        <div className="export-layers">
          <div className="export-layer-actions">
            <button className="btn small" onClick={() => setChosen(new Set(layers.map((l) => l.id)))}>
              All
            </button>
            <button className="btn small" onClick={() => setChosen(new Set())}>
              None
            </button>
          </div>
          {tree.map(({ layer, depth }) => (
            <label key={layer.id} className="export-layer" style={{ paddingLeft: depth * 16 }}>
              <input type="checkbox" checked={chosen.has(layer.id)} onChange={() => toggle(layer.id)} />
              {layer.name}
              <span className="meta"> · {features.filter((f) => f.layerId === layer.id).length}</span>
              {rowNote(layer) && <span className="meta"> · {rowNote(layer)}</span>}
            </label>
          ))}
        </div>

        <div className="units-toggle">
          {FORMATS.map((f) => (
            <button
              key={f.format}
              className={`btn small${format === f.format ? ' active' : ''}`}
              onClick={() => setFormat(f.format)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="settings-hint">{FORMATS.find((f) => f.format === format)!.hint}</div>

        {format === 'kmz' && (
          <label className="export-option">
            <input
              type="checkbox"
              checked={includePhotos}
              onChange={(e) => setIncludePhotos(e.target.checked)}
            />
            Include photos
          </label>
        )}
        {format !== 'csv' && hasTracks && (
          <label className="export-option">
            <input
              type="checkbox"
              checked={tracksAsLines}
              onChange={(e) => setTracksAsLines(e.target.checked)}
            />
            Tracks as lines (drop the GPS times)
          </label>
        )}

        {onSendByQr && (
          <div className="settings-hint">
            Send by QR: phone to phone, iPhone or Android. This phone plays the layers as QR codes and the other phone
            scans them. Photos are left out.
          </div>
        )}
      </div>

      {/* Under the scrolling part, so they are in reach however many layers there are. */}
      <div className="sheet-row export-actions">
        <button
          className="btn primary"
          disabled={!count || busy}
          onClick={() =>
            onExport({
              format,
              layerIds: [...chosen],
              includePhotos,
              tracksAsLines,
              docName,
            })
          }
        >
          {busy
            ? 'Preparing…'
            : count
              ? `Share ${count} ${format === 'csv' ? 'placemark' : 'feature'}${count === 1 ? '' : 's'} as ${format.toUpperCase()}`
              : format === 'csv'
                ? 'No placemarks in these layers'
                : 'Pick at least one layer with features'}
        </button>

        {onSendByQr && (
            <button
              className="btn"
              disabled={!picked.length || busy}
              onClick={() =>
                onSendByQr({
                  // KML is the small one; KMZ only when an imported icon has to travel as a picture.
                  format: qrSendFormatFor([...going.layers.map((l) => l.style), ...picked]),
                  layerIds: [...chosen],
                  includePhotos: false,
                  tracksAsLines,
                  docName,
                })
              }
            >
              Send by QR (no signal needed)
            </button>
        )}
      </div>
    </div>
  )
}
