/**
 * The track being recorded is written to the phone as it grows
 * (src/lib/track-journal.ts): only what changed is written, a failed write is
 * tried again, it reads back the same, nothing stored ever stops a new
 * recording being kept, no page destroys fixes another page stored, it
 * belongs to the person who recorded it on a shared phone, and
 * deleteOwnerData removes it. In-memory IndexedDB and localStorage; a "page
 * load" re-imports the modules, as the owner is fixed per page. All
 * positions invented.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'
import { addFix, breakLive, liveFromPoints, newLiveTrack, type LiveTrack, type TrackPoint } from '../src/lib/track'
import type { UserFeature } from '../src/lib/features'
import type { KvChange } from '../src/lib/store'
import {
  afterTakeOver,
  createJournal,
  JOURNAL_KEY,
  JOURNAL_PAGE,
  journalRecords,
  pageKey,
  readRecording,
  recordKey,
  withTail,
  type JournalIo,
  type JournalState,
  type JournalTail,
} from '../src/lib/track-journal'
import { memoryStorage } from './helpers/mock-capacitor'

const T0 = Date.UTC(2026, 7, 1, 16, 0, 0)
const at = (east: number, north: number): Position => [-120.25 + east / 71_000, 50.5 + north / 111_195]
const where = (p: { position: Position; time: number }) => [p.position, p.time]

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

/** The records journalRecords made, read back as a start would. */
function readBack(records: Record<string, unknown>, id = 'test') {
  return readRecording(
    records[recordKey(id)],
    Object.entries(records)
      .filter(([k]) => k.startsWith(`${recordKey(id)}/`))
      .map(([, v]) => v),
  )
}

describe('what is written', () => {
  it('reads back the same points, pauses, gaps and clock', () => {
    const t = recorded(1300, 700)
    t.points[999].pausedAfter = true
    t.points[999].gapAfter = true
    t.starts.push(1000)
    const records = journalRecords(stateOf(t, 'paused'), 0, T0 + 99)
    expect(Object.keys(records).sort()).toEqual([recordKey('test'), pageKey('test', 0), pageKey('test', 1), pageKey('test', 2)])
    const back = readBack(records)!
    expect(back.header).toMatchObject({ phase: 'paused', count: 1300, starts: [700, 1000], gaps: [1000], recordedMs: 61_000, startedAt: T0, savedAt: T0 + 99 })
    expect(back.points).toEqual(t.points)
    expect(back.points[699]).toMatchObject({ pausedAfter: true })
    expect(back.points[699].gapAfter).toBeUndefined()
    expect(back.points[999]).toMatchObject({ pausedAfter: true, gapAfter: true })
  })

  it('writes only the pages from the first point not yet stored', () => {
    const t = recorded(JOURNAL_PAGE * 3 + 10)
    expect(Object.keys(journalRecords(stateOf(t), JOURNAL_PAGE * 3 + 4, T0)).sort()).toEqual([recordKey('test'), pageKey('test', 3)])
    expect(Object.keys(journalRecords(stateOf(t), JOURNAL_PAGE * 2 + 500, T0)).sort()).toEqual([
      recordKey('test'),
      pageKey('test', 2),
      pageKey('test', 3),
    ])
  })

  it('a damaged or missing page loses only itself: the rest is kept, with a break where it was', () => {
    const t = recorded(JOURNAL_PAGE * 3 + 5)
    const records = journalRecords(stateOf(t), 0, T0)
    // The first page missing: pages 2 to 4 still come back, as their own part.
    delete records[pageKey('test', 0)]
    const missing = readBack(records)!
    expect(missing.points).toHaveLength(JOURNAL_PAGE * 2 + 5)
    expect(missing.points.map(where)).toEqual(t.points.slice(JOURNAL_PAGE).map(where))
    // A point that isn't numbers in the middle page: before it and the next pages kept, broken there.
    const damaged = journalRecords(stateOf(t), 0, T0)
    ;(damaged[pageKey('test', 1)] as { points: unknown[] }).points[10] = ['x']
    const back = readBack(damaged)!
    expect(back.points).toHaveLength(JOURNAL_PAGE + 10 + JOURNAL_PAGE + 5)
    expect(back.header.starts).toEqual([JOURNAL_PAGE + 10])
    expect(readRecording(null, [])).toBeNull()
    expect(readRecording({ v: 9 }, [])).toBeNull()
  })
})

/**
 * One person's storage in memory: the `kv` store with kvTransact's promise
 * (read and change in one go, or, when `failing`, nothing at all), and the
 * settings every page of theirs shares.
 */
function memoryStore() {
  const kv = new Map<string, unknown>()
  const features: UserFeature[] = []
  const prefs = new Map<string, string>()
  const store = {
    kv,
    features,
    prefs,
    failing: false,
    writes: 0,
    /** Held: a transaction decides, then waits for this before it lands. */
    gate: null as Promise<void> | null,
    transact: async (key: string, decide: (current: unknown, group: unknown[]) => KvChange | null, withGroup = false) => {
      if (store.failing) throw new DOMException('full', 'QuotaExceededError')
      await Promise.resolve()
      const group = withGroup
        ? [...kv.keys()].filter((k) => k.startsWith(`${key}/`)).sort().map((k) => JSON.parse(JSON.stringify(kv.get(k))))
        : []
      const change = decide(kv.has(key) ? JSON.parse(JSON.stringify(kv.get(key))) : undefined, group)
      for (const [k, v] of Object.entries(change?.put ?? {})) kv.set(k, JSON.parse(JSON.stringify(v)))
      if (change?.put) store.writes++
      const del = change?.deleteGroup
      if (del) for (const k of [...kv.keys()]) if (k === del || k.startsWith(`${del}/`)) kv.delete(k)
      features.push(...(change?.features ?? []))
      if (store.gate) await store.gate
      return change
    },
    ids: () => [...kv.keys()].filter((k) => k.split('/').length === 2).map((k) => k.split('/')[1]),
    /** Recording `id` as stored (without a tail). */
    read: (id: string) =>
      readRecording(
        kv.get(recordKey(id)),
        [...kv.entries()].filter(([k]) => k.startsWith(`${recordKey(id)}/`)).map(([, v]) => v),
      ),
    tail: (id: string, writer: string) => JSON.parse(prefs.get(`tail.${id}.${writer}`) ?? 'null') as JournalTail | null,
  }
  return store
}
type Store = ReturnType<typeof memoryStore>

/** One page's recorder over `store`: its track, and its journal. */
function pageOver(store: Store, t: LiveTrack = recorded(3)) {
  const page = { t, took: 0 }
  const io: JournalIo = {
    transact: store.transact as JournalIo['transact'],
    keep: (id, tail) => void store.prefs.set(`tail.${id}.${tail.header.writer}`, JSON.stringify(tail)),
    dropTail: (id, writer) => {
      for (const k of [...store.prefs.keys()]) if (k.startsWith(`tail.${id}.`) && (writer === undefined || k === `tail.${id}.${writer}`)) store.prefs.delete(k)
    },
    markGone: (id, savedAt) => void store.prefs.set(`gone.${id}`, String(savedAt)),
    clearGone: (id) => void store.prefs.delete(`gone.${id}`),
    tailOf: (id, writer) => store.tail(id, writer),
    readNow: async (id) => {
      const stored = store.read(id)
      return stored ? withTail(stored, store.tail(id, stored.header.writer)) : null
    },
  }
  let clock = T0
  const journal = createJournal(
    () => stateOf(page.t),
    io,
    () => ++clock,
    // As the recorder does (hooks/useTrackRecorder.ts).
    (points: TrackPoint[], upTo: number) => {
      page.took++
      page.t = afterTakeOver(points, page.t, upTo)
    },
  )
  return Object.assign(page, { journal })
}

const walkOn = (t: LiveTrack, n: number) => {
  const from = t.points.length
  for (let i = 0; i < n; i++) addFix(t, { position: at(0, (from + i) * 5), time: T0 + (from + i) * 1000 })
}

/** The one recording in the store. */
const only = (store: Store) => {
  const ids = store.ids()
  expect(ids).toHaveLength(1)
  return store.read(ids[0])!
}

describe('keeping it up to date', () => {
  it('writes new points, then only what came after', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    expect(only(store).points).toHaveLength(3)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.writes).toBe(1)
    walkOn(a.t, 1)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.writes).toBe(2)
    expect(only(store).points).toHaveLength(4)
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
    expect(only(store).points).toEqual(a.t.points)
  })

  it('leaving: what the database has not got yet is kept at once, and comes back with the rest', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    walkOn(a.t, 4)
    breakLive(a.t)
    a.journal.keepTail()
    store.failing = true
    expect(await a.journal.flush()).toBe('failed')
    const stored = only(store)
    const tail = store.tail(stored.header.id, stored.header.writer)!
    expect(tail.base).toBe(3)
    expect(tail.points).toHaveLength(4)
    const back = withTail(stored, tail)!
    expect(back.points.map(where)).toEqual(a.t.points.map(where))
    expect(back.stored).toBe(3)
  })

  it('a tail only adds points, from the page that wrote what is stored: another page’s or a shorter one is never used', async () => {
    const store = memoryStore()
    const a = pageOver(store, recorded(600))
    a.journal.begin()
    await a.journal.flush()
    const stored = only(store)
    const header = stored.header
    const later = { ...header, savedAt: header.savedAt + 9 }
    const tailOf = (base: number, n: number, writer: string): JournalTail => ({
      v: 1,
      base,
      header: { ...later, writer },
      points: Array.from({ length: n }, (_, i) => [1, 2 + i / 1e4, T0 + 1e6 + i, null]),
    })
    // A page that wrote it earlier (taken over since), closed late: its tail is left out, even one that would add.
    expect(withTail(stored, tailOf(100, 50, 'stale-page'))!.points).toHaveLength(600)
    expect(withTail(stored, tailOf(590, 20, 'stale-page'))!.points).toHaveLength(600)
    // The writer's own tail that would end before what is stored: left out, header and all.
    const short = withTail(stored, tailOf(100, 50, header.writer))!
    expect(short.points).toHaveLength(600)
    expect(short.header.savedAt).toBe(header.savedAt)
    // One that starts past what is stored: left out (there would be a hole).
    expect(withTail(stored, tailOf(601, 5, header.writer))!.points).toHaveLength(600)
    // The writer's, overlapping and adding: only what it adds is taken, the stored points stay.
    const grown = withTail(stored, tailOf(590, 20, header.writer))!
    expect(grown.points).toHaveLength(610)
    expect(grown.points.slice(0, 600).map(where)).toEqual(stored.points.map(where))
    // With nothing in the database, a tail from the start is enough.
    expect(withTail(null, tailOf(0, 2, 'x'))!.points).toHaveLength(2)
  })

  it('discarded: a write still waiting is not done, and a new track is written again', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    void a.journal.flush()
    await a.journal.discard()
    expect(await a.journal.flush()).toBe('ok')
    expect(store.ids()).toEqual([])
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    expect(store.ids()).toHaveLength(1)
  })

  it('a discard whose removal fails leaves a mark, so it is not offered again', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    const id = only(store).header.id
    store.failing = true
    await a.journal.discard()
    expect(store.ids()).toEqual([id])
    expect(store.prefs.get(`gone.${id}`)).toBeDefined()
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
    expect(store.ids()).toHaveLength(1)
    store.failing = false
    expect(await a.journal.saveWith(track)).toBe('ok')
    expect(store.features).toEqual([track])
    expect(store.ids()).toEqual([])
  })
})

describe('a new recording right after Discard', () => {
  it('is stored, even when the removal is still under way as it begins', async () => {
    const store = memoryStore()
    const a = pageOver(store)
    a.journal.begin()
    await a.journal.flush()
    // Discard, then Track at once: the removal hasn't landed yet.
    const removal = a.journal.discard()
    a.t = recorded(4)
    a.journal.begin()
    await removal
    expect(await a.journal.flush()).toBe('ok')
    expect(only(store).points).toHaveLength(4)
    walkOn(a.t, 2)
    expect(await a.journal.flush()).toBe('ok')
    expect(only(store).points).toHaveLength(6)
  })
})

describe('nothing stored stops a new recording from being kept', () => {
  it('a recording closed before its first fix does not block the next one', async () => {
    const store = memoryStore()
    const first = pageOver(store, newLiveTrack())
    first.journal.begin()
    expect(await first.journal.flush()).toBe('ok')
    // Closed before any fix: a record with no points stays behind.
    const second = pageOver(store)
    second.journal.begin()
    walkOn(second.t, 10)
    expect(await second.journal.flush()).toBe('ok')
    const kept = store.ids().map((id) => store.read(id)!.points.length).sort()
    expect(kept).toEqual([0, 13])
  })
})

describe('two pages at once (two windows of the website, a page back from the back/forward cache)', () => {
  /** Page A recording a track longer than one page; page B started meanwhile and was offered it. */
  async function twoPages(n = JOURNAL_PAGE + 100) {
    const store = memoryStore()
    const a = pageOver(store, recorded(n))
    a.journal.begin()
    expect(await a.journal.flush()).toBe('ok')
    const found = only(store)
    const b = pageOver(store, liveFromPoints(found.points))
    b.journal.adopt(found)
    return { store, a, b }
  }

  it('the page offered a track writes nothing of it until the person carries on there', async () => {
    const { store, a, b } = await twoPages()
    b.journal.touch()
    b.journal.keepTail()
    expect(await b.journal.flush()).toBe('ok')
    expect([...store.prefs.keys()]).toEqual([])
    expect(store.writes).toBe(1)
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('ok')
    expect(only(store).points).toHaveLength(JOURNAL_PAGE + 105)
  })

  it('carried on from a stale offer: it takes over what is stored now, not what it read', async () => {
    const { store, a, b } = await twoPages(600)
    // A records on for a long while after B read it.
    walkOn(a.t, 300)
    expect(await a.journal.flush()).toBe('ok')
    // Carry on in B: B's 600 never go over A's 900.
    breakLive(b.t)
    b.journal.claim()
    expect(await b.journal.flush()).toBe('ok')
    expect(b.took).toBe(1)
    expect(b.t.points).toHaveLength(900)
    expect(only(store).points.map(where)).toEqual(a.t.points.map(where))
    // What B records now follows A's, after a break.
    walkOn(b.t, 5)
    expect(await b.journal.flush()).toBe('ok')
    expect(only(store).points).toHaveLength(905)
    expect(only(store).header.starts).toEqual([900])
    // A stops at its next write.
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('lost')
    expect(only(store).points).toHaveLength(905)
  })

  it('a fix arriving while the take-over lands starts a new part: nothing joins across carrying on', async () => {
    const { store, a, b } = await twoPages(600)
    walkOn(a.t, 300)
    await a.journal.flush()
    breakLive(b.t)
    b.journal.claim()
    let release!: () => void
    store.gate = new Promise((r) => (release = r))
    const landing = b.journal.flush()
    await new Promise((r) => setTimeout(r, 0))
    // Decided; not landed yet. A fix comes in.
    walkOn(b.t, 1)
    store.gate = null
    release()
    expect(await landing).toBe('ok')
    expect(b.t.points).toHaveLength(901)
    expect(b.t.starts).toEqual([900])
    expect(b.t.distanceM).toBeCloseTo(liveFromPoints(only(store).points).distanceM, 6)
  })

  it('carried on after it was saved or discarded in another window: never put back', async () => {
    const { store, a, b } = await twoPages()
    expect(await a.journal.discard()).toBe('ok')
    breakLive(b.t)
    b.journal.claim()
    expect(await b.journal.flush()).toBe('lost')
    expect(store.kv.size).toBe(0)
  })

  it('saved or discarded from a stale offer: nothing happens, and it is read again', async () => {
    const { store, a, b } = await twoPages(600)
    walkOn(a.t, 300)
    await a.journal.flush()
    const track = { id: 'f1', kind: 'line', name: 'Track 1' } as UserFeature
    expect(await b.journal.saveWith(track)).toBe('changed')
    expect(await b.journal.discard()).toBe('changed')
    expect(store.features).toEqual([])
    expect(only(store).points).toHaveLength(900)
    // Read again (as the person is shown it), the save goes ahead with all 900.
    const fresh = (await b.journal.reread())!
    expect(fresh.points).toHaveLength(900)
    b.t = liveFromPoints(fresh.points)
    b.journal.adopt(fresh)
    expect(await b.journal.saveWith(track)).toBe('ok')
    expect(store.ids()).toEqual([])
    walkOn(a.t, 1)
    expect(await a.journal.flush()).toBe('lost')
    expect(store.ids()).toEqual([])
  })

  it('discarded in the other page (unchanged since read): the recording page stops, and writes nothing back', async () => {
    const { store, a, b } = await twoPages()
    expect(await b.journal.discard()).toBe('ok')
    walkOn(a.t, 5)
    a.journal.keepTail()
    expect(await a.journal.flush()).toBe('lost')
    expect(store.kv.size).toBe(0)
    expect([...store.prefs.keys()].filter((k) => k.startsWith('tail.'))).toEqual([])
    walkOn(a.t, 5)
    expect(await a.journal.flush()).toBe('ok')
    expect(store.kv.size).toBe(0)
  })

  it('a stale writer’s tail can never cut back the track the new writer stored', async () => {
    const { store, a, b } = await twoPages()
    breakLive(b.t)
    b.journal.claim()
    walkOn(b.t, 50)
    expect(await b.journal.flush()).toBe('ok')
    // A, taken over but not knowing it yet, closes: it keeps a tail of its own.
    a.journal.keepTail()
    const stored = only(store)
    expect(stored.points).toHaveLength(JOURNAL_PAGE + 150)
    // Only the writer's own tail is read with what is stored; A's is another page's.
    expect(store.tail(stored.header.id, stored.header.writer)).toBeNull()
    const aTail = [...store.prefs.entries()].find(([k]) => k.startsWith('tail.'))
    expect(aTail).toBeDefined()
    expect(withTail(stored, JSON.parse(aTail![1]))!.points).toHaveLength(JOURNAL_PAGE + 150)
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
      store: await import('../src/lib/store'),
      deleteOwnerData: (await import('../src/lib/storage/delete-owner')).deleteOwnerData,
    }
  }
  const keysOf = (owner: string) =>
    [...Array(storage.length).keys()].map((i) => storage.key(i)!).filter((k) => k.startsWith(`carmanah-maps.${owner}.`))
  beforeEach(async () => {
    for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
    for (const k of [...Array(storage.length).keys()].map((i) => storage.key(i)!)) if (k.startsWith('carmanah-maps.')) storage.removeItem(k)
  })

  it('comes back after a reload for the person who recorded it, and nobody else', async () => {
    signIn('alice')
    let page = await pageLoad()
    const t = recorded(40, 20)
    const journal = page.journal.createJournal(() => stateOf(t))
    journal.begin()
    expect(await journal.flush()).toBe('ok')

    signIn('bob')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()

    signIn('alice')
    page = await pageLoad()
    const back = await page.journal.loadJournal()
    expect(back?.points).toEqual(t.points)
    expect(back?.header.starts).toEqual([20])

    // The points kept as Maps was about to stop are hers too.
    addFix(t, { position: at(0, 1000), time: T0 + 600_000 })
    journal.keepTail()
    expect(keysOf('alice').some((k) => k.includes('.track-tail.'))).toBe(true)
    expect((await page.journal.loadJournal())?.points).toHaveLength(41)

    await page.deleteOwnerData('alice')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
    expect(keysOf('alice')).toEqual([])
  })

  it('closed before the first fix, then another recorded and closed: the second is offered, and the empty one goes', async () => {
    signIn('alice')
    let page = await pageLoad()
    const first = page.journal.createJournal(() => stateOf(newLiveTrack()))
    first.begin()
    expect(await first.flush()).toBe('ok')
    // Started again: the empty one isn't offered (nor old enough to go yet).
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
    const t = recorded(12)
    const second = page.journal.createJournal(() => stateOf(t))
    second.begin()
    expect(await second.flush()).toBe('ok')
    // Closed, opened again: the second track is offered.
    page = await pageLoad()
    expect((await page.journal.loadJournal())?.points).toHaveLength(12)
    // Later, the empty one is tidied away; the second stays.
    page = await pageLoad()
    await page.journal.loadJournal(Date.now() + 10 * 60_000)
    await new Promise((r) => setTimeout(r, 30))
    const { items } = await page.store.getKvGroup(JOURNAL_KEY)
    expect(items.filter((i) => (i as { v?: number }).v === 1)).toHaveLength(1)
  })

  it('the first versions’ single recording is moved, and offered', async () => {
    signIn('alice')
    let page = await pageLoad()
    const t = recorded(30)
    const old = journalRecords(stateOf(t), 0, T0, { id: 'old-one', writer: 'old-page' })
    // As the first versions kept it: `track-recording` and `track-recording/000000`, pages without ids.
    const legacy: Record<string, unknown> = { 'track-recording': old[recordKey('old-one')] }
    legacy['track-recording/000000'] = { page: 0, points: (old[pageKey('old-one', 0)] as { points: unknown }).points }
    await page.store.kvTransact('track-recording', () => ({ put: legacy }))
    page = await pageLoad()
    const back = await page.journal.loadJournal()
    expect(back?.points.map(where)).toEqual(t.points.map(where))
    expect((await page.store.getKvGroup('track-recording')).head).toBeUndefined()
  })

  it('kvTransact reads and writes in one transaction: of two at once, exactly one finds the place empty', async () => {
    signIn('alice')
    const page = await pageLoad()
    const decided: string[] = []
    const claim = (who: string) =>
      page.store.kvTransact('race', (current) => {
        if (current !== undefined) return null
        decided.push(who)
        return { put: { race: who } }
      })
    await Promise.all([claim('one'), claim('two')])
    expect(decided).toHaveLength(1)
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
    expect(keysOf('alice').some((k) => k.includes('.track-gone.'))).toBe(true)
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
    await new Promise((r) => setTimeout(r, 30))
    expect(keysOf('alice').some((k) => k.includes('.track-gone.'))).toBe(false)
    expect((await page.store.getKvGroup(JOURNAL_KEY)).items).toEqual([])
  })

  it('removing a person while their map page is recording: nothing of theirs comes back', async () => {
    signIn('alice')
    const recording = await pageLoad()
    const t = recorded(30)
    const journal = recording.journal.createJournal(() => stateOf(t))
    journal.begin()
    expect(await journal.flush()).toBe('ok')
    const crewApp = await pageLoad()
    await crewApp.deleteOwnerData('alice')
    for (let i = 0; i < 5; i++) addFix(t, { position: at(0, 500 + i * 10), time: T0 + 600_000 + i * 1000 })
    journal.keepTail()
    expect(await journal.flush()).toBe('failed')
    expect(keysOf('alice')).toEqual([])
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('carmanah-maps.alice')
  })

  it('removing a person sweeps their settings once more after the database: one written while it went is gone too', async () => {
    signIn('alice')
    const page = await pageLoad()
    const journal = page.journal.createJournal(() => stateOf(recorded(3)))
    journal.begin()
    await journal.flush()
    // A page of an older version, open as Alice: as its database goes, it writes a setting on its way out.
    const old = await new Promise<IDBDatabase>((ok) => (indexedDB.open('carmanah-maps.alice').onsuccess = (e) => ok((e.target as IDBOpenDBRequest).result)))
    old.onversionchange = () => {
      storage.setItem('carmanah-maps.alice.track-tail.x.y', '{}')
      old.close()
    }
    await page.deleteOwnerData('alice')
    expect(keysOf('alice')).toEqual([])
  })

  it('a newer version upgrading the database: the page closing still keeps its last fixes', async () => {
    signIn('alice')
    const page = await pageLoad()
    const t = recorded(10)
    const journal = page.journal.createJournal(() => stateOf(t))
    journal.begin()
    expect(await journal.flush()).toBe('ok')
    // A newer version opens the database at a higher version: this page is asked to let go.
    const newer = await new Promise<IDBDatabase>((ok) => (indexedDB.open('carmanah-maps.alice', 99).onsuccess = (e) => ok((e.target as IDBOpenDBRequest).result)))
    newer.close()
    addFix(t, { position: at(0, 900), time: T0 + 900_000 })
    journal.keepTail()
    expect(keysOf('alice').filter((k) => k.includes('.track-tail.'))).toHaveLength(1)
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
})
