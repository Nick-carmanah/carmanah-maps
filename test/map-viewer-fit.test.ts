// @vitest-environment jsdom
/**
 * The map reopened at launch is fitted by the app itself, not because the
 * person asked to see it (src/hooks/useMapViewer.ts): its fit says so
 * (`asked` false), and App turns that into a focus request that leaves
 * Locate as it was (`keepFollowing`, then locate.ts showBounds). A map the
 * person opens is asked for. The map and its extent are made up.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryMap } from '../src/lib/library/types'
import type { FitMap } from '../src/hooks/useMapViewer'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const OWNER = 'u-test-1'
const tilesMap = (id: string): LibraryMap =>
  ({
    id,
    name: `Test map ${id}`,
    corners: [
      [-120.4, 50.7],
      [-120.3, 50.7],
      [-120.3, 50.6],
      [-120.4, 50.6],
    ],
    opacity: 1,
    raster: { kind: 'tiles', minzoom: 10, maxzoom: 16, bounds: [-120.4, 50.6, -120.3, 50.7] },
  }) as unknown as LibraryMap

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function viewer(fit: FitMap, maps: LibraryMap[]) {
  const { useMapViewer } = await import('../src/hooks/useMapViewer')
  let api: ReturnType<typeof useMapViewer> | undefined
  function Probe() {
    api = useMapViewer({ ownerId: OWNER, ready: true, maps, readImage: async () => null }, fit, () => {})
    return null
  }
  await act(async () => root.render(createElement(Probe)))
  return () => api!
}

describe('the fit of a map reopened at launch', () => {
  it('is the app’s own (asked: false); a map the person opens is asked for', async () => {
    const { saveLastMap } = await import('../src/lib/library/viewer')
    saveLastMap(OWNER, { kind: 'map', id: 'm1' })
    const fit = vi.fn<FitMap>()
    const api = await viewer(fit, [tilesMap('m1'), tilesMap('m2')])
    expect(fit).toHaveBeenCalledTimes(1)
    expect(fit.mock.calls[0][2]).toBe(false)
    await act(async () => api().open({ kind: 'map', id: 'm2' }))
    expect(fit).toHaveBeenCalledTimes(2)
    expect(fit.mock.calls[1][2]).toBe(true)
  })

  it('App’s fit turns it into a focus request that leaves Locate as it was', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8')
    expect(app).toMatch(/\(bounds: LngLatBoundsLike, maxZoom: number, asked = true\) =>\s*setFocusRequest\(\{[^}]*keepFollowing: !asked/)
  })
})
