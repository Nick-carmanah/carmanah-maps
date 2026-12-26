/**
 * The track being recorded is written to the phone as it grows
 * (src/lib/track-journal.ts): only what changed is written, a failed write is
 * tried again, it reads back the same, it belongs to the person who recorded
 * it on a shared phone, and deleteOwnerData removes it. In-memory IndexedDB
 * and localStorage; a "page load" re-imports the modules, as the owner is
 * fixed per page. All positions invented.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'
import { addFix, breakLive, liveFromPoints, newLiveTrack, type LiveTrack } from '../src/lib/track'
import type { UserFeature } from '../src/lib/features'
import type { KvChange } from '../src/lib/store'
import {
  createJournal,
  JOURNAL_KEY,
  JOURNAL_PAGE,
  journalRecords,
  pageKey,
  readJournal,
  withTail,
  type JournalIo,
  type JournalState,
  type JournalTail,
} from '../src/lib/track-journal'
import { memoryStorage } from './helpers/mock-capacitor'

const T0 = Date.UTC(2026, 7, 1, 16, 0, 0)
const at = (east: number, north: number): Position => [-120.25 + east / 71_000, 50.5 + north / 111_195]

function recorded(n: number, pauseAt?: number): LiveTrack {
  const t = newLiveTrack()
  for (let i = 0; i < n; i++) {
    if (i === pauseAt) breakLive(t)
    addFix(t, { position: at(0, i * 5), time: T0 + i * 1000, altitude: i % 3 ? 300 + i : null })
  }
  return t
}

const stateOf = (t: LiveTrack, phase: JournalState['phase'] = 'recording'): JournalState => ({
  phase,
  points: t.points,
  starts: t.starts,
  recordedMs: 61_000,
  startedAt: T0,
})

describe('what is written', () => {
  it('reads back the same points, gaps and clock', () => {
    const t = recorded(1300, 700)
    const records = journalRecords(stateOf(t, 'paused'), 0, T0 + 99)
    expect(Object.keys(records).sort()).toEqual([JOURNAL_KEY, pageKey(0), pageKey(1), pageKey(2)])
    const { [JOURNAL_KEY]: head, ...pages } = records
    const back = readJournal(head, Object.values(pages))!
    expect(back.header).toMatchObject({ phase: 'paused', count: 1300, starts: [700], recordedMs: 61_000, startedAt: T0, savedAt: T0 + 99 })
    expect(back.points).toEqual(t.points)
    expect(back.points[699].pausedAfter).toBe(true)
  })

  it('writes only the pages from the first point not yet stored', () => {
    const t = recorded(JOURNAL_PAGE * 3 + 10)
    const records = journalRecords(stateOf(t), JOURNAL_PAGE * 3 + 4, T0)
    expect(Object.keys(records).sort()).toEqual([JOURNAL_KEY, pageKey(3)])
    const records2 = journalRecords(stateOf(t), JOURNAL_PAGE * 2 + 500, T0)
    expect(Object.keys(records2).sort()).toEqual([JOURNAL_KEY, pageKey(2), pageKey(3)])
  })

  it('a damaged or missing page ends the track there instead of losing all of it', () => {
    const t = recorded(JOURNAL_PAGE * 2 + 5)
    const { [JOURNAL_KEY]: head, ...pages } = journalRecords(stateOf(t), 0, T0)
    const missing = readJournal(head, [pages[pageKey(0)], pages[pageKey(2)]])!
    expect(missing.points).toHaveLength(JOURNAL_PAGE)
    expect(readJournal(null, Object.values(pages))).toBeNull()
    expect(readJournal({ v: 9 }, [])).toBeNull()
  })
})

/**
 * The person's `kv` store in memory, with kvTransact's promise: the header is
 * read and the change made in one go, or (when `failing`) nothing at all.
 */
function memoryStore() {
  const kv = new Map<string, unknown>()
  const features: UserFeature[] = []
  const store = {
    kv,
    features,
    failing: false,
    writes: 0,
    transact: async (key: string, decide: (current: unknown) => KvChange | null) => {
      if (store.failing) throw new DOMException('full', 'QuotaExceededError')
      const change = decide(kv.get(key))
      for (const [k, v] of Object.entries(change?.put ?? {})) kv.set(k, JSON.parse(JSON.stringify(v)))
      if (change?.put) store.writes++
      const group = change?.deleteGroup
      if (group) for (const k of [...kv.keys()]) if (k === group || k.startsWith(`${group}/`)) kv.delete(k)
      features.push(...(change?.features ?? []))
      return change
    },
    /** What a start would read back (without a tail). */
    read: () => readJournal(kv.get(JOURNAL_KEY), [...kv.entries()].filter(([k]) => k.startsWith(`${JOURNAL_KEY}/`)).map(([, v]) => v)),
  }
  return store
}

/** One page's recorder over `store`: its track, its journal, and the settings it keeps. */
function pageOver(store: ReturnType<typeof memoryStore>, t: LiveTrack = recorded(3)) {
  const prefs: { tail: JournalTail | null; gone: string | null } = { tail: null, gone: null }
  let clock = T0
  const journal = createJournal(
    () => stateOf(t),
    {
      transact: store.transact as JournalIo['transact'],
      keep: (kept) => void (prefs.tail = JSON.parse(JSON.stringify(kept))),
      dropTail: (writer) => {
        if (writer === undefined || prefs.tail?.header.writer === writer) prefs.tail = null
      },
      markGone: (id) => void (prefs.gone = id),
      clearGone: () => void (prefs.gone = null),
    },
    () => ++clock,
  )
  return { t, journal, prefs, readBack: () => withTail(store.read(), prefs.tail) }
}

const walkOn = (t: LiveTrack, n: number) => {
  const from = t.points.length
  for (let i = 0; i < n; i++) addFix(t, { position: at(0, (from + i) * 5), time: T0 + (from + i) * 1000 })
}

describe('keeping it up to date', () => {
  it('writes new points, then only what came after', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    expect(store.read()!.points).toHaveLength(3)
    // Nothing new: nothing written.
    expect(await a.journal.flush()).toBe('ok')
    expect(store.writes).toBe(1)
    walkOn(a.t, 1)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.writes).toBe(2)
    expect(store.read()!.points).toHaveLength(4)
  })

  it('a failed write is tried again with everything it missed', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    store.failing = true
    walkOn(a.t, 1)
    expect(await a.journal.flush()).toBe('failed')
    walkOn(a.t, 1)
    store.failing = false
    expect(await a.journal.flush()).toBe('ok')
    expect(store.read()!.points).toEqual(a.t.points)
  })

  it('leaving: what the database has not got yet is kept at once, and comes back with the rest', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    walkOn(a.t, 4)
    breakLive(a.t)
    // The page is going: the database write it starts doesn't get through.
    a.journal.keepTail()
    store.failing = true
    expect(await a.journal.flush()).toBe('failed')
    expect(a.prefs.tail?.base).toBe(3)
    expect(a.prefs.tail?.points).toHaveLength(4)
    const back = a.readBack()!
    expect(back.points).toEqual(a.t.points.map(({ pausedAfter: _, ...p }) => (void _, p)))
    expect(back.stored).toBe(3)
    expect(back.header.phase).toBe('recording')
  })

  it('the kept tail goes once the database has it, and an older or other tail is never used', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    walkOn(a.t, 1)
    a.journal.keepTail()
    expect(a.prefs.tail).not.toBeNull()
    // Back on screen before the page went: the next write has it all.
    expect(await a.journal.flush()).toBe('ok')
    expect(a.prefs.tail).toBeNull()
    const stored = store.read()!
    const header = stored.header
    // A tail older than the database's last write is left out.
    const older: JournalTail = { v: 1, base: 0, header: { ...header, savedAt: 0 }, points: [] }
    expect(withTail(stored, older)!.points).toHaveLength(4)
    // One of another recording is left out.
    expect(withTail(stored, { ...older, header: { ...header, id: 'other', savedAt: header.savedAt + 9 } })!.points).toHaveLength(4)
    // One that needs points the database hasn't got is left out too.
    expect(withTail(stored, { ...older, base: 99, header: { ...header, savedAt: header.savedAt + 9 } })!.points).toHaveLength(4)
    // With nothing in the database, a tail from the start is enough.
    expect(withTail(null, { ...older, header: { ...header, savedAt: 5 }, points: [[1, 2, 3, null], [1, 2.001, 4, null]] })!.points).toHaveLength(2)
  })

  it('discarded: a write still waiting is not done, and a new track is written again', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    void a.journal.flush()
    await a.journal.discard()
    expect(await a.journal.flush()).toBe('ok')
    expect(store.read()).toBeNull()
    expect(a.prefs.gone).toBeNull()
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    expect(store.read()).not.toBeNull()
  })

  it('a discard whose removal fails leaves a mark, so it is not offered again', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    const id = store.read()!.header.id
    store.failing = true
    await a.journal.discard()
    expect(store.read()?.header.id).toBe(id)
    expect(a.prefs.gone).toBe(id)
  })

  it('saved: the feature is stored and the recording removed together, or neither', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    const track = { id: 'f1', kind: 'line', name: 'Track 1' } as UserFeature
    store.failing = true
    await expect(a.journal.saveWith(track)).rejects.toThrow()
    expect(store.features).toEqual([])
    expect(store.read()).not.toBeNull()
    store.failing = false
    await a.journal.saveWith(track)
    expect(store.features).toEqual([track])
    expect(store.read()).toBeNull()
  })
})

describe('two pages at once (two windows of the website, a page back from the back/forward cache)', () => {
  /** Page A recording a track longer than one page; page B started meanwhile and was offered it. */
  async function twoPages() {
    const store = memoryStore()
    const a = pageOver(store, recorded(JOURNAL_PAGE + 100))
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    const found = store.read()!
    const b = pageOver(store, liveFromPoints(found.points))
    b.journal.adopt(found)
    return { store, a, b }
  }

  it('the page offered a track writes nothing of it until the person carries on there', async () => {
    const { store, a, b } = await twoPages()
    b.journal.touch()
    b.journal.keepTail()
    expect(await b.journal.flush()).toBe('ok')
    expect(b.prefs.tail).toBeNull()
    expect(store.writes).toBe(1)
    // A goes on as before.
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.read()!.points).toHaveLength(JOURNAL_PAGE + 105)
  })

  it('discarded in the other page: the recording page stops, and writes nothing back', async () => {
    const { store, a, b } = await twoPages()
    await b.journal.discard()
    walkOn(a.t, 5)
    a.journal.keepTail()
    expect(await a.journal.flush()).toBe('lost')
    expect(store.kv.size).toBe(0)
    expect(a.prefs.tail).toBeNull()
    // And keeps writing nothing.
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.kv.size).toBe(0)
  })

  it('saved in the other page (or this page back from the cache after that): never written back, never offered again', async () => {
    const { store, a, b } = await twoPages()
    await b.journal.saveWith({ id: 'f1', kind: 'line', name: 'Track 1' } as UserFeature)
    expect(store.features).toHaveLength(1)
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('lost')
    expect(store.read()).toBeNull()
  })

  it('carried on in the other page: that page writes all of it, the first stops', async () => {
    const { store, a, b } = await twoPages()
    breakLive(b.t)
    b.journal.claim()
    walkOn(b.t, 10)
    expect(await b.journal.flush()).toBe('ok')
    expect(store.read()!.points).toHaveLength(JOURNAL_PAGE + 110)
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('lost')
    // What B wrote is whole, long past the first page.
    const back = store.read()!
    expect(back.points).toHaveLength(JOURNAL_PAGE + 110)
    const where = (p: { position: Position; time: number }) => [p.position, p.time]
    expect(back.points.slice(0, JOURNAL_PAGE + 100).map(where)).toEqual(a.t.points.slice(0, JOURNAL_PAGE + 100).map(where))
  })

  it('a new recording never writes over someone else’s unfinished track', async () => {
    const { store } = await twoPages()
    const before = store.read()!
    const c = pageOver(store)
    c.journal.begin()
    expect(await c.journal.flush()).toBe('failed')
    expect(store.read()!.header.id).toBe(before.header.id)
    expect(store.read()!.points).toHaveLength(before.points.length)
  })
})

describe('on a shared phone', () => {
  const storage = memoryStorage()
  const signIn = (ownerId: string | null) => {
    if (ownerId === null) storage.removeItem('carmanah.mapsContext.v1')
    else storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId }))
  }
  /** One page load as whoever the hand-off names. */
  async function pageLoad() {
    vi.resetModules()
    vi.stubGlobal('localStorage', storage)
    return {
      journal: await import('../src/lib/track-journal'),
      deleteOwnerData: (await import('../src/lib/storage/delete-owner')).deleteOwnerData,
    }
  }
  beforeEach(async () => {
    for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
  })

  it('comes back after a reload for the person who recorded it, and nobody else', async () => {
    signIn('alice')
    let page = await pageLoad()
    const t = recorded(40, 20)
    const journal = page.journal.createJournal(() => stateOf(t))
    journal.begin()
    expect(await journal.flush()).toBe('ok')

    // Bob signs in on the same phone: nothing of Alice's is offered to him.
    signIn('bob')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()

    // Alice again: her track, as it was.
    signIn('alice')
    page = await pageLoad()
    const back = await page.journal.loadJournal()
    expect(back?.points).toEqual(t.points)
    expect(back?.header.starts).toEqual([20])

    // The points kept as Maps was about to stop are hers too.
    addFix(t, { position: at(0, 1000), time: T0 + 600_000 })
    journal.keepTail()
    expect(storage.getItem('carmanah-maps.alice.track-tail')).toContain('"base":40')
    expect((await page.journal.loadJournal())?.points).toHaveLength(41)

    // Removing Alice from the phone removes her unfinished track too.
    await page.deleteOwnerData('alice')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
    expect(storage.getItem('carmanah-maps.alice.track-tail')).toBeNull()
  })

  it('the website guest has their own too', async () => {
    signIn(null)
    let page = await pageLoad()
    const t = recorded(5)
    const journal = page.journal.createJournal(() => stateOf(t))
    journal.begin()
    await journal.flush()
    page = await pageLoad()
    expect((await page.journal.loadJournal())?.points).toHaveLength(5)
    signIn('alice')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
  })

  it('a discard whose removal failed is not offered at the next start, and is removed then', async () => {
    signIn('alice')
    let page = await pageLoad()
    const journal = page.journal.createJournal(() => stateOf(recorded(5)))
    journal.begin()
    await journal.flush()
    const del = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = () => {
      throw new DOMException('refused', 'UnknownError')
    }
    try {
      await journal.discard()
    } finally {
      IDBObjectStore.prototype.delete = del
    }
    expect(storage.getItem('carmanah-maps.alice.track-gone')).not.toBeNull()
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
    await new Promise((r) => setTimeout(r, 30))
    // Removed this time, and the mark with it.
    expect(storage.getItem('carmanah-maps.alice.track-gone')).toBeNull()
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
  })

  it('removing a person while their map page is recording: nothing of theirs comes back', async () => {
    signIn('alice')
    const recording = await pageLoad()
    const t = recorded(30)
    const journal = recording.journal.createJournal(() => stateOf(t))
    journal.begin()
    expect(await journal.flush()).toBe('ok')

    // The crew app removes Alice (another page): the recording page is told to let go.
    const crewApp = await pageLoad()
    await crewApp.deleteOwnerData('alice')

    // The recording page, on its way out: its last fixes, the tail, a write.
    for (let i = 0; i < 5; i++) addFix(t, { position: at(0, 500 + i * 10), time: T0 + 600_000 + i * 1000 })
    journal.keepTail()
    expect(await journal.flush()).toBe('failed')
    expect([...Array(storage.length).keys()].map((i) => storage.key(i)).filter((k) => k?.startsWith('carmanah-maps.alice.'))).toEqual([])
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('carmanah-maps.alice')
  })
})
