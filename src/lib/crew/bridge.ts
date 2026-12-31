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
import { checkCrewMark, isMarkType, type CrewMarkItem, type CrewMarkShape } from './mark-item'
import { CONDITIONS, hasCondition, type Condition, type CrewChangeItem } from './condition'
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
 * The kinds of item the join names (§16.9, a proposal). `status()` says which
 * this script takes (`kinds`); an answer without it is from a script of
 * version 1 as first agreed, which takes tracks only. A new kind is a new
 * entry in the join, never free text.
 */
export const ITEM_KINDS = ['track', 'mark'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
/** What a script whose status() doesn't say takes. */
export const V1_KINDS: ReadonlySet<ItemKind> = new Set<ItemKind>(['track'])
/** Most items in one shareMany() (§16.9). */
export const BATCH_MAX = 100

/** Refusals the join defines; anything else the app says is `unavailable`. */
export const REFUSAL_CODES = ['unavailable', 'not-on-a-crew', 'too-big', 'not-allowed', 'gone', 'not-valid', 'full', 'nothing-to-replace', 'crew-changed'] as const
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
  'nothing-to-replace': 'What this replaces isn’t shared any more.',
  'crew-changed': 'The crew app is on another deployment now, so nothing was sent.',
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
  /** The kinds this script takes (`kinds`), tracks only when it doesn't say. */
  kinds: ReadonlySet<ItemKind>
  /**
   * The mark types this script takes (`markTypes`, keys of the join's fixed
   * list that this page knows too). The page offers, counts and sends only
   * these. None given: none (anything else could be refused in bulk).
   */
  markTypes: ReadonlySet<string>
  /**
   * Every type the script says it takes, as it named them, this page's or
   * not (a type newer than this page too): what a list asks for when some
   * of the Crew layer's switches are off. Null when it named none.
   */
  markTypesNamed: readonly string[] | null
}

export interface CrewListItem {
  id: string
  /** 'track' or 'mark'; others are kept open for later and not drawn. */
  kind: string
  /** A mark's type, from its entry's `type` (one of MARK_TYPES), or '' for one this page doesn't know and for anything that isn't a mark. */
  symbol?: string
  /** A danger tree's condition as the crew sees it (§16.9), with the newest change's who and when; undefined for other kinds. */
  condition?: CrewCondition
  /** The crew app says this person may change its condition (danger ↔ safe). */
  canChange?: boolean
  /**
   * `left`: no name and no key to go by: `by: { left: true }` (the name is no
   * longer available at all), or a mark that came without a usable key. Never
   * this person's own. `noName`: no name to show (said as "no name given").
   */
  by: { label: string; key: string; me: boolean; left?: boolean; noName?: boolean }
  sharedAt: number | null
  madeAt: number | null
  state: string
  /**
   * A mark's body, whole in its entry (§16.9 item 9: `geojson`, the mark's
   * Feature as shared), read as a get() answer would be; undefined when it
   * can't be read. The page never asks get() for a mark.
   */
  mark?: CrewMarkShape
  /** A mark entry with no body at all: a script that lists marks the old way (headers only). Nothing of it is drawn. */
  bodyless?: true
  /** A mark's type as the list named it (one this page doesn't know too, drawn as a plain pin). */
  type?: string
  /** A mark's new version: the id of the version it replaced (§16.9). In one run the newer is kept, the one it names dropped. */
  replaces?: string
}

/** What the page asks of list() (§16.9 item 9, agreed): the kinds and mark types it wants; a run's later pages ask with `next` alone. */
export interface ListAsk {
  kinds?: string[]
  markTypes?: string[]
  next?: string
}

export interface CrewList {
  asOf: number | null
  /** False: the app's copy on the phone, from `asOf`. */
  fromServer: boolean
  crewKey: string | null
  items: CrewListItem[]
  /** Headers left out: unreadable, or past LIST_MAX. */
  skipped: number
  /** Of those, past LIST_MAX: the list was longer than the page reads (said on screen). */
  cut: number
  /** More of the list: handed back as `next` for the following page. None: this was the last page. */
  next?: string
  /** A `next` came that the page can't read (not a text, empty, or over NEXT_MAX): this page is broken, never the last. */
  nextUnreadable?: true
  /** What the run that gave this list asked for (session.ts joinPages): its absence proves something only about that. */
  asked?: ListAsk
  /** Which run gave it, in the order asked (session.ts): tells two runs apart when `asOf` can't. */
  runSeq?: number
}

/** The longest `next` the page reads (§16.9 item 9). */
export const NEXT_MAX = 1024

/** A tree's condition, from the list: the state the crew sees (the newest change's), and that change's who and when. */
export interface CrewCondition {
  state: Condition
  /** Who made the standing change, as the app names them; undefined with no change yet or no name given. */
  by?: string
  /** The standing change came as `by: { left: true }`: its maker's name is no longer available. Worded as "no name given". */
  byLeft?: boolean
  /** When the newest change was made, and stored. */
  madeAt: number | null
  storedAt: number | null
}

export type CrewBody = { id: string; kind: 'track'; track: CrewTrackShape } | { id: string; kind: 'mark'; mark: CrewMarkShape }

/**
 * One `share(item)`: a track (item.ts), a mark (mark-item.ts), or a change of
 * a tree's condition (condition.ts), naming the deployment it is meant for
 * (§16.9 item 10): the `crewKey` the person's confirm showed. The page never
 * writes without one (forDeployment()).
 */
export type ShareItem = (CrewItem | CrewMarkItem | CrewChangeItem) & { crewKey: string }

/** An item for the deployment it is meant for (§16.9 item 10). */
export function forDeployment<T extends CrewItem | CrewMarkItem | CrewChangeItem>(item: T, crewKey: string): T & { crewKey: string } {
  return { ...item, crewKey }
}

export interface WaitingEntry {
  id: string
  kind: string
  action: 'share' | 'remove'
  since: number | null
  /**
   * A share the crew app refused after it took it, or a held take-off refused when it was carried out: one of the join's
   * codes and its words. It stays until the page calls remove(id).
   */
  refused?: { code: RefusalCode; message: string }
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

/** One item's outcome in a shareMany(): taken (as share() answers), refused with a code and words, or not answered. */
export type BatchOutcome = ShareAnswer | { id: string; refused: CrewError } | { id: string; unknown: true }

export interface RemoveAnswer {
  id: string
  state: 'waiting' | 'removed'
}

/** The bridge as this page uses it: every call limited in time and checked. */
export interface CrewBridge {
  status(): Promise<CrewStatus>
  share(item: ShareItem): Promise<ShareAnswer>
  /** Up to BATCH_MAX items in one call, each with its own outcome; only from a script that has it (§16.9). */
  shareMany?: (items: ShareItem[]) => Promise<BatchOutcome[]>
  /** One page of the list (§16.9 item 9). A script of version 1 takes no argument and answers the whole list at once. */
  list(ask?: ListAsk): Promise<CrewList>
  /** A track's body. Never asked for a mark: a mark comes whole in the list. */
  get(id: string): Promise<CrewBody>
  remove(id: string): Promise<RemoveAnswer>
  waiting(): Promise<WaitingList>
  /** The app's change event, if it sends one. Returns a way to stop listening. */
  onChange(listener: () => void): () => void
}

const METHODS = ['status', 'share', 'list', 'get', 'remove', 'waiting'] as const
/** Calls a script may have besides the six (§16.9). */
type Method = (typeof METHODS)[number] | 'shareMany'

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
  method: Method,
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
    kinds: readKinds(field(value, 'kinds')),
    markTypes: readMarkTypes(field(value, 'markTypes')),
    markTypesNamed: readTypesNamed(field(value, 'markTypes')),
  }
}

/** The mark types a script says it takes: keys of the join's list this page knows; anything else is left out. Missing or unreadable: none. */
export function readMarkTypes(value: unknown): ReadonlySet<string> {
  const list = listOf(value, 500)
  const out = new Set<string>()
  for (const k of list?.items ?? []) if (isMarkType(k)) out.add(k)
  return out
}

/** The types a script names as it named them (ids only, 500 at most), known to this page or not; null when it names none. */
export function readTypesNamed(value: unknown): readonly string[] | null {
  const list = listOf(value, 500)
  if (!list) return null
  const out: string[] = []
  for (const k of list.items) {
    const id = cleanId(k)
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Who shared or changed something when no name comes with it: none given, or
 * `by: { left: true }`, which the crew app sends when the name is no longer
 * available at all. Never worded as "no longer on the crew": someone who has
 * only come off the crew keeps their name.
 */
export const NO_NAME_LABEL = 'A crew-mate (no name given)'
/** The look (colour) all marks with no name and no key share. */
export const LEFT_KEY = '~left'

function readListItem(value: unknown, now: number): CrewListItem | null {
  const id = cleanId(field(value, 'id'))
  const kind = cleanId(field(value, 'kind'))
  const by = field(value, 'by')
  // A maker whose name is no longer available comes with no name and no key (§16.9): kept, as such.
  const left = field(by, 'left') === true
  const given = opaqueKey(field(by, 'key'))
  // A mark never vanishes for a missing or unreadable `by`: shown as no name given, never as this person's own. A track as first agreed.
  const key = given ?? (left || kind === 'mark' ? LEFT_KEY : undefined)
  if (!id || !kind || !key) return null
  const type = field(value, 'type')
  const symbol = kind === 'mark' && isMarkType(type) ? type : ''
  // The type as the list named it, a type this page doesn't know too (drawn as a plain pin), so the page can ask for it again.
  const named = kind === 'mark' ? cleanId(type) : undefined
  // A mark comes whole: its body read as a get() answer would be. None at all: listed the old way.
  let body: { mark?: CrewMarkShape; bodyless?: true } = {}
  if (kind === 'mark') {
    const geojson = field(value, 'geojson')
    if (geojson === undefined) body = { bodyless: true }
    else {
      try {
        body = { mark: checkCrewMark(geojson, now) }
      } catch {
        // Unreadable: listed, never drawn.
      }
    }
  }
  return {
    id,
    kind,
    symbol,
    ...(named ? { type: named } : {}),
    ...(kind === 'mark' && cleanId(field(value, 'replaces')) ? { replaces: cleanId(field(value, 'replaces'))! } : {}),
    ...body,
    ...(hasCondition(symbol) ? { condition: readCondition(value, now), canChange: field(value, 'canChange') === true } : {}),
    by: byOf(by, left || !given, key),
    sharedAt: isoTime(field(value, 'sharedAt'), now),
    madeAt: isoTime(field(value, 'madeAt'), now),
    state: cleanId(field(value, 'state')) ?? '',
  }
}

/** Changes of one tree read at most; a longer list reads as danger (its last change isn't read). */
export const CHANGES_MAX = 500

/**
 * A tree's condition from its list entry. The standing change is the last
 * one in `changes`, in the script's order (§16.9): the page never picks one
 * by a clock. The tree reads safe only when `condition` says "safe" and that
 * last change says "safe" too, with who and when; anything else (no change,
 * a last change that says danger, one that can't be read, a list of changes
 * longer than the page reads) is danger: a tree never reads safe on a guess.
 */
function readCondition(value: unknown, now: number): CrewCondition {
  const said = field(value, 'condition')
  const changes = listOf(field(value, 'changes'), CHANGES_MAX)
  const raw = changes && changes.more === 0 && changes.items.length ? changes.items[changes.items.length - 1] : undefined
  const lastState = field(raw, 'state')
  const last = (CONDITIONS as readonly unknown[]).includes(lastState) ? (lastState as Condition) : null
  const state: Condition = said === 'safe' && last === 'safe' ? 'safe' : 'danger'
  // Who and when only from the change that made it what it is now.
  if (!raw || last !== state) return { state, madeAt: null, storedAt: null }
  const by = field(raw, 'by')
  const left = field(by, 'left') === true
  const label = left ? undefined : cleanText(field(by, 'label'), LABEL_MAX)
  return {
    state,
    ...(label ? { by: label } : {}),
    ...(left ? { byLeft: true } : {}),
    madeAt: isoTime(field(raw, 'madeAt'), now),
    storedAt: isoTime(field(raw, 'storedAt'), now),
  }
}


/**
 * Who, as the list says: their name as text, or "no name given" (never
 * empty, never guessed). `nameless`: `left: true`, or a mark with no usable
 * key: never this person's own, and no name shown.
 */
function byOf(by: unknown, nameless: boolean, key: string): CrewListItem['by'] {
  const label = nameless ? undefined : cleanText(field(by, 'label'), LABEL_MAX)
  return {
    label: label ?? (nameless ? NO_NAME_LABEL : 'A crew-mate'),
    key,
    me: !nameless && field(by, 'me') === true,
    ...(nameless ? { left: true } : {}),
    ...(label ? {} : { noName: true }),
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
  // `next` absent (or null): the last page. Present and not a readable text of up to NEXT_MAX: the page is broken, never the last.
  const rawNext = field(value, 'next')
  const next = opaqueKey(rawNext, NEXT_MAX)
  const nextUnreadable = rawNext !== undefined && rawNext !== null && next === undefined
  return {
    asOf: isoTime(field(value, 'asOf'), now),
    fromServer: field(value, 'fromServer') === true,
    crewKey: opaqueKey(field(value, 'crewKey')) ?? null,
    items,
    skipped,
    cut: list.more,
    ...(next ? { next } : {}),
    ...(nextUnreadable ? { nextUnreadable: true as const } : {}),
  }
}

function readBody(id: string, value: unknown, now: number): CrewBody {
  if (field(value, 'id') !== id) throw new Error('get: another id')
  const kind = field(value, 'kind')
  if (kind === 'track') return { id, kind: 'track', track: checkCrewTrack(field(value, 'geojson'), now) }
  if (kind === 'mark') return { id, kind: 'mark', mark: checkCrewMark(field(value, 'geojson'), now) }
  throw new Error('get: not a kind this page draws')
}

/**
 * The kinds a script takes, from status()'s `kinds`: a list naming 'track',
 * 'mark' or both. Without it (a script of version 1 as first agreed): tracks
 * only. Anything unreadable there: tracks only too, never more.
 */
export function readKinds(value: unknown): ReadonlySet<ItemKind> {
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
    // A share refused after the app took it, or a held take-off refused when it was carried out (§16.9 item 6): the code
    // (one of the join's) and words, kept until the page calls remove(id).
    const outcome = field(raw, 'refused')
    const code = field(outcome, 'code')
    const refused =
      (REFUSAL_CODES as readonly unknown[]).includes(code)
        ? { code: code as RefusalCode, message: cleanText(field(outcome, 'message'), MESSAGE_MAX) ?? OWN_WORDS[code as RefusalCode] }
        : undefined
    entries.push({ id, kind: cleanId(field(raw, 'kind')) ?? '', action, since: isoTime(field(raw, 'since'), now), ...(refused ? { refused } : {}) })
  }
  return { entries, complete }
}

/** A shareMany() answer: one outcome per item asked, in the items' order; an item the answer leaves out is not known. */
function readBatch(items: readonly ShareItem[], value: unknown): BatchOutcome[] {
  const list = listOf(value, BATCH_MAX * 2)
  if (!list) throw new Error('shareMany: not a list')
  const byId = new Map<string, unknown>()
  for (const raw of list.items) {
    const id = cleanId(field(raw, 'id'))
    if (id && !byId.has(id)) byId.set(id, raw)
  }
  return items.map((item): BatchOutcome => {
    const raw = byId.get(item.id)
    if (raw === undefined) return { id: item.id, unknown: true }
    const state = field(raw, 'state')
    if (state === 'waiting' || state === 'sent') return { id: item.id, state }
    const refused = field(raw, 'refused')
    if ((REFUSAL_CODES as readonly unknown[]).includes(field(refused, 'code'))) return { id: item.id, refused: refusal(refused) }
    return { id: item.id, unknown: true }
  })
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
    const call = <T>(m: Method, args: unknown[], read: (v: unknown) => T) =>
      limited(bridge, m, args, read, limitMs, timers)
    const many = typeof field(bridge, 'shareMany') === 'function'
    return {
      status: () => call('status', [], (v) => readStatus(v)),
      // A copy: nothing the script does to it can change ours.
      share: (item) => call('share', [JSON.parse(JSON.stringify(item))], (v) => readAnswer(item.id, v, ['waiting', 'sent'] as const)),
      ...(many
        ? {
            shareMany: (items: ShareItem[]) =>
              items.length > BATCH_MAX
                ? Promise.reject(new CrewError('broken'))
                : call('shareMany', [JSON.parse(JSON.stringify(items))], (v) => readBatch(items, v)),
          }
        : {}),
      // The ask as a copy: nothing the script does to it can change ours.
      list: (ask) => call('list', ask ? [JSON.parse(JSON.stringify(ask))] : [], (v) => readList(v)),
      get: (id) => call('get', [id], (v) => readBody(id, v, Date.now())),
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
