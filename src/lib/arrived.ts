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
 *  - some things imported before the mark existed: arrivedBefore(), once,
 *    on the first load of the build that has it (mydata.ts loadMyData).
 */
import type { UserFeature } from './features'
import type { Layer } from './layers'

/** Mark these as having come in now (an import being saved). */
export function markArrived(features: readonly UserFeature[], now: number): void {
  for (const f of features) f.importedAt ??= now
}

/**
 * Things imported before UserFeature.importedAt existed, run once on the
 * first load of the build that has it (mydata.ts), and stored: a feature
 * without it that sits, at that load, in a layer an import made (a file or
 * link of KML, KMZ, GPX, GeoJSON, CSV or a shapefile, or a pre-layers
 * overlay: every layer of an import, sublayers included, carries its
 * `source`), and was made no later than that import. Returns those it marked.
 *
 * What it doesn't cover: plotted photos and copies of built-in pins from
 * before (their layers carry no `source`), imports already moved out of
 * their layer, and pins whose file gave a time later than the import. No
 * build that shares with the crew had shipped before it, so none of those
 * could have gone by itself. Once its write has landed it never runs again,
 * so a mark made since is never taken for one brought in. If that write
 * fails (a full phone), it runs again at the next load, and a mark made in
 * between and moved into an import's layer could then be taken for one.
 */
export function arrivedBefore(layers: readonly Layer[], features: readonly UserFeature[]): UserFeature[] {
  const sourceOf = new Map(layers.filter((l) => l.source).map((l) => [l.id, l.source!]))
  const marked: UserFeature[] = []
  for (const f of features) {
    if (f.importedAt !== undefined) continue
    const source = sourceOf.get(f.layerId)
    if (source && Number.isFinite(source.importedAt) && f.createdAt <= source.importedAt) {
      f.importedAt = source.importedAt
      marked.push(f)
    }
  }
  return marked
}

/** Came in from outside this phone's Mark and drawing tools. */
export const isImported = (f: Pick<UserFeature, 'importedAt'>): boolean => f.importedAt !== undefined
