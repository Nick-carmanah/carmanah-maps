import { cleanSegmentStarts, type TrackPoint } from './track'
import type { UserFeature } from './features'
import { getKvGroup, kvTransact, type KvChange } from './store'
import { readOwnerPref, removeOwnerPref, writeOwnerPref } from './storage/prefs'
import { newId } from './compat'

/**
 * The track being recorded, written to the person's own database as it
 * grows, so that Home, Back, a reload or a crash loses at most the last few
 * seconds, and the next start offers it back (hooks/useTrackRecorder.ts).
 *
 * It is personal data like any track: it lives in the page owner's database
 * (`carmanah-maps.<ownerId>`, `kv` store; storage/owner-db.ts), so another
 * person signed in on the same phone never sees it, and deleteOwnerData
 * removes it with the rest of that person's data.
 *
 * One header record (`track-recording`), and the points in pages of
 * JOURNAL_PAGE (`track-recording/000000`, …). Only the pages that changed
 * are written, so a write costs the same at any length. Header and pages go
 * in one transaction: what is stored always agrees with itself.
 *
 * Whose it is. Each recording has an id, and the header names the page
 * writing it now. Every write, take-over and removal reads the header in the
 * same transaction and goes ahead only if it is still this page's to do:
 * - a page writes only its own recording, and only while it is the writer;
 * - a page that found a track at start (perhaps still being recorded in
 *   another window, perhaps left by a crash) writes nothing until the
 *   person carries on with it there, which makes that page the writer;
 * - a page that finds its recording gone (saved or discarded elsewhere, or
 *   it was revived from the back/forward cache after that) or written by
 *   another page stops: it never writes it back.
 *
 * Saving a track stores the feature and removes the recording in one
 * transaction, so a saved track is never offered again. Discarding first
 * marks the recording as gone in the person's settings
 * (`carmanah-maps.<ownerId>.track-gone`), so if the removal fails it is
 * still not offered again; the next start removes it.
 *
 * A database write started as the page closes may not finish (seen in
 * Chrome: fixes from the last half second before leaving were gone). So when
 * Maps may be about to stop (it leaves the screen, the page is closing), the
 * points not yet known to be in the database are also written at once to
 * the person's own settings (`carmanah-maps.<ownerId>.track-tail`,
 * localStorage, which is written before the call returns). The next start
 * adds them to what the database has. Once a database write has them, that
 * copy goes. deleteOwnerData removes both settings with the others.
 */

export const JOURNAL_KEY = 'track-recording'
export const JOURNAL_PAGE = 512
/** The person's setting holding the points not yet in the database (see above). */
export const TAIL_PREF = 'track-tail'
/** The person's setting naming a recording that was discarded (see above). */
export const GONE_PREF = 'track-gone'
/**
 * More points than this not in the database (it has refused writes for an
 * hour) aren't copied to the settings, which are small and shared with the
 * crew app.
 */
export const TAIL_MAX = 3600

export type JournalPhase = 'recording' | 'paused' | 'review'

export interface JournalHeader {
  v: 1
  /** Which recording this is. */
  id: string
  /** Which page is writing it now (one per page load). */
  writer: string
  /** What it was doing when last written. A track that was recording comes back paused. */
  phase: JournalPhase
  /** Points stored (in the pages). */
  count: number
  /** The first point of each later segment (lib/track.ts trackSegmentStarts). */
  starts: number[]
  /** Time spent recording when this was written, ms, pauses left out. */
  recordedMs: number
  /** When it was started, ms since 1970. */
  startedAt: number
  /** When this was written. */
  savedAt: number
}

/** [lng, lat, time, altitude]: a point as stored. */
type StoredPoint = [number, number, number, number | null]

interface StoredPage {
  page: number
  points: StoredPoint[]
}

/** What is being recorded, as the journal needs it. */
export interface JournalState {
  phase: JournalPhase
  points: readonly TrackPoint[]
  starts: readonly number[]
  recordedMs: number
  startedAt: number
}

export interface RestoredTrack {
  header: JournalHeader
  /** With `pausedAfter` set where a segment ends, as the recorder keeps them. */
  points: TrackPoint[]
  /** How many of them are in the database (the rest came from the tail). */
  stored: number
}

/** The points not yet in the database, from `base` on, and the header as it was then. */
export interface JournalTail {
  v: 1
  base: number
  header: JournalHeader
  points: StoredPoint[]
}

export const pageKey = (page: number) => `${JOURNAL_KEY}/${String(page).padStart(6, '0')}`

const headerOf = (state: JournalState, id: string, writer: string, now: number): JournalHeader => ({
  v: 1,
  id,
  writer,
  phase: state.phase,
  count: state.points.length,
  starts: [...state.starts],
  recordedMs: state.recordedMs,
  startedAt: state.startedAt,
  savedAt: now,
})

const storedPoints = (points: readonly TrackPoint[]) =>
  points.map((p): StoredPoint => [p.position[0], p.position[1], p.time, p.altitude])

/** The records to write: the header, and every page from the one holding point `from` to the last. */
export function journalRecords(
  state: JournalState,
  from: number,
  now: number,
  who: { id: string; writer: string } = { id: 'test', writer: 'test' },
): Record<string, unknown> {
  const count = state.points.length
  const records: Record<string, unknown> = { [JOURNAL_KEY]: headerOf(state, who.id, who.writer, now) }
  for (let page = Math.floor(Math.max(0, from) / JOURNAL_PAGE); page * JOURNAL_PAGE < count; page++) {
    const points = storedPoints(state.points.slice(page * JOURNAL_PAGE, (page + 1) * JOURNAL_PAGE))
    records[pageKey(page)] = { page, points } satisfies StoredPage
  }
  return records
}

/** The tail to keep: the points from `base` on (those not known to be in the database). */
export function journalTail(
  state: JournalState,
  base: number,
  now: number,
  who: { id: string; writer: string } = { id: 'test', writer: 'test' },
): JournalTail {
  return { v: 1, base, header: headerOf(state, who.id, who.writer, now), points: storedPoints(state.points.slice(base)) }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Stored points read back, up to `max`; the first that isn't numbers ends them. */
function readPoints(stored: unknown[], into: TrackPoint[], max: number): boolean {
  for (const p of stored) {
    if (into.length >= max) return false
    if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1]) || !isNum(p[2])) return false
    into.push({ position: [p[0], p[1]], time: p[2], altitude: isNum(p[3]) ? p[3] : null })
  }
  return true
}

/** Mark where segments end, as the recorder keeps them; the starts that fit. */
function withStarts(header: JournalHeader, points: TrackPoint[], stored: number): RestoredTrack {
  const starts = cleanSegmentStarts(header.starts, points.length)
  for (const s of starts) points[s - 1].pausedAfter = true
  return { header: { ...header, count: points.length, starts }, points, stored }
}

/** A header as stored, or null if it isn't one. */
export function readHeader(raw: unknown): JournalHeader | null {
  if (!raw || typeof raw !== 'object') return null
  const h = raw as Partial<JournalHeader>
  if (h.v !== 1 || !isNum(h.count) || h.count < 0) return null
  if (h.phase !== 'recording' && h.phase !== 'paused' && h.phase !== 'review') return null
  const startedAt = isNum(h.startedAt) ? h.startedAt : 0
  return {
    v: 1,
    id: typeof h.id === 'string' && h.id ? h.id : `started-${startedAt}`,
    writer: typeof h.writer === 'string' ? h.writer : '',
    phase: h.phase,
    count: Math.floor(h.count),
    starts: Array.isArray(h.starts) ? h.starts.filter(isNum) : [],
    recordedMs: isNum(h.recordedMs) && h.recordedMs > 0 ? h.recordedMs : 0,
    startedAt,
    savedAt: isNum(h.savedAt) ? h.savedAt : 0,
  }
}

/**
 * Read back what journalRecords wrote. Anything damaged is left out rather
 * than failing the rest: pages are read in order up to the first one missing,
 * and a point that isn't numbers ends the track there.
 */
export function readJournal(head: unknown, items: unknown[]): RestoredTrack | null {
  const header = readHeader(head)
  if (!header) return null
  const pages = new Map<number, StoredPoint[]>()
  for (const item of items) {
    const page = item as Partial<StoredPage> | null
    if (page && isNum(page.page) && Array.isArray(page.points)) pages.set(page.page, page.points)
  }
  const points: TrackPoint[] = []
  for (let page = 0; points.length < header.count; page++) {
    const stored = pages.get(page)
    if (!stored || !readPoints(stored, points, header.count) || stored.length < JOURNAL_PAGE) break
  }
  return withStarts(header, points, points.length)
}

/**
 * What the database had, with what the tail adds: the points written to the
 * settings as Maps was about to stop, after the last database write that
 * worked. A database write newer than the tail already has them, and a tail
 * of another recording is left out.
 */
export function withTail(restored: RestoredTrack | null, raw: unknown): RestoredTrack | null {
  if (!raw || typeof raw !== 'object') return restored
  const tail = raw as Partial<JournalTail>
  const header = readHeader(tail.header)
  if (tail.v !== 1 || !header || !isNum(tail.base) || !Array.isArray(tail.points)) return restored
  if (restored && (restored.header.id !== header.id || restored.header.savedAt >= header.savedAt)) return restored
  const have = restored?.points ?? []
  // The tail carries on from point `base`; the database must have those.
  if (tail.base > have.length || tail.base < 0) return restored
  const points: TrackPoint[] = have.slice(0, tail.base).map((p) => ({ position: p.position, time: p.time, altitude: p.altitude }))
  readPoints(tail.points, points, Infinity)
  return withStarts(header, points, tail.base)
}

function readTail(): unknown {
  try {
    return JSON.parse(readOwnerPref(TAIL_PREF) ?? 'null')
  } catch {
    return null
  }
}

/** Remove the stored recording `id`, if it is still that one. */
const removeIfStill = (id: string) =>
  kvTransact(JOURNAL_KEY, (raw) => (readHeader(raw)?.id === id ? { deleteGroup: JOURNAL_KEY } : null))

/**
 * The page owner's unfinished track, if there is one. One that was
 * discarded but whose removal didn't land is not offered: it is removed now.
 */
export async function loadJournal(): Promise<RestoredTrack | null> {
  const { head, items } = await getKvGroup(JOURNAL_KEY)
  const restored = withTail(readJournal(head, items), readTail())
  const gone = readOwnerPref(GONE_PREF)
  if (gone && restored?.header.id === gone) {
    removeOwnerPref(TAIL_PREF)
    void removeIfStill(gone).then(
      () => removeOwnerPref(GONE_PREF),
      () => {},
    )
    return null
  }
  if (gone) removeOwnerPref(GONE_PREF)
  return restored
}

/** What became of a write: stored; refused by the phone (try again); or this page's track isn't its to write any more. */
export type FlushResult = 'ok' | 'failed' | 'lost'

export interface Journal {
  /** A new recording: this page writes it. */
  begin(): void
  /**
   * A track read back at start. This page writes nothing of it until the
   * person carries on with it here (claim): it may still be recording in
   * another window.
   */
  adopt(restored: RestoredTrack): void
  /** Carry on with the adopted track: the next write takes it over from any other page. */
  claim(): void
  /** Points from `from` on have changed (not just been added): write them again at the next flush. */
  changed(from: number): void
  /** The header changed (the phase, the clock): write it at the next flush. */
  touch(): void
  /**
   * Write what changed since the last write that worked. Writes run one at
   * a time, in order. 'lost': the recording was saved, discarded or taken
   * over elsewhere; nothing was written, and nothing will be.
   */
  flush(): Promise<FlushResult>
  /**
   * Maps may be about to stop: copy the points not yet known to be in the
   * database to the settings, at once (see the top of this file).
   */
  keepTail(): void
  /** Store `feature` and remove this recording, in one transaction. Rejects if it wasn't stored. */
  saveWith(feature: UserFeature): Promise<void>
  /** The person discarded it: remove it, and make sure it isn't offered again even if that fails. */
  discard(): Promise<void>
  /** Forget it in this page only (it is gone or taken over elsewhere). */
  drop(): void
}

export interface JournalIo {
  transact: typeof kvTransact
  keep: (tail: JournalTail) => void
  /** Remove the kept tail; with `writer`, only if that page wrote it. */
  dropTail: (writer?: string) => void
  markGone: (id: string) => void
  clearGone: () => void
}

const STORAGE: JournalIo = {
  transact: kvTransact,
  keep: (tail) => writeOwnerPref(TAIL_PREF, JSON.stringify(tail)),
  dropTail: (writer) => {
    if (writer === undefined || (readTail() as Partial<JournalTail> | null)?.header?.writer === writer) removeOwnerPref(TAIL_PREF)
  },
  markGone: (id) => writeOwnerPref(GONE_PREF, id),
  clearGone: () => removeOwnerPref(GONE_PREF),
}

/**
 * Keeps the journal up to date for a recorder. `state` is read when a write
 * starts, so the latest points always go. `io` is the storage (store.ts and
 * the person's settings); tests pass their own.
 */
export function createJournal(state: () => JournalState, io: JournalIo = STORAGE, now: () => number = Date.now): Journal {
  /** This page, as the header's writer. */
  const token = newId()
  /** The recording this page has (null: none). */
  let id: string | null = null
  /** This page may write it. */
  let owned = false
  /** Taking it over: the next write may replace another page as writer. */
  let claiming = false
  /** A write of it has landed (so a missing header means it was removed). */
  let created = false
  /** Lowest point index that may not be stored as it is now. */
  let pending = 0
  /** Points the database is known to have, as they are now (the last write that worked). */
  let confirmed = 0
  /** Where the kept tail ends (0: none kept). */
  let tailEnd = 0
  /** Changes since the last write that worked (any write, header or points). */
  let edits = 0
  let written = 0
  let queue: Promise<unknown> = Promise.resolve()
  const run = <T,>(op: () => Promise<T>): Promise<T> => {
    const next = queue.then(op, op)
    queue = next.catch(() => {})
    return next
  }
  const forget = () => {
    id = null
    owned = false
    claiming = false
    created = false
    pending = 0
    confirmed = 0
    written = edits
  }

  return {
    begin() {
      forget()
      id = newId()
      owned = true
      edits++
    },
    adopt(restored) {
      forget()
      id = restored.header.id
      pending = restored.stored
      confirmed = restored.stored
      created = true
      written = edits
      // Once a write here has all of it, any copy left in the settings goes.
      tailEnd = Math.max(restored.points.length, 1)
    },
    claim() {
      if (!id) return
      owned = true
      claiming = true
      edits++
    },
    changed(from) {
      pending = Math.min(pending, Math.max(0, from))
      confirmed = Math.min(confirmed, Math.max(0, from))
      edits++
    },
    touch() {
      edits++
    },
    keepTail() {
      if (!owned || !id) return
      const s = state()
      if (s.points.length - confirmed > TAIL_MAX) return
      try {
        io.keep(journalTail(s, confirmed, now(), { id, writer: token }))
        tailEnd = s.points.length
      } catch {
        // Best effort: the database write is still on its way.
      }
    },
    flush() {
      return run(async (): Promise<FlushResult> => {
        if (!owned || !id) return 'ok'
        const s = state()
        const count = s.points.length
        if (pending >= count && written === edits) return 'ok'
        const mine = id
        const from = Math.min(pending, count)
        const at = edits
        pending = count
        let verdict = 'ok' as FlushResult
        try {
          await io.transact(JOURNAL_KEY, (raw): KvChange | null => {
            const head = readHeader(raw)
            const ours = head?.id === mine
            if (!head) verdict = created || claiming ? 'lost' : 'ok'
            else if (!ours) verdict = created || claiming ? 'lost' : 'failed'
            else if (head.writer !== token && !claiming) verdict = 'lost'
            // A new recording finding someone else's unfinished track stored: not over it ('failed').
            if (verdict !== 'ok') return null
            // Taken over or new: the whole track, so nothing of the other page's is left mixed in.
            const all = claiming || !created ? 0 : from
            return { put: journalRecords(s, all, now(), { id: mine, writer: token }) }
          })
        } catch {
          pending = Math.min(pending, from)
          return 'failed'
        }
        if (verdict === 'lost') {
          // A tail this page kept is of a track that is gone, or another page's now.
          if (tailEnd) io.dropTail(token)
          tailEnd = 0
          forget()
          return 'lost'
        }
        if (verdict === 'failed') {
          pending = Math.min(pending, from)
          return 'failed'
        }
        created = true
        claiming = false
        written = Math.max(written, at)
        // Unless a change came in during the write that rewrites earlier points.
        confirmed = Math.min(count, pending)
        if (tailEnd && tailEnd <= confirmed) {
          tailEnd = 0
          io.dropTail()
        }
        return 'ok'
      })
    },
    saveWith(feature) {
      const mine = id
      return run(async () => {
        await io.transact(JOURNAL_KEY, (raw) => ({
          features: [feature],
          ...(mine && readHeader(raw)?.id === mine ? { deleteGroup: JOURNAL_KEY } : {}),
        }))
        forget()
        tailEnd = 0
        io.dropTail()
      })
    },
    discard() {
      const mine = id
      forget()
      tailEnd = 0
      io.dropTail()
      if (!mine) return Promise.resolve()
      // Marked first, written at once: if the removal fails, it still isn't offered again.
      io.markGone(mine)
      return run(async () => {
        try {
          await io.transact(JOURNAL_KEY, (raw) => (readHeader(raw)?.id === mine ? { deleteGroup: JOURNAL_KEY } : null))
          io.clearGone()
        } catch {
          // The mark stays; the next start removes it.
        }
      })
    },
    drop() {
      forget()
      tailEnd = 0
    },
  }
}
