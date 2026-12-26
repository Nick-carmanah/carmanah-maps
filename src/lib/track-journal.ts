import { cleanSegmentStarts, type TrackPoint } from './track'
import { deleteKvGroup, getKvGroup, putKv } from './store'
import { readOwnerPref, removeOwnerPref, writeOwnerPref } from './storage/prefs'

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
 * A database write started as the page closes may not finish (seen in
 * Chrome: fixes from the last half second before leaving were gone). So when
 * Maps may be about to stop (it leaves the screen, the page is closing), the
 * points not yet known to be in the database are also written at once to
 * the person's own settings (`carmanah-maps.<ownerId>.track-tail`,
 * localStorage, which is written before the call returns). The next start
 * adds them to what the database has. Once a database write has them, that
 * copy goes. deleteOwnerData removes it with the person's other settings.
 */

export const JOURNAL_KEY = 'track-recording'
export const JOURNAL_PAGE = 512
/** The person's setting holding the points not yet in the database (see above). */
export const TAIL_PREF = 'track-tail'
/**
 * More points than this not in the database (it has refused writes for an
 * hour) aren't copied to the settings, which are small and shared with the
 * crew app.
 */
export const TAIL_MAX = 3600

export type JournalPhase = 'recording' | 'paused' | 'review'

export interface JournalHeader {
  v: 1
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

const headerOf = (state: JournalState, now: number): JournalHeader => ({
  v: 1,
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
export function journalRecords(state: JournalState, from: number, now: number): Record<string, unknown> {
  const count = state.points.length
  const records: Record<string, unknown> = { [JOURNAL_KEY]: headerOf(state, now) }
  for (let page = Math.floor(Math.max(0, from) / JOURNAL_PAGE); page * JOURNAL_PAGE < count; page++) {
    const points = storedPoints(state.points.slice(page * JOURNAL_PAGE, (page + 1) * JOURNAL_PAGE))
    records[pageKey(page)] = { page, points } satisfies StoredPage
  }
  return records
}

/** The tail to keep: the points from `base` on (those not known to be in the database). */
export function journalTail(state: JournalState, base: number, now: number): JournalTail {
  return { v: 1, base, header: headerOf(state, now), points: storedPoints(state.points.slice(base)) }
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

function readHeader(raw: unknown): JournalHeader | null {
  if (!raw || typeof raw !== 'object') return null
  const h = raw as Partial<JournalHeader>
  if (h.v !== 1 || !isNum(h.count) || h.count < 0) return null
  if (h.phase !== 'recording' && h.phase !== 'paused' && h.phase !== 'review') return null
  return {
    v: 1,
    phase: h.phase,
    count: Math.floor(h.count),
    starts: Array.isArray(h.starts) ? h.starts.filter(isNum) : [],
    recordedMs: isNum(h.recordedMs) && h.recordedMs > 0 ? h.recordedMs : 0,
    startedAt: isNum(h.startedAt) ? h.startedAt : 0,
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
 * worked. A database write newer than the tail already has them.
 */
export function withTail(restored: RestoredTrack | null, raw: unknown): RestoredTrack | null {
  if (!raw || typeof raw !== 'object') return restored
  const tail = raw as Partial<JournalTail>
  const header = readHeader(tail.header)
  if (tail.v !== 1 || !header || !isNum(tail.base) || !Array.isArray(tail.points)) return restored
  const have = restored?.points ?? []
  if (restored && restored.header.savedAt >= header.savedAt) return restored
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

/** The page owner's unfinished track, if there is one. */
export async function loadJournal(): Promise<RestoredTrack | null> {
  const { head, items } = await getKvGroup(JOURNAL_KEY)
  return withTail(readJournal(head, items), readTail())
}

export interface Journal {
  /** Points from `from` on have changed (not just been added): write them again at the next flush. */
  changed(from: number): void
  /** The header changed (the phase, the clock): write it at the next flush. */
  touch(): void
  /**
   * Write what changed since the last write that worked. Writes run one at
   * a time, in order. Resolves true once it is stored (or nothing had
   * changed), false if the write failed; it is tried again at the next flush.
   */
  flush(): Promise<boolean>
  /**
   * Maps may be about to stop: copy the points not yet known to be in the
   * database to the settings, at once (see the top of this file).
   */
  keepTail(): void
  /** Forget it: nothing stored any more, and nothing written until it changes again. */
  clear(): Promise<void>
  /**
   * Restored at start: the database has `count` points, and `held` are on
   * screen (with any from the tail). Once a write has them all, the tail goes.
   */
  stored(count: number, held: number): void
}

export interface JournalIo {
  put: (records: Record<string, unknown>) => Promise<void>
  remove: () => Promise<void>
  keep: (tail: JournalTail) => void
  drop: () => void
}

const STORAGE: JournalIo = {
  put: putKv,
  remove: () => deleteKvGroup(JOURNAL_KEY),
  keep: (tail) => writeOwnerPref(TAIL_PREF, JSON.stringify(tail)),
  drop: () => removeOwnerPref(TAIL_PREF),
}

/**
 * Keeps the journal up to date for a recorder. `state` is read when a write
 * starts, so the latest points always go. `put` and `remove` are the storage
 * (store.ts); tests pass their own.
 */
export function createJournal(
  state: () => JournalState,
  io: JournalIo = STORAGE,
  now: () => number = Date.now,
): Journal {
  /** Lowest point index that may not be stored as it is now. */
  let pending = 0
  /** Points the database is known to have, as they are now (the last write that worked). */
  let confirmed = 0
  /** Where the kept tail ends (0: none kept). */
  let tailEnd = 0
  /** Changes since the last write that worked (any write, header or points). */
  let edits = 0
  let written = 0
  /** Something to write since the last clear. */
  let live = false
  let queue: Promise<unknown> = Promise.resolve()
  const run = <T,>(op: () => Promise<T>): Promise<T> => {
    const next = queue.then(op, op)
    queue = next.catch(() => {})
    return next
  }
  return {
    changed(from) {
      pending = Math.min(pending, Math.max(0, from))
      confirmed = Math.min(confirmed, Math.max(0, from))
      edits++
      live = true
    },
    touch() {
      edits++
      live = true
    },
    stored(count, held) {
      pending = count
      confirmed = count
      written = edits
      tailEnd = Math.max(held, 1)
      live = true
    },
    keepTail() {
      if (!live) return
      const s = state()
      if (s.points.length - confirmed > TAIL_MAX) return
      try {
        io.keep(journalTail(s, confirmed, now()))
        tailEnd = s.points.length
      } catch {
        // Best effort: the database write is still on its way.
      }
    },
    flush() {
      return run(async () => {
        const s = state()
        const count = s.points.length
        if (!live || (pending >= count && written === edits)) return true
        const from = Math.min(pending, count)
        const at = edits
        pending = count
        try {
          await io.put(journalRecords(s, from, now()))
          written = Math.max(written, at)
          // Unless a change came in during the write that rewrites earlier points.
          confirmed = Math.min(count, pending)
          if (tailEnd && tailEnd <= confirmed) {
            tailEnd = 0
            io.drop()
          }
          return true
        } catch {
          pending = Math.min(pending, from)
          return false
        }
      })
    },
    clear() {
      live = false
      pending = 0
      confirmed = 0
      written = edits
      tailEnd = 0
      io.drop()
      return run(() => io.remove())
    },
  }
}
