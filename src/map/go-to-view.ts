import type { Position } from 'geojson'
import type { LngLat, Map as MlMap } from 'maplibre-gl'
import { followAgain, stopFollowing, tapLocate } from './locate'

/**
 * What Go to's sheet does to the map, and a tap on Locate meanwhile: the
 * camera and Locate's part of MapView's previewPosition, goTo, closeSearch
 * and onLocate, in one place so the tests run MapView's own steps on
 * MapLibre's own map (locate-follow.test.ts). MapView keeps the sheet and
 * the ring on the map.
 */
export class GoToView {
  /** The view before the first preview, and whether that preview stopped following. Null: closing puts nothing back. */
  private before: { center: LngLat; zoom: number; following: boolean } | null = null

  /**
   * Show a position in the part of the map below the sheet (its foot at
   * `sheetBottom`, in page pixels). It stops following, or the next fix
   * pulls it away while it is looked at.
   */
  preview(map: MlMap, position: Position, sheetBottom: number): void {
    const before = (this.before ??= { center: map.getCenter(), zoom: map.getZoom(), following: false })
    if (stopFollowing(map)) before.following = true
    const box = map.getContainer().getBoundingClientRect()
    const covered = Math.max(0, Math.min(box.height, sheetBottom - box.top))
    map.easeTo({
      center: position as [number, number],
      zoom: Math.max(map.getZoom(), 13),
      offset: [0, covered / 2],
      duration: 300,
    })
  }

  /** Go to (and Drop pin, Navigate): the map goes there and stays; following stops. */
  goTo(map: MlMap, position: Position): void {
    this.before = null
    stopFollowing(map)
    map.easeTo({ center: position as [number, number], zoom: Math.max(map.getZoom(), 13), duration: 400 })
  }

  /**
   * The sheet closed without going: back to the view before the preview,
   * exactly, and following again if the preview stopped it and the person
   * hasn't taken it over since (locate.ts, followAgain). After a drag (the
   * person looking around) the view still comes back, and following doesn't.
   */
  close(map: MlMap): void {
    const before = this.before
    this.before = null
    if (!before) return
    map.jumpTo({ center: before.center, zoom: before.zoom })
    if (before.following) followAgain(map)
  }

  /**
   * A tap on Locate. During a preview it is the person taking the map back:
   * closing the sheet then leaves the map and Locate as they are.
   */
  tapLocate(map: MlMap): void {
    this.before = null
    tapLocate(map)
  }
}
