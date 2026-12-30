import type { Position } from 'geojson'
import type { LngLat, Map as MlMap } from 'maplibre-gl'
import { followAgain, locateMoves, stopFollowing, tapLocate } from './locate'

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
   * Locate was tapped while a preview was up: how many times Locate had
   * moved the map to you then (locateMoves). More since: the tap brought the
   * map to you, and that view is the person's now, whatever Locate has done
   * after (the GPS lost, a second tap to turn it off, a drag).
   */
  private tappedAt: number | null = null

  /** Since a tap on Locate during the preview, has Locate brought the map to you? */
  private brought(map: MlMap): boolean {
    return this.tappedAt !== null && locateMoves(map) > this.tappedAt
  }

  /**
   * Show a position in the part of the map below the sheet (its foot at
   * `sheetBottom`, in page pixels). It stops following, or the next fix
   * pulls it away while it is looked at.
   */
  preview(map: MlMap, position: Position, sheetBottom: number): void {
    // A preview after a tap on Locate that brought the map to you starts
    // afresh, from the view the map has now (the tap's, or where it has been
    // put since), its zoom included. After a tap that didn't (it stopped
    // looking, was refused, or is still finding you), the view from before
    // Go to stays the one to go back to: the map has only been at positions
    // previewed.
    if (this.brought(map)) this.before = null
    this.tappedAt = null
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
    this.tappedAt = null
    stopFollowing(map)
    map.easeTo({ center: position as [number, number], zoom: Math.max(map.getZoom(), 13), duration: 400 })
  }

  /**
   * The sheet closed without going: back to the view before the preview,
   * exactly, and following again if the preview stopped it and the person
   * hasn't taken it over since (locate.ts, followAgain). After a drag (the
   * person looking around) the view still comes back, and following doesn't.
   * After a tap on Locate that brought the map to you (the person took the
   * map back), nothing: the map and Locate stay as they are, whatever came
   * after it (a drag, the GPS lost, a second tap). After a tap that didn't,
   * the view comes back; Locate, if still finding you, goes on, and its
   * first fix brings the map to you.
   */
  close(map: MlMap): void {
    const before = this.before
    const brought = this.brought(map)
    this.before = null
    this.tappedAt = null
    if (!before || brought) return
    map.jumpTo({ center: before.center, zoom: before.zoom })
    if (before.following) followAgain(map)
  }

  /**
   * A tap on Locate. While a preview is up it is the person taking the map
   * back, once Locate brings the map to them (at once with a fix, or at the
   * first one); a tap that stops looking, or turns on location that is
   * refused, leaves Close to put the view back.
   */
  tapLocate(map: MlMap): void {
    if (this.before && this.tappedAt === null) this.tappedAt = locateMoves(map)
    tapLocate(map)
  }
}
