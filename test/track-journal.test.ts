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
import { addFix, breakLive, newLiveTrack, type LiveTrack } from '../src/lib/track'
import {
  createJournal,
  JOURNAL_KEY,
  JOURNAL_PAGE,
  journalRecords,
  pageKey,
  readJournal,
  withTail,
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

describe('keeping it up to date', () => {
  function harness() {
    const t = recorded(3)
    const writes: Record<string, unknown>[] = []
    let failing = false
    let removed = 0
    let tail: JournalTail | null = null
    let clock = T0
    const journal = createJournal(
      () => stateOf(t),
      {
        put: async (records) => {
          if (failing) throw new DOMException('full', 'QuotaExceededError')
          writes.push(records)
        },
        remove: async () => void removed++,
        keep: (kept) => void (tail = JSON.parse(JSON.stringify(kept))),
        drop: () => void (tail = null),
      },
      () => ++clock,
    )
    /** What a start would read back: the last database write, with the tail. */
    const readBack = () => {
      const last = writes[writes.length - 1] ?? {}
      const { [JOURNAL_KEY]: head, ...pages } = last
      return withTail(readJournal(head, Object.values(pages)), tail)
    }
    return { t, writes, journal, fail: (on: boolean) => (failing = on), removed: () => removed, tail: () => tail, readBack }
  }

  it('writes new points, then only what came after', async () => {
    const h = harness()
    h.journal.changed(0)
    expect(await h.journal.flush()).toBe(true)
    expect((h.writes[0][JOURNAL_KEY] as { count: number }).count).toBe(3)
    // Nothing new: nothing written.
    expect(await h.journal.flush()).toBe(true)
    expect(h.writes).toHaveLength(1)
    addFix(h.t, { position: at(0, 100), time: T0 + 10_000 })
    expect(await h.journal.flush()).toBe(true)
    expect(h.writes).toHaveLength(2)
    expect((h.writes[1][JOURNAL_KEY] as { count: number }).count).toBe(4)
  })

  it('a failed write is tried again with everything it missed', async () => {
    const h = harness()
    h.journal.changed(0)
    await h.journal.flush()
    h.fail(true)
    addFix(h.t, { position: at(0, 100), time: T0 + 10_000 })
    expect(await h.journal.flush()).toBe(false)
    addFix(h.t, { position: at(0, 200), time: T0 + 20_000 })
    h.fail(false)
    expect(await h.journal.flush()).toBe(true)
    const last = h.writes[h.writes.length - 1]
    const { [JOURNAL_KEY]: head, ...pages } = last
    expect(readJournal(head, Object.values(pages))!.points).toEqual(h.t.points)
  })

  it('leaving: what the database has not got yet is kept at once, and comes back with the rest', async () => {
    const h = harness()
    h.journal.changed(0)
    await h.journal.flush()
    for (let i = 0; i < 4; i++) addFix(h.t, { position: at(0, 100 + i * 10), time: T0 + 10_000 + i * 1000 })
    breakLive(h.t)
    // The page is going: the database write it starts doesn't get through.
    h.journal.keepTail()
    h.fail(true)
    expect(await h.journal.flush()).toBe(false)
    expect(h.tail()?.base).toBe(3)
    expect(h.tail()?.points).toHaveLength(4)
    const back = h.readBack()!
    expect(back.points).toEqual(h.t.points.map(({ pausedAfter: _, ...p }) => (void _, p)))
    expect(back.stored).toBe(3)
    expect(back.header.phase).toBe('recording')
  })

  it('the kept tail goes once the database has it, and an older tail is never used over newer data', async () => {
    const h = harness()
    h.journal.changed(0)
    await h.journal.flush()
    addFix(h.t, { position: at(0, 100), time: T0 + 10_000 })
    h.journal.keepTail()
    expect(h.tail()).not.toBeNull()
    // Back on screen before the page went: the next write has it all.
    expect(await h.journal.flush()).toBe(true)
    expect(h.tail()).toBeNull()
    // A tail older than the database's last write is left out.
    const older: JournalTail = { v: 1, base: 0, header: { ...(h.writes[0][JOURNAL_KEY] as JournalTail['header']), savedAt: 0 }, points: [] }
    const { [JOURNAL_KEY]: head, ...pages } = h.writes[1]
    expect(withTail(readJournal(head, Object.values(pages)), older)!.points).toHaveLength(4)
    // One that needs points the database hasn't got is left out too.
    const ahead: JournalTail = { ...older, base: 99, header: { ...older.header, savedAt: Date.now() + 1e9 } }
    expect(withTail(readJournal(head, Object.values(pages)), ahead)!.points).toHaveLength(4)
    // With nothing in the database, a tail from the start is enough.
    expect(withTail(null, { ...older, header: { ...older.header, savedAt: 5 }, points: [[1, 2, 3, null], [1, 2.001, 4, null]] })!.points).toHaveLength(2)
  })

  it('after clear, nothing is written until it changes again', async () => {
    const h = harness()
    h.journal.changed(0)
    // A write still waiting when the track is cleared isn't done: nothing comes back.
    void h.journal.flush()
    await h.journal.clear()
    expect(await h.journal.flush()).toBe(true)
    expect(h.writes).toHaveLength(0)
    expect(h.removed()).toBe(1)
    // A new track: written again.
    h.journal.changed(0)
    expect(await h.journal.flush()).toBe(true)
    expect(h.writes).toHaveLength(1)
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
    journal.changed(0)
    expect(await journal.flush()).toBe(true)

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
    journal.changed(0)
    await journal.flush()
    page = await pageLoad()
    expect((await page.journal.loadJournal())?.points).toHaveLength(5)
    signIn('alice')
    page = await pageLoad()
    expect(await page.journal.loadJournal()).toBeNull()
  })
})
