/**
 * Sharing with the crew while the map page is open: what the crew app last
 * said, this person's shares, and the crew-mates' tracks being drawn.
 * No React and no map here, so every rule is tested on its own
 * (test/crew-share.test.ts, test/crew-share-states.test.ts,
 * test/crew-share-proof.test.ts); useCrew (src/hooks/useCrew.ts) shows it.
 *
 * The rules of the join (docs/crew-app-handoff.md §16):
 *  - Every call has our 10 s limit (bridge.ts); silence is "not available
 *    right now", and nothing waits on it.
 *  - Each call is asked at most once at a time and no more often than its
 *    pace: list() once a minute, status() and waiting() once every 5 s.
 *    A second ask inside the pace is answered when it is up. So a script
 *    that sends its change event from inside a call, or before every
 *    answer, can't make the page spin.
 *  - get() only for crew-mates' tracks about to be drawn, one at a time,
 *    newest first, no more than the map draws. One that can't be had is
 *    asked for again on a newer list and on the change event no sooner than
 *    30 s after (an ask inside that wait is kept for when it is up), and at
 *    once when the phone finds signal. One that never answers is passed over
 *    for the round, not waited on.
 *  - When crewKey changes (another deployment, another person) everything
 *    drawn is dropped and the list asked for again. A missing crewKey is
 *    not a change.
 *  - Asked again when the sheet or the layer opens, when the phone finds
 *    signal, when the page comes back into view, and on the app's change
 *    event. Nothing else polls.
 *  - Other people's tracks live in this object's memory only.
 *
 * What the screens say about a share is only what is known (shares.ts,
 * ShareState): "Shared" once share() answered sent or a fresh list from the
 * server has it as sent. Only one of the join's refusals means "not done";
 * silence, nonsense and faults leave it not confirmed. A note being stopped
 * goes when remove() answered removed or gone, or a list proves it gone:
 * from the server, whole, asked after the note last changed, for the
 * deployment it was shared on, with the app's queue known not to hold it.
 * After a confirmed Stop nothing says "Shared" until a list asked
 * afterwards does.
 */
import type { UserFeature } from '../features'
import {
  CrewError,
  crewProblem,
  wasRefused,
  type CrewBridge,
  type CrewList,
  type CrewListItem,
  type CrewStatus,
  type ItemKind,
  type WaitingList,
} from './bridge'
import { buildTrackItem, trackFingerprint, trackShareProblem, type CrewTrackShape } from './item'
import { buildMarkItem, isMark, markFingerprint, markShareProblem, markSymbol, type CrewMarkShape } from './mark-item'
import {
  isMarkKind,
  KEEP_SHARING_NEW_MARKS,
  keptShared,
  kindOf,
  markKind,
  memoryKindStore,
  TRACK_KIND,
  type KindSettings,
  type KindStore,
} from './kinds'
import type { ShareRecord, ShareState, ShareStore } from './shares'
import { crewStyles, type CrewStyle } from './styles'
import { isImportedIcon } from '../symbol-set'

/** list() at most this often. */
export const LIST_EVERY_MS = 60_000
/** status() and waiting() at most this often each. */
export const STATUS_EVERY_MS = 5_000
/** A crew-mate's track that couldn't be had is asked for again no sooner than this. */
export const RETRY_BODY_MS = 30_000
/** get()s that never answer in a row before the round stops: the app has gone quiet. */
export const SILENT_IN_A_ROW = 3
/** Crew-mates' tracks drawn at most, newest first. */
export const MAX_DRAWN = 100
/** Positions drawn at most, all crew tracks together. */
export const MAX_DRAWN_POSITIONS = 300_000
/** Crew-mates' marks drawn at most, newest first. */
export const MAX_DRAWN_MARKS = 500

/** Said after the crew app's own words when it has no room for another share ("full"). */
export const FULL_WAY_OUT = 'To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you.'

export interface DrawnTrack {
  item: CrewListItem
  track: CrewTrackShape
  style: CrewStyle
}

/** A crew-mate's mark on the map: its own symbol, in the person's colour ring. */
export interface DrawnMark {
  item: CrewListItem
  mark: CrewMarkShape
  style: CrewStyle
}

/** Live: the crew has it, or may, or is about to. */
const LIVE: readonly ShareState[] = ['sending', 'waiting', 'sent']
const isLive = (r: ShareRecord) => LIVE.includes(r.state)
/** A share note's item: a mark's, or a track's (every note from before marks could be shared). */
const recordIsMark = (r: ShareRecord) => r.kind === 'mark'

/** A share this page stopped, confirmed: said in "Shared by you" for the rest of the page's life. */
export interface StoppedShare {
  id: string
  featureId: string
  sharedAt: number | null
}

export interface CrewSnapshot {
  /** The crew app's script is here and answering to the join: sharing exists on this page. */
  on: boolean
  status: CrewStatus | null
  /** The last status() came to nothing. The status above is the one before. */
  statusProblem: CrewError | null
  list: CrewList | null
  listProblem: CrewError | null
  /** When list() was last asked, ms; null: not yet. */
  listAskedAt: number | null
  waiting: WaitingList | null
  layerOn: boolean
  /** Crew-mates' tracks on the map, newest first. */
  drawn: DrawnTrack[]
  /** Crew-mates' tracks in the list that aren't drawn: not here yet (asked for again), or past the limits (never). */
  notDrawn: { notYet: number; overLimit: number }
  /** This person's shares on this phone. */
  records: ShareRecord[]
  /** The phone couldn't read them: nothing is said to be shared or not, and nothing new is offered. */
  recordsUnreadable: boolean
  /** Share ids with a call in flight. */
  busy: ReadonlySet<string>
  /** Shares this page stopped (remove() answered removed or gone). */
  stopped: StoppedShare[]
  /** The kinds the crew app's script takes ('track'; 'mark' too from one that says so). */
  kinds: ReadonlySet<ItemKind>
  /** Crew-mates' marks on the map, newest first. */
  drawnMarks: DrawnMark[]
  /** Crew-mates' marks of the kinds shown that aren't drawn: not here yet, or past MAX_DRAWN_MARKS. */
  marksNotDrawn: { notYet: number; overLimit: number }
  /** Crew-mates' mark types (symbols, '' a plain pin) this person switched off on their map. */
  marksOff: ReadonlySet<string>
  /** The kinds of mark this person keeps shared; null until read. */
  kept: KindSettings | null
  /** The phone couldn't read which kinds are kept shared: none is shared by itself, and none can be switched. */
  keptUnreadable: boolean
  /** The crew app refused a mark shared by itself in a way that holds for the rest (full, not on a crew): its words, until something changes. */
  keptHeld: string | null
  /** Shares this page made by itself and that the crew app refused: by feature id, its words (said on the mark's sheet). */
  autoRefused: ReadonlyMap<string, string>
}

/** What a track's or a mark's sheet says about sharing it. */
export type ShareView =
  /**
   * Not shared. `problem`: why it can't be, said instead of offering the
   * button. `kept`: its kind is kept shared, so it is shared once its sheet
   * closes ('pending'), or the person stopped this one ('stopped'), or the
   * rule is held by a refusal ('held', with `held` the app's words).
   */
  | { kind: 'none'; item?: 'mark'; problem?: string; kept?: 'pending' | 'stopped' | 'held'; held?: string }
  /** The phone couldn't read this person's share notes: not known, and Share isn't offered. */
  | { kind: 'unknown' }
  | {
      kind: 'shared'
      /** 'mark' for a mark; a track's view has none (as before marks). */
      item?: 'mark'
      /** A mark whose kind is kept shared. */
      kept?: boolean
      /** A mark's change the crew app refused, in its words: the crew keeps the version before. */
      changeRefused?: string
      record: ShareRecord
      state: ShareState
      /** The line has changed since it was shared. */
      changed: boolean
      /** In a fresh list from the server for this deployment, as sent (true), missing from it (false), or not known (null). */
      listed: boolean | null
      busy: boolean
      /** The same track's other shares still on this phone: an earlier version, still shared or being taken off. */
      older: ShareRecord[]
    }

/** One of this person's shares, for "Shared by you": from their notes, and from the crew's list. */
export interface MyShare {
  id: string
  /** A track, or a mark of type `symbol`. */
  item: 'track' | 'mark'
  /** A mark's type ('' a plain pin, and for a track). */
  symbol: string
  /** '' when the note doesn't say (shared from elsewhere). */
  featureId: string
  sharedAt: number | null
  state: ShareState
  busy: boolean
  /** In a whole, fresh list from the server for this deployment (true), missing from it (false), or not known (null). */
  listed: boolean | null
  /** Shared on another deployment than the one shown now. */
  elsewhere: boolean
}

export interface CrewSessionOptions {
  store: ShareStore
  /** Crew-mates' tracks on the map. */
  layerOn: boolean
  saveLayerOn?: (on: boolean) => void
  /** Crew-mates' mark types (symbols) switched off on the map, and where that choice is kept. */
  marksOff?: readonly string[]
  saveMarksOff?: (off: string[]) => void
  /** The kinds of mark this person keeps shared (kinds.ts). In memory when not given. */
  kindStore?: KindStore
  /** Does a kind of mark kept shared share new ones too (kinds.ts, KEEP_SHARING_NEW_MARKS)? */
  keepSharingNew?: boolean
  /** Make a new share id (a UUID). */
  newId: () => string
  now?: () => number
}

/** How a kind stands (kindSummary). */
export interface KindSummary {
  /** Of the kind on the person's map. */
  total: number
  /** Can't be shared (and why is on its sheet). */
  cant: number
  /** Could be shared, and has no share note. */
  unshared: number
  sent: number
  waiting: number
  notConfirmed: number
  stopping: number
  /** Shared and no longer on this phone. */
  notHere: number
  /** A kind of mark kept shared. */
  kept: boolean
}

export type ShareOutcome = { ok: true; state: 'waiting' | 'sent' | 'sending' } | { ok: false; message: string; code?: string }
export type StopOutcome = { ok: true; removed: boolean } | { ok: false; message: string; code?: string }

/**
 * One call, asked at most once at a time and no more often than `every`.
 * Marked as asked before the call is made, so a call that sets off another
 * ask from inside itself only queues one more, for when the pace allows.
 * A clock set back never makes it wait more than `every`.
 */
class Pacer {
  private last = -Infinity
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private again = false
  private waiters: Array<() => void> = []
  private readonly every: number
  private readonly now: () => number
  private readonly run: () => Promise<unknown>
  private readonly alive: () => boolean

  constructor(every: number, now: () => number, run: () => Promise<unknown>, alive: () => boolean) {
    this.every = every
    this.now = now
    this.run = run
    this.alive = alive
  }

  /** Asked now, or as soon as the pace allows. */
  ask(): void {
    if (!this.alive()) return this.settle()
    if (this.running) {
      this.again = true
      return
    }
    if (this.timer) return
    const since = this.now() - this.last
    const wait = since < 0 ? this.every : this.every - since
    if (wait > 0) {
      // When the wait is up it is asked, whatever the clock says by then.
      this.timer = setTimeout(() => {
        this.timer = null
        this.go()
      }, Math.min(wait, this.every))
      return
    }
    this.go()
  }

  private go(): void {
    if (!this.alive()) return this.settle()
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    this.last = this.now()
    let asking: Promise<unknown>
    try {
      asking = this.run()
    } catch {
      asking = Promise.resolve()
    }
    void asking
      .catch(() => {})
      .finally(() => {
        this.running = false
        this.settle()
        if (this.again) {
          this.again = false
          this.ask()
        }
      })
  }

  /** Resolves when the next answer (or the one on its way) is in. */
  next(): Promise<void> {
    return new Promise((done) => {
      this.waiters.push(done)
      if (!this.running) this.ask()
    })
  }

  private settle(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const done of waiters) done()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.settle()
  }
}

export class CrewSession {
  private readonly bridge: CrewBridge
  private readonly opts: CrewSessionOptions
  private snap: CrewSnapshot
  private readonly listeners = new Set<() => void>()
  /** The crewKey last seen; undefined until one is. */
  private key: string | undefined = undefined
  private readonly statusPacer: Pacer
  private readonly waitingPacer: Pacer
  private readonly listPacer: Pacer
  private statusAt: number | null = null
  private readonly bodies = new Map<string, CrewTrackShape>()
  /** Crew-mates' tracks that couldn't be had, and when. */
  private readonly unavailable = new Map<string, number>()
  /** Crew-mates' tracks that don't fit in what the map draws, with their size once known: asked for again only when they would fit. */
  private readonly tooBig = new Map<string, number | null>()
  private fetching = false
  private fetchAgain = false
  private fetchTriggered = false
  /** When get() went quiet (several in a row never answered); null: it hasn't. */
  private bodiesQuietSince: number | null = null
  /** An ask that came inside a wait, kept for when the wait is up. */
  private bodiesTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private panelOpen = false
  private offChange: (() => void) | null = null
  /** Goes up whenever a share record changes: a waiting() or list() asked before that is out of date for it. */
  private epoch = 0
  /** The epoch each share last changed at. */
  private readonly recEpoch = new Map<string, number>()
  /** The epoch when the list in hand was asked for. */
  private listEpoch = -1
  /** Earlier versions already asked to come off, this page. */
  private readonly replacing = new Set<string>()
  /** Shares whose share() is on its way. */
  private readonly sharing = new Set<string>()
  /** Shares whose remove() is on its way: a second Stop waits for the first. */
  private readonly stoppingNow = new Set<string>()
  /** Shares this page stopped, confirmed, and the epoch of it: not "Shared" until a list asked after says so. */
  private readonly removedAt = new Map<string, number>()
  /** Crew-mates' marks here, by share id. */
  private readonly markBodies = new Map<string, CrewMarkShape>()
  private readonly kindStore: KindStore
  /** The person's own things (App), and which of them are open in a sheet now. */
  private features: readonly UserFeature[] = []
  private open: ReadonlySet<string> = new Set()
  /** Marks this page shared by itself (kept shared, or a change followed), by feature id: the version tried. */
  private readonly autoTried = new Map<string, string>()
  private autoRunning = false
  private autoAgain = false
  /** This person's share notes have been read on this page: before that, nothing is known to be shared, and nothing is shared by itself. */
  private recordsRead = false

  constructor(bridge: CrewBridge, opts: CrewSessionOptions) {
    this.bridge = bridge
    this.opts = opts
    const alive = () => !this.stopped
    this.statusPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runStatus(), alive)
    this.waitingPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runWaiting(), alive)
    this.listPacer = new Pacer(LIST_EVERY_MS, () => this.now(), () => this.runList(), alive)
    this.kindStore = opts.kindStore ?? memoryKindStore()
    this.snap = {
      on: true,
      status: null,
      statusProblem: null,
      list: null,
      listProblem: null,
      listAskedAt: null,
      waiting: null,
      layerOn: opts.layerOn,
      drawn: [],
      notDrawn: { notYet: 0, overLimit: 0 },
      records: [],
      recordsUnreadable: false,
      busy: new Set(),
      stopped: [],
      kinds: bridge.kinds ?? new Set<ItemKind>(['track']),
      drawnMarks: [],
      marksNotDrawn: { notYet: 0, overLimit: 0 },
      marksOff: new Set(opts.marksOff ?? []),
      kept: null,
      keptUnreadable: false,
      keptHeld: null,
      autoRefused: new Map(),
    }
  }

  /** The crew app's script takes marks. */
  get takesMarks(): boolean {
    return this.snap.kinds.has('mark')
  }

  private get keepSharingNew(): boolean {
    return this.opts.keepSharingNew ?? KEEP_SHARING_NEW_MARKS
  }

  /** Does switching a kind of mark on keep sharing the new ones (kinds.ts, KEEP_SHARING_NEW_MARKS)? */
  get keepsNewMarks(): boolean {
    return this.takesMarks && this.keepSharingNew
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** At least `ms` since `since`, or the clock went back past it (then the wait is over, not stretched). */
  private waited(since: number, ms: number): boolean {
    const now = this.now()
    return now < since || now - since >= ms
  }

  get state(): CrewSnapshot {
    return this.snap
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<CrewSnapshot>): void {
    if (this.stopped) return
    this.snap = { ...this.snap, ...patch }
    for (const l of this.listeners) l()
  }

  /** Read this person's shares, then ask the app what it knows; listen for its change event. */
  async start(): Promise<void> {
    this.offChange ??= this.bridge.onChange(() => this.refresh('change'))
    await Promise.all([this.readRecords(), this.readKept()])
    this.refresh('start')
    this.runAuto()
  }

  private async readKept(): Promise<void> {
    if (!this.takesMarks) return
    try {
      const kept = await this.kindStore.read()
      this.set({ kept, keptUnreadable: false })
    } catch {
      // Not known which kinds are kept shared: none is shared by itself.
      this.set({ kept: null, keptUnreadable: true })
    }
  }

  private async readRecords(): Promise<void> {
    try {
      const records = await this.opts.store.list()
      this.recordsRead = true
      this.set({ records, recordsUnreadable: false })
    } catch {
      // Their database can't be read just now: nothing is said to be shared or not.
      this.set({ recordsUnreadable: true })
    }
  }

  stop(): void {
    this.stopped = true
    this.offChange?.()
    this.offChange = null
    this.statusPacer.stop()
    this.waitingPacer.stop()
    this.listPacer.stop()
    if (this.bodiesTimer) clearTimeout(this.bodiesTimer)
    this.listeners.clear()
  }

  /**
   * Ask again, for one of the join's reasons: the sheet or the layer opened,
   * the phone found signal, the page came back into view, the app said
   * something changed, or the page started. Each call keeps its own pace.
   */
  refresh(reason: 'start' | 'sheet' | 'layer' | 'online' | 'visible' | 'change'): void {
    if (this.stopped) return
    if (this.snap.recordsUnreadable && reason !== 'start') void this.readRecords()
    if (this.snap.keptUnreadable && reason !== 'start') void this.readKept().then(() => this.runAuto())
    this.statusPacer.ask()
    if (this.snap.records.length) this.waitingPacer.ask()
    if (this.wantsList()) this.listPacer.ask()
    if (reason === 'online') {
      // Signal again: whatever couldn't be had may be had now.
      this.unavailable.clear()
      this.bodiesQuietSince = null
    }
    if (reason === 'online' || reason === 'change' || reason === 'layer') void this.fetchBodies(true)
  }

  /** The list is needed: the layer is on or open, there are shares to follow, or crew-mates' marks may be shown. */
  private wantsList(): boolean {
    return this.snap.layerOn || this.panelOpen || this.snap.records.length > 0 || this.takesMarks
  }

  setPanelOpen(open: boolean): void {
    this.panelOpen = open
    if (open) this.refresh('layer')
  }

  setLayerOn(on: boolean): void {
    if (on === this.snap.layerOn) return
    this.opts.saveLayerOn?.(on)
    this.set({ layerOn: on })
    this.redraw()
    if (on) {
      this.listPacer.ask()
      void this.fetchBodies(true)
    }
  }

  /** Crew-mates' marks of this type (a symbol, '' a plain pin) on the map or not: each type its own switch. */
  setMarksShown(symbol: string, on: boolean): void {
    if (on === !this.snap.marksOff.has(symbol)) return
    const off = new Set(this.snap.marksOff)
    if (on) off.delete(symbol)
    else off.add(symbol)
    this.opts.saveMarksOff?.([...off].sort())
    this.set({ marksOff: off })
    this.redraw()
    if (on) {
      this.listPacer.ask()
      void this.fetchBodies(true)
    }
  }

  /** Ask for the list again, at the list's pace. */
  askList(): void {
    this.listPacer.ask()
  }

  // ---- status ----

  private runStatus(): Promise<void> {
    return this.bridge.status().then(
      (status) => {
        this.statusAt = this.now()
        this.noteKey(status.crewKey, 'status')
        const could = this.snap.status?.canShare === true
        this.set({ status, statusProblem: null })
        if (status.canShare && !could) this.runAuto()
      },
      (err: unknown) => this.set({ statusProblem: err instanceof CrewError ? err : new CrewError('broken') }),
    )
  }

  /** The app's status for the confirm sheet (it says who will see a share): a recent one, or the next one. */
  async status(): Promise<CrewStatus | null> {
    const at = this.statusAt
    const recent = at !== null && this.now() >= at && this.now() - at < STATUS_EVERY_MS
    if (!recent || this.snap.statusProblem || !this.snap.status) await this.statusPacer.next()
    return this.snap.statusProblem ? null : this.snap.status
  }

  // ---- crewKey ----

  /** A crewKey seen in an answer. A new one drops everything drawn and asks again; a missing one is no change. */
  private noteKey(key: string | null, from: 'status' | 'list'): void {
    if (key === null) return
    if (this.key === undefined) {
      this.key = key
      return
    }
    if (key === this.key) return
    this.key = key
    this.bodies.clear()
    this.markBodies.clear()
    this.unavailable.clear()
    this.tooBig.clear()
    const none = { drawn: [], notDrawn: { notYet: 0, overLimit: 0 }, drawnMarks: [], marksNotDrawn: { notYet: 0, overLimit: 0 } }
    if (from === 'status') {
      // The list in hand is for the old key: not shown, and asked again.
      this.set({ list: null, ...none })
      if (this.wantsList()) this.listPacer.ask()
    } else {
      this.set(none)
    }
  }

  // ---- list ----

  private runList(): Promise<void> {
    const epoch = this.epoch
    this.set({ listAskedAt: this.now() })
    return this.bridge.list().then(
      (list) => {
        this.noteKey(list.crewKey, 'list')
        this.listEpoch = epoch
        this.set({ list, listProblem: null })
        this.reconcile()
        this.redraw()
        void this.fetchBodies(true)
      },
      (err: unknown) => this.set({ listProblem: err instanceof CrewError ? err : new CrewError('broken') }),
    )
  }

  // ---- waiting ----

  private runWaiting(): Promise<void> {
    const epoch = this.epoch
    return this.bridge.waiting().then(
      (waiting) => {
        // A share changed while this was asked: this answer may not have it yet; asked again at the pace.
        if (epoch !== this.epoch) {
          this.waitingPacer.ask()
          return
        }
        this.set({ waiting })
        this.reconcile()
      },
      () => {
        // Not known right now: the shares keep their last state.
      },
    )
  }

  // ---- what is drawn ----

  /** Crew-mates' tracks to draw: tracks only, not this person's own, newest first, no more than the map draws. */
  private wanted(): CrewListItem[] {
    const items = this.snap.list?.items ?? []
    return items
      .filter((i) => i.kind === 'track' && !i.by.me)
      .sort((a, b) => (b.sharedAt ?? b.madeAt ?? 0) - (a.sharedAt ?? a.madeAt ?? 0))
  }

  /** Crew-mates' marks to draw: of the types switched on, not this person's own, newest first; none from a script that doesn't take marks. */
  private wantedMarks(): CrewListItem[] {
    if (!this.takesMarks) return []
    const items = this.snap.list?.items ?? []
    return items
      .filter((i) => i.kind === 'mark' && !i.by.me && !this.snap.marksOff.has(i.symbol ?? ''))
      .sort((a, b) => (b.sharedAt ?? b.madeAt ?? 0) - (a.sharedAt ?? a.madeAt ?? 0))
  }

  /** Crew-mates' marks in the list, by type (symbol), whether shown or not: the Crew layer's switches, only for types there are. */
  crewMarkTypes(): Map<string, number> {
    const out = new Map<string, number>()
    if (!this.takesMarks) return out
    for (const i of this.snap.list?.items ?? []) if (i.kind === 'mark' && !i.by.me) out.set(i.symbol ?? '', (out.get(i.symbol ?? '') ?? 0) + 1)
    return out
  }

  /** Something of the crew's is to be shown: their tracks, or marks of a type switched on. */
  private anyShown(): boolean {
    return this.snap.layerOn || this.wantedMarks().length > 0
  }

  /**
   * Newest first, what fits: each track here and inside the positions the map
   * draws is drawn; one here that doesn't fit, or one known not to, is over the
   * limit; one not here, with room left, is not here yet.
   */
  private redraw(): void {
    const wanted = this.wanted()
    const ids = new Set(wanted.map((i) => i.id))
    // Stopped sharing, or gone from the list: no longer kept.
    for (const id of [...this.bodies.keys()]) if (!ids.has(id)) this.bodies.delete(id)
    for (const id of [...this.tooBig.keys()]) if (!ids.has(id)) this.tooBig.delete(id)
    const marks = this.wantedMarks()
    const markIds = new Set(marks.map((i) => i.id))
    for (const id of [...this.markBodies.keys()]) if (!markIds.has(id)) this.markBodies.delete(id)
    for (const id of [...this.unavailable.keys()]) if (!ids.has(id) && !markIds.has(id)) this.unavailable.delete(id)
    // One look per person, the same on their tracks and their marks.
    const styles = crewStyles([...wanted, ...marks].map((i) => i.by.key))
    const drawnMarks: DrawnMark[] = []
    let marksNotYet = 0
    for (const item of marks.slice(0, MAX_DRAWN_MARKS)) {
      const mark = this.markBodies.get(item.id)
      if (mark) drawnMarks.push({ item, mark, style: styles.get(item.by.key)! })
      else marksNotYet++
    }
    const drawn: DrawnTrack[] = []
    let positions = 0
    let notYet = 0
    let overLimit = Math.max(0, wanted.length - MAX_DRAWN)
    for (const item of wanted.slice(0, MAX_DRAWN)) {
      const track = this.bodies.get(item.id)
      if (!track) {
        if (this.tooBig.has(item.id) || positions >= MAX_DRAWN_POSITIONS) overLimit++
        else notYet++
        continue
      }
      if (positions + track.positions > MAX_DRAWN_POSITIONS) {
        overLimit++
        continue
      }
      positions += track.positions
      drawn.push({ item, track, style: styles.get(item.by.key)! })
    }
    this.set({
      drawn: this.snap.layerOn ? drawn : [],
      notDrawn: { notYet, overLimit },
      drawnMarks,
      marksNotDrawn: { notYet: marksNotYet, overLimit: Math.max(0, marks.length - MAX_DRAWN_MARKS) },
    })
  }

  /**
   * get() each track about to be drawn and not here yet, one at a time; once
   * more if the list changed meanwhile. `triggered`: asked for by a newer
   * list, the change event, signal or the layer; one that falls inside a
   * wait is kept for when the wait is up.
   */
  private async fetchBodies(triggered = false): Promise<void> {
    if (!this.anyShown() || this.stopped) return
    if (triggered) this.fetchTriggered = true
    if (this.fetching) {
      this.fetchAgain = true
      return
    }
    this.fetching = true
    try {
      do {
        this.fetchAgain = false
        const kept = this.fetchTriggered
        this.fetchTriggered = false
        const waitLeft = await this.fetchRound()
        if (kept && waitLeft !== null) this.keepForLater(waitLeft)
      } while (this.fetchAgain && !this.stopped)
    } finally {
      this.fetching = false
    }
  }

  /** An ask that fell inside a wait: asked once more when the wait is up. */
  private keepForLater(ms: number): void {
    if (this.bodiesTimer || this.stopped) return
    this.bodiesTimer = setTimeout(() => {
      this.bodiesTimer = null
      void this.fetchBodies(false)
    }, Math.max(0, Math.min(ms, RETRY_BODY_MS)) + 10)
  }

  /** One round of get()s. Returns how long until something skipped for a wait could be asked again, or null. */
  private async fetchRound(): Promise<number | null> {
    const key = this.key
    let waitLeft: number | null = null
    const skip = (since: number) => {
      const left = Math.max(0, RETRY_BODY_MS - (this.now() - since))
      waitLeft = waitLeft === null ? left : Math.min(waitLeft, left)
    }
    if (this.bodiesQuietSince !== null) {
      if (!this.waited(this.bodiesQuietSince, RETRY_BODY_MS)) {
        skip(this.bodiesQuietSince)
        return waitLeft
      }
      this.bodiesQuietSince = null
    }
    let silentInARow = 0
    for (const item of this.snap.layerOn ? this.wanted().slice(0, MAX_DRAWN) : []) {
      if (this.stopped || !this.snap.layerOn || this.key !== key) return waitLeft
      if (!this.wanted().some((i) => i.id === item.id)) continue
      // Newest first, what fits: the positions of the newer tracks here decide whether this one can be drawn.
      let room = MAX_DRAWN_POSITIONS
      for (const newer of this.wanted().slice(0, MAX_DRAWN)) {
        if (newer.id === item.id) break
        const t = this.bodies.get(newer.id)
        if (t && t.positions <= room) room -= t.positions
      }
      const have = this.bodies.get(item.id)
      if (have) {
        // Held but now pushed out by newer ones: let it go, so memory holds no more than is drawn.
        if (have.positions > room) {
          this.bodies.delete(item.id)
          this.tooBig.set(item.id, have.positions)
        }
        continue
      }
      if (room <= 0) {
        if (!this.tooBig.has(item.id)) this.tooBig.set(item.id, null)
        continue
      }
      // Known not to fit: asked for again only once there is room for it.
      const size = this.tooBig.get(item.id)
      if (size !== undefined && size !== null && size > room) continue
      this.tooBig.delete(item.id)
      const failedAt = this.unavailable.get(item.id)
      if (failedAt !== undefined && !this.waited(failedAt, RETRY_BODY_MS)) {
        skip(failedAt)
        continue
      }
      try {
        const body = await this.bridge.get(item.id)
        if (this.key !== key) return waitLeft
        if (body.kind !== 'track') throw new CrewError('nonsense')
        silentInARow = 0
        this.unavailable.delete(item.id)
        if (body.track.positions > room) this.tooBig.set(item.id, body.track.positions)
        else this.bodies.set(item.id, body.track)
      } catch (err) {
        this.unavailable.set(item.id, this.now())
        if (crewProblem(err) === 'no-answer') {
          // Passed over for this round; several in a row: the app has gone quiet, and the round stops.
          if (++silentInARow >= SILENT_IN_A_ROW) {
            this.bodiesQuietSince = this.now()
            this.redraw()
            skip(this.bodiesQuietSince)
            return waitLeft
          }
        } else silentInARow = 0
      }
      this.redraw()
    }
    // Then crew-mates' marks of the types shown, newest first, one at a time, by the same rules.
    for (const item of this.wantedMarks().slice(0, MAX_DRAWN_MARKS)) {
      if (this.stopped || this.key !== key) return waitLeft
      if (this.markBodies.has(item.id) || !this.wantedMarks().some((i) => i.id === item.id)) continue
      const failedAt = this.unavailable.get(item.id)
      if (failedAt !== undefined && !this.waited(failedAt, RETRY_BODY_MS)) {
        skip(failedAt)
        continue
      }
      try {
        const body = await this.bridge.get(item.id)
        if (this.key !== key) return waitLeft
        if (body.kind !== 'mark') throw new CrewError('nonsense')
        silentInARow = 0
        this.unavailable.delete(item.id)
        this.markBodies.set(item.id, body.mark)
      } catch (err) {
        this.unavailable.set(item.id, this.now())
        if (crewProblem(err) === 'no-answer') {
          if (++silentInARow >= SILENT_IN_A_ROW) {
            this.bodiesQuietSince = this.now()
            this.redraw()
            skip(this.bodiesQuietSince)
            return waitLeft
          }
        } else silentInARow = 0
      }
      this.redraw()
    }
    this.redraw()
    return waitLeft
  }

  // ---- this person's shares ----

  /** The list in hand, if it came from the server and was asked for after this share last changed. */
  private freshServerList(id: string): CrewList | null {
    const list = this.snap.list
    return list?.fromServer && this.listEpoch >= (this.recEpoch.get(id) ?? 0) ? list : null
  }

  /**
   * The list proves this share is gone: from the server, asked after the note
   * last changed, whole, for the deployment it was shared on, without it; and
   * the app's queue, read whole, doesn't hold it.
   */
  private provenGone(rec: ShareRecord): boolean {
    const server = this.freshServerList(rec.id)
    const waiting = this.snap.waiting
    return (
      // A list from a script that doesn't take marks carries none: it says nothing of a mark.
      (!recordIsMark(rec) || this.takesMarks) &&
      !!server &&
      server.skipped === 0 &&
      !!rec.crewKey &&
      server.crewKey === rec.crewKey &&
      !server.items.some((i) => i.id === rec.id) &&
      !!waiting &&
      waiting.complete &&
      !waiting.entries.some((e) => e.id === rec.id)
    )
  }

  /** Bring the shares up to date with what the app says it holds and what the server's list has. */
  private reconcile(): void {
    const waiting = this.snap.waiting
    const changed: ShareRecord[] = []
    const dropped: string[] = []
    const next: ShareRecord[] = []
    for (const rec of this.snap.records) {
      if (this.snap.busy.has(rec.id)) {
        next.push(rec)
        continue
      }
      const queued = waiting?.entries.find((e) => e.id === rec.id)
      /** The app's answer, read whole, says it doesn't hold this. */
      const notQueued = !!waiting && waiting.complete && !queued
      const server = this.freshServerList(rec.id)
      const onServer = server?.items.find((i) => i.id === rec.id)
      let next_: ShareRecord = rec
      let drop = false
      if (queued) {
        if (queued.action === 'share' && (rec.state === 'sending' || rec.state === 'waiting')) next_ = { ...rec, state: 'waiting' }
        if (queued.action === 'remove' && (rec.state === 'stopping' || rec.state === 'removing')) next_ = { ...rec, state: 'removing' }
      } else if (rec.state === 'sending' || rec.state === 'waiting') {
        if (onServer?.state === 'sent') next_ = { ...rec, state: 'sent' }
        // Left the app's queue unsent: not confirmed, with Try again.
        else if (rec.state === 'waiting' && notQueued) next_ = { ...rec, state: 'sending' }
      } else if (rec.state === 'removing' || rec.state === 'stopping') {
        if (this.provenGone(rec)) drop = true
        // The app doesn't hold the removal any more: stopping isn't confirmed until a list proves it.
        else if (rec.state === 'removing' && notQueued) next_ = { ...rec, state: 'stopping' }
      }
      // A note from before notes carried their deployment learns it from the server's list that has it.
      if (!drop && !next_.crewKey && onServer && server?.crewKey) next_ = { ...next_, crewKey: server.crewKey }
      if (drop) {
        dropped.push(rec.id)
        continue
      }
      if (next_ !== rec) changed.push(next_)
      next.push(next_)
    }
    if (changed.length || dropped.length) {
      this.set({ records: next })
      for (const r of changed) void this.opts.store.put(r).catch(() => {})
      for (const id of dropped) void this.opts.store.drop(id).catch(() => {})
    }
    this.takeOffReplaced()
  }

  /**
   * A new version is sent: the one it replaces comes off now, once per page,
   * and so does any version before that one still here (a version between
   * them that was never sent can't take its own earlier one off).
   */
  private takeOffReplaced(): void {
    for (const rec of this.snap.records) {
      if (rec.state !== 'sent' || !rec.replaces) continue
      const seen = new Set<string>([rec.id])
      let old: string | undefined = rec.replaces
      while (old && !seen.has(old)) {
        seen.add(old)
        const earlier = this.snap.records.find((r) => r.id === old)
        if (!earlier) break
        if (!this.replacing.has(old) && earlier.state !== 'removing' && earlier.state !== 'stopping') {
          this.replacing.add(old)
          void this.stopSharing(old)
        }
        old = earlier.replaces
      }
    }
  }

  private setBusy(id: string, busy: boolean): void {
    const next = new Set(this.snap.busy)
    if (busy) next.add(id)
    else next.delete(id)
    this.set({ busy: next })
  }

  private async putRecord(rec: ShareRecord): Promise<void> {
    this.epoch++
    this.recEpoch.set(rec.id, this.epoch)
    const records = [...this.snap.records.filter((r) => r.id !== rec.id), rec]
    this.set({ records, waiting: null })
    await this.opts.store.put(rec)
  }

  private async dropRecord(id: string): Promise<void> {
    this.epoch++
    this.set({ records: this.snap.records.filter((r) => r.id !== id), waiting: null })
    await this.opts.store.drop(id).catch(() => {})
  }

  /**
   * remove() answered removed, or gone where that proves it: the note goes,
   * and nothing says "Shared" until a list from the server asked after this
   * does. The mark is set first, so nothing says "Shared" in between, even
   * while the phone is slow to delete the note.
   */
  private async confirmedStopped(id: string, rec: ShareRecord | undefined): Promise<void> {
    const listItem = this.snap.list?.items.find((i) => i.id === id)
    // The epoch the note's dropping is about to make: lists asked from then on are after the Stop.
    this.removedAt.set(id, this.epoch + 1)
    this.set({
      stopped: [
        ...this.snap.stopped.filter((s) => s.id !== id),
        { id, featureId: rec?.featureId ?? '', sharedAt: rec?.sharedAt ?? listItem?.sharedAt ?? listItem?.madeAt ?? null },
      ],
    })
    await this.dropRecord(id)
  }

  /** Why this track or mark can't be shared now, in plain words, or null. */
  problemOf(feature: UserFeature): string | null {
    if (isMark(feature)) return this.takesMarks ? (markShareProblem(feature, this.now())?.message ?? null) : 'The crew app on this phone shares tracks only.'
    return trackShareProblem(feature, this.now())?.message ?? null
  }

  /** The line or mark as the crew would see it now. */
  private fingerprintOf(feature: UserFeature): string {
    return isMark(feature) ? markFingerprint(feature) : trackFingerprint(feature)
  }

  /** The share of this track or mark to show on its sheet: the newest that isn't on its way out, else the newest. */
  view(feature: UserFeature): ShareView {
    if (this.snap.recordsUnreadable) return { kind: 'unknown' }
    const item = isMark(feature) ? 'mark' : 'track'
    const its = item === 'mark' ? { item: 'mark' as const } : {}
    const mine = this.snap.records.filter((r) => r.featureId === feature.id).sort((a, b) => b.sharedAt - a.sharedAt)
    const rec = mine.find((r) => r.state !== 'removing' && r.state !== 'stopping') ?? mine[0]
    const kind = kindOf(feature)
    const kept = item === 'mark' && kind && this.keepSharingNew ? this.snap.kept?.kept[kind] : undefined
    if (!rec) {
      const problem = this.problemOf(feature)
      if (problem) return { kind: 'none', ...its, problem }
      if (kept) {
        if (kept.except.includes(feature.id)) return { kind: 'none', ...its, kept: 'stopped' }
        const refused = this.snap.autoRefused.get(feature.id)
        if (refused) return { kind: 'none', ...its, kept: 'held', held: refused }
        if (this.snap.keptHeld) return { kind: 'none', ...its, kept: 'held', held: this.snap.keptHeld }
        return { kind: 'none', ...its, kept: 'pending' }
      }
      return { kind: 'none', ...its }
    }
    const server = this.freshServerList(rec.id)
    const listed =
      server && server.crewKey !== null && server.crewKey === this.key && (item !== 'mark' || this.takesMarks)
        ? server.items.some((i) => i.id === rec.id && i.state === 'sent')
        : null
    const refused = item === 'mark' ? this.snap.autoRefused.get(feature.id) : undefined
    return {
      kind: 'shared',
      ...its,
      ...(kept ? { kept: true } : {}),
      ...(refused ? { changeRefused: refused } : {}),
      record: rec,
      state: rec.state,
      changed: rec.fingerprint !== this.fingerprintOf(feature),
      listed,
      busy: this.snap.busy.has(rec.id),
      older: mine.filter((r) => r.id !== rec.id),
    }
  }

  /** The shares in the current deployment's whole, fresh server list: true/false for an id, or null when not known. */
  private listedNow(id: string, crewKey: string | undefined, mark = false): boolean | null {
    // A list from a script that doesn't take marks carries none: not known.
    if (mark && !this.takesMarks) return null
    const server = this.freshServerList(id)
    if (!server || server.skipped > 0 || server.crewKey === null || server.crewKey !== this.key) return null
    if (crewKey && crewKey !== server.crewKey) return null
    const item = server.items.find((i) => i.id === id)
    return item ? item.state === 'sent' : false
  }

  /** Everything this person shared that this phone knows of, newest first: their notes, and the crew's list. */
  mine(): MyShare[] {
    const out = new Map<string, MyShare>()
    const list = this.snap.list
    for (const item of list?.items ?? []) {
      if (!item.by.me || !(item.kind === 'track' || (item.kind === 'mark' && this.takesMarks))) continue
      // Without a note of it, only the server's list says it's shared: the phone's copy may be from before a Stop.
      if (!list?.fromServer) continue
      // Stopped here, confirmed: only a list from the server asked after that can show it again.
      const removed = this.removedAt.get(item.id)
      if (removed !== undefined && this.listEpoch < removed) continue
      out.set(item.id, {
        id: item.id,
        item: item.kind === 'mark' ? 'mark' : 'track',
        symbol: item.symbol ?? '',
        featureId: '',
        sharedAt: item.sharedAt ?? item.madeAt,
        state: item.state === 'sent' ? 'sent' : 'waiting',
        busy: false,
        listed: list.crewKey === this.key ? item.state === 'sent' : null,
        elsewhere: false,
      })
    }
    for (const rec of this.snap.records) {
      const feature = rec.featureId ? this.features.find((f) => f.id === rec.featureId) : undefined
      out.set(rec.id, {
        id: rec.id,
        item: recordIsMark(rec) ? 'mark' : 'track',
        // The mark's type as it is now while it is on the phone, else as it was shared.
        symbol: recordIsMark(rec) ? (feature && isMark(feature) ? markSymbol(feature) : (rec.symbol ?? '')) : '',
        featureId: rec.featureId,
        sharedAt: rec.sharedAt,
        state: rec.state,
        busy: this.snap.busy.has(rec.id),
        listed: this.listedNow(rec.id, rec.crewKey, recordIsMark(rec)),
        elsewhere: !!rec.crewKey && this.key !== undefined && rec.crewKey !== this.key,
      })
    }
    return [...out.values()].sort((a, b) => (b.sharedAt ?? 0) - (a.sharedAt ?? 0))
  }

  /** The states of the shares of these tracks (for what deleting them leaves with the crew). Marks aren't: deleting one stops it (deleted). */
  sharesOf(featureIds: Iterable<string>): ShareState[] {
    const ids = new Set(featureIds)
    return this.snap.records.filter((r) => ids.has(r.featureId) && !recordIsMark(r)).map((r) => r.state)
  }

  /**
   * Share this saved track. The note is kept before the call, so an id is
   * never lost: a share that got no answer is sent again under the same id
   * (`again`), which the app counts as one item. Only one of the join's
   * refusals of a first try drops the note: silence, nonsense or a fault
   * leave it not confirmed, and a Try again that is refused keeps it, since
   * an earlier try may have gone through.
   */
  async share(feature: UserFeature, again?: ShareRecord, replaces?: string): Promise<ShareOutcome> {
    if (this.snap.recordsUnreadable)
      return { ok: false, message: 'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.' }
    const mark = isMark(feature)
    if (mark && !this.takesMarks) return { ok: false, message: 'The crew app on this phone shares tracks only.', code: 'not-valid' }
    const id = again?.id ?? this.opts.newId()
    const built = mark ? buildMarkItem(feature, id, new Date(this.now())) : buildTrackItem(feature, id, new Date(this.now()))
    if (!built.ok) return { ok: false, message: built.message, code: built.problem }
    const replacing = again?.replaces ?? replaces
    const crewKey = again?.crewKey ?? this.key
    // A later share of the same thing is always later, even in the same millisecond or after the clock went back: newest is newest.
    const before = this.snap.records.filter((r) => r.featureId === feature.id).reduce((m, r) => Math.max(m, r.sharedAt), -Infinity)
    const rec: ShareRecord = {
      id,
      featureId: feature.id,
      ...(mark ? { kind: 'mark' as const, symbol: markSymbol(feature) } : {}),
      sharedAt: again?.sharedAt ?? Math.max(this.now(), before + 1),
      state: 'sending',
      fingerprint: again?.fingerprint ?? this.fingerprintOf(feature),
      ...(replacing ? { replaces: replacing } : {}),
      ...(crewKey ? { crewKey } : {}),
    }
    // Shared again by the person: a mark they had stopped on its own is no longer left out of its kind.
    if (mark && !again) await this.unexcept(feature)
    try {
      await this.putRecord(rec)
    } catch {
      if (!again) await this.dropRecord(id)
      return { ok: false, message: 'The phone couldn’t keep a note of this share, so nothing was sent. It may be out of space.' }
    }
    this.setBusy(id, true)
    this.sharing.add(id)
    try {
      const answer = await this.bridge.share(built.item)
      // The deployment it was taken on: the one shown when the app answered.
      const key = this.key ?? rec.crewKey
      await this.putRecord({ ...rec, state: answer.state, ...(key ? { crewKey: key } : {}) }).catch(() => {})
      return { ok: true, state: answer.state }
    } catch (err) {
      const problem = crewProblem(err)
      // Not refused: it may have gone. Not confirmed, with Try again under the same id.
      if (!wasRefused(problem)) return { ok: true, state: 'sending' }
      // Refused. A first try: nothing was shared. Said once, in the app's words; never sent again by itself.
      if (!again) await this.dropRecord(id)
      const message = (err as Error).message
      return { ok: false, message: problem === 'full' ? `${message} ${FULL_WAY_OUT}` : message, code: problem }
    } finally {
      this.sharing.delete(id)
      this.setBusy(id, false)
      this.takeOffReplaced()
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }

  /**
   * "Share this version": the track as it is now under a new id. The old one
   * comes off only once the new one is sent (confirmed), here or later; until
   * then the crew keeps the old one.
   */
  async shareChanged(feature: UserFeature, old: ShareRecord): Promise<ShareOutcome> {
    return this.share(feature, undefined, old.id)
  }

  /**
   * Stop sharing: the app removes it from the crew, now or when it has
   * signal. `byPerson`: tapped on its own (a sheet, a row), so a mark whose
   * kind is kept shared is left out of it from now on, not shared again.
   */
  async stopSharing(id: string, opts: { byPerson?: boolean } = {}): Promise<StopOutcome> {
    // A second tap while the first is on its way sends nothing: one remove(), one answer.
    if (this.stoppingNow.has(id)) return { ok: false, code: 'busy', message: 'Stopping is already on its way.' }
    const found = this.snap.records.find((r) => r.id === id)
    if (opts.byPerson && found && recordIsMark(found) && found.featureId) await this.except(found.featureId)
    this.stoppingNow.add(id)
    this.setBusy(id, true)
    const rec = this.snap.records.find((r) => r.id === id)
    const marked: ShareRecord = rec
      ? { ...rec, state: 'stopping' }
      : { id, featureId: '', sharedAt: this.now(), state: 'stopping', fingerprint: '', ...(this.key ? { crewKey: this.key } : {}) }
    await this.putRecord(marked).catch(() => {})
    try {
      const answer = await this.bridge.remove(id)
      if (answer.state === 'removed') {
        await this.confirmedStopped(id, rec)
        return { ok: true, removed: true }
      }
      await this.putRecord({ ...marked, state: 'removing' }).catch(() => {})
      return { ok: true, removed: false }
    } catch (err) {
      const problem = crewProblem(err)
      if (problem === 'gone') {
        // Its share is still on its way: "not there" proves nothing yet.
        if (this.sharing.has(id))
          return { ok: false, code: 'gone', message: 'The crew app hasn’t got it yet, so stopping isn’t confirmed. Stop again in a moment.' }
        // Shared on another deployment than the one shown: "not there" is about this one only. The note stays as it was.
        if (rec?.crewKey && this.key !== undefined && rec.crewKey !== this.key) {
          await this.putRecord(rec).catch(() => {})
          return {
            ok: false,
            code: 'gone',
            message:
              'The crew app can’t find it from this deployment. It may still be shared on the one it was made on: stop it from there.',
          }
        }
        // Not there: nothing is shared under this id.
        await this.confirmedStopped(id, rec)
        return { ok: true, removed: true }
      }
      // Refused outright: still shared as it was. Silence, nonsense or a fault: not confirmed, and the note stays (Stop again).
      if (wasRefused(problem)) {
        if (rec) await this.putRecord(rec).catch(() => {})
        else await this.dropRecord(id)
      }
      return { ok: false, message: (err as Error).message, code: problem }
    } finally {
      this.stoppingNow.delete(id)
      this.setBusy(id, false)
      // Room may have been made: a kind held by "full" may go on.
      if (this.snap.keptHeld) this.set({ keptHeld: null })
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }

  // ---- by kind (kinds.ts) ----

  /** The person's own things, and which are open in a sheet (the Mark sheet, a pin's sheet): App tells, on every change. */
  setFeatures(features: readonly UserFeature[], open: Iterable<string>): void {
    this.features = features
    this.open = new Set(open)
    this.runAuto()
  }

  /** The kinds this person has, by kind, with the things of each (lines and areas aren't a kind). */
  kindsHere(): Map<string, UserFeature[]> {
    const out = new Map<string, UserFeature[]>()
    for (const f of this.features) {
      const kind = kindOf(f)
      if (!kind || (isMarkKind(kind) && !this.takesMarks)) continue
      // A pin whose picture came in a file can't be shared: not counted in a kind it isn't (unshareable).
      if (isMarkKind(kind) && isImportedIcon(f.symbol)) continue
      const list = out.get(kind)
      if (list) list.push(f)
      else out.set(kind, [f])
    }
    return out
  }

  /** The live share notes of this kind: by what the thing is now while it is on the phone, else by the note. */
  private recordsOfKind(kind: string): ShareRecord[] {
    return this.snap.records.filter((r) => {
      const f = r.featureId ? this.features.find((x) => x.id === r.featureId) : undefined
      if (f) return kindOf(f) === kind
      if (kind === TRACK_KIND) return !recordIsMark(r)
      return recordIsMark(r) && markKind(r.symbol ?? '') === kind
    })
  }

  /** Is this kind of mark kept shared? */
  isKept(kind: string): boolean {
    return this.keepSharingNew && !!this.snap.kept?.kept[kind]
  }

  /** Is any kind of mark kept shared (then something may be shared by itself)? */
  anyKept(): boolean {
    return this.keepSharingNew && !!this.snap.kept && Object.keys(this.snap.kept.kept).length > 0
  }

  /** "Don't share this one": a mark of a kind kept shared, left out of it before it goes. */
  async leaveOut(featureId: string): Promise<void> {
    await this.except(featureId)
  }

  /** How a kind stands, for the share screen: what the person has of it, and how its shares stand. */
  kindSummary(kind: string): KindSummary {
    const things = this.kindsHere().get(kind) ?? []
    const here = new Set(things.map((f) => f.id))
    const out: KindSummary = { total: things.length, cant: 0, unshared: 0, sent: 0, waiting: 0, notConfirmed: 0, stopping: 0, notHere: 0, kept: this.isKept(kind) }
    const records = this.recordsOfKind(kind)
    for (const f of things) {
      const mine = records.filter((r) => r.featureId === f.id).sort((a, b) => b.sharedAt - a.sharedAt)
      const rec = mine.find((r) => isLive(r)) ?? mine[0]
      if (!rec) {
        if (this.problemOf(f)) out.cant++
        else out.unshared++
        continue
      }
      if (rec.state === 'sent') out.sent++
      else if (rec.state === 'waiting') out.waiting++
      else if (rec.state === 'sending') out.notConfirmed++
      else out.stopping++
    }
    // Shared, and no longer on this phone (a deleted track, say): still the person's to stop.
    out.notHere = records.filter((r) => !here.has(r.featureId) && r.state !== 'removing').length
    return out
  }

  /** What can't be shared by kind at all, for the share screen: drawn lines and areas, and pins whose picture came in a file. */
  unshareable(): { linesAndAreas: number; pictures: number; marksNotTaken: number } {
    let linesAndAreas = 0
    let pictures = 0
    let marksNotTaken = 0
    for (const f of this.features) {
      const kind = kindOf(f)
      if (!kind) linesAndAreas++
      else if (isMarkKind(kind) && !this.takesMarks) marksNotTaken++
      else if (isMarkKind(kind) && isImportedIcon(f.symbol)) pictures++
    }
    return { linesAndAreas, pictures, marksNotTaken }
  }

  private async writeKept(next: KindSettings): Promise<boolean> {
    try {
      await this.kindStore.write(next)
    } catch {
      return false
    }
    this.set({ kept: next })
    return true
  }

  /** Leave this mark out of its kind kept shared (the person stopped it on its own). */
  private async except(featureId: string): Promise<void> {
    const f = this.features.find((x) => x.id === featureId)
    const kind = f && kindOf(f)
    const kept = this.snap.kept
    if (!kind || !kept?.kept[kind] || kept.kept[kind].except.includes(featureId)) return
    await this.writeKept({ kept: { ...kept.kept, [kind]: { ...kept.kept[kind], except: [...kept.kept[kind].except, featureId] } } })
  }

  private async unexcept(feature: UserFeature): Promise<void> {
    const kind = kindOf(feature)
    const kept = this.snap.kept
    if (!kind || !kept?.kept[kind]?.except.includes(feature.id)) return
    await this.writeKept({ kept: { ...kept.kept, [kind]: { ...kept.kept[kind], except: kept.kept[kind].except.filter((id) => id !== feature.id) } } })
  }

  /**
   * Share all of a kind: every one the person has now that has no share note,
   * one after another. For a kind of mark when new ones are kept shared, the
   * kind is switched on first (so a page closed half way goes on next time),
   * and the rule shares the rest and each new one. Tracks: the finished
   * tracks the person has now, and nothing later.
   */
  async shareKind(kind: string): Promise<{ ok: boolean; message?: string; tried: number; refused: number }> {
    if (this.snap.recordsUnreadable)
      return { ok: false, message: 'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.', tried: 0, refused: 0 }
    if (isMarkKind(kind) && !this.takesMarks) return { ok: false, message: 'The crew app on this phone shares tracks only.', tried: 0, refused: 0 }
    if (isMarkKind(kind) && this.keepSharingNew) {
      if (this.snap.keptUnreadable || !this.snap.kept)
        return { ok: false, message: 'The phone can’t read which kinds you keep shared just now. Try again in a moment.', tried: 0, refused: 0 }
      // A fresh choice: none of the kind left out.
      if (!(await this.writeKept({ kept: { ...this.snap.kept.kept, [kind]: { since: this.now(), except: [] } } })))
        return { ok: false, message: 'The phone couldn’t keep this setting, so nothing was shared. It may be out of space.', tried: 0, refused: 0 }
      this.set({ keptHeld: null, autoRefused: new Map() })
      this.autoTried.clear()
      await this.autoRound()
      return { ok: true, tried: 0, refused: 0 }
    }
    const noted = new Set(this.snap.records.map((r) => r.featureId))
    const todo = (this.kindsHere().get(kind) ?? []).filter((f) => !noted.has(f.id) && !this.problemOf(f))
    let refused = 0
    let message: string | undefined
    for (const f of todo) {
      if (this.stopped) break
      const out = await this.share(f)
      if (!out.ok) {
        refused++
        message ??= out.message
        // Refused for all (full, not on a crew…): the rest would be too.
        if (out.code && ['full', 'not-on-a-crew', 'not-allowed', 'unavailable'].includes(out.code)) break
      }
    }
    return { ok: refused === 0, ...(message ? { message } : {}), tried: todo.length, refused }
  }

  /** Stop sharing all of a kind: switched off (none shared by itself any more), and every share of it stopped. */
  async stopKind(kind: string): Promise<{ stopped: number; waiting: number; notConfirmed: number }> {
    const kept = this.snap.kept
    if (isMarkKind(kind) && kept?.kept[kind]) {
      const { [kind]: _gone, ...rest } = kept.kept
      void _gone
      await this.writeKept({ kept: rest })
    }
    let stopped = 0
    let waiting = 0
    let notConfirmed = 0
    for (const rec of this.recordsOfKind(kind)) {
      if (this.stopped) break
      if (rec.state === 'removing') {
        waiting++
        continue
      }
      const out = await this.stopSharing(rec.id)
      if (out.ok && out.removed) stopped++
      else if (out.ok) waiting++
      else notConfirmed++
    }
    return { stopped, waiting, notConfirmed }
  }

  /**
   * These marks were deleted from the person's map: their shares stop too (a
   * mark says something is there; deleted, it no longer does). Tracks aren't
   * touched: the crew keeps a deleted track until it is stopped. What each
   * stop came to, for the words (words.ts, deletedMarkWords).
   */
  async deleted(featureIds: Iterable<string>): Promise<{ stopped: number; waiting: number; notConfirmed: number }> {
    const ids = new Set(featureIds)
    let stopped = 0
    let waiting = 0
    let notConfirmed = 0
    for (const rec of this.snap.records.filter((r) => recordIsMark(r) && ids.has(r.featureId))) {
      if (this.stopped) break
      if (rec.state === 'removing') {
        waiting++
        continue
      }
      const out = await this.stopSharing(rec.id)
      if (out.ok && out.removed) stopped++
      else if (out.ok) waiting++
      else notConfirmed++
    }
    return { stopped, waiting, notConfirmed }
  }

  /** Has this thing a share note (shared, or being stopped)? Then its sheet shows how it stands, whatever the script takes now. */
  hasShareOf(featureId: string): boolean {
    return this.snap.records.some((r) => r.featureId === featureId)
  }

  /** Are any of these the person's shared marks (for the words before a delete)? */
  marksSharedOf(featureIds: Iterable<string>): number {
    const ids = new Set(featureIds)
    return this.snap.records.filter((r) => recordIsMark(r) && ids.has(r.featureId) && r.state !== 'removing').length
  }

  /** Run the rules that share by themselves, one at a time: once more if asked meanwhile. */
  private runAuto(): void {
    if (this.stopped) return
    if (this.autoRunning) {
      this.autoAgain = true
      return
    }
    void this.autoRound()
  }

  private async autoRound(): Promise<void> {
    if (this.autoRunning) {
      this.autoAgain = true
      return
    }
    this.autoRunning = true
    try {
      do {
        this.autoAgain = false
        await this.followEdits()
        await this.keepShared()
      } while (this.autoAgain && !this.stopped)
    } finally {
      this.autoRunning = false
    }
  }

  /** Shared by the page itself: allowed only when everything it needs to know is known. */
  private autoAllowed(): boolean {
    return (
      !this.stopped &&
      this.takesMarks &&
      this.recordsRead &&
      !this.snap.recordsUnreadable &&
      !this.snap.keptUnreadable &&
      this.snap.status?.canShare === true &&
      !this.snap.keptHeld
    )
  }

  /** A share the page made by itself that the crew app refused: said on the mark, never sent again in this version. */
  private autoRefusedNow(f: UserFeature, out: Extract<ShareOutcome, { ok: false }>): void {
    const refused = new Map(this.snap.autoRefused)
    refused.set(f.id, out.message)
    this.set({ autoRefused: refused })
    // Refused for all, not for this one: nothing more is shared by itself until something changes.
    if (out.code && ['full', 'not-on-a-crew', 'not-allowed', 'unavailable'].includes(out.code)) this.set({ keptHeld: out.message })
  }

  /** The rule (kinds.ts, keptShared): each mark of a kind kept shared that isn't shared yet. */
  private async keepShared(): Promise<void> {
    if (!this.autoAllowed() || !this.snap.kept) return
    const todo = keptShared({
      keepSharingNew: this.keepSharingNew,
      settings: this.snap.kept,
      features: this.features,
      records: this.snap.records,
      open: this.open,
      problem: (f) => this.problemOf(f),
      tried: this.autoTried,
      fingerprint: (f) => this.fingerprintOf(f),
    })
    for (const f of todo) {
      if (!this.autoAllowed()) return
      // Still not shared, still not open: things change while one is sent.
      if (this.open.has(f.id) || this.snap.records.some((r) => r.featureId === f.id)) continue
      this.autoTried.set(f.id, this.fingerprintOf(f))
      const out = await this.share(f)
      if (!out.ok) this.autoRefusedNow(f, out)
    }
  }

  /**
   * A shared mark changed: once its sheet is closed, the crew gets it as it
   * is now, as a new version that replaces the one they have (the old comes
   * off once the new one is sent, as for "Share this version"). A version
   * still on its way and not sent is taken back, so the crew never gets two.
   */
  private async followEdits(): Promise<void> {
    if (!this.autoAllowed()) return
    // The newest live share of each thing, read once (this runs on every change, a letter typed included).
    const newestOf = new Map<string, ShareRecord>()
    for (const r of this.snap.records) {
      if (!r.featureId || !isLive(r) || !recordIsMark(r)) continue
      const had = newestOf.get(r.featureId)
      if (!had || r.sharedAt > had.sharedAt) newestOf.set(r.featureId, r)
    }
    if (!newestOf.size) return
    for (const f of this.features) {
      if (!newestOf.has(f.id) || !isMark(f) || this.open.has(f.id)) continue
      const newest = this.snap.records.find((r) => r.id === newestOf.get(f.id)!.id && isLive(r))
      if (!newest || this.snap.busy.has(newest.id) || this.sharing.has(newest.id)) continue
      const now = this.fingerprintOf(f)
      if (newest.fingerprint === now || this.autoTried.get(f.id) === now || this.problemOf(f)) continue
      if (!this.autoAllowed()) return
      this.autoTried.set(f.id, now)
      const unsent = newest.state !== 'sent'
      const out = await this.share(f, undefined, unsent ? newest.replaces : newest.id)
      if (!out.ok) {
        this.autoRefusedNow(f, out)
        continue
      }
      if (this.snap.autoRefused.has(f.id)) {
        const refused = new Map(this.snap.autoRefused)
        refused.delete(f.id)
        this.set({ autoRefused: refused })
      }
      // Never sent: taken back, so the crew never has the two.
      if (unsent) await this.stopSharing(newest.id)
    }
  }
}
