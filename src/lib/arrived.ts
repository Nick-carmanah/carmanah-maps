/**
 * Which of the person's things came onto this phone from outside its Mark
 * and drawing tools (UserFeature.importedAt). A mark that did is never
 * shared with the crew by itself, whatever kind is kept shared: the person
 * is asked once when it comes in, and can share it later from its sheet or
 * the share screen (src/lib/crew/kinds.ts, docs/crew-app-handoff.md §16.9).
 *
 * Every way a thing arrives sets it where it is made:
 *  - a file opened, dropped, received from another app or handed over by
 *    the crew app, and a link, QR code or ?kml= link (KML, KMZ, GPX,
 *    GeoJSON, CSV, a shapefile): mydata.ts commitImport, the one place an
 *    import is saved;
 *  - plotted photos: plot-photos.ts photoPlacemark;
 *  - a copy of a built-in pin: reference-layers.ts copyToMyData;
 *  - things imported before the mark existed: arrivedBefore() at load.
 */
import type { UserFeature } from './features'
import type { Layer } from './layers'

/** Mark these as having come in now (an import being saved). */
export function markArrived(features: readonly UserFeature[], now: number): void {
  for (const f of features) f.importedAt ??= now
}

/**
 * Things imported before UserFeature.importedAt existed: a feature without it
 * that sits in a layer an import made (every layer of an import, sublayers
 * included, carries its `source`), and was made no later than that import.
 * Set in memory at load; it is stored with the feature's next save, so an
 * edit or a move to another layer keeps it. A pin the person made and later
 * moved into such a layer was made after the import and is left as theirs.
 */
export function arrivedBefore(layers: readonly Layer[], features: readonly UserFeature[]): void {
  const sourceOf = new Map(layers.filter((l) => l.source).map((l) => [l.id, l.source!]))
  for (const f of features) {
    if (f.importedAt !== undefined) continue
    const source = sourceOf.get(f.layerId)
    if (source && Number.isFinite(source.importedAt) && f.createdAt <= source.importedAt) f.importedAt = source.importedAt
  }
}

/** Came in from outside this phone's Mark and drawing tools. */
export const isImported = (f: Pick<UserFeature, 'importedAt'>): boolean => f.importedAt !== undefined
