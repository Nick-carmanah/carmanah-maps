// @vitest-environment jsdom
/**
 * Pin symbols as map images (src/map/symbol-images.ts), against a stand-in
 * for the map that behaves as MapLibre does where it matters here: an image
 * id can be added once, an image that isn't there can't be removed, and a
 * map that has been removed throws on anything to do with images.
 *
 * What is held:
 *
 * - a pin is never hidden: a symbol with no picture, or whose picture didn't
 *   load, gets the grey stand-in under its image id;
 * - the stand-in is not permanent: a later try that gets the picture puts it
 *   in the stand-in's place, and the map on screen makes those tries;
 * - a map removed while a picture is on its way is left alone, quietly;
 * - the printed map tries twice and names what it could not draw.
 */
import type { Map as MlMap } from 'maplibre-gl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { areaMapProblems } from '../src/lib/send-area-problems'
import { MAP_SYMBOL_SCALE } from '../src/lib/symbol-set/draw'
import {
  addSymbolImage,
  addSymbolImagesForPrint,
  isStandIn,
  serveSymbolImages,
  standInImage,
  SYMBOL_RETRY_AFTER_MS,
  symbolImageId,
} from '../src/map/symbol-images'

const mocks = vi.hoisted(() => ({
  getIcon: vi.fn(),
  renderSymbolImage: vi.fn(),
}))

vi.mock('../src/lib/store', () => ({ getIcon: mocks.getIcon }))
vi.mock('../src/lib/symbol-set/draw', async (original) => ({
  ...(await original<typeof import('../src/lib/symbol-set/draw')>()),
  renderSymbolImage: mocks.renderSymbolImage,
}))

/** A drawn field symbol, as the real renderer hands one over. */
const DRAWN = { width: 120, height: 120, data: new Uint8ClampedArray(120 * 120 * 4) }
/** What a loaded NWCG file looks like to the map. */
const LOADED = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }

interface Waiting {
  url: string
  resolve: (image: { data: unknown }) => void
  reject: (err: Error) => void
}

class FakeMap {
  images = new Map<string, { image: unknown; pixelRatio?: number }>()
  /** loadImage calls not yet answered, oldest first. */
  waiting: Waiting[] = []
  loads = 0
  removed = false
  private listeners = new Map<string, Set<(e: never) => void>>()

  private alive() {
    // A removed MapLibre map has no style: every image call throws.
    if (this.removed) throw new TypeError("Cannot read properties of undefined (reading 'getImage')")
  }
  hasImage(id: string) {
    this.alive()
    return this.images.has(id)
  }
  addImage(id: string, image: unknown, options: { pixelRatio?: number } = {}) {
    this.alive()
    if (this.images.has(id)) throw new Error(`An image named "${id}" already exists.`)
    this.images.set(id, { image, pixelRatio: options.pixelRatio })
  }
  removeImage(id: string) {
    this.alive()
    if (!this.images.has(id)) throw new Error(`An image named "${id}" does not exist.`)
    this.images.delete(id)
  }
  loadImage(url: string) {
    this.loads++
    return new Promise<{ data: unknown }>((resolve, reject) => this.waiting.push({ url, resolve, reject }))
  }
  on(type: string, fn: (e: never) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    return this
  }
  once(type: string, fn: (e: never) => void) {
    const wrapped = (e: never) => {
      this.off(type, wrapped)
      fn(e)
    }
    return this.on(type, wrapped)
  }
  off(type: string, fn: (e: never) => void) {
    this.listeners.get(type)?.delete(fn)
    return this
  }
  fire(type: string, e: object = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e as never)
  }
  listening(type: string) {
    return this.listeners.get(type)?.size ?? 0
  }
  remove() {
    this.fire('remove')
    this.removed = true
  }
  /** The map asks for a pin's image, as it does the first time a pin needs one. */
  missing(key: string) {
    this.fire('styleimagemissing', { id: symbolImageId(key) })
  }
  answer(image: { data: unknown } = { data: LOADED }) {
    this.waiting.shift()!.resolve(image)
  }
  fail() {
    this.waiting.shift()!.reject(new Error('Failed to fetch'))
  }
  shown(key: string) {
    return this.images.get(symbolImageId(key))
  }
}

const asMap = (map: FakeMap) => map as unknown as MlMap
/** Let every promise that is ready run (no timers move). */
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

const FIELD = 'wasp-nest'
const NWCG = 'nwcg-helibase'
const NWCG_2 = 'nwcg-repeater'
const ICON = 'icon-abc123'
const UNKNOWN = 'drone-launch'

let map: FakeMap

beforeEach(() => {
  vi.useFakeTimers()
  mocks.getIcon.mockReset()
  mocks.renderSymbolImage.mockReset()
  mocks.renderSymbolImage.mockReturnValue(DRAWN)
  map = new FakeMap()
})

afterEach(() => {
  if (!map.removed) map.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the stand-in picture', () => {
  it('is a grey disc with a dark edge on clear corners, made without a canvas', () => {
    const image = standInImage()
    const side = 20 * MAP_SYMBOL_SCALE
    expect(image.width).toBe(side)
    expect(image.height).toBe(side)
    const at = (x: number, y: number) => [...image.data.slice((y * side + x) * 4, (y * side + x) * 4 + 4)]
    expect(at(side / 2, side / 2)).toEqual([0x9c, 0xa3, 0xaf, 255])
    expect(at(0, 0)[3]).toBe(0)
    expect(at(side - 1, side - 1)[3]).toBe(0)
    // Just inside the rim, left of centre: the dark edge, fully opaque.
    expect(at(side / 2 - 8 * MAP_SYMBOL_SCALE, side / 2)).toEqual([0x1a, 0x1a, 0x1a, 255])
  })
})

describe('putting a symbol on the map', () => {
  it('draws a field symbol before it returns, so the pin is there in the same frame', async () => {
    const pending = addSymbolImage(asMap(map), FIELD)
    expect(map.shown(FIELD)).toEqual({ image: DRAWN, pixelRatio: MAP_SYMBOL_SCALE })
    expect(await pending).toBe('drawn')
    expect(isStandIn(asMap(map), FIELD)).toBe(false)
  })

  it('leaves a picture that is already there alone', async () => {
    map.addImage(symbolImageId(NWCG), LOADED, { pixelRatio: 2 })
    expect(await addSymbolImage(asMap(map), NWCG)).toBe('drawn')
    expect(map.loads).toBe(0)
    expect(map.shown(NWCG)!.image).toBe(LOADED)
  })

  it('adds an NWCG icon when its app file has loaded, at half its 64 px', async () => {
    const pending = addSymbolImage(asMap(map), NWCG)
    expect(map.shown(NWCG)).toBeUndefined()
    expect(map.waiting[0].url).toMatch(/helibase/i)
    map.answer()
    expect(await pending).toBe('drawn')
    expect(map.shown(NWCG)).toEqual({ image: LOADED, pixelRatio: 2 })
  })

  it('makes one request when two pins ask for the same picture at once', async () => {
    const a = addSymbolImage(asMap(map), NWCG)
    const b = addSymbolImage(asMap(map), NWCG)
    expect(map.loads).toBe(1)
    map.answer()
    expect(await a).toBe('drawn')
    expect(await b).toBe('drawn')
  })

  it('adds an imported icon from the store, scaled to the size of the others', async () => {
    const bitmap = { width: 56, height: 28 }
    mocks.getIcon.mockResolvedValue({ id: 'abc123', blob: new Blob(['x']) })
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
    expect(await addSymbolImage(asMap(map), ICON)).toBe('drawn')
    expect(mocks.getIcon).toHaveBeenCalledWith('abc123')
    expect(map.shown(ICON)).toEqual({ image: bitmap, pixelRatio: 2 })
  })

  it('never throws and never rejects, whatever it is given', async () => {
    for (const key of ['', undefined, null, 7, {}, ['wasp-nest']]) {
      expect(await addSymbolImage(asMap(map), key as never), JSON.stringify(key)).toBe('none')
    }
    expect(map.images.size).toBe(0)
  })
})

describe('a pin is never hidden for want of a picture', () => {
  it('a key the app does not know gets the stand-in, and nothing keeps trying for it', async () => {
    serveSymbolImages(asMap(map))
    map.missing(UNKNOWN)
    await settle()
    expect(map.shown(UNKNOWN)).toEqual({ image: standInImage(), pixelRatio: MAP_SYMBOL_SCALE })
    expect(isStandIn(asMap(map), UNKNOWN)).toBe(true)
    expect(await addSymbolImage(asMap(map), UNKNOWN)).toBe('none')
    expect(vi.getTimerCount()).toBe(0)
    expect(map.loads).toBe(0)
  })

  it('a stored icon that is gone gets the stand-in; one that cannot be read may be tried again', async () => {
    mocks.getIcon.mockResolvedValue(undefined)
    expect(await addSymbolImage(asMap(map), ICON)).toBe('none')
    expect(isStandIn(asMap(map), ICON)).toBe(true)

    mocks.getIcon.mockRejectedValue(new Error('the database is closing'))
    expect(await addSymbolImage(asMap(map), 'icon-other')).toBe('failed')
    expect(isStandIn(asMap(map), 'icon-other')).toBe(true)

    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('not an image')))
    mocks.getIcon.mockResolvedValue({ id: 'bad', blob: new Blob(['x']) })
    expect(await addSymbolImage(asMap(map), 'icon-bad')).toBe('failed')
    expect(isStandIn(asMap(map), 'icon-bad')).toBe(true)
  })

  it('a field symbol that cannot be drawn (no canvas to be had) gets the stand-in too', async () => {
    mocks.renderSymbolImage.mockReturnValue(null)
    expect(await addSymbolImage(asMap(map), FIELD)).toBe('failed')
    expect(isStandIn(asMap(map), FIELD)).toBe(true)
    // …and gives way as soon as it can be drawn.
    mocks.renderSymbolImage.mockReturnValue(DRAWN)
    expect(await addSymbolImage(asMap(map), FIELD)).toBe('drawn')
    expect(map.shown(FIELD)!.image).toBe(DRAWN)
    expect(isStandIn(asMap(map), FIELD)).toBe(false)
  })

  it('an NWCG icon whose file did not load gets the stand-in', async () => {
    const pending = addSymbolImage(asMap(map), NWCG)
    map.fail()
    expect(await pending).toBe('failed')
    expect(map.shown(NWCG)!.image).toBe(standInImage())
    expect(isStandIn(asMap(map), NWCG)).toBe(true)
  })
})

describe('a picture that did not load is tried for again', () => {
  it('asked for again by hand: the real picture takes the stand-in’s place', async () => {
    const first = addSymbolImage(asMap(map), NWCG)
    map.fail()
    expect(await first).toBe('failed')

    const second = addSymbolImage(asMap(map), NWCG)
    expect(map.loads).toBe(2)
    map.answer()
    expect(await second).toBe('drawn')
    expect(map.shown(NWCG)).toEqual({ image: LOADED, pixelRatio: 2 })
    expect(isStandIn(asMap(map), NWCG)).toBe(false)
  })

  it('on the map on screen: a failed load, the stand-in, then the picture a moment later', async () => {
    serveSymbolImages(asMap(map))
    map.missing(NWCG)
    await settle()
    expect(map.loads).toBe(1)
    map.fail()
    await settle()
    expect(isStandIn(asMap(map), NWCG)).toBe(true)

    // Nothing more happens until the wait is up.
    await vi.advanceTimersByTimeAsync(SYMBOL_RETRY_AFTER_MS[0] - 1)
    expect(map.loads).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(map.loads).toBe(2)
    map.answer()
    await settle()
    expect(map.shown(NWCG)).toEqual({ image: LOADED, pixelRatio: 2 })
    expect(isStandIn(asMap(map), NWCG)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits longer each time, then stops trying by the clock', async () => {
    serveSymbolImages(asMap(map))
    map.missing(NWCG)
    await settle()
    map.fail()
    await settle()
    for (let i = 0; i < SYMBOL_RETRY_AFTER_MS.length; i++) {
      expect(map.loads, `before wait ${i}`).toBe(i + 1)
      await vi.advanceTimersByTimeAsync(SYMBOL_RETRY_AFTER_MS[i])
      expect(map.loads, `after wait ${i}`).toBe(i + 2)
      map.fail()
      await settle()
    }
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(map.loads).toBe(SYMBOL_RETRY_AFTER_MS.length + 1)
    // The pin is still on the map all the while.
    expect(isStandIn(asMap(map), NWCG)).toBe(true)
  })

  it('tries at once when the phone comes back into signal, or the app comes back on screen', async () => {
    serveSymbolImages(asMap(map))
    map.missing(NWCG)
    map.missing(NWCG_2)
    await settle()
    map.fail()
    map.fail()
    await settle()
    expect(map.loads).toBe(2)

    window.dispatchEvent(new Event('online'))
    await settle()
    expect(map.loads).toBe(4)
    map.answer()
    map.fail()
    await settle()
    expect(isStandIn(asMap(map), NWCG)).toBe(false)
    expect(isStandIn(asMap(map), NWCG_2)).toBe(true)

    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(map.loads).toBe(5)
    map.answer()
    await settle()
    expect(isStandIn(asMap(map), NWCG_2)).toBe(false)
    // Nothing is left to try for.
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(map.loads).toBe(5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('only answers for symbol images', async () => {
    serveSymbolImages(asMap(map))
    map.fire('styleimagemissing', { id: 'some-other-icon' })
    await settle()
    expect(map.images.size).toBe(0)
    expect(map.loads).toBe(0)
  })
})

describe('a map that is removed while a picture is on its way', () => {
  it('a load that then succeeds adds nothing and says so quietly', async () => {
    const pending = addSymbolImage(asMap(map), NWCG)
    map.remove()
    map.answer()
    await expect(pending).resolves.toBe('failed')
    expect(map.images.size).toBe(0)
  })

  it('a load that then fails does not reach for the stand-in on a dead map', async () => {
    const pending = addSymbolImage(asMap(map), NWCG)
    map.remove()
    map.fail()
    await expect(pending).resolves.toBe('failed')
    expect(map.images.size).toBe(0)
  })

  it('asking a removed map for a picture is answered, not thrown', async () => {
    map.remove()
    await expect(addSymbolImage(asMap(map), FIELD)).resolves.toBe('failed')
    await expect(addSymbolImage(asMap(map), NWCG)).resolves.toBe('failed')
  })

  it('the map on screen stops trying: no timers left, no listeners left', async () => {
    serveSymbolImages(asMap(map))
    map.missing(NWCG)
    map.missing(NWCG_2)
    await settle()
    map.fail()
    await settle()
    // One retry is waiting on the clock, one load is still out.
    expect(vi.getTimerCount()).toBe(1)
    expect(map.listening('styleimagemissing')).toBe(1)

    map.remove()
    expect(vi.getTimerCount()).toBe(0)
    expect(map.listening('styleimagemissing')).toBe(0)

    map.fail()
    await settle()
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(map.loads).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('can be stopped by hand as well', async () => {
    const stop = serveSymbolImages(asMap(map))
    stop()
    map.missing(NWCG)
    await settle()
    expect(map.loads).toBe(0)
    expect(map.listening('styleimagemissing')).toBe(0)
  })
})

describe('the printed map', () => {
  it('has every picture before the first frame and reports nothing when all drew', async () => {
    const pending = addSymbolImagesForPrint(asMap(map), [FIELD, NWCG, FIELD, '', NWCG])
    await settle()
    expect(map.loads).toBe(1)
    map.answer()
    expect(await pending).toEqual([])
    expect(map.shown(FIELD)!.image).toBe(DRAWN)
    expect(map.shown(NWCG)!.image).toBe(LOADED)
  })

  it('tries once more for a picture that did not load', async () => {
    const pending = addSymbolImagesForPrint(asMap(map), [NWCG])
    await settle()
    map.fail()
    await settle()
    expect(map.loads).toBe(2)
    map.answer()
    expect(await pending).toEqual([])
    expect(isStandIn(asMap(map), NWCG)).toBe(false)
  })

  it('names the symbols it could not draw; their pins are on the map as stand-ins', async () => {
    mocks.getIcon.mockResolvedValue(undefined)
    const pending = addSymbolImagesForPrint(asMap(map), [FIELD, NWCG, NWCG_2, ICON])
    await settle()
    map.fail() // helibase, first try
    map.answer() // repeater
    await settle()
    map.fail() // helibase, second try
    expect(await pending).toEqual([NWCG, ICON])
    expect(isStandIn(asMap(map), NWCG)).toBe(true)
    expect(isStandIn(asMap(map), ICON)).toBe(true)
    // A stored icon that is gone is not asked for twice.
    expect(mocks.getIcon).toHaveBeenCalledTimes(1)
  })

  it('tells the person in plain words, with the tiles message when both went wrong', () => {
    expect(areaMapProblems({ tilesMissing: false, symbolsNotDrawn: [] })).toBeNull()
    expect(areaMapProblems({ tilesMissing: true, symbolsNotDrawn: [] })).toBe(
      "Map made, but some map tiles didn't load, so parts of it may be blank or less detailed.",
    )
    expect(areaMapProblems({ tilesMissing: false, symbolsNotDrawn: [NWCG] })).toBe(
      "Map made, but one symbol couldn't be drawn (Helibase), so pins with it show as plain grey pins. Making the map again may fix it.",
    )
    const both = areaMapProblems({ tilesMissing: true, symbolsNotDrawn: [NWCG, ICON, 'icon-other', FIELD, 'hotspot'] })
    expect(both).toBe(
      "Map made, but some map tiles didn't load, so parts of it may be blank or less detailed. Also, " +
        "4 symbols couldn't be drawn (Helibase, Imported icon, Wasp nest and 1 more), so pins with them show as plain grey pins. " +
        'Making the map again may fix it.',
    )
  })
})
