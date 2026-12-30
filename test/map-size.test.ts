// @vitest-environment jsdom
/**
 * The map fills its box (src/map/map-size.ts). Seen in the app added to an
 * Android home screen: a canvas 665 px tall in a 721 px box on every
 * launch, so the crosshair (the box's middle) sat 28 px from the map's own
 * middle, which Mark and the coordinate bar use. The same, on the installed
 * MapLibre's own map, is in locate-follow.test.ts ("The map fills its box").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepMapFilled, mapNeedsResize, type FillMap } from '../src/map/map-size'

describe('mapNeedsResize: the rule', () => {
  it('a canvas the size of its box: nothing to do', () => {
    expect(mapNeedsResize({ width: 412, height: 721 }, { width: 412, height: 721 })).toBe(false)
  })

  it('the box taller than the canvas (Chrome’s address bar gone after the map was made): resize', () => {
    expect(mapNeedsResize({ width: 412, height: 721 }, { width: 412, height: 665 })).toBe(true)
  })

  it('the box shorter, or narrower, or wider: resize', () => {
    expect(mapNeedsResize({ width: 412, height: 665 }, { width: 412, height: 721 })).toBe(true)
    expect(mapNeedsResize({ width: 400, height: 721 }, { width: 412, height: 721 })).toBe(true)
    expect(mapNeedsResize({ width: 915, height: 247 }, { width: 874, height: 247 })).toBe(true)
  })

  it('less than a pixel apart: nothing to do (no resize for rounding)', () => {
    expect(mapNeedsResize({ width: 412, height: 721 }, { width: 412.4, height: 720.6 })).toBe(false)
  })

  it('a box with no size is hidden: nothing to do until it shows', () => {
    expect(mapNeedsResize({ width: 0, height: 0 }, { width: 412, height: 721 })).toBe(false)
    expect(mapNeedsResize({ width: 412, height: 0 }, { width: 412, height: 721 })).toBe(false)
  })
})

describe('keepMapFilled', () => {
  let observers: { callback: ResizeObserverCallback; target?: Element; disconnected: boolean }[]
  /** Frames asked for and not cancelled, by id. */
  let frames: Map<number, () => void>
  let frameIds = 0

  beforeEach(() => {
    observers = []
    frames = new Map()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        entry: (typeof observers)[number]
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, disconnected: false }
          observers.push(this.entry)
        }
        observe(target: Element) {
          this.entry.target = target
        }
        unobserve() {}
        disconnect() {
          this.entry.disconnected = true
        }
      },
    )
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
      frames.set(++frameIds, f)
      return frameIds
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** A map whose canvas MapLibre sized to `drawn`, in a box now `box`. */
  function fakeMap(box: { width: number; height: number }, drawn: { width: number; height: number }) {
    const container = document.createElement('div')
    Object.defineProperty(container, 'clientWidth', { get: () => box.width })
    Object.defineProperty(container, 'clientHeight', { get: () => box.height })
    const canvas = document.createElement('canvas')
    const draw = (s: { width: number; height: number }) => {
      canvas.style.width = `${s.width}px`
      canvas.style.height = `${s.height}px`
    }
    draw(drawn)
    const loads = new Set<() => void>()
    const map = {
      getContainer: () => container,
      getCanvas: () => canvas,
      // As MapLibre does: the canvas to the box's client size.
      resize: vi.fn(() => draw({ width: box.width || 400, height: box.height || 300 })),
      redraw: vi.fn(),
      on: (_: 'load', f: () => void) => loads.add(f),
      off: (_: 'load', f: () => void) => loads.delete(f),
      load: () => [...loads].forEach((f) => f()),
      loads,
    }
    return { map: map as FillMap & typeof map, box, canvas }
  }

  const answer = (entries: ResizeObserverEntry[] = [{} as ResizeObserverEntry]) => {
    for (const o of observers) if (!o.disconnected) o.callback(entries, {} as ResizeObserver)
    return entries
  }

  it('the observer’s first answer catches a box that changed size after the map was made', () => {
    const { map, box, canvas } = fakeMap({ width: 412, height: 665 }, { width: 412, height: 665 })
    keepMapFilled(map)
    expect(observers[0].target).toBe(map.getContainer())
    box.height = 721 // the address bar goes, before the first answer
    const entries = answer()
    expect(map.resize).toHaveBeenCalledTimes(1)
    // The observer's entries go with it, so Locate keeps following through the resize.
    expect(map.resize).toHaveBeenCalledWith(entries)
    expect(map.redraw).toHaveBeenCalledTimes(1)
    expect(canvas.style.height).toBe('721px')
  })

  it('resizes only when the two differ: not for an answer that changes nothing, nor every frame', () => {
    const { map } = fakeMap({ width: 412, height: 721 }, { width: 412, height: 721 })
    keepMapFilled(map)
    answer()
    frames.forEach((f) => f())
    map.load()
    expect(map.resize).not.toHaveBeenCalled()
  })

  it('stops after its first answer: every later change is MapLibre’s own observer’s (a keyboard or a turn done once)', () => {
    const { map, box } = fakeMap({ width: 412, height: 721 }, { width: 412, height: 721 })
    keepMapFilled(map)
    answer()
    expect(observers[0].disconnected).toBe(true)
    box.height = 665
    answer()
    expect(map.resize).not.toHaveBeenCalled()
  })

  it('checks again once the map has loaded, and on the first frame', () => {
    const first = fakeMap({ width: 412, height: 721 }, { width: 412, height: 665 })
    keepMapFilled(first.map)
    first.map.load()
    expect(first.map.resize).toHaveBeenCalledTimes(1)
    // Marked as not a move by hand, so Locate keeps following through it (MapLibre's _onMoveStart).
    expect(first.map.resize).toHaveBeenCalledWith({ geolocateSource: true })

    const second = fakeMap({ width: 412, height: 721 }, { width: 412, height: 665 })
    frames = new Map()
    keepMapFilled(second.map)
    frames.forEach((f) => f())
    expect(second.map.resize).toHaveBeenCalledTimes(1)
  })

  it('leaves a hidden map alone (MapLibre’s own observer sizes it when it shows)', () => {
    const { map } = fakeMap({ width: 0, height: 0 }, { width: 412, height: 721 })
    keepMapFilled(map)
    answer()
    frames.forEach((f) => f())
    map.load()
    expect(map.resize).not.toHaveBeenCalled()
  })

  it('stops: the observer, the load check and the first frame’s check go', () => {
    const { map, box } = fakeMap({ width: 412, height: 721 }, { width: 412, height: 721 })
    const stop = keepMapFilled(map)
    stop()
    expect(observers[0].disconnected).toBe(true)
    expect(map.loads.size).toBe(0)
    box.height = 600
    answer()
    map.load()
    frames.forEach((f) => f()) // a frame already queued, if cancelling had not taken it off
    expect(map.resize).not.toHaveBeenCalled()
  })
})
