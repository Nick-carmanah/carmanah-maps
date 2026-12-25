// @vitest-environment jsdom
/**
 * Built-in layers that couldn't be read come back without a reload
 * (src/hooks/useReferenceLayers.ts). A page in the crew app can stay open for
 * days: an index or a pack that failed when the page opened (no signal and no
 * saved copy yet) is asked for again when the page comes back into view, when
 * the phone finds signal, and when the Layers panel opens. Nothing is asked
 * for when nothing is missing.
 *
 * The pack is the synthetic sample (invented places, 555 numbers).
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

const shared = vi.hoisted(() => ({ library: undefined as unknown }))
vi.mock('../src/lib/reference-layers', async (original) => ({
  ...(await original<typeof import('../src/lib/reference-layers')>()),
  // The hook's library is the test's: its own files, its own clock.
  referenceLibrary: () => shared.library,
}))

import ReferenceLayersSection from '../src/components/ReferenceLayers'
import { useReferenceLayers, type ReferenceLayers } from '../src/hooks/useReferenceLayers'
import { INDEX_RETRY_GAP_MS, ReferenceLibrary } from '../src/lib/reference-layers'

const SAMPLE_DIR = join(import.meta.dirname, '../public/reference/sample')
const INDEX = '/reference/index.json'
const PACK = '/reference/sample-medical-centres.kml'
const FILES: Record<string, string> = {
  [INDEX]: readFileSync(join(SAMPLE_DIR, 'index.json'), 'utf8'),
  [PACK]: readFileSync(join(SAMPLE_DIR, 'sample-medical-centres.kml'), 'utf8'),
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let files: Record<string, string>
let requests: string[]
let clock: number
let root: Root
let host: HTMLElement
let layers: ReferenceLayers
let warn: MockInstance<typeof console.warn>

/** The app's use of the hook, with the Layers panel's section mounted while the panel is open. */
function App({ panelOpen }: { panelOpen: boolean }) {
  layers = useReferenceLayers(null, () => {})
  return panelOpen
    ? createElement(ReferenceLayersSection, {
        groups: layers.groups,
        onToggleGroup: layers.toggleGroup,
        onTogglePack: layers.togglePack,
        onFocusPack: () => {},
        onSharePack: () => {},
        onShown: layers.retry,
      })
    : null
}

/** Let reads, parsing and the renders they cause finish. */
async function settle() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  }
}

async function show(panelOpen = false) {
  await act(async () => root.render(createElement(App, { panelOpen })))
  await settle()
}

async function fire(target: EventTarget, type: string) {
  await act(async () => void target.dispatchEvent(new Event(type)))
  await settle()
}

const later = (ms = INDEX_RETRY_GAP_MS) => void (clock += ms)
const asked = (url: string) => requests.filter((r) => r === url).length
const section = () => host.textContent ?? ''

beforeEach(() => {
  files = {}
  requests = []
  clock = 1_000_000
  localStorage.clear()
  shared.library = new ReferenceLibrary({
    baseUrl: '/',
    indexes: ['index.json'],
    now: () => clock,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input)
      requests.push(url)
      if (!(url in files)) throw new TypeError('Failed to fetch')
      return new Response(files[url])
    }) as typeof globalThis.fetch,
  })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  warn.mockRestore()
})

describe('an index that could not be read when the page opened', () => {
  it('is read again when the page comes back into view, and the packs appear', async () => {
    expect(document.visibilityState).toBe('visible')
    await show()
    expect(layers.groups).toEqual([])
    expect(asked(INDEX)).toBe(1)

    files = { ...FILES }
    later()
    await fire(document, 'visibilitychange')
    expect(asked(INDEX)).toBe(2)
    expect(layers.groups.map((g) => [g.name, g.count])).toEqual([['Medical centres', 6]])
    // The pack was on all along, so its pins were read too.
    expect(asked(PACK)).toBe(1)
    expect(layers.feature('ref:sample-medical:0')?.name).toBe('Marmot Flats Airstrip')
  })

  it('is read again when the phone finds signal', async () => {
    await show()
    expect(layers.groups).toEqual([])
    files = { ...FILES }
    later()
    await fire(window, 'online')
    expect(layers.groups.map((g) => g.name)).toEqual(['Medical centres'])
  })

  it('is read again when the Layers panel opens, and the section is there', async () => {
    await show()
    expect(layers.groups).toEqual([])
    files = { ...FILES }
    later()
    await show(true)
    expect(asked(INDEX)).toBe(2)
    expect(section()).toContain('Built-in layers')
    expect(section()).toContain('Medical centres')
  })

  it('is not asked for while the page is hidden', async () => {
    await show()
    files = { ...FILES }
    later()
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await fire(document, 'visibilitychange')
    expect(asked(INDEX)).toBe(1)
    state.mockRestore()
    await fire(document, 'visibilitychange')
    expect(asked(INDEX)).toBe(2)
  })

  it('stays quiet while it is still missing: one request per gap, one line in the console', async () => {
    await show()
    for (let i = 0; i < 20; i++) await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(asked(INDEX)).toBe(1)
    later()
    for (let i = 0; i < 20; i++) await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(asked(INDEX)).toBe(2)
    later()
    await show(true)
    expect(asked(INDEX)).toBe(3)
    expect(section()).toBe('')
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      '[built-in layers] index.json: could not be read (Failed to fetch)',
    ])
  })
})

describe('when everything was read', () => {
  it('asks for nothing again, whatever happens to the page', async () => {
    files = { ...FILES }
    await show()
    expect(layers.groups[0].count).toBe(6)
    const before = [...requests]
    expect(before).toEqual([INDEX, PACK])
    later(60 * 60_000)
    await fire(document, 'visibilitychange')
    await fire(window, 'online')
    await show(true)
    await show(false)
    await show(true)
    expect(requests).toEqual(before)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('a pack that is on but could not be read', () => {
  it('is marked in its row, and read again when the page comes back into view', async () => {
    files = { [INDEX]: FILES[INDEX] }
    await show()
    const row = () => layers.groups[0].packs[0]
    expect(row().failed).toBe(true)
    expect(layers.feature('ref:sample-medical:0')).toBeUndefined()
    expect(asked(PACK)).toBe(1)

    files = { ...FILES }
    await fire(document, 'visibilitychange')
    expect(asked(PACK)).toBe(2)
    expect(row().failed).toBe(false)
    expect(layers.feature('ref:sample-medical:0')?.name).toBe('Marmot Flats Airstrip')
    // The index was fine all along.
    expect(asked(INDEX)).toBe(1)
  })

  it('is read again when the Layers panel opens; one request each time it is still missing', async () => {
    files = { [INDEX]: FILES[INDEX] }
    await show()
    expect(asked(PACK)).toBe(1)
    await show(true)
    expect(asked(PACK)).toBe(2)
    expect(layers.groups[0].packs[0].failed).toBe(true)
    files = { ...FILES }
    await show(false)
    await show(true)
    expect(asked(PACK)).toBe(3)
    expect(layers.groups[0].packs[0].failed).toBe(false)
  })

  it('is left alone while it is switched off', async () => {
    files = { [INDEX]: FILES[INDEX] }
    await show()
    await act(async () => layers.togglePack('sample-medical'))
    await settle()
    const before = asked(PACK)
    await fire(document, 'visibilitychange')
    await show(true)
    expect(asked(PACK)).toBe(before)
  })
})
