/**
 * A tile from a saved area is read from the phone's storage, which has no
 * time limit, and the map protocol gives it none: a saved tile failed by a
 * clock was lost for good (MapLibre never asks again for a tile it holds as
 * failed), so a slow saved map stayed blank. Instead the protocol keeps the
 * streets map's reads under way (SavedReads), from when the map asks for a
 * tile, the wait for the list of saved areas included, and the map says the
 * saved map is still opening while one takes long (test/basemap-status).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handlePackRequest, SavedReads } from '../src/lib/packs/protocol'
import { PackRegistry } from '../src/lib/packs/registry'

const tileUrl = (source: 'basemap' | 'terrain', x: number) =>
  source === 'basemap'
    ? `carmanah-pack://tile/basemap/13/${x}/2700?u=${encodeURIComponent(`https://tiles.openfreemap.org/planet/b20261115/13/${x}/2700.pbf`)}`
    : `carmanah-pack://tile/terrain/12/${x}/1350?u=${encodeURIComponent(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/${x}/1350.png`)}`
const bytes = new Uint8Array([1, 2, 3]).buffer
/** No signal: every request fails at once. */
const offline = vi.fn(async () => {
  throw new TypeError('Failed to fetch')
})
let reads: SavedReads
const deps = (registry: unknown) => ({
  registry: registry as PackRegistry,
  fetch: offline as unknown as typeof fetch,
  getCache: async () => undefined,
  setCache: async () => {},
  reads,
})
/** A saved area (its list read) whose reads all wait for `ready`, then answer with the tile. */
const slowArea = (ready: Promise<unknown>) => ({ ready: true, tile: async () => (await ready, bytes) })
const later = <T>(ms: number, value?: T) => new Promise<T>((r) => setTimeout(() => r(value as T), ms))

beforeEach(() => {
  vi.useFakeTimers()
  offline.mockClear()
  reads = new SavedReads()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a tile from a saved area, read slowly', () => {
  it('is never failed for taking long: one that comes at 12 s is handed to the map, with no signal', async () => {
    const got = handlePackRequest({ url: tileUrl('basemap', 1300) }, new AbortController(), deps(slowArea(later(12_000))))
    await vi.advanceTimersByTimeAsync(11_000)
    expect(reads.size).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await got).data).toBe(bytes)
    expect(reads.size).toBe(0)
    expect(offline).not.toHaveBeenCalled()
  })

  it('one that never ends stays under way, not failed, and is drawn whenever it ends', async () => {
    let open!: () => void
    const ready = new Promise<void>((r) => (open = r))
    let settled = false
    const got = handlePackRequest({ url: tileUrl('basemap', 1300) }, new AbortController(), deps(slowArea(ready))).finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).toBe(false)
    expect(reads.size).toBe(1)
    open()
    expect((await got).data).toBe(bytes)
    expect(reads.size).toBe(0)
  })

  it('the wait for the list of saved areas is part of the read, counted from when the map asks for the tile', async () => {
    // Opening the phone's storage takes 12 s (no saved areas there, as it turns out).
    const registry = new PackRegistry(() => later(12_000, null))
    const got = handlePackRequest({ url: tileUrl('basemap', 1300) }, new AbortController(), deps(registry)).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads.oldest()).toBe(0)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(reads.size).toBe(1)
    // Until the list is read, nobody can know whether a saved area covers the tile.
    expect(reads.listing()).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads.size).toBe(0)
    expect(reads.listing()).toBe(false)
    // Not in a saved area after all: the network, and with no signal it fails (the note then speaks for it).
    await got
    expect(offline).toHaveBeenCalledTimes(1)
  })

  it('a read once the list of saved areas is read is a saved map being read, not the list', async () => {
    const registry = new PackRegistry(async () => null)
    await registry.load()
    void handlePackRequest({ url: tileUrl('basemap', 1300) }, new AbortController(), deps({ ready: true, tile: () => new Promise(() => {}) }))
    await vi.advanceTimersByTimeAsync(1)
    expect(reads.size).toBe(1)
    expect(reads.listing()).toBe(false)
    // A real registry, its list read (nothing saved): the same.
    const none = handlePackRequest({ url: tileUrl('basemap', 1301) }, new AbortController(), deps(registry)).catch((e: unknown) => e)
    expect(reads.listing()).toBe(false)
    await none
  })

  it('a read that fails (an error, not an answer) no longer counts', async () => {
    let fail!: (e: Error) => void
    const broken = { ready: true, tile: () => new Promise<ArrayBuffer>((_, reject) => (fail = reject)) }
    const got = handlePackRequest({ url: tileUrl('basemap', 1300) }, new AbortController(), deps(broken)).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(reads.size).toBe(1)
    fail(new Error('The file could not be read'))
    expect(((await got) as Error).message).toBe('The file could not be read')
    expect(reads.size).toBe(0)
  })

  it('many tiles at once, all waiting on one slow read of the saved map: under way together, all handed over when it ends', async () => {
    const area = slowArea(later(12_000))
    const all = Array.from({ length: 12 }, (_, i) => handlePackRequest({ url: tileUrl('basemap', 1300 + i) }, new AbortController(), deps(area)))
    await vi.advanceTimersByTimeAsync(11_000)
    expect(reads.size).toBe(12)
    expect(reads.oldest()).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    for (const got of all) expect((await got).data).toBe(bytes)
    expect(reads.size).toBe(0)
  })

  it('a tile the map lets go of no longer counts, and other kinds of tile (terrain) never do', async () => {
    const abort = new AbortController()
    void handlePackRequest({ url: tileUrl('basemap', 1300) }, abort, deps(slowArea(new Promise(() => {}))))
    void handlePackRequest({ url: tileUrl('terrain', 650) }, new AbortController(), deps(slowArea(new Promise(() => {}))))
    await vi.advanceTimersByTimeAsync(1)
    expect(reads.size).toBe(1)
    abort.abort()
    expect(reads.size).toBe(0)
  })
})
