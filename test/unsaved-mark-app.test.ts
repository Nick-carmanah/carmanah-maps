// @vitest-environment jsdom
/**
 * The mark on More, the whole app in jsdom (the map stood in): when MapView
 * says its "not saved" note is waiting for room (test/mapview-wiring.test.ts
 * shows when it says so), App puts the dot on More, the words in More's
 * name, and the line under Offline maps in More's list; when it says the
 * note is shown or gone, all three go.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

const shared = vi.hoisted(() => ({ map: null as null | { onUnsavedMark: (on: boolean) => void } }))

vi.mock('../src/map/MapView', () => ({
  default: (props: { onUnsavedMark: (on: boolean) => void }) => {
    shared.map = props
    return null
  },
}))

beforeEach(async () => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: () => 1, clearWatch: () => {}, getCurrentPosition: () => {} },
  })
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
  localStorage.clear()
  for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
})

let unmount: (() => Promise<void>) | null = null
afterEach(async () => {
  await unmount?.().catch(() => {})
  unmount = null
  vi.restoreAllMocks()
})

describe('the mark on More, from MapView to the bar', () => {
  it('the note waits: a dot on More, its words in More’s name and under Offline maps; shown again: none', async () => {
    localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'u-test-1' }))
    vi.resetModules()
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { default: App } = await import('../src/App')
    const { UNSAVED_WORDS } = await import('../src/lib/toolbar')
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const act = React.act
    unmount = async () => {
      await act(async () => root.unmount())
      host.remove()
    }
    const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))
    await act(async () => root.render(React.createElement(App)))
    await settle()
    await settle()
    // Straight to the map (the app opens on My Maps the first time).
    const base = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Open the base map')
    if (base) {
      await act(async () => base.click())
      await settle()
    }
    expect(shared.map, 'MapView on screen').toBeTruthy()
    const more = () => host.querySelector<HTMLButtonElement>('[data-ctl=bar-more]')!
    const offlineNote = async () => {
      await act(async () => more().click())
      await settle()
      const row = [...host.querySelectorAll('.bar-sheet .bar-row-text')].find((t) => t.textContent?.startsWith('Offline maps'))
      const said = row?.querySelector('small')?.textContent ?? null
      await act(async () => host.querySelector<HTMLButtonElement>('.bar-sheet .sheet-close-btn')!.click())
      await settle()
      expect(host.querySelector('.bar-sheet')).toBeNull()
      return { row: !!row, said }
    }

    expect(more().querySelector('.bar-mark')).toBeNull()
    expect(more().getAttribute('aria-label')).toBe('More tools')

    await act(async () => shared.map!.onUnsavedMark(true))
    await settle()
    expect(more().querySelector('.bar-mark')).not.toBeNull()
    expect(more().getAttribute('aria-label')).toBe(`More tools. ${UNSAVED_WORDS}: Offline maps is here`)
    expect(await offlineNote()).toEqual({ row: true, said: UNSAVED_WORDS })

    await act(async () => shared.map!.onUnsavedMark(false))
    await settle()
    expect(more().querySelector('.bar-mark')).toBeNull()
    expect(more().getAttribute('aria-label')).toBe('More tools')
    expect(await offlineNote()).toEqual({ row: true, said: null })
  })
})
