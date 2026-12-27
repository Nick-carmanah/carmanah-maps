// @vitest-environment jsdom
/**
 * Every kind of request the app makes to a server outside the phone, against
 * a connection that is accepted and never answered (one weak bar): each gives
 * up at the app's one time limit (src/lib/net.ts), not before, says why, and
 * falls back to what the person can still use.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_WAIT_MS, forgetServers, netFailure } from '../src/lib/net'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
URL.createObjectURL ??= () => 'blob:'

/** The connection is accepted; the answer never comes, and the fetch doesn't even notice its signal. */
const neverAnswers = vi.fn((_input?: unknown, _init?: RequestInit) => new Promise<Response>(() => {}))

/** Run `work` on fake time: it must not have settled just before the limit, and must have just after. */
async function settlesAt<T>(work: () => Promise<T>, ms: number): Promise<{ value?: T; error?: unknown }> {
  let out: { value?: T; error?: unknown } | null = null
  work().then(
    (value) => (out = { value }),
    (error) => (out = { error }),
  )
  await vi.advanceTimersByTimeAsync(ms - 200)
  expect(out, `settled before ${ms} ms`).toBeNull()
  await vi.advanceTimersByTimeAsync(400)
  expect(out, `not settled by ${ms + 200} ms`).not.toBeNull()
  return out!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', neverAnswers)
  neverAnswers.mockReset()
  neverAnswers.mockImplementation(() => new Promise<Response>(() => {}))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  forgetServers()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

describe('live fires', () => {
  it('give up at 8 s, and say whether saved fires are shown or there are none', async () => {
    const { liveFiresProblem } = await import('../src/lib/livefires')
    const { firesSource } = await import('../src/lib/feeds/fires')
    const { phoneGetJson } = await import('../src/lib/feeds/client')
    // Straight from BC Wildfire Service, as the app fetches it with no bucket (src/lib/feeds/client.ts).
    const { error } = await settlesAt(() => firesSource.fetchDirect!(phoneGetJson(firesSource.publisher)), ANSWER_WAIT_MS)
    expect(netFailure(error)).toBe('no-answer')
    expect(liveFiresProblem(error, null)).toBe(
      "Couldn't load live fires: the signal is too weak: BC Wildfire Service didn't answer. None are saved on this phone yet. Tap ↻ in Layers to try again when you have signal.",
    )
    const threeHoursAgo = Date.now() - 3 * 3600_000
    expect(liveFiresProblem(error, threeHoursAgo)).toBe(
      "Couldn't update live fires: the signal is too weak: BC Wildfire Service didn't answer. Showing the fires saved 3 h ago.",
    )
  })
})

describe('a link or fire QR code that fetches a file', () => {
  it('says "still waiting" at 8 s (a website can be slow to start), and gives up at 30 s without blaming only the signal', async () => {
    const { fetchFileFromUrl, LINK_WAIT_MS, linkSlow } = await import('../src/lib/importers')
    expect(LINK_WAIT_MS).toBe(30_000)
    const onSlow = vi.fn()
    let out: unknown = null
    fetchFileFromUrl('https://example.test/fire/K61067.kmz', { onSlow }).catch((e) => (out = e))
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 100)
    expect(onSlow).toHaveBeenCalledTimes(1)
    expect(linkSlow('https://www.example.test/fire/K61067.kmz')).toBe('Still waiting for example.test. The signal may be weak, or the website slow.')
    expect(out).toBeNull()
    const { error } = await settlesAt(async () => {
      while (!out) await new Promise((r) => setTimeout(r, 100))
      throw out
    }, LINK_WAIT_MS - ANSWER_WAIT_MS - 100)
    expect((error as Error).message).toBe(
      "Couldn't download the map: example.test didn't answer in 30 s. The signal may be too weak, or the website busy. Try again later.",
    )
  })

  it('a website that starts sending after 12 s still gives the file', async () => {
    const { fetchFileFromUrl } = await import('../src/lib/importers')
    neverAnswers.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(new Response('<kml/>')), 12_000)))
    const got = fetchFileFromUrl('https://example.test/fire/K61067.kml')
    await vi.advanceTimersByTimeAsync(12_100)
    expect((await got).name).toBe('K61067.kml')
  })
})

describe('terrain', () => {
  it('a height gives up at 8 s (none shown) instead of waiting for ever', async () => {
    const { elevationAt } = await import('../src/lib/elevation')
    const { value } = await settlesAt(() => elevationAt([-123.4, 48.4]), ANSWER_WAIT_MS)
    expect(value).toBeNull()
  })

  it('terrain tiles go through the time limit, as do streets tiles', async () => {
    const { mapTransformRequest, handleNetRequest } = await import('../src/lib/outside-tiles')
    const { packRegistry } = await import('../src/lib/packs/registry')
    await packRegistry.load() // no packs here: tiles go straight to the network
    for (const url of [
      'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/160/350.png',
      'https://tiles.openfreemap.org/planet/20261220_001001_pt/12/650/1400.pbf',
    ]) {
      const sent = mapTransformRequest(url)!
      expect(sent.url).toMatch(/^carmanah-net:\/\/tile\?u=/)
      const { error } = await settlesAt(() => handleNetRequest(sent, new AbortController()), ANSWER_WAIT_MS)
      expect(netFailure(error)).toBe('no-answer')
    }
  })

  it('a tile a saved area might hold but doesn’t falls back to the network within the limit too', async () => {
    const { handlePackRequest } = await import('../src/lib/packs/protocol')
    const { PackRegistry } = await import('../src/lib/packs/registry')
    const empty = new PackRegistry(async () => null)
    const deps = { registry: empty, fetch: neverAnswers as unknown as typeof fetch, getCache: async () => undefined, setCache: async () => {} }
    const url = `carmanah-pack://tile/basemap/12/650/1400?u=${encodeURIComponent('https://tiles.openfreemap.org/planet/b/12/650/1400.pbf')}`
    const { error } = await settlesAt(() => handlePackRequest({ url }, new AbortController(), deps), ANSWER_WAIT_MS)
    expect(netFailure(error)).toBe('no-answer')
  })

  it('the map still starts from its saved copy when the map server never answers, sooner than the usual limit', async () => {
    vi.resetModules()
    const { handlePackRequest } = await import('../src/lib/packs/protocol')
    const { PackRegistry } = await import('../src/lib/packs/registry')
    const saved = { tiles: ['https://tiles.openfreemap.org/planet/b/{z}/{x}/{y}.pbf'] }
    const deps = { registry: new PackRegistry(async () => null), fetch: neverAnswers as unknown as typeof fetch, getCache: async () => saved, setCache: async () => {} }
    const { value } = await settlesAt(() => handlePackRequest({ url: 'carmanah-pack://tilejson' }, new AbortController(), deps), 4000)
    expect(value?.data).toEqual(saved)
  })
})

describe('a tile fetched ahead of asking the map for it again', () => {
  it('is handed to the map from memory by either tile protocol, without asking the network', async () => {
    const { prefetchTile, takePrefetched } = await import('../src/lib/tile-prefetch')
    const { handleNetRequest } = await import('../src/lib/outside-tiles')
    const { handlePackRequest } = await import('../src/lib/packs/protocol')
    const { PackRegistry } = await import('../src/lib/packs/registry')
    const url = 'https://tiles.openfreemap.org/planet/b/12/650/1400.pbf'
    expect(await prefetchTile(url, (async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch)).toBe(true)
    const got = await handleNetRequest({ url: `carmanah-net://tile?u=${encodeURIComponent(url)}` }, new AbortController())
    expect(new Uint8Array(got.data)).toEqual(new Uint8Array([1, 2, 3]))
    expect(neverAnswers).not.toHaveBeenCalled()
    await prefetchTile(url, (async () => new Response(new Uint8Array([4]))) as unknown as typeof fetch)
    const deps = { registry: new PackRegistry(async () => null), fetch: neverAnswers as unknown as typeof fetch, getCache: async () => undefined, setCache: async () => {} }
    const viaPack = await handlePackRequest({ url: `carmanah-pack://tile/basemap/12/650/1400?u=${encodeURIComponent(url)}` }, new AbortController(), deps)
    expect(new Uint8Array(viaPack.data as ArrayBuffer)).toEqual(new Uint8Array([4]))
    // Kept a few seconds more for the tile's other holders, then let go of.
    expect(takePrefetched(url)).not.toBeNull()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(takePrefetched(url)).toBeNull()
  })

  it('two holders of one tile (on screen above zoom 14, and its zoom-14 copy) both get it from memory', async () => {
    const { prefetchTile } = await import('../src/lib/tile-prefetch')
    const { handleNetRequest } = await import('../src/lib/outside-tiles')
    const url = 'https://tiles.openfreemap.org/planet/b/14/2600/5600.pbf'
    expect(await prefetchTile(url, (async () => new Response(new Uint8Array([7, 8, 9]))) as unknown as typeof fetch)).toBe(true)
    const ask = () => handleNetRequest({ url: `carmanah-net://tile?u=${encodeURIComponent(url)}` }, new AbortController())
    // refreshTiles reloads both holders; MapLibre hands each answer to its worker, which empties the buffer it was given.
    const first = await ask()
    structuredClone(first.data, { transfer: [first.data] })
    const second = await ask()
    expect(first.data.byteLength).toBe(0)
    expect(new Uint8Array(second.data)).toEqual(new Uint8Array([7, 8, 9]))
    expect(neverAnswers).not.toHaveBeenCalled()
  })

  it('what is kept stays bounded, the oldest let go of first', async () => {
    const { prefetchTile, takePrefetched } = await import('../src/lib/tile-prefetch')
    const big = (async () => new Response(new Uint8Array(1024 * 1024))) as unknown as typeof fetch
    const urls = Array.from({ length: 20 }, (_, i) => `https://tiles.openfreemap.org/planet/b/12/${700 + i}/1400.pbf`)
    for (const u of urls) await prefetchTile(u, big)
    expect(takePrefetched(urls[0])).toBeNull() // 20 MB asked for, 16 MB kept
    expect(takePrefetched(urls[19])).not.toBeNull()
  })

  it('a tile that doesn’t come isn’t kept', async () => {
    const { prefetchTile, takePrefetched } = await import('../src/lib/tile-prefetch')
    const url = 'https://tiles.openfreemap.org/planet/b/12/651/1400.pbf'
    let came: boolean | null = null
    prefetchTile(url).then((v) => (came = v))
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 100)
    expect(came).toBe(false)
    expect(takePrefetched(url)).toBeNull()
  })
})

describe('waits that stay strict', () => {
  it('the map’s TileJSON: the saved copy at 4 s, even while the map server is busy sending tiles (saved areas must draw)', async () => {
    vi.resetModules()
    const { fetchWithin } = await import('../src/lib/net')
    const { handlePackRequest } = await import('../src/lib/packs/protocol')
    const { PackRegistry } = await import('../src/lib/packs/registry')
    // A saved area being downloaded keeps tiles arriving from the same server.
    const trickle = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 500))
        c.enqueue(new Uint8Array(1))
      },
    })
    void (await fetchWithin('https://tiles.openfreemap.org/planet/b/1/1/1.pbf', {}, { fetch: (async () => new Response(trickle)) as unknown as typeof fetch })).arrayBuffer()
    const saved = { tiles: ['https://tiles.openfreemap.org/planet/b/{z}/{x}/{y}.pbf'] }
    const deps = { registry: new PackRegistry(async () => null), fetch: neverAnswers as unknown as typeof fetch, getCache: async () => saved, setCache: async () => {} }
    const { value } = await settlesAt(() => handlePackRequest({ url: 'carmanah-pack://tilejson' }, new AbortController(), deps), 4000)
    expect(value?.data).toEqual(saved)
  })

  it('a saved area’s read that stalls ends at 20 s even while the other reads arrive', async () => {
    const { defaultDeps, PACK_READ_WAIT_MS } = await import('../src/lib/packs/download')
    const { fetchWithin } = await import('../src/lib/net')
    const trickle = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 1000))
        c.enqueue(new Uint8Array(1))
      },
    })
    void (await fetchWithin('https://packs.test/other', {}, { fetch: (async () => new Response(trickle)) as unknown as typeof fetch })).arrayBuffer()
    const { error } = await settlesAt(() => defaultDeps().fetch('https://packs.test/basemap.pmtiles', { headers: { Range: 'bytes=0-9' } }), PACK_READ_WAIT_MS)
    expect(netFailure(error)).toBe('no-answer')
  })
})

describe('satellite', () => {
  it('its tiles give up at 8 s; three in a row and the map shows streets, saying the signal is too weak', async () => {
    const { mapTransformRequest, handleNetRequest } = await import('../src/lib/outside-tiles')
    const { SatelliteSignal, satelliteFallbackMessage } = await import('../src/lib/satellite-signal')
    const { ESRI_IMAGERY_TILE_URL } = await import('../src/map/satellite-source')
    const tile = ESRI_IMAGERY_TILE_URL.replace('{z}', '12').replace('{y}', '1400').replace('{x}', '650')
    const sent = mapTransformRequest(tile)!
    expect(sent.url).toMatch(/^carmanah-net:\/\/tile\?u=/)
    const signal = new SatelliteSignal({ isOnline: () => true, probe: async () => false })
    const tries = [1, 2, 3].map(() => handleNetRequest(sent, new AbortController()).catch((e) => e))
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 100)
    for (const t of tries) signal.tileFailed(netFailure(await t))
    expect(signal.ok()).toBe(false)
    expect(signal.why()).toBe('no-answer')
    expect(satelliteFallbackMessage(signal.why())).toBe("Satellite isn't loading: the signal is too weak. Showing streets.")
    expect(satelliteFallbackMessage('offline')).toBe('Satellite needs signal. Showing streets.')
  })

  it('the protocol fetches only map tiles from the map servers, whatever it is handed', async () => {
    const { handleNetRequest, mapTransformRequest } = await import('../src/lib/outside-tiles')
    expect(mapTransformRequest('https://example.test/other.png')).toBeUndefined()
    expect(mapTransformRequest('/basemap/sprites/ofm.json')).toBeUndefined()
    for (const target of ['https://evil.test/1/2/3.png', 'https://server.arcgisonline.com/ArcGIS/rest/services/Other/MapServer/tile/1/2/3']) {
      await expect(handleNetRequest({ url: `carmanah-net://tile?u=${encodeURIComponent(target)}` }, new AbortController())).rejects.toThrow(/bad outside tile/)
    }
    expect(neverAnswers).not.toHaveBeenCalled()
  })
})

describe('Send this area as a map', () => {
  const area = { zoom: 12, x0: 650 * 512, y0: 1400 * 512, w: 1024, h: 768 }

  it('its check ends at 8 s (it used to take over 30), and says what can be done next', async () => {
    vi.resetModules()
    vi.stubGlobal('caches', undefined)
    const { checkTiles } = await import('../src/map/print-render')
    const { tileNote } = await import('../src/lib/send-area-problems')
    const { value } = await settlesAt(() => checkTiles(area), ANSWER_WAIT_MS)
    expect(value).toMatchObject({ offline: true, why: 'no-answer', tilesUrl: null })
    const note = tileNote(value!)!
    expect(note.block).toBe(true)
    expect(note.text).toBe(
      'no map is saved on this phone yet, and the signal is too weak to download it. Save this area in More → Offline maps when you have signal, then make the map.',
    )
  })

  /** Streets and terrain from their own servers, each answering as given. */
  function servers(streets: 'ok' | 'error', terrain: 'ok' | 'never') {
    vi.stubGlobal('caches', { match: async () => undefined })
    neverAnswers.mockImplementation((input: unknown) => {
      const url = String(input)
      if (url === 'https://tiles.openfreemap.org/planet') {
        return Promise.resolve(Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b/{z}/{x}/{y}.pbf'] }))
      }
      if (url.startsWith('https://tiles.openfreemap.org/')) {
        return Promise.resolve(streets === 'ok' ? new Response(new Uint8Array(10)) : new Response('', { status: 503 }))
      }
      if (url.startsWith('https://s3.amazonaws.com/') && terrain === 'ok') return Promise.resolve(new Response(new Uint8Array(10)))
      return new Promise<Response>(() => {})
    })
  }

  it('terrain’s server down, streets fine: says only that hill shading won’t be on it, and lets the map be made', async () => {
    vi.resetModules()
    servers('ok', 'never')
    const { checkTiles } = await import('../src/map/print-render')
    const { tileNote } = await import('../src/lib/send-area-problems')
    const { value } = await settlesAt(() => checkTiles(area), ANSWER_WAIT_MS)
    expect(value).toMatchObject({ offline: false, why: null, terrainWhy: 'no-answer' })
    const note = tileNote(value!)!
    expect(note.block).toBeFalsy()
    expect(note.text).toMatch(/^\d+ map tiles will download, but hill shading won't be on it: its server isn't answering$/)
  })

  it('streets’ server failing, terrain fine: says the map would be blank, not that tiles will download', async () => {
    vi.resetModules()
    servers('error', 'ok')
    const { checkTiles } = await import('../src/map/print-render')
    const { tileNote } = await import('../src/lib/send-area-problems')
    const value = await checkTiles(area)
    expect(value).toMatchObject({ offline: true, why: 'server', terrainWhy: null })
    const note = tileNote(value)!
    expect(note.block).toBe(true)
    expect(note.text).toBe(
      "none of this area is saved on this phone, and the map server isn't working right now, so the map would be blank. Try again later, or move the box onto a saved area.",
    )
  })
})

describe('Send this area as a map, after making it', () => {
  it('missing streets are said even when terrain was known to be down, and the other way round', async () => {
    const { tilesFailedUnwarned } = await import('../src/lib/send-area-problems')
    const known = { offline: false, terrainWhy: 'no-answer' as const }
    expect(tilesFailedUnwarned({ incomplete: false, failedBySource: { basemap: 0, terrain: 30 } }, known)).toBe(false)
    expect(tilesFailedUnwarned({ incomplete: false, failedBySource: { basemap: 3, terrain: 30 } }, known)).toBe(true)
    expect(tilesFailedUnwarned({ incomplete: false, failedBySource: { basemap: 0, terrain: 2 } }, { offline: false, terrainWhy: null })).toBe(true)
    expect(tilesFailedUnwarned({ incomplete: false, failedBySource: { basemap: 9, terrain: 9 } }, { offline: true, terrainWhy: 'offline' })).toBe(false)
  })

  it('the finished map says it has no hill shading when terrain’s server wasn’t answering', async () => {
    const { madeWithoutHills } = await import('../src/lib/send-area-problems')
    expect(madeWithoutHills({ offline: false, terrainWhy: 'no-answer' })).toBe("This map has no hill shading: its server isn't answering.")
    expect(madeWithoutHills({ offline: false, terrainWhy: null })).toBeNull()
    expect(madeWithoutHills({ offline: true, terrainWhy: 'offline' })).toBeNull() // offline: saved terrain is drawn
  })

  it('the map server answering with an error, nothing saved: says so, not "no signal"', async () => {
    vi.resetModules()
    vi.stubGlobal('caches', undefined)
    neverAnswers.mockImplementation(() => Promise.resolve(new Response('', { status: 503 })))
    const { checkTiles } = await import('../src/map/print-render')
    const { tileNote } = await import('../src/lib/send-area-problems')
    let value: Awaited<ReturnType<typeof checkTiles>> | null = null
    void checkTiles({ zoom: 12, x0: 650 * 512, y0: 1400 * 512, w: 1024, h: 768 }).then((v) => (value = v))
    for (let i = 0; i < 50 && !value; i++) await vi.advanceTimersByTimeAsync(100)
    expect(value).toMatchObject({ tilesUrl: null, offline: true, why: 'server' })
    expect(tileNote(value!)!.text).toBe("the map server isn't working right now, and no map is saved on this phone. Try again later.")
  })
})

describe('downloads of saved areas', () => {
  it('a read that is never answered counts as a dropped connection (wait and carry on), after 20 s', async () => {
    const { defaultDeps, PACK_READ_WAIT_MS } = await import('../src/lib/packs/download')
    expect(PACK_READ_WAIT_MS).toBe(20_000)
    const { error } = await settlesAt(() => defaultDeps().fetch('https://packs.test/basemap.pmtiles', { headers: { Range: 'bytes=0-9' } }), PACK_READ_WAIT_MS)
    expect(netFailure(error)).toBe('no-answer')
    // Not an AbortError: those stop the download as paused; this one is retried.
    expect((error as Error).name).not.toBe('AbortError')
  })
})
