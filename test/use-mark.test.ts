// @vitest-environment jsdom
/** Mark, wired: one tap saves, the sheet asks, Done and Back keep the pin, Undo takes it and its photos back. */
import 'fake-indexeddb/auto'
import { act, createElement, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMark } from '../src/hooks/useMark'
import { MARK_SETTLE_MS } from '../src/lib/mark'
import type { UserFeature } from '../src/lib/features'
import { newLayer, type Layer } from '../src/lib/layers'
import { noteFix } from '../src/lib/position'
import { deleteFeature, deletePhotosForFeature, listFeatures, listPhotos, saveFeature } from '../src/lib/store'
import type { LocateState } from '../src/map/locate'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const CENTRE = { lng: -123.5, lat: 48.5 }
const easeTo = vi.fn()
const fakeMap = {
  getCenter: () => CENTRE,
  getContainer: () => document.body,
  project: () => ({ x: 100, y: 100 }),
  easeTo,
}

const onEdit = vi.fn()
const onLocate = vi.fn()
const notify = vi.fn()
let api: ReturnType<typeof useMark>
let state: { features: UserFeature[]; layers: Layer[] }

/** As App wires it: features and layers in state and in storage. */
function Harness({ locate, startLayers }: { locate: LocateState; startLayers: Layer[] }) {
  const [features, setFeatures] = useState<UserFeature[]>([])
  const [layers, setLayers] = useState<Layer[]>(startLayers)
  const layersRef = useRef(layers)
  const put = (next: Layer[]) => {
    layersRef.current = next
    setLayers(next)
  }
  state = { features, layers }
  api = useMark({
    map: fakeMap as never,
    locate,
    features,
    getLayers: () => layersRef.current,
    ensureLayer: (name) => {
      const found = layersRef.current.find((l) => l.name === name && !l.parentId)
      if (found) return found.id
      const made = newLayer(name)
      put([...layersRef.current, made])
      return made.id
    },
    addFeature: async (f) => {
      await saveFeature(f)
      setFeatures((prev) => [...prev, f])
    },
    changeFeature: (f) => {
      void saveFeature(f)
      setFeatures((prev) => prev.map((x) => (x.id === f.id ? f : x)))
    },
    removeFeature: async (id) => {
      await deleteFeature(id)
      await deletePhotosForFeature(id)
      setFeatures((prev) => prev.filter((f) => f.id !== id))
    },
    removeLayers: (ids) => put(layersRef.current.filter((l) => !ids.includes(l.id))),
    onEdit,
    onLocate,
    notify,
  })
  return api.view
}

let root: Root
let host: HTMLElement
const show = (locate: LocateState = 'off', startLayers: Layer[] = []) =>
  act(() => root.render(createElement(Harness, { locate, startLayers })))
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
// The clock the app reads, which a test can move on: for a moment after a
// mark the sheet's buttons do nothing (MARK_SETTLE_MS, a double tap's tail).
const realNow = Date.now.bind(Date)
let skew = 0
/** Tap Mark and nothing else: the sheet has only just opened. */
const markOnly = async () => {
  await act(async () => void api.mark())
  await settle()
}
/** Tap Mark, and let the moment pass in which taps on the sheet are held back. */
const mark = async () => {
  await markOnly()
  skew += MARK_SETTLE_MS
}
const click = async (sel: string) => {
  await act(async () => void document.querySelector(sel)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await settle()
}
const text = (sel: string) => document.querySelector(sel)?.textContent ?? null
const sheet = () => document.querySelector('.mark-sheet')
const back = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10))
    const moved = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    history.back()
    await moved
  })
const addPhotos = async (n: number) => {
  const input = document.querySelector<HTMLInputElement>('.mark-sheet input[type=file]')!
  const files = Array.from({ length: n }, (_, i) => new File([new Uint8Array([1, 2, 3])], `p${i}.jpg`, { type: 'image/jpeg' }))
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}

const geo = { watchPosition: vi.fn(), getCurrentPosition: vi.fn(), clearWatch: vi.fn() }

beforeEach(async () => {
  vi.clearAllMocks()
  skew = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew)
  localStorage.clear()
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => {}
  for (const f of await listFeatures()) {
    await deleteFeature(f.id)
    await deletePhotosForFeature(f.id)
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  await new Promise((r) => setTimeout(r, 50))
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a double tap on Mark', () => {
  // A clock that only the test moves, so "a moment" is exact.
  let clock = 0
  const pass = (ms: number) => void (clock += ms)
  beforeEach(() => {
    clock = realNow()
    vi.mocked(Date.now).mockImplementation(() => clock)
  })

  it('is one pin, and its second touch (on Undo, where Mark was) does not take the pin away', async () => {
    show('off')
    await markOnly()
    expect(state.features).toHaveLength(1)
    // The sheet has only just opened under the finger: these taps are not choices.
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(1)
    expect(sheet()).not.toBeNull()
    await click('.mark-sheet [data-type=hotspot]')
    expect(state.features[0].symbol).toBeUndefined()
    await click('.mark-sheet [data-act=edit]')
    expect(onEdit).not.toHaveBeenCalled()
    // Nor is a second tap on Mark a second pin on the same spot.
    await markOnly()
    expect(state.features).toHaveLength(1)
    expect(notify).not.toHaveBeenCalled()
    expect(await listFeatures()).toHaveLength(1)
  })

  it('never holds back Done or Back, and lets every button work once the moment has passed', async () => {
    show('off')
    await markOnly()
    await click('.mark-sheet [data-act=done]')
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)

    // A second Mark so soon after the first is still the same double tap.
    pass(MARK_SETTLE_MS - 1)
    await markOnly()
    expect(state.features).toHaveLength(1)
    pass(1)
    await markOnly()
    expect(state.features).toHaveLength(2)
    pass(MARK_SETTLE_MS - 1)
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(2)
    pass(1)
    await click('.mark-sheet [data-type=hotspot]')
    expect(state.features[1].symbol).toBe('hotspot')
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(1)
    expect(sheet()).toBeNull()
  })
})

describe('one tap', () => {
  it('saves a pin at the crosshair when location is off, says so, and asks nothing of the phone', async () => {
    show('off')
    expect(sheet()).toBeNull()
    await mark()
    expect(state.features).toHaveLength(1)
    expect(state.features[0]).toMatchObject({ kind: 'pin', name: 'Pin 1', coordinates: [-123.5, 48.5] })
    expect((await listFeatures()).map((f) => f.name)).toEqual(['Pin 1']) // in storage before anything is asked
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is off')
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
    expect(text('.mark-offer')).toBe('Turn on location')
    expect(geo.watchPosition).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
  })

  it('marks the phone’s position when location is on and the fix is fresh and good', async () => {
    noteFix({ lng: -123.4, lat: 48.4, accuracy: 6, altitude: 300, altitudeAccuracy: 5, speed: null, heading: null, time: Date.now() })
    show('following')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.4, 48.4])
    expect(text('.mark-where')).toMatch(/^Marked where you are, ±/)
    expect(document.querySelector('.mark-offer')).toBeNull()
    expect(easeTo).not.toHaveBeenCalled() // following: the map is left to follow
    expect(geo.watchPosition).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
  })

  it('the same fix with location blocked is not used', async () => {
    noteFix({ lng: -123.4, lat: 48.4, accuracy: 6, altitude: null, altitudeAccuracy: null, speed: null, heading: null, time: Date.now() })
    show('blocked')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.5, 48.5])
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is blocked')
    expect(text('.mark-offer')).toBe('How to turn it on')
    await click('.mark-offer')
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(sheet()).not.toBeNull()
  })

  it('the six big buttons each show a symbol picture and a label', async () => {
    show()
    await mark()
    const buttons = [...document.querySelectorAll('.mark-type')]
    expect(buttons.map((b) => b.querySelector('.mark-type-label')!.textContent)).toEqual(['Hotspot', 'Hazard', 'Danger tree', 'Water source', 'Structure', 'Pin'])
    for (const b of buttons) expect(b.querySelector('.symbol-picture .kind-icon'), b.textContent!).not.toBeNull()
  })
})

describe('Done, Back and doing nothing leave a saved pin', () => {
  it('Done closes the sheet and keeps the pin', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=done]')
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
    expect(await listFeatures()).toHaveLength(1)
  })

  it('Android Back means Done, not Undo', async () => {
    show()
    await mark()
    await back()
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
    expect(await listFeatures()).toHaveLength(1)
  })

  it('the page going away with the sheet open loses nothing', async () => {
    show()
    await mark()
    await act(async () => root.unmount())
    expect((await listFeatures()).map((f) => f.name)).toEqual(['Pin 1'])
    root = createRoot(host)
  })
})

describe('What is it?', () => {
  it('a type sets the symbol, the name and the layer, and the sheet stays for a photo', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    expect(state.features[0]).toMatchObject({ name: 'Hotspot 1', symbol: 'hotspot' })
    expect(state.layers.map((l) => l.name)).toEqual(['Hotspots']) // the Placemarks layer made a moment ago is gone again
    expect(state.features[0].layerId).toBe(state.layers[0].id)
    expect(text('.mark-sub span')).toBe('Saved as Hotspot 1.')
    expect(document.querySelector('.mark-type[data-type=hotspot]')!.getAttribute('aria-pressed')).toBe('true')
    expect(sheet()).not.toBeNull()
    expect((await listFeatures())[0]).toMatchObject({ name: 'Hotspot 1', symbol: 'hotspot' })
  })

  it('a layer that was there before is never removed, however empty it ends up', async () => {
    const placemarks = newLayer('Placemarks')
    show('off', [placemarks])
    await mark()
    await click('.mark-type[data-type=hazard]')
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Hazards', 'Placemarks'])
  })

  it('a row of the same thing is two taps each: the next mark starts as the last type', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Hotspot 1', 'Hotspot 2'])
    expect(state.features[1].symbol).toBe('hotspot')
    expect(text('.mark-sub span')).toBe('Saved as Hotspot 2, like the last one.')
    await click('.mark-sheet [data-act=done]')
    expect(state.layers.map((l) => l.name)).toEqual(['Hotspots'])
  })

  it('the remembered type can be changed, and Pin ends the row', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark()
    await click('.mark-type[data-type=pin]')
    expect(state.features[1]).toMatchObject({ name: 'Pin 1' })
    expect(state.features[1].symbol).toBeUndefined()
    await click('.mark-sheet [data-act=done]')
    await mark()
    expect(state.features[2].name).toBe('Pin 2')
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
  })

  it('Edit opens the full form on this pin and puts the sheet away', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=edit]')
    expect(onEdit).toHaveBeenCalledWith(state.features[0].id)
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
  })
})

describe('Undo', () => {
  it('removes the pin just saved, from the map and from storage, and says so', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=undo]')
    expect(sheet()).toBeNull()
    expect(state.features).toEqual([])
    expect(await listFeatures()).toEqual([])
    expect(notify).toHaveBeenCalledWith('Undone: that pin is gone.')
  })

  it('takes the layer made for it too, and only that one', async () => {
    const mine = newLayer('Division A')
    show('off', [mine])
    await mark()
    await click('.mark-type[data-type=water]')
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Division A', 'Water & pumps'])
    await click('.mark-sheet [data-act=undo]')
    expect(state.layers.map((l) => l.name)).toEqual(['Division A'])
  })

  it('only the pin just marked: earlier ones stay', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=done]')
    await mark()
    await click('.mark-sheet [data-act=undo]')
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1'])
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
  })

  it('takes the photos added to it', async () => {
    show()
    await mark()
    const id = state.features[0].id
    await addPhotos(2)
    expect(document.querySelectorAll('.mark-photos img').length).toBe(2)
    expect(await listPhotos(id)).toHaveLength(2)
    await click('.mark-sheet [data-act=undo]')
    expect(await listPhotos(id)).toEqual([])
    expect(await listFeatures()).toEqual([])
  })

  it('photos stay with a pin that is kept', async () => {
    show()
    await mark()
    const id = state.features[0].id
    await addPhotos(1)
    await click('.mark-sheet [data-act=done]')
    expect(await listPhotos(id)).toHaveLength(1)
  })
})

describe('the sheet and the rest of the app', () => {
  it('a second Mark while the sheet is open saves a second pin and asks about that one', async () => {
    show()
    await mark()
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1', 'Pin 2'])
    await click('.mark-type[data-type=hazard]')
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1', 'Hazard 1'])
  })

  it('the pin deleted from somewhere else: the sheet goes, nothing breaks', async () => {
    show()
    await mark()
    const id = state.features[0].id
    await act(async () => {
      await deleteFeature(id)
    })
    // As App does when a layer is deleted with its pins.
    await act(async () => void (await (async () => api.close())()))
    expect(sheet()).toBeNull()
  })

  it('close() puts the sheet away and keeps the pin (another sheet opening)', async () => {
    show()
    await mark()
    expect(api.open).toBe(true)
    await act(async () => api.close())
    expect(sheet()).toBeNull()
    expect(api.open).toBe(false)
    expect(state.features).toHaveLength(1)
  })
})
