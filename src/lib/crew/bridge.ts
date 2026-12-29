/**
 * "Share with crew": the map page's side of the join with the crew app
 * (docs/crew-app-handoff.md §16).
 *
 * The crew app serves a script of its own at the fixed root address
 * `/crew-share.js`. It defines `window.carmanahCrew` (version 1) and does
 * all the talking to the company's server; this page talks only to it. We
 * load that script once per page, after the page has started, only when the hand-off says `"crewShare": 1` and someone
 * is signed in (not `guest`), and only in the crew app's build (or the dev
 * server, where a stand-in answers: build/crew-share-dev.ts).
 *
 * Every call goes through `wrapBridge`, which puts our own CREW_CALL_MS
 * limit around it and reads its answer as untrusted data (./untrusted.ts).
 * A call that never answers, answers nonsense or throws is "not available
 * right now"; nothing here ever waits on one. Script missing, failed or too
 * slow: no sharing anywhere on the page, and nothing else changes.
 */
import { EMBEDDED } from '../embedded'
import { crewShareWanted } from './wanted'
export { crewShareWanted } from './wanted'
import { checkCrewTrack, type CrewItem, type CrewTrackShape } from './item'
import { checkCrewMark, type CrewMarkItem, type CrewMarkShape } from './mark-item'
import { isSymbolKeyShaped } from '../symbol-set'
import { cleanId, cleanText, count, field, isoTime, isRecord, listOf, opaqueKey } from './untrusted'

/** The crew app's script, at a fixed address, never one read from data. */
export const CREW_SCRIPT = '/crew-share.js'
/** The global it defines. */
export const CREW_GLOBAL = 'carmanahCrew'
/** The version of the join this page speaks. */
export const CREW_VERSION = 1
/** Our limit around every call. */
export const CREW_CALL_MS = 10_000
/** How long the script has to load and define itself. */
export const CREW_LOAD_MS = 10_000
/** The optional event on `window` when something changed. */
export const CREW_CHANGE_EVENT = 'carmanahcrewchange'

/**
 * The kinds of item this page can share and draw. A script says which it
 * takes with `kinds` on the bridge (§16.9, a proposal); a script without it
 * is one of version 1 as first agreed, and takes tracks only.
 */
export const ITEM_KINDS = ['track', 'mark'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
/** What a script without `kinds` takes. */
export const V1_KINDS: ReadonlySet<ItemKind> = new Set<ItemKind>(['track'])

/** Refusals the join defines; anything else the app says is `unavailable`. */
export const REFUSAL_CODES = ['unavailable', 'not-on-a-crew', 'too-big', 'not-allowed', 'gone', 'not-valid', 'full'] as const
export type RefusalCode = (typeof REFUSAL_CODES)[number]
/**
 * Why a call came to nothing: the app refused (one of the join's codes), it
 * didn't answer in time, its answer made no sense, or it failed some other
 * way ("broken": it threw, or rejected with something that isn't a refusal
 * of the join). Only a refusal means it was not done; the other three leave
 * it not known.
 */
export type CrewProblem = RefusalCode | 'no-answer' | 'nonsense' | 'broken'

/** Longest wording of the app's we show. */
export const MESSAGE_MAX = 240
export const LABEL_MAX = 48
export const AUDIENCE_MAX = 120
/** Most headers of list() and waiting() we read. */
export const LIST_MAX = 1000

/** Our own words when the app gave none. */
const OWN_WORDS: Record<CrewProblem, string> = {
  unavailable: 'Sharing isn’t available right now.',
  'not-on-a-crew': 'You aren’t on a crew in the crew app, so there is no one to share with.',
  'too-big': 'This is too big to share.',
  'not-allowed': 'The crew app doesn’t allow this.',
  gone: 'That isn’t there any more.',
  'not-valid': 'The crew app couldn’t take this.',
  full: 'The crew app has no room for more right now.',
  'no-answer': 'The crew app didn’t answer. Try again in a moment.',
  nonsense: 'The crew app’s answer couldn’t be read.',
  broken: 'The crew app’s script ran into a problem.',
}

export class CrewError extends Error {
  readonly code: CrewProblem
  /** The app's own wording, as text, when it gave one. */
  readonly fromApp: boolean
  constructor(code: CrewProblem, appMessage?: string) {
    super(appMessage ?? OWN_WORDS[code])
    this.name = 'CrewError'
    this.code = code
    this.fromApp = appMessage !== undefined
  }
}

export function crewProblem(err: unknown): CrewProblem {
  return err instanceof CrewError ? err.code : 'broken'
}

/** Not done, for sure: the app refused. Anything else (silence, nonsense, a fault) leaves it not known. */
export function wasRefused(problem: CrewProblem): problem is RefusalCode {
  return (REFUSAL_CODES as readonly string[]).includes(problem)
}

export interface CrewStatus {
  canShare: boolean
  /** The app's wording when canShare is false. */
  why?: string
  /** The app's wording for who will see a share ("everyone on K00000"). */
  audience?: string
  /** Opaque: compared, never read into; kept only in this person's own share notes. Null if the app gave none. */
  crewKey: string | null
  asOf: number | null
  /** Things this person saved in the crew app that haven't been sent yet (every kind). */
  appWaiting: number
  /** The app's own note on when what waits will be sent, shown beside the list's time. */
  syncNote?: string
}

export interface CrewListItem {
  id: string
  /** 'track' or 'mark'; others are kept open for later and not drawn. */
  kind: string
  /** A mark's type, from its header: a symbol key, or '' for a plain pin (and for anything that isn't a mark). */
  symbol?: string
  by: { label: string; key: string; me: boolean }
  sharedAt: number | null
  madeAt: number | null
  state: string
}

export interface CrewList {
  asOf: number | null
  /** False: the app's copy on the phone, from `asOf`. */
  fromServer: boolean
  crewKey: string | null
  items: CrewListItem[]
  /** Headers left out: unreadable, or past LIST_MAX. */
  skipped: number
}

export type CrewBody = { id: string; kind: 'track'; track: CrewTrackShape } | { id: string; kind: 'mark'; mark: CrewMarkShape }

/** One `share(item)`: a track (item.ts) or a mark (mark-item.ts). */
export type ShareItem = CrewItem | CrewMarkItem

export interface WaitingEntry {
  id: string
  kind: string
  action: 'share' | 'remove'
  since: number | null
}

/** What the app holds to send. `complete` is false when an entry couldn't be read or the list was cut off:
 * then only what is in it can be trusted, never that something isn't. */
export interface WaitingList {
  entries: WaitingEntry[]
  complete: boolean
}

export interface ShareAnswer {
  id: string
  state: 'waiting' | 'sent'
}

export interface RemoveAnswer {
  id: string
  state: 'waiting' | 'removed'
}

/** The bridge as this page uses it: every call limited in time and checked. */
export interface CrewBridge {
  /** The kinds the script takes: from its `kinds`, or tracks only for a script without it. */
  kinds: ReadonlySet<ItemKind>
  status(): Promise<CrewStatus>
  share(item: ShareItem): Promise<ShareAnswer>
  list(): Promise<CrewList>
  get(id: string): Promise<CrewBody>
  remove(id: string): Promise<RemoveAnswer>
  waiting(): Promise<WaitingList>
  /** The app's change event, if it sends one. Returns a way to stop listening. */
  onChange(listener: () => void): () => void
}

const METHODS = ['status', 'share', 'list', 'get', 'remove', 'waiting'] as const

/** A refusal, read from whatever the call rejected with. */
export function refusal(reason: unknown): CrewError {
  const code = field(reason, 'code')
  // Only a refusal of the join's carries the app's wording, and only it means
  // "not done". Anything else thrown or rejected (a script's own error,
  // "x is undefined") is a fault: not for a crew member to read, and not known
  // to have failed.
  if (!(REFUSAL_CODES as readonly unknown[]).includes(code)) return new CrewError('broken')
  return new CrewError(code as RefusalCode, cleanText(field(reason, 'message'), MESSAGE_MAX))
}

interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * Call `method` on the bridge, with our limit: resolves with `read(answer)`,
 * or rejects with a CrewError. Never throws, never waits longer than limitMs.
 */
function limited<T>(
  bridge: Record<string, unknown>,
  method: (typeof METHODS)[number],
  args: unknown[],
  read: (answer: unknown) => T,
  limitMs: number,
  timers: Timers,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      timers.clearTimeout(timer)
      fn()
    }
    const timer = timers.setTimeout(() => finish(() => reject(new CrewError('no-answer'))), limitMs)
    let pending: unknown
    try {
      const fn = field(bridge, method)
      if (typeof fn !== 'function') throw new Error('no such call')
      pending = (fn as (...a: unknown[]) => unknown).apply(bridge, args)
    } catch (err) {
      finish(() => reject(refusal(err)))
      return
    }
    let answer: Promise<unknown>
    try {
      answer = Promise.resolve(pending)
    } catch {
      finish(() => reject(new CrewError('nonsense')))
      return
    }
    answer.then(
      (value) =>
        finish(() => {
          let out: T
          try {
            out = read(value)
          } catch {
            reject(new CrewError('nonsense'))
            return
          }
          resolve(out)
        }),
      (reason) => finish(() => reject(refusal(reason))),
    )
  })
}

// ---- Reading each answer ----

export function readStatus(value: unknown, now = Date.now()): CrewStatus {
  const canShare = field(value, 'canShare')
  if (typeof canShare !== 'boolean') throw new Error('status: canShare')
  return {
    canShare,
    ...(canShare ? {} : { why: cleanText(field(value, 'why'), MESSAGE_MAX) }),
    audience: cleanText(field(value, 'audience'), AUDIENCE_MAX),
    crewKey: opaqueKey(field(value, 'crewKey')) ?? null,
    asOf: isoTime(field(value, 'asOf'), now),
    appWaiting: count(field(value, 'appWaiting'), 999),
    syncNote: cleanText(field(value, 'syncNote'), MESSAGE_MAX),
  }
}

function readListItem(value: unknown, now: number): CrewListItem | null {
  const id = cleanId(field(value, 'id'))
  const kind = cleanId(field(value, 'kind'))
  const by = field(value, 'by')
  const key = opaqueKey(field(by, 'key'))
  if (!id || !kind || !key) return null
  const symbol = field(value, 'symbol')
  return {
    id,
    kind,
    symbol: kind === 'mark' && typeof symbol === 'string' && isSymbolKeyShaped(symbol) ? symbol : '',
    by: {
      label: cleanText(field(by, 'label'), LABEL_MAX) ?? 'A crew-mate',
      key,
      me: field(by, 'me') === true,
    },
    sharedAt: isoTime(field(value, 'sharedAt'), now),
    madeAt: isoTime(field(value, 'madeAt'), now),
    state: cleanId(field(value, 'state')) ?? '',
  }
}

export function readList(value: unknown, now = Date.now()): CrewList {
  if (!isRecord(value)) throw new Error('list: not an object')
  const list = listOf(field(value, 'items'), LIST_MAX)
  if (!list) throw new Error('list: items')
  const items: CrewListItem[] = []
  const seen = new Set<string>()
  let skipped = list.more
  for (const raw of list.items) {
    const item = readListItem(raw, now)
    if (!item || seen.has(item.id)) {
      skipped++
      continue
    }
    seen.add(item.id)
    items.push(item)
  }
  return {
    asOf: isoTime(field(value, 'asOf'), now),
    fromServer: field(value, 'fromServer') === true,
    crewKey: opaqueKey(field(value, 'crewKey')) ?? null,
    items,
    skipped,
  }
}

function readBody(id: string, value: unknown, now: number, kinds: ReadonlySet<ItemKind>): CrewBody {
  if (field(value, 'id') !== id) throw new Error('get: another id')
  const kind = field(value, 'kind')
  if (kind === 'track') return { id, kind: 'track', track: checkCrewTrack(field(value, 'geojson'), now) }
  // A mark only from a script that says it takes them.
  if (kind === 'mark' && kinds.has('mark')) return { id, kind: 'mark', mark: checkCrewMark(field(value, 'geojson'), now) }
  throw new Error('get: not a kind this page draws')
}

/**
 * The kinds a script takes, from its `kinds`: a list holding 'track',
 * 'mark' or both. Without it (a script of version 1 as first agreed):
 * tracks only. Anything unreadable there: tracks only too, never more.
 */
export function readKinds(raw: unknown): ReadonlySet<ItemKind> {
  if (!isRecord(raw) && typeof raw !== 'function') return V1_KINDS
  let value: unknown
  try {
    value = Object.prototype.hasOwnProperty.call(raw, 'kinds') ? (raw as Record<string, unknown>).kinds : undefined
  } catch {
    return V1_KINDS
  }
  if (value === undefined) return V1_KINDS
  const list = listOf(value, 16)
  if (!list) return V1_KINDS
  const out = new Set<ItemKind>()
  for (const k of list.items) if ((ITEM_KINDS as readonly unknown[]).includes(k)) out.add(k as ItemKind)
  return out.size ? out : V1_KINDS
}

function readWaiting(value: unknown, now: number): WaitingList {
  const list = listOf(value, LIST_MAX)
  if (!list) throw new Error('waiting: not a list')
  const entries: WaitingEntry[] = []
  let complete = list.more === 0
  for (const raw of list.items) {
    const id = cleanId(field(raw, 'id'))
    const action = field(raw, 'action')
    if (!id || (action !== 'share' && action !== 'remove')) {
      complete = false
      continue
    }
    entries.push({ id, kind: cleanId(field(raw, 'kind')) ?? '', action, since: isoTime(field(raw, 'since'), now) })
  }
  return { entries, complete }
}

function readAnswer<S extends string>(id: string, value: unknown, states: readonly S[]): { id: string; state: S } {
  const state = field(value, 'state')
  if (field(value, 'id') !== id || !(states as readonly unknown[]).includes(state)) throw new Error('not this answer')
  return { id, state: state as S }
}

/**
 * The bridge the script defined, as this page uses it, or null if it isn't
 * one we can talk to: not an object, another version, a call missing.
 */
export function wrapBridge(
  raw: unknown,
  win: Pick<Window, 'addEventListener' | 'removeEventListener'> | null = typeof window === 'undefined' ? null : window,
  limitMs = CREW_CALL_MS,
  timers: Timers = realTimers,
): CrewBridge | null {
  try {
    if ((typeof raw !== 'object' && typeof raw !== 'function') || raw === null) return null
    const bridge = raw as Record<string, unknown>
    if (field(bridge, 'version') !== CREW_VERSION) return null
    for (const m of METHODS) if (typeof field(bridge, m) !== 'function') return null
    const call = <T>(m: (typeof METHODS)[number], args: unknown[], read: (v: unknown) => T) =>
      limited(bridge, m, args, read, limitMs, timers)
    // Read once: what the script takes doesn't change while the page is open.
    const kinds = readKinds(bridge)
    return {
      kinds,
      status: () => call('status', [], (v) => readStatus(v)),
      // A copy: nothing the script does to it can change ours. A kind the script doesn't take is never handed to it.
      share: (item) =>
        item.kind !== 'mark' || kinds.has('mark')
          ? call('share', [JSON.parse(JSON.stringify(item))], (v) => readAnswer(item.id, v, ['waiting', 'sent'] as const))
          : Promise.reject(new CrewError('not-valid', 'The crew app on this phone can’t take this kind yet.')),
      list: () => call('list', [], (v) => readList(v)),
      get: (id) => call('get', [id], (v) => readBody(id, v, Date.now(), kinds)),
      remove: (id) => call('remove', [id], (v) => readAnswer(id, v, ['waiting', 'removed'] as const)),
      waiting: () => call('waiting', [], (v) => readWaiting(v, Date.now())),
      onChange(listener) {
        if (!win) return () => {}
        const handler = () => {
          try {
            listener()
          } catch {
            // ours to handle; never the app's
          }
        }
        win.addEventListener(CREW_CHANGE_EVENT, handler)
        return () => win.removeEventListener(CREW_CHANGE_EVENT, handler)
      },
    }
  } catch {
    return null
  }
}

// ---- Loading the script ----

export interface LoadOptions {
  doc?: Document
  win?: Window & Record<string, unknown>
  loadMs?: number
  limitMs?: number
}

/**
 * Add `<script src="/crew-share.js">` to the page and wait for it to define
 * the bridge: the bridge, or null after CREW_LOAD_MS, a failed load, or a
 * script that defined nothing we can use. Never throws.
 */
export function loadCrewScript({ doc = document, win = window as unknown as Window & Record<string, unknown>, loadMs = CREW_LOAD_MS, limitMs = CREW_CALL_MS }: LoadOptions = {}): Promise<CrewBridge | null> {
  return new Promise((resolve) => {
    let done = false
    const finish = (bridge: CrewBridge | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(bridge)
    }
    // Too slow is the same as missing, for the life of the page.
    const timer = setTimeout(() => finish(null), loadMs)
    try {
      const script = doc.createElement('script')
      script.src = CREW_SCRIPT
      script.async = true
      script.onload = () => finish(wrapBridge(field(win, CREW_GLOBAL) ?? readGlobal(win), win, limitMs))
      script.onerror = () => finish(null)
      doc.head.appendChild(script)
    } catch {
      finish(null)
    }
  })
}

/** `window.carmanahCrew`, which a script defines on the window (not always an own property in every engine). */
function readGlobal(win: Record<string, unknown>): unknown {
  try {
    return win[CREW_GLOBAL]
  } catch {
    return undefined
  }
}

let loading: Promise<CrewBridge | null> | null = null

/** The bridge for this page: loaded once, kept for the life of the page; null when there is no sharing. */
export function crewBridge(): Promise<CrewBridge | null> {
  // The website build: never, and the loader isn't even in it (this folds to `return` at build time).
  if (!EMBEDDED && !import.meta.env.DEV) return Promise.resolve(null)
  loading ??= crewShareWanted() && typeof document !== 'undefined' ? loadCrewScript() : Promise.resolve(null)
  return loading
}

/** For tests: forget the page's bridge. */
export function forgetCrewBridge(): void {
  loading = null
}
