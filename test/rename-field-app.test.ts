// @vitest-environment jsdom
/**
 * Renaming a layer field, through the whole app in jsdom (the map stood in):
 * Layers → ✎ → the field's name. A field of a feature's own already called
 * the new name becomes one with it (src/App.tsx, handleRenameField, using
 * renameAttribute): the feature ends with one entry under that name, holding
 * the value. Before, it ended with two. The layer and pin are made up.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

const shared = vi.hoisted(() => ({ map: null as null | Record<string, unknown> }))

vi.mock('../src/map/MapView', () => ({
  default: (props: Record<string, unknown>) => {
    shared.map = props
    return null
  },
}))

beforeEach(async () => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: () => 1, clearWatch: () => {}, getCurrentPosition: () => {} },
  })
  localStorage.clear()
  for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
})

const pages: { unmount: () => Promise<void> }[] = []
afterEach(async () => {
  for (const p of pages.splice(0)) await p.unmount().catch(() => {})
  vi.restoreAllMocks()
})

/** One start of the app (a page load). */
async function startApp() {
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'u-test-1' }))
  vi.resetModules()
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: App } = await import('../src/App')
  const store = await import('../src/lib/store')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const act = React.act
  await act(async () => root.render(React.createElement(App)))
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))
  const page = {
    host,
    store,
    act,
    settle,
    unmount: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
  pages.push(page)
  await settle()
  await settle()
  return page
}

/** The app with a layer whose field is "Attribute 1", and a pin with `attributes`; its layer sheet open. */
async function layerSheetOpen(attributes: UserFeature['attributes']) {
  const first = await startApp()
  const { newLayer } = await import('../src/lib/layers')
  const layer = newLayer('Test layer', { schema: [{ name: 'Attribute 1', type: 'string' }] })
  await first.store.saveLayer(layer)
  await first.store.saveFeature({
    id: 'test-pin',
    kind: 'pin',
    name: 'Test pin',
    notes: '',
    color: layer.style.color,
    coordinates: [-120.25, 50.5],
    layerId: layer.id,
    attributes,
    createdAt: 1,
    updatedAt: 1,
  } as UserFeature)
  await first.unmount()
  pages.splice(pages.indexOf(first), 1)
  const page = await startApp()
  await page.act(async () => (shared.map!.onLayers as () => void)())
  await page.settle()
  const edit = page.host.querySelector<HTMLButtonElement>('button[aria-label="Edit the layer Test layer"]')
  expect(edit, 'the layer’s ✎ on screen').toBeTruthy()
  await page.act(async () => edit!.click())
  await page.settle()
  const nameBox = page.host.querySelector<HTMLInputElement>('.layer-sheet .schema-field input')
  expect(nameBox?.value).toBe('Attribute 1')
  return { page, nameBox: nameBox! }
}

async function rename(page: Awaited<ReturnType<typeof startApp>>, box: HTMLInputElement, to: string) {
  await page.act(async () => box.focus())
  await page.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, to)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.act(async () => box.blur())
  await page.settle()
  await page.settle()
}

describe('renaming a layer field in the app', () => {
  it('a pin’s own field of the new name becomes one with it, stored', async () => {
    const { page, nameBox } = await layerSheetOpen([
      { k: 'Attribute 1', v: 'Avery' },
      { k: 'Crew ', v: '' },
    ])
    await rename(page, nameBox, 'Crew')
    const [pin] = await page.store.listFeatures()
    expect(pin.attributes).toEqual([{ k: 'Crew', v: 'Avery' }])
  })

  it('refused when the pin holds two values for it: nothing renamed, nothing lost', async () => {
    const attributes = [
      { k: 'Attribute 1', v: 'Avery' },
      { k: 'Crew', v: 'Bravo' },
    ]
    const { page, nameBox } = await layerSheetOpen(attributes)
    await rename(page, nameBox, 'Crew')
    expect(page.host.querySelector('[role=alert]')?.textContent).toContain('only one can stay')
    const [pin] = await page.store.listFeatures()
    expect(pin.attributes).toEqual(attributes)
    const [layer] = await page.store.listLayers()
    expect(layer.schema.map((f) => f.name)).toEqual(['Attribute 1'])
  })
})
