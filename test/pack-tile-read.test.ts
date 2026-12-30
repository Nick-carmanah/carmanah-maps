/**
 * A tile from a saved area is read from the phone's storage, which has no
 * time limit of its own (src/lib/packs/registry.ts). A read that never ends
 * would leave the map blank with nothing said ("No map saved here" waits for
 * every tile in view to answer), so the map protocol waits PACK_TILE_READ_MS
 * and then looks for the tile as if it weren't saved: on the network, and
 * with no signal it fails, which the note can speak for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { netFailure, noteResumed, settleWithin } from '../src/lib/net'
import { handlePackRequest, PACK_TILE_READ_MS } from '../src/lib/packs/protocol'
import type { PackRegistry } from '../src/lib/packs/registry'

const TILE = 'https://tiles.openfreemap.org/planet/b20261115/13/1300/2700.pbf'
const url = `carmanah-pack://tile/basemap/13/1300/2700?u=${encodeURIComponent(TILE)}`

/** A saved area whose read answers with `read` (a promise that may never settle). */
const savedArea = (read: () => Promise<ArrayBuffer | null>) => ({ tile: read }) as unknown as PackRegistry
/** No signal: every request fails at once. */
const offline = vi.fn(async () => {
  throw new TypeError('Failed to fetch')
})
const deps = (registry: PackRegistry) => ({
  registry,
  fetch: offline as unknown as typeof fetch,
  getCache: async () => undefined,
  setCache: async () => {},
})

beforeEach(() => {
  vi.useFakeTimers()
  offline.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a tile from a saved area', () => {
  it('whose read never ends: after the limit it is looked for on the network, and with no signal it fails, saying why', async () => {
    expect(PACK_TILE_READ_MS).toBe(10_000)
    const got = handlePackRequest({ url }, new AbortController(), deps(savedArea(() => new Promise(() => {}))))
    const failed = got.catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(PACK_TILE_READ_MS - 100)
    expect(offline).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(offline).toHaveBeenCalledTimes(1)
    expect(netFailure(await failed)).toBe('offline')
  })

  it('whose read ends in time is used, the network never asked', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer
    const got = handlePackRequest({ url }, new AbortController(), deps(savedArea(() => new Promise((r) => setTimeout(() => r(bytes), 9_000)))))
    await vi.advanceTimersByTimeAsync(9_000)
    expect((await got).data).toBe(bytes)
    expect(offline).not.toHaveBeenCalled()
  })

  it('the app put away meanwhile: coming back to the front gives the read a fresh wait', async () => {
    const result = settleWithin(new Promise<string>(() => {}), 10_000)
    let settled: string | null | undefined
    void result.then((v) => (settled = v))
    await vi.advanceTimersByTimeAsync(9_000)
    noteResumed()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_100)
    expect(settled).toBeNull()
  })
})
