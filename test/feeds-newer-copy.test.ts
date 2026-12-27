// @vitest-environment jsdom
/**
 * Newer fires on the map are never swapped for an older saved copy in the
 * same session (src/hooks/useFeed.ts, src/lib/feeds/client.ts): a save the
 * phone refused leaves the fires just fetched on screen; a refresh that then
 * fails for lack of signal keeps them, with their own age. The real refresh
 * and store, IndexedDB in memory; BC Wildfire Service is
 * test/helpers/fake-bcws.ts. Made-up fires.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { fakeBcws, fakeFires } from './helpers/fake-bcws'
import type { FeedState } from '../src/hooks/useFeed'
import type { FiresData } from '../src/lib/feeds/fires'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const WRITES = ['put', 'add'] as const
const originals = Object.fromEntries(WRITES.map((m) => [m, IDBObjectStore.prototype[m]]))
function phoneFull(full: boolean) {
  for (const m of WRITES) {
    ;(IDBObjectStore.prototype as unknown as Record<string, unknown>)[m] = full
      ? () => {
          throw new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError')
        }
      : originals[m]
  }
}
afterEach(() => phoneFull(false))

describe('the newer fires stay on the map', () => {
  it('saved 3 fires; then 5 fetched but not saved; then no signal: the 5 stay, with their age', async () => {
    const { useFeed } = await import('../src/hooks/useFeed')
    const { firesSource } = await import('../src/lib/feeds/fires')
    const { netError } = await import('../src/lib/net')
    const fires = fakeFires(3)
    const bcws = fakeBcws(fires)
    let offline = false
    const fetch = async (url: string) => (offline ? Promise.reject(netError('offline', 'offline')) : bcws.fetch(url))
    let state!: FeedState<FiresData>
    function Harness() {
      state = useFeed(firesSource, { wanted: false, deps: { base: '', fetch } })
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    await act(async () => void (await state.refresh('manual')))
    expect(state.copy!.data.points.features).toHaveLength(3)

    bcws.state.fires = fakeFires(5)
    phoneFull(true)
    await act(async () => void (await state.refresh('manual')))
    phoneFull(false)
    expect(state.notSaved).toBe(true)
    const newer = state.copy!
    expect(newer.data.points.features).toHaveLength(5)

    offline = true
    await act(async () => void (await state.refresh('manual')))
    expect(state.problem).toBeTruthy()
    expect(state.copy!.data.points.features).toHaveLength(5)
    expect(state.copy!.fetchedAt).toBe(newer.fetchedAt)
    await act(async () => root.unmount())
  })
})
