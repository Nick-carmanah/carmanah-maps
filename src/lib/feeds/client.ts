import { fetchWithin, serverError } from '../net'
import { dayOf, feedDayKey, feedIndexKey, isKept, parseFeedDoc, parseFeedIndex, type FeedIndex } from './format.ts'
import { sha256Hex } from '../sha256.ts'
import type { FeedSource, GetJson } from './source.ts'
import { expireDays, readDay, readDayMeta, readDays, readLatest, storedDayKeys, writeDay, writeLatest, type StoredCopy, type StoredDay } from './store.ts'

/**
 * Keeping a daily feed current on the phone (docs/daily-fire-data.md §1).
 *
 * **Our bucket first, the publisher as the fallback.** With a bucket
 * (`VITE_FEEDS_URL`, or `VITE_PACKS_URL` when that is unset), a refresh asks
 * for the feed's index.json (about 1 kB). If the newest day is the copy the
 * phone already has, that is all it costs; otherwise it fetches that day's
 * file and checks its sha256 against the index. The bucket is one host
 * (the one the offline maps come from), its copies are already checked and
 * trimmed by the daily job, and it has the days a phone missed.
 *
 * The phone goes to the publisher itself (the source's `phoneFetch`, or its
 * `fetchDirect`) when there is no bucket, when the bucket can't be reached,
 * or when the job's last check is over BUCKET_MAX_AGE_MS old: a job that has
 * stopped never leaves crews with an older picture than the publisher's own.
 * A source the phone can't fetch itself takes the bucket's copy at any age.
 * A source the phone can't fetch itself ("job only") with no bucket is not
 * set up: that is a state, not a problem to report. What comes straight from the publisher is checked the
 * same way the job checks it, and a copy that isn't believable next to the
 * one on the phone is not taken.
 *
 * A refresh that fails changes nothing: the copy on the phone stays, and is
 * shown with its age.
 */

function normalise(url: string): string {
  const u = url.trim()
  return !u ? '' : u.endsWith('/') ? u : `${u}/`
}

/** The bucket the feeds are read from: '' for none. */
export const FEEDS_URL: string = normalise(
  ((import.meta.env.VITE_FEEDS_URL as string | undefined) || (import.meta.env.VITE_PACKS_URL as string | undefined)) ?? '',
)

/** The job runs hourly; past three hours without a check from it, the publisher is asked directly. */
export const BUCKET_MAX_AGE_MS = 3 * 3600_000

/**
 * A check time further than this ahead of the phone's clock is never kept
 * as the newest index seen (`indexAt`): one job run with a wrong clock must
 * not hold a phone off later copies (heat detections have no other way in).
 */
export const INDEX_AHEAD_MAX_MS = 24 * 3600_000

/**
 * A copy the phone wouldn't take: broken, too big, or not believable. Not a
 * network failure. `plain` is what may be shown (a source's own plain
 * reason, like "BC Wildfire Service listed no fires…"); the message and its
 * cause are for the console.
 */
export class FeedRejected extends Error {
  readonly rejected = true
  constructor(
    message: string,
    readonly plain?: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

export const isRejected = (err: unknown): err is FeedRejected => (err as { rejected?: unknown } | null)?.rejected === true

export interface RefreshDeps {
  /** Bucket base URL ('' for none). */
  base?: string
  /** Within the app's time limit by default. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  now?: () => number
  /**
   * May this refresh ask the publisher itself (BC Wildfire Service) when the
   * bucket can't answer? Default true. The app's own automatic checks with
   * Live fires off say false: they go to our copy only (docs/daily-fire-data.md §1).
   */
  direct?: boolean
  /**
   * The copy on screen now, if newer than the one saved (a save the phone
   * refused): compared with, and kept, as the saved one would be.
   */
  current?: StoredCopy<unknown> | null
  /**
   * Still fetch earlier days? Asked right before each one would start
   * (default yes), so a no means one was left: a layer switched off
   * meanwhile (heat detections) starts no more of them. One already coming
   * finishes.
   */
  fillEarlierDays?: () => boolean
}

/** The newer of two copies (by when they were fetched, then last checked); either may be missing. */
export function newerCopy<D>(a: StoredCopy<D> | null | undefined, b: StoredCopy<D> | null | undefined): StoredCopy<D> | null {
  if (!a) return b ?? null
  if (!b) return a
  if (b.fetchedAt !== a.fetchedAt) return b.fetchedAt > a.fetchedAt ? b : a
  return b.checkedAt >= a.checkedAt ? b : a
}

export interface RefreshResult<D> {
  /**
   * updated: a new copy is saved; current: the one on the phone is still the
   * newest; kept: couldn't update (`problem` says why); not-set-up: a
   * job-only source with no bucket to read it from.
   */
  status: 'updated' | 'current' | 'kept' | 'not-set-up'
  copy: StoredCopy<D> | null
  /** Why it couldn't update (status 'kept'). */
  problem?: unknown
  /** The new copy couldn't be saved on the phone (full, private browsing): it is shown this session only. */
  notSaved?: unknown
  /**
   * Earlier days, fetched after the copy above is ready, so they can neither
   * delay it nor fail it: missing ones, and ones that changed in the bucket
   * since. Resolves with the days fetched (never rejects).
   */
  earlierDays: Promise<string[]>
}

type FetchImpl = NonNullable<RefreshDeps['fetch']>
const defaultFetch: FetchImpl = (url, init) => fetchWithin(url, init)

/** How a phone fetches a source itself, or null if it can't (job only, or it needs a key). */
export function phoneFetcher<D>(source: FeedSource<D, unknown>): ((get: GetJson) => Promise<D>) | null {
  if (source.phoneFetch === false) return null
  if (typeof source.phoneFetch === 'function') return source.phoneFetch
  if (source.keyEnv || !source.fetchDirect) return null
  const direct = source.fetchDirect
  return (get) => direct(get)
}

/** Can this phone get the source at all: from the bucket, or itself? */
export function feedAvailable(source: FeedSource<unknown, unknown>, base = FEEDS_URL): boolean {
  return !!base || !!phoneFetcher(source)
}

/**
 * Read an answer's bytes, at most `maxBytes`, counted as they arrive: one
 * that says it's bigger, or turns out bigger, is refused at that point.
 */
async function readCapped(res: Response, maxBytes: number, what: string): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? NaN)
  if (declared > maxBytes) {
    void res.body?.cancel().catch(() => {})
    throw new FeedRejected(`${what} is ${declared} bytes, over the ${maxBytes} this app takes`)
  }
  const over = () => new FeedRejected(`${what} is over the ${maxBytes} bytes this app takes`)
  const reader = res.body?.getReader()
  if (!reader) {
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > maxBytes) throw over()
    return bytes
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      void reader.cancel().catch(() => {})
      throw over()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/**
 * JSON or text from a publisher or the bucket, within the app's time limit
 * and `maxBytes` an answer; `who` names it in errors.
 */
export function phoneGetJson(who: string, fetchImpl: FetchImpl = defaultFetch, maxBytes = 40 * 1024 * 1024): GetJson {
  const text = async (url: string, what = 'an answer') => {
    const res = await fetchImpl(url, { cache: 'no-cache' })
    if (!res.ok) throw serverError(res, who)
    return utf8(await readCapped(res, maxBytes, what))
  }
  const json = async (url: string, what = 'an answer') => {
    const body = await text(url, what)
    try {
      return JSON.parse(body) as unknown
    } catch {
      throw new FeedRejected(`${who} sent something that isn't data`)
    }
  }
  return Object.assign(json, { text })
}

/** A copy on the phone, read back without trusting it. null if there is none or it doesn't read. */
export async function readFeed<D>(source: FeedSource<D, unknown>): Promise<StoredCopy<D> | null> {
  try {
    const stored = await readLatest<unknown>(source.id)
    if (!stored || stored.feed !== source.id || typeof stored.fetchedAt !== 'number') return null
    const data = source.parse(stored.data)
    return {
      ...stored,
      data,
      checkedAt: typeof stored.checkedAt === 'number' ? stored.checkedAt : stored.fetchedAt,
      credit: typeof stored.credit === 'string' ? stored.credit : (source.creditOf?.(data) ?? source.credit),
    }
  } catch (err) {
    console.warn(`Saved ${source.name} unreadable:`, err)
    return null
  }
}

/** The earlier days on the phone, newest first, each read back without trusting it. Loads them all: prefer feedDayList and readFeedDay. */
export async function readFeedDays<H>(source: Pick<FeedSource<unknown, H>, 'id' | 'parseHistory'>): Promise<StoredDay<H>[]> {
  const out: StoredDay<H>[] = []
  for (const d of await readDays<unknown>(source.id).catch(() => [])) {
    try {
      out.push({ ...d, data: source.parseHistory(d.data) })
    } catch {
      // A day that doesn't read is left out.
    }
  }
  return out
}

/** The days kept on the phone, newest first, without their data: cheap to list. */
export async function feedDayList(source: Pick<FeedSource, 'id'>): Promise<string[]> {
  return (await storedDayKeys(source.id).catch(() => [] as string[])).sort().reverse()
}

/** One earlier day, read back without trusting it; null if it isn't there or doesn't read. */
export async function readFeedDay<H>(source: Pick<FeedSource<unknown, H>, 'id' | 'parseHistory'>, day: string): Promise<StoredDay<H> | null> {
  try {
    const d = await readDay<unknown>(source.id, day)
    return d && d.feed === source.id ? { ...d, data: source.parseHistory(d.data) } : null
  } catch {
    return null
  }
}

/** Save a new copy as the one shown, and as its day's entry. */
async function save<D>(source: FeedSource<D, unknown>, copy: StoredCopy<D>): Promise<void> {
  await writeLatest(copy as StoredCopy)
  await writeDay({ feed: source.id, day: copy.day, fetchedAt: copy.fetchedAt, data: source.history(copy.data), ...(copy.sha256 ? { sha256: copy.sha256 } : {}) })
}

/** A day's file from the bucket, checked against the index's size and sha256, then read without trusting it. */
async function fetchDay<D>(source: FeedSource<D, unknown>, base: string, entry: FeedIndex['days'][number], fetchImpl: FetchImpl) {
  if (entry.bytes > source.maxBytes) throw new FeedRejected(`the ${entry.day} file is ${entry.bytes} bytes, over the ${source.maxBytes} this app takes`)
  // By its sha256, so no cache along the way can hand back an older copy.
  const res = await fetchImpl(`${base}${feedDayKey(source.id, entry.day)}?v=${entry.sha256.slice(0, 16)}`)
  if (!res.ok) throw serverError(res, 'The fire data server')
  const bytes = await readCapped(res, source.maxBytes, `the ${entry.day} file`)
  // The checksum of the bytes as they came, before anything reads them.
  if (sha256Hex(bytes) !== entry.sha256) throw new FeedRejected(`the ${entry.day} file didn't match its checksum`)
  if (bytes.byteLength !== entry.bytes) throw new FeedRejected(`the ${entry.day} file is ${bytes.byteLength} bytes, not the ${entry.bytes} its index says`)
  const text = utf8(bytes)
  let doc
  try {
    doc = parseFeedDoc(JSON.parse(text), source.id)
  } catch (cause) {
    throw new FeedRejected(`the ${entry.day} file is broken`, undefined, { cause })
  }
  if (doc.day !== entry.day) throw new FeedRejected(`the ${entry.day} file says it is for ${doc.day}`)
  let data: D
  try {
    data = source.parse(doc.data)
  } catch (cause) {
    throw new FeedRejected(`the ${entry.day} file's data is broken`, undefined, { cause })
  }
  return { doc, data }
}

/**
 * Earlier days from the bucket: those the phone doesn't have (it was out of
 * signal), and those that changed there since the phone took them (a day's
 * file is rewritten until the day ends: yesterday's afternoon). Each by its
 * sha256, so an unchanged day is never fetched twice. The day of the copy
 * shown is left to the refresh itself. A day the phone took from the bucket
 * is replaced only by a copy the job fetched later (the job's own clock both
 * times), so an index from before it never puts an older copy back. From an
 * index older than the phone's copy (`onlyMissing`), only days the phone
 * doesn't hold at all are fetched.
 */
async function fillDays<D>(
  source: FeedSource<D, unknown>,
  base: string,
  index: FeedIndex,
  today: string,
  shown: string | undefined,
  fetchImpl: FetchImpl,
  more: () => boolean = () => true,
  onlyMissing = false,
): Promise<string[]> {
  const have = await readDayMeta(source.id)
  const filled: string[] = []
  for (const entry of index.days) {
    if (entry.day === shown || !isKept(entry.day, today)) continue
    if (onlyMissing && have.has(entry.day)) continue
    const mine = have.get(entry.day)
    if (mine?.sha256 === entry.sha256) continue
    if (mine?.sha256 && mine.fetchedAt != null && mine.fetchedAt >= Date.parse(entry.fetchedAt)) continue
    // Asked only when a day would be fetched: an answer of no means one was left.
    if (!more()) break
    try {
      const { doc, data } = await fetchDay(source, base, entry, fetchImpl)
      await writeDay({ feed: source.id, day: entry.day, fetchedAt: Date.parse(doc.fetchedAt), data: source.history(data), sha256: entry.sha256 })
      filled.push(entry.day)
    } catch (err) {
      // Tried again at the next refresh.
      console.warn(`${source.name}: ${entry.day} not fetched:`, err)
    }
  }
  return filled
}

let running = new Map<string, { p: Promise<RefreshResult<unknown>>; direct: boolean }>()
/** Earlier-day downloads, one run per feed at a time (refresh tapped again and again doesn't stack them). */
let filling = new Map<string, Promise<unknown>>()

/**
 * Bring a feed up to date. One refresh per feed at a time: a second call
 * while one runs gets its result, unless it may ask the publisher and the
 * running one may not ("Check now" during an automatic check): it then runs
 * after it.
 */
export function refreshFeed<D>(source: FeedSource<D, unknown>, deps: RefreshDeps = {}): Promise<RefreshResult<D>> {
  const direct = deps.direct !== false
  const already = running.get(source.id)
  if (already && (already.direct || !direct)) return already.p as Promise<RefreshResult<D>>
  const after = already ? already.p.catch(() => null) : Promise.resolve(null)
  const p = after.then(() => doRefresh(source, deps)).finally(() => {
    if (running.get(source.id)?.p === p) running.delete(source.id)
  })
  running.set(source.id, { p: p as Promise<RefreshResult<unknown>>, direct })
  return p
}

/** Tests: forget refreshes in flight. */
export function resetRefreshes(): void {
  running = new Map()
  filling = new Map()
}

async function doRefresh<D>(source: FeedSource<D, unknown>, deps: RefreshDeps): Promise<RefreshResult<D>> {
  const base = deps.base ?? FEEDS_URL
  const fetchImpl = deps.fetch ?? defaultFetch
  const now = (deps.now ?? Date.now)()
  const today = dayOf(now)
  const prev = newerCopy(await readFeed(source), (deps.current as StoredCopy<D> | null | undefined) ?? null)
  // A check time kept from before that is far ahead of the clock now (a job run with a wrong clock) counts for nothing.
  const prevIndexAt = typeof prev?.indexAt === 'number' && Number.isFinite(prev.indexAt) && prev.indexAt <= now + INDEX_AHEAD_MAX_MS ? prev.indexAt : null
  /** The job's latest check this phone has read (its clock): kept with the copy this refresh keeps. */
  let seenIndexAt = prevIndexAt
  const itself = deps.direct === false ? null : phoneFetcher(source)
  const none = Promise.resolve([] as string[])
  if (!base && !itself) return { status: 'not-set-up', copy: prev, earlierDays: none }
  let problem: unknown = null
  let index: FeedIndex | null = null
  /** The index is older than the phone's copy: from it, only days the phone doesn't hold at all. */
  let olderIndex = false
  /** The copy is ready: hand it back now; earlier days and clean-up follow on their own. */
  const done = (r: Omit<RefreshResult<D>, 'earlierDays'>): RefreshResult<D> => {
    const ix = index
    const before = filling.get(source.id) ?? Promise.resolve()
    const earlierDays = before.then(async () => {
      const filled = ix && base ? await fillDays(source, base, ix, today, r.copy?.day, fetchImpl, deps.fillEarlierDays, olderIndex).catch(() => []) : []
      await expireDays(source.id, today).catch(() => [])
      return filled
    })
    filling.set(source.id, earlierDays)
    return { ...r, earlierDays }
  }
  /** Save a new copy; if the phone won't take it, it is still shown, and the result says so. */
  const saved = async (copy: StoredCopy<D>): Promise<Omit<RefreshResult<D>, 'earlierDays'>> => {
    try {
      await save(source, copy)
      return { status: 'updated', copy }
    } catch (err) {
      return { status: 'updated', copy, notSaved: err }
    }
  }

  if (base) {
    try {
      index = parseFeedIndex(await phoneGetJson('The fire data server', fetchImpl, 1024 * 1024)(`${base}${feedIndexKey(source.id)}`, 'the index'), source.id)
      const checkedAt = Date.parse(index.checkedAt)
      if (Number.isFinite(checkedAt) && checkedAt <= now + INDEX_AHEAD_MAX_MS) seenIndexAt = Math.max(seenIndexAt ?? checkedAt, checkedAt)
      const newest = index.days[0]
      if (!newest) throw new FeedRejected('the server has no copy yet')
      // Past three hours the publisher is asked instead, when this phone can ask it at all. A source it
      // can't (job only: heat detections) takes our copy however old: it is still the newest there is,
      // and it is shown with its age (the job's last check).
      if (now - checkedAt > BUCKET_MAX_AGE_MS && phoneFetcher(source)) {
        throw new FeedRejected(`the server's copy was last checked ${Math.round((now - checkedAt) / 3600_000)} h ago`)
      }
      // The phone's copy's check time, unless it is ahead of the phone's clock now (stamped while
      // the clock was fast): such a time says nothing about which is later.
      const mine = prev && prev.checkedAt <= now ? prev.checkedAt : null
      if (prev && prev.from === 'bucket' && prev.sha256 === newest.sha256) {
        // Nothing new: the copy on the phone was current when the job last checked.
        const copy = { ...prev, checkedAt: Math.min(now, Math.max(mine ?? 0, checkedAt)), ...(seenIndexAt !== null ? { indexAt: seenIndexAt } : {}) }
        const notSaved = await writeLatest(copy as StoredCopy).then(() => undefined, (err: unknown) => err)
        return done({ status: 'current', copy, ...(notSaved ? { notSaved } : {}) })
      }
      if (prev && ((mine !== null && mine > checkedAt) || (prevIndexAt !== null && checkedAt <= prevIndexAt))) {
        // The phone's copy was checked after this index was (by the phone itself, or an index the
        // server served before this one: a re-run of an old job, a cache's edge): keep its own, and
        // put back none of the earlier days it holds from this index either: they are as old as it
        // is. Days it doesn't hold at all are still taken (better than none, and the phone may be
        // out of signal by the next run). Told by the job's own clock where it can be (an index no
        // later than one this phone had already read when it kept its copy), which is right even
        // when the phone's clock is slow and its own copies are stamped too early.
        olderIndex = true
        return done({ status: 'current', copy: prev })
      }
      const { doc, data } = await fetchDay(source, base, newest, fetchImpl)
      const fetchedAt = Date.parse(doc.fetchedAt)
      // Otherwise the job's check is the latest (even of data it first fetched earlier): take its copy.
      const copy: StoredCopy<D> = {
        feed: source.id,
        day: doc.day,
        fetchedAt,
        // Never later than the phone's own clock: one that is slow mustn't make the copy look newer than it can check.
        checkedAt: Math.min(now, Math.max(fetchedAt, checkedAt)),
        from: 'bucket',
        sha256: newest.sha256,
        credit: doc.credit || (source.creditOf?.(data) ?? source.credit),
        data,
        ...(seenIndexAt !== null ? { indexAt: seenIndexAt } : {}),
      }
      return done(await saved(copy))
    } catch (err) {
      problem = err
    }
  }

  if (!itself) return done({ status: 'kept', copy: prev, problem })
  try {
    // A phone never reads more than a day file's worth from one answer, whatever the job may (maxFetchBytes).
    const getJson = phoneGetJson(source.publisher, fetchImpl, source.maxBytes)
    let data: D
    try {
      data = source.parse(await itself(getJson))
    } catch (err) {
      // Broken data from the publisher is a rejection, not a lost signal.
      throw (err as { failure?: unknown })?.failure || isRejected(err) ? err : new FeedRejected(`${source.publisher} sent broken data`, undefined, { cause: err })
    }
    const why = source.implausible(data, prev ? { data: prev.data, fetchedAt: prev.fetchedAt } : null, now)
    if (why) throw new FeedRejected(why, why)
    return done(
      await saved({
        feed: source.id,
        day: today,
        fetchedAt: now,
        checkedAt: now,
        from: 'direct',
        credit: source.creditOf?.(data) ?? source.credit,
        data,
        // Fetched after the newest index this phone has read: one served later that is no newer is older than this.
        ...(seenIndexAt !== null ? { indexAt: seenIndexAt } : {}),
      }),
    )
  } catch (err) {
    return done({ status: 'kept', copy: prev, problem: err })
  }
}
