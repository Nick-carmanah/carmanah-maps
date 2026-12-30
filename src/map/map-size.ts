/**
 * The map fills its box, from the first moment.
 *
 * MapLibre sizes its canvas to its container when the map is made, and from
 * then follows the container with a ResizeObserver, but it throws away that
 * observer's first answer (map.ts, `initialResizeEventCaptured`, 5.24). A
 * box that changed size in between was never caught up. Seen in the app
 * added to an Android home screen, on every launch: a canvas 665 px tall in
 * a 721 px box (665 is the height with Chrome's address bar showing), so a
 * dark band along the foot of the map, and the crosshair, in the middle of
 * the box, 28 px south of the map's own middle, which the coordinate bar and
 * Mark use: a mark 42 m off the crosshair at zoom 15.
 *
 * So the page checks for itself, by the container's own size (the same in
 * Chrome, Safari and the crew app's web views): at its own observer's first
 * answer (the one MapLibre's throws away: both come together, both
 * observers being made with the map), once the map has loaded, and on the
 * first frame. It resizes only when the two differ. Every later change of
 * size is MapLibre's own observer's, which answers it already: this one
 * stops after its first answer, so a keyboard or a turn is not done twice.
 */

export interface Size {
  width: number
  height: number
}

/**
 * Does a map drawn at `drawn` (its canvas, in CSS px) need resizing to fill
 * `box` (its container's client size, which MapLibre sizes the canvas to)?
 */
export function mapNeedsResize(box: Size, drawn: Size): boolean {
  // A box with no size is hidden: MapLibre would make the map 400 × 300 in
  // it. It is sized when it shows (the observer answers then).
  if (!(box.width > 0 && box.height > 0)) return false
  return Math.abs(box.width - drawn.width) >= 1 || Math.abs(box.height - drawn.height) >= 1
}

/** What keepMapFilled needs of a MapLibre map. */
export interface FillMap {
  getContainer(): HTMLElement
  getCanvas(): HTMLCanvasElement
  resize(eventData?: unknown): unknown
  redraw(): unknown
  on(type: 'load', listener: () => void): unknown
  off(type: 'load', listener: () => void): unknown
}

/** The size the canvas is drawn at: MapLibre writes it on the canvas's style. */
function drawnSize(canvas: HTMLCanvasElement): Size {
  return {
    width: parseFloat(canvas.style.width) || canvas.clientWidth,
    height: parseFloat(canvas.style.height) || canvas.clientHeight,
  }
}

/** Keep the map's canvas the size of its box. Returns a function that stops it. */
export function keepMapFilled(map: FillMap): () => void {
  const box = map.getContainer()
  const fill = (entries?: readonly ResizeObserverEntry[]) => {
    if (!mapNeedsResize({ width: box.clientWidth, height: box.clientHeight }, drawnSize(map.getCanvas()))) return
    // Not a move by hand, so Locate keeps following through it: MapLibre's
    // GeolocateControl._onMoveStart passes a move whose event carries an
    // observer's entry, or is marked geolocateSource (as its own are).
    map.resize(entries ?? { geolocateSource: true })
    // Drawn at the new size in this same frame: no blank one between.
    map.redraw()
  }
  // Unlike MapLibre's, this observer's first answer counts; after it, MapLibre's has every change.
  const observer = new ResizeObserver((entries) => {
    observer.disconnect()
    fill(entries)
  })
  observer.observe(box)
  const loaded = () => fill()
  map.on('load', loaded)
  const frame = requestAnimationFrame(() => fill())
  return () => {
    observer.disconnect()
    map.off('load', loaded)
    cancelAnimationFrame(frame)
  }
}
