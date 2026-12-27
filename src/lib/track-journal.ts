import { cleanSegmentStarts, liveFromPoints, type LiveTrack, type TrackPoint } from './track'
import type { UserFeature } from './features'
import { getKvGroup, kvTransact, type KvChange } from './store'
import { ownerPrefNames, readOwnerPref, removeOwnerPref, writeOwnerPref } from './storage/prefs'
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
 * Each recording has its own records: a header `recording/<id>`, and the
 * points in pages of JOURNAL_PAGE (`recording/<id>/000000`, …). So nothing
 * stored can ever stop a new recording from being kept. Only the pages that
 * changed are written, so a write costs the same at any length. Header and
 * pages go in one transaction: what is stored always agrees with itself.
 *
 * Whose it is. The header names the page writing it now. Every write,
 * take-over, save and removal reads the stored recording in the same
 * transaction, and goes ahead only if it is still this page's to do:
 * - a page writes a recording only while it is its writer;
 * - a page that found a track at start (perhaps still being recorded in
 *   another window, perhaps left by a crash) writes nothing of it until the
 *   person carries on there. Carrying on takes it over from what is stored
 *   then, never from what the page read at start; saving or discarding it
 *   there goes ahead only if nothing was written to it since, and otherwise
 *   brings it up to date and asks again. So no window destroys fixes
 *   another window stored;
 * - a page that finds its recording gone (saved or discarded elsewhere, or
 *   it was revived from the back/forward cache after that) or written by
 *   another page stops: it never writes it back.
 *
 * Saving a track stores the feature and removes the recording in one
 * transaction, so a saved track is never offered again. A discard whose
 * removal fails leaves a mark in the person's settings
 * (`carmanah-maps.<ownerId>.track-gone.<id>`), so it isn't offered again;
 * the next start removes it.
 *
 * A database write started as the page closes may not finish (seen in
 * Chrome: fixes from the last half second before leaving were gone). So when
 * Maps may be about to stop (it leaves the screen, the page is closing), the
 * points not yet known to be in the database are also written at once to
 * the person's own settings (`carmanah-maps.<ownerId>.track-tail.<id>.<page>`,
 * localStorage, which is written before the call returns). The next start
 * adds them to what the database has: only from the page that wrote that,
 * and only ever adding points; another page's are removed. Once a database
 * write has them, that copy goes. deleteOwnerData removes all of these
 * settings with the others.
 */

export const JOURNAL_KEY = 'recording'
/** Where the first versions of this kept one recording (moved at the next start). */
export const OLD_JOURNAL_KEY = 'track-recording'
export const JOURNAL_PAGE = 512
/** The person's settings holding the points not yet in the database: `track-tail.<id>.<writer>`. */
export const TAIL_PREF = 'track-tail.'
/** The person's setting marking a discarded recording whose removal failed: `track-gone.<id>`. */
export const GONE_PREF = 'track-gone.'
/**
 * More points than this not in the database (it has refused writes for an
 * hour) aren't copied to the settings, which are small and shared with the
 * crew app.
 */
export const TAIL_MAX = 3600
/**
 * A recording with no points stored, not written to for this long, was left
 * by a page closed before its first fix: removed at the next start. (One
 * being recorded writes every few seconds.)
 */
export const EMPTY_GONE_MS = 2 * 60_000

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
  /** Those of them after a gap in the fixes rather than a Pause (TrackPoint.gapAfter). */
  gaps: number[]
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
  id: string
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
  /** With `pausedAfter` (and `gapAfter`) set where a segment ends, as the recorder keeps them. */
  points: TrackPoint[]
  /** How many of them are in the database (the rest came from the tail). */
  stored: number
  /** The database's header when read (null: only a tail was found): what a save or discard checks. */
  db: { savedAt: number; count: number } | null
}

/** The points not yet in the database, from `base` on, and the header as it was then. */
export interface JournalTail {
  v: 1
  base: number
  header: JournalHeader
  points: StoredPoint[]
}

export const recordKey = (id: string) => `${JOURNAL_KEY}/${id}`
export const pageKey = (id: string, page: number) => `${recordKey(id)}/${String(page).padStart(6, '0')}`

const headerOf = (state: JournalState, id: string, writer: string, now: number): JournalHeader => ({
  v: 1,
  id,
  writer,
  phase: state.phase,
  count: state.points.length,
  starts: [...state.starts],
  gaps: state.starts.filter((s) => state.points[s - 1]?.gapAfter),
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
  const records: Record<string, unknown> = { [recordKey(who.id)]: headerOf(state, who.id, who.writer, now) }
  for (let page = Math.floor(Math.max(0, from) / JOURNAL_PAGE); page * JOURNAL_PAGE < count; page++) {
    const points = storedPoints(state.points.slice(page * JOURNAL_PAGE, (page + 1) * JOURNAL_PAGE))
    records[pageKey(who.id, page)] = { id: who.id, page, points } satisfies StoredPage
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

/** Stored points read back into `into`, up to the first that isn't numbers (or `max`). Resolves whether all were read. */
function readPoints(stored: unknown[], into: TrackPoint[], max: number): boolean {
  for (const p of stored) {
    if (into.length >= max) return false
    if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1]) || !isNum(p[2])) return false
    into.push({ position: [p[0], p[1]], time: p[2], altitude: isNum(p[3]) ? p[3] : null })
  }
  return true
}

/** Mark where segments end, as the recorder keeps them. */
function withBreaks(
  header: JournalHeader,
  points: TrackPoint[],
  starts: readonly number[],
  gaps: ReadonlySet<number>,
  stored: number,
  db: RestoredTrack['db'],
): RestoredTrack {
  const clean = cleanSegmentStarts(starts, points.length)
  for (const s of clean) {
    points[s - 1].pausedAfter = true
    if (gaps.has(s)) points[s - 1].gapAfter = true
  }
  return {
    header: { ...header, count: points.length, starts: clean, gaps: clean.filter((s) => gaps.has(s)) },
    points,
    stored,
    db,
  }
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
    gaps: Array.isArray(h.gaps) ? h.gaps.filter(isNum) : [],
    recordedMs: isNum(h.recordedMs) && h.recordedMs > 0 ? h.recordedMs : 0,
    startedAt,
    savedAt: isNum(h.savedAt) ? h.savedAt : 0,
  }
}

/**
 * One recording read back: its header and pages. A damaged or missing page
 * doesn't lose the rest: every point that reads is kept, with a break where
 * some couldn't be, so no line is drawn across what is missing.
 */
export function readRecording(head: unknown, pages: unknown[]): RestoredTrack | null {
  const header = readHeader(head)
  if (!header) return null
  const byPage = new Map<number, unknown[]>()
  for (const item of pages) {
    const page = item as Partial<StoredPage> | null
    if (page && isNum(page.page) && Array.isArray(page.points)) byPage.set(page.page, page.points)
  }
  const points: TrackPoint[] = []
  const starts: number[] = []
  const gaps = new Set<number>()
  const wanted = new Set(header.starts)
  const wantedGaps = new Set(header.gaps)
  let missed = false
  for (let page = 0; page * JOURNAL_PAGE < header.count; page++) {
    const base = page * JOURNAL_PAGE
    const expected = Math.min(JOURNAL_PAGE, header.count - base)
    const read: TrackPoint[] = []
    readPoints(byPage.get(page) ?? [], read, expected)
    if (read.length) {
      // Nothing joins across what couldn't be read.
      if (missed && points.length) starts.push(points.length)
      for (let i = missed ? 1 : 0; i < read.length; i++) {
        if (wanted.has(base + i)) starts.push(points.length + i)
        if (wantedGaps.has(base + i)) gaps.add(points.length + i)
      }
      points.push(...read)
    }
    missed = read.length < expected
  }
  return withBreaks(header, points, starts, gaps, points.length, { savedAt: header.savedAt, count: header.count })
}

/** The first versions kept one recording in `track-recording`, its pages without ids: read it the same way. */
export function readOldRecording(head: unknown, pages: unknown[]): RestoredTrack | null {
  const header = readHeader(head)
  return header ? readRecording(head, pages.map((p) => ({ ...(p as object), id: header.id }))) : null
}

/**
 * What the database had, with what the tail adds: the points written to the
 * settings as Maps was about to stop, after the last database write that
 * worked. Only a tail from the page that wrote the database's copy counts,
 * and it only ever adds points after those the database has: it never
 * replaces or shortens them.
 */
export function withTail(restored: RestoredTrack | null, raw: unknown): RestoredTrack | null {
  if (!raw || typeof raw !== 'object') return restored
  const tail = raw as Partial<JournalTail>
  const header = readHeader(tail.header)
  if (tail.v !== 1 || !header || !isNum(tail.base) || tail.base < 0 || !Array.isArray(tail.points)) return restored
  if (restored && (restored.header.id !== header.id || restored.header.writer !== header.writer)) return restored
  const tailPoints: TrackPoint[] = []
  readPoints(tail.points, tailPoints, Infinity)
  const have = restored?.points ?? []
  // It carries on from point `base`; the database must have those, and it must add some.
  if (tail.base > have.length || tail.base + tailPoints.length <= have.length) return restored
  const points: TrackPoint[] = have.map((p) => ({ position: p.position, time: p.time, altitude: p.altitude }))
  points.push(...tailPoints.slice(have.length - tail.base))
  return withBreaks(header, points, header.starts, new Set(header.gaps), restored?.stored ?? 0, restored?.db ?? null)
}

const tailName = (id: string, writer: string) => `${TAIL_PREF}${id}.${writer}`

/** The tail page `writer` kept of recording `id`. */
function readTail(id: string, writer: string): unknown {
  try {
    return JSON.parse(readOwnerPref(tailName(id, writer)) ?? 'null')
  } catch {
    return null
  }
}

/** The writers that kept a tail of recording `id`. */
const tailWriters = (id: string) => ownerPrefNames(`${TAIL_PREF}${id}.`).map((n) => n.slice(`${TAIL_PREF}${id}.`.length))

/** Remove the tails of recording `id`: all of them, or all but `keep`'s. */
function dropTails(id: string, keep?: string): void {
  for (const writer of tailWriters(id)) if (writer !== keep) removeOwnerPref(tailName(id, writer))
}

function readGone(id: string): number | null {
  const raw = readOwnerPref(GONE_PREF + id)
  return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null
}

/** Each recording in the group: its header (raw) and pages. */
function byRecording(items: unknown[]): Map<string, { head: unknown; pages: unknown[] }> {
  const out = new Map<string, { head: unknown; pages: unknown[] }>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const it = item as { id?: unknown; page?: unknown; v?: unknown }
    if (typeof it.id !== 'string') continue
    let r = out.get(it.id)
    if (!r) out.set(it.id, (r = { head: undefined, pages: [] }))
    if (it.v === 1) r.head = item
    else if (isNum(it.page)) r.pages.push(item)
  }
  return out
}

/** Remove recording `id`, unless it was written after `savedAt`. */
const removeUnlessNewer = (id: string, savedAt = Infinity) =>
  kvTransact(recordKey(id), (raw) => {
    const head = readHeader(raw)
    return !head || head.savedAt <= savedAt ? { deleteGroup: recordKey(id) } : null
  })

/**
 * The page owner's unfinished track to offer, if there is one: the one
 * written last. Tidied on the way, so nothing stale lingers:
 * - one discarded whose removal failed: removed now, not offered;
 * - one with no points, left by a page closed before its first fix
 *   (EMPTY_GONE_MS), and pages with no header: removed;
 * - the first versions' single recording: moved to its own records.
 */
export async function loadJournal(now = Date.now()): Promise<RestoredTrack | null> {
  const old = await getKvGroup(OLD_JOURNAL_KEY)
  if (old.head !== undefined || old.items.length) {
    await kvTransact(
      OLD_JOURNAL_KEY,
      (head, pages) => {
        const found = readOldRecording(head, pages)
        if (!found?.points.length) return { deleteGroup: OLD_JOURNAL_KEY }
        const state = { ...found.header, points: found.points }
        return { put: journalRecords(state, 0, found.header.savedAt, found.header), deleteGroup: OLD_JOURNAL_KEY }
      },
      true,
    )
  }
  const recordings = byRecording((await getKvGroup(JOURNAL_KEY)).items)
  const found: RestoredTrack[] = []
  for (const [id, { head, pages }] of recordings) {
    const header = readHeader(head)
    // Only the tail of the page that wrote what is stored can add to it; any other is stale.
    dropTails(id, header?.writer)
    const restored = withTail(readRecording(head, pages), header ? readTail(id, header.writer) : null)
    const gone = readGone(id)
    if (gone !== null) {
      if (!header || header.savedAt <= gone) {
        dropTails(id)
        void removeUnlessNewer(id, gone).then(
          () => removeOwnerPref(GONE_PREF + id),
          () => {},
        )
        continue
      }
      // Written again since it was discarded here (by another window): not the one discarded.
      removeOwnerPref(GONE_PREF + id)
    }
    if (!header || (!restored?.points.length && now - header.savedAt > EMPTY_GONE_MS)) {
      dropTails(id)
      void removeUnlessNewer(id, header ? header.savedAt : Infinity).catch(() => {})
      continue
    }
    if (restored?.points.length) found.push(restored)
  }
  // A tail whose recording never reached the database (closed before its first write landed).
  const tailOnly = new Map<string, RestoredTrack>()
  for (const name of ownerPrefNames(TAIL_PREF)) {
    const [id, writer] = [name.slice(TAIL_PREF.length, name.lastIndexOf('.')), name.slice(name.lastIndexOf('.') + 1)]
    if (recordings.has(id)) continue
    const alone = withTail(null, readTail(id, writer))
    const best = tailOnly.get(id)
    if (alone?.points.length && readGone(id) === null && (!best || alone.header.savedAt > best.header.savedAt)) tailOnly.set(id, alone)
  }
  for (const [id, alone] of tailOnly) {
    dropTails(id, alone.header.writer)
    found.push(alone)
  }
  for (const name of ownerPrefNames(TAIL_PREF)) {
    const id = name.slice(TAIL_PREF.length, name.lastIndexOf('.'))
    if (!recordings.has(id) && !tailOnly.has(id)) removeOwnerPref(name)
  }
  for (const name of ownerPrefNames(GONE_PREF)) {
    if (!recordings.has(name.slice(GONE_PREF.length))) removeOwnerPref(name)
  }
  found.sort((a, b) => b.header.savedAt - a.header.savedAt)
  return found[0] ?? null
}

/** A recording read again, as it is stored now (with its writer's tail). */
async function readNow(id: string): Promise<RestoredTrack | null> {
  const { head, items } = await getKvGroup(recordKey(id))
  const header = readHeader(head)
  return withTail(readRecording(head, items), header ? readTail(id, header.writer) : null)
}

/**
 * The recorder's track once a take-over (Carry on) has landed: the points
 * taken over, then any fixes it kept since the take-over was decided (from
 * `upTo` on). Nothing joins across carrying on: those fixes, or the next
 * one, start a new part.
 */
export function afterTakeOver(taken: TrackPoint[], was: LiveTrack, upTo: number): LiveTrack {
  const since = was.points.slice(upTo)
  const next = liveFromPoints([...taken, ...since])
  next.since = was.since
  next.breakNext = since.length ? was.breakNext : taken[taken.length - 1]?.pausedAfter === true
  return next
}

/** What became of a write: stored; refused by the phone (try again); or this page's track isn't its to write any more. */
export type FlushResult = 'ok' | 'failed' | 'lost'

/**
 * What became of a save or discard: done; it was already saved, discarded
 * or taken over elsewhere ('lost'); or another page wrote to it since this
 * page read it ('changed': nothing done, read it again).
 */
export type EndResult = 'ok' | 'lost' | 'changed'

export interface Journal {
  /** A new recording: this page writes it. */
  begin(): void
  /**
   * A track read back at start. This page writes nothing of it until the
   * person carries on with it here (claim): it may still be recording in
   * another window.
   */
  adopt(restored: RestoredTrack): void
  /**
   * Carry on with the adopted track. The next write takes it over from what
   * is stored then: if another page stored more meanwhile, that is kept, and
   * what this page records after carrying on follows it (createJournal's
   * `onTakeOver` is told).
   */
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
  saveWith(feature: UserFeature): Promise<EndResult>
  /** The person discarded it: remove it, and make sure it isn't offered again even if that fails. */
  discard(): Promise<EndResult>
  /** The track as it is stored now (after 'changed'). */
  reread(): Promise<RestoredTrack | null>
  /** Forget it in this page only (it is gone or taken over elsewhere). */
  drop(): void
}

export interface JournalIo {
  transact: typeof kvTransact
  keep: (id: string, tail: JournalTail) => void
  /** Remove the kept tails of `id`; with `writer`, only that page's. */
  dropTail: (id: string, writer?: string) => void
  markGone: (id: string, savedAt: number) => void
  clearGone: (id: string) => void
  /** The tail page `writer` kept of `id` (for a take-over). */
  tailOf: (id: string, writer: string) => unknown
  /** A recording as stored now (for 'changed'). */
  readNow: (id: string) => Promise<RestoredTrack | null>
}

const STORAGE: JournalIo = {
  transact: kvTransact,
  keep: (id, tail) => writeOwnerPref(tailName(id, tail.header.writer), JSON.stringify(tail)),
  dropTail: (id, writer) => {
    if (writer === undefined) dropTails(id)
    else removeOwnerPref(tailName(id, writer))
  },
  markGone: (id, savedAt) => writeOwnerPref(GONE_PREF + id, String(savedAt)),
  clearGone: (id) => removeOwnerPref(GONE_PREF + id),
  tailOf: readTail,
  readNow,
}

/**
 * Keeps the journal up to date for a recorder. `state` is read when a write
 * starts, so the latest points always go. `io` is the storage (store.ts and
 * the person's settings); tests pass their own. `onTakeOver` is told the
 * points to have after carrying on, when another page had stored more of
 * the track meanwhile: all of them up to point `upTo` of this page's, which
 * keeps those after.
 */
export function createJournal(
  state: () => JournalState,
  io: JournalIo = STORAGE,
  now: () => number = Date.now,
  onTakeOver: (points: TrackPoint[], upTo: number) => void = () => {},
): Journal {
  /** This page, as the header's writer. */
  const token = newId()
  /** The recording this page has (null: none). */
  let id: string | null = null
  /** This page may write it. */
  let owned = false
  /** Carried on with an adopted track: the next write takes it over. */
  let claiming = false
  /** How many points it had when carried on (the track as read; later ones are this page's own). */
  let carriedFrom = 0
  /** The database's copy as this page read it at start (adopted): a save or discard checks it is unchanged. */
  let seen: RestoredTrack['db'] = null
  /** A header of it is known to be stored (so a missing one means it was removed). */
  let known = false
  /** When this page last wrote it. */
  let lastSaved = 0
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
    known = false
    seen = null
    lastSaved = 0
    pending = 0
    confirmed = 0
    written = edits
  }
  /**
   * Saved or discarded: nothing of it left in the settings either. Forgotten
   * here only if it is still this page's recording: a new one may have begun
   * while the save or removal ran.
   */
  const ended = (mine: string) => {
    if (id === mine) {
      forget()
      tailEnd = 0
    }
    io.dropTail(mine)
  }

  /** The take-over: what is stored now, and after it what this page recorded since carrying on. */
  const takeOver = (mine: string, raw: unknown, pages: unknown[]) => {
    const head = readHeader(raw)
    const stored = withTail(readRecording(raw, pages), head ? io.tailOf(mine, head.writer) : null)
    if (!stored) return null
    const s = state()
    const upTo = s.points.length
    const read = s.points.slice(0, carriedFrom)
    const base = stored.points.length >= read.length ? stored.points : read
    const after = s.points.slice(carriedFrom)
    const points = [...base, ...after].map((p) => ({ ...p }))
    // Nothing is joined across carrying on, whatever fix arrives before this lands (afterTakeOver).
    if (base.length) {
      points[base.length - 1].pausedAfter = true
      delete points[base.length - 1].gapAfter
    }
    const starts = points.flatMap((p, i) => (p.pausedAfter && i < points.length - 1 ? [i + 1] : []))
    const records = journalRecords({ ...s, points, starts }, 0, now(), { id: mine, writer: token })
    return { records, points, upTo, same: base === read }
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
      seen = restored.db
      known = restored.db !== null
      pending = restored.stored
      confirmed = restored.stored
      written = edits
      // Once a write here has all of it, any copy left in the settings goes.
      tailEnd = Math.max(restored.points.length, 1)
    },
    claim() {
      if (!id || owned) return
      owned = true
      claiming = true
      carriedFrom = state().points.length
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
      if (!owned || claiming || !id) return
      const s = state()
      if (s.points.length - confirmed > TAIL_MAX) return
      try {
        io.keep(id, journalTail(s, confirmed, now(), { id, writer: token }))
        tailEnd = s.points.length
      } catch {
        // Best effort: the database write is still on its way.
      }
    },
    flush() {
      return run(async (): Promise<FlushResult> => {
        if (!owned || !id) return 'ok'
        const mine = id
        const s = state()
        const count = s.points.length
        const taking = claiming
        if (!taking && pending >= count && written === edits) return 'ok'
        const from = Math.min(pending, count)
        const at = edits
        pending = count
        let verdict = 'ok' as FlushResult
        let took: ReturnType<typeof takeOver> = null
        try {
          await io.transact(
            recordKey(mine),
            (raw, pages): KvChange | null => {
              const head = readHeader(raw)
              if (taking) {
                // A tail-only track (it never reached the database) is taken over as this page has it.
                took = head || known ? takeOver(mine, raw, pages) : null
                if (took) return { put: took.records }
                // Gone since it was read (saved or discarded in another window): never put back.
                if (known) {
                  verdict = 'lost'
                  return null
                }
                return { put: journalRecords(s, 0, now(), { id: mine, writer: token }) }
              }
              if (!head) verdict = known ? 'lost' : 'ok'
              else if (head.writer !== token) verdict = 'lost'
              if (verdict !== 'ok') return null
              return { put: journalRecords(s, known ? from : 0, now(), { id: mine, writer: token }) }
            },
            taking,
          )
        } catch {
          if (id !== mine) return 'ok'
          pending = Math.min(pending, from)
          return 'failed'
        }
        // Discarded or saved here while this ran, and perhaps a new one begun: nothing to note.
        if (id !== mine) return 'ok'
        if (verdict === 'lost') {
          // A tail this page kept is of a track that is gone, or another page's now.
          if (tailEnd) io.dropTail(mine, token)
          tailEnd = 0
          forget()
          return 'lost'
        }
        known = true
        lastSaved = now()
        written = Math.max(written, at)
        const taken = took as ReturnType<typeof takeOver>
        if (taking) {
          claiming = false
          if (taken && !taken.same) {
            pending = taken.points.length
            confirmed = taken.points.length
            onTakeOver(taken.points, taken.upTo)
          } else confirmed = Math.min(count, pending)
        } else {
          // Unless a change came in during the write that rewrites earlier points.
          confirmed = Math.min(count, pending)
        }
        if (tailEnd && tailEnd <= confirmed) {
          tailEnd = 0
          io.dropTail(mine)
        }
        return 'ok'
      })
    },
    saveWith(feature) {
      // As things are when the person taps: the page may forget it before the write runs.
      const mine = id
      const writer = owned && !claiming
      const wasKnown = known
      // Not this page's to write yet: only if nothing was written to it since it was read.
      const check = writer ? null : seen
      return run(async (): Promise<EndResult> => {
        if (!mine) {
          await io.transact(recordKey('-'), () => ({ features: [feature] }))
          return 'ok'
        }
        let result = 'ok' as EndResult
        await io.transact(recordKey(mine), (raw) => {
          const head = readHeader(raw)
          if (!head) result = wasKnown ? 'lost' : 'ok'
          else if (writer && head.writer !== token) result = 'lost'
          else if (check && (head.savedAt !== check.savedAt || head.count !== check.count)) result = 'changed'
          return result === 'ok' ? { features: [feature], deleteGroup: recordKey(mine) } : null
        })
        if (result !== 'changed') ended(mine)
        return result
      })
    },
    discard() {
      // As things are when the person taps: the page forgets it before the removal runs.
      const mine = id
      if (!mine) return Promise.resolve('ok' as EndResult)
      const writer = owned && !claiming
      const wasKnown = known
      const check = writer ? null : seen
      // As far as this page wrote it: if another page writes more, that isn't hidden by the mark.
      const upTo = check ? check.savedAt : lastSaved
      // This page's own: marked first, written at once, so it isn't offered again even if the removal fails.
      if (!check) io.markGone(mine, upTo)
      return run(async (): Promise<EndResult> => {
        let result = 'ok' as EndResult
        try {
          await io.transact(recordKey(mine), (raw) => {
            const head = readHeader(raw)
            if (!head) return null
            if (writer && wasKnown && head.writer !== token) result = 'lost'
            else if (check && (head.savedAt !== check.savedAt || head.count !== check.count)) result = 'changed'
            return result === 'ok' ? { deleteGroup: recordKey(mine) } : null
          })
          io.clearGone(mine)
        } catch {
          // The mark stays (or is made now): the next start removes it.
          io.markGone(mine, upTo)
        }
        if (result !== 'changed') ended(mine)
        return result
      })
    },
    reread() {
      return id ? io.readNow(id) : Promise.resolve(null)
    },
    drop() {
      forget()
      tailEnd = 0
    },
  }
}
