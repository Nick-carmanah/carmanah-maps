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
  type WaitingList,
} from './bridge'
import { buildTrackItem, trackFingerprint, trackShareProblem, type CrewTrackShape } from './item'
import type { ShareRecord, ShareState, ShareStore } from './shares'
import { crewStyles, type CrewStyle } from './styles'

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

/** Said after the crew app's own words when it has no room for another share ("full"). */
export const FULL_WAY_OUT = 'To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you.'

export interface DrawnTrack {
  item: CrewListItem
  track: CrewTrackShape
  style: CrewStyle
}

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
}

/** What a track's sheet says about sharing it. */
export type ShareView =
  /** Not shared. `problem`: why it can't be, said instead of offering the button. */
  | { kind: 'none'; problem?: string }
  /** The phone couldn't read this person's share notes: not known, and Share isn't offered. */
  | { kind: 'unknown' }
  | {
      kind: 'shared'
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
  layerOn: boolean
  saveLayerOn?: (on: boolean) => void
  /** Make a new share id (a UUID). */
  newId: () => string
  now?: () => number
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

  constructor(bridge: CrewBridge, opts: CrewSessionOptions) {
    this.bridge = bridge
    this.opts = opts
    const alive = () => !this.stopped
    this.statusPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runStatus(), alive)
    this.waitingPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runWaiting(), alive)
    this.listPacer = new Pacer(LIST_EVERY_MS, () => this.now(), () => this.runList(), alive)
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
    }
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
    await this.readRecords()
    this.refresh('start')
  }

  private async readRecords(): Promise<void> {
    try {
      const records = await this.opts.store.list()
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

  /** The list is needed: the layer is on or open, or there are shares to follow. */
  private wantsList(): boolean {
    return this.snap.layerOn || this.panelOpen || this.snap.records.length > 0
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
        this.set({ status, statusProblem: null })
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
    this.unavailable.clear()
    this.tooBig.clear()
    if (from === 'status') {
      // The list in hand is for the old key: not shown, and asked again.
      this.set({ list: null, drawn: [], notDrawn: { notYet: 0, overLimit: 0 } })
      if (this.wantsList()) this.listPacer.ask()
    } else {
      this.set({ drawn: [], notDrawn: { notYet: 0, overLimit: 0 } })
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
    for (const id of [...this.unavailable.keys()]) if (!ids.has(id)) this.unavailable.delete(id)
    for (const id of [...this.tooBig.keys()]) if (!ids.has(id)) this.tooBig.delete(id)
    const styles = crewStyles(wanted.map((i) => i.by.key))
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
    this.set({ drawn: this.snap.layerOn ? drawn : [], notDrawn: { notYet, overLimit } })
  }

  /**
   * get() each track about to be drawn and not here yet, one at a time; once
   * more if the list changed meanwhile. `triggered`: asked for by a newer
   * list, the change event, signal or the layer; one that falls inside a
   * wait is kept for when the wait is up.
   */
  private async fetchBodies(triggered = false): Promise<void> {
    if (!this.snap.layerOn || this.stopped) return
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
    for (const item of this.wanted().slice(0, MAX_DRAWN)) {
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

  /** A new version is sent: the one it replaces comes off now, once per page. */
  private takeOffReplaced(): void {
    for (const rec of this.snap.records) {
      const old = rec.replaces
      if (rec.state !== 'sent' || !old || this.replacing.has(old)) continue
      const earlier = this.snap.records.find((r) => r.id === old)
      if (!earlier || earlier.state === 'removing' || earlier.state === 'stopping') continue
      this.replacing.add(old)
      void this.stopSharing(old)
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

  /** The share of this track to show on its sheet: the newest that isn't on its way out, else the newest. */
  view(feature: UserFeature): ShareView {
    if (this.snap.recordsUnreadable) return { kind: 'unknown' }
    const mine = this.snap.records.filter((r) => r.featureId === feature.id).sort((a, b) => b.sharedAt - a.sharedAt)
    const rec = mine.find((r) => r.state !== 'removing' && r.state !== 'stopping') ?? mine[0]
    if (!rec) {
      const problem = trackShareProblem(feature, this.now())?.message
      return problem ? { kind: 'none', problem } : { kind: 'none' }
    }
    const server = this.freshServerList(rec.id)
    const listed =
      server && server.crewKey !== null && server.crewKey === this.key
        ? server.items.some((i) => i.id === rec.id && i.state === 'sent')
        : null
    return {
      kind: 'shared',
      record: rec,
      state: rec.state,
      changed: rec.fingerprint !== trackFingerprint(feature),
      listed,
      busy: this.snap.busy.has(rec.id),
      older: mine.filter((r) => r.id !== rec.id),
    }
  }

  /** The shares in the current deployment's whole, fresh server list: true/false for an id, or null when not known. */
  private listedNow(id: string, crewKey: string | undefined): boolean | null {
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
      if (!item.by.me || item.kind !== 'track') continue
      // Without a note of it, only the server's list says it's shared: the phone's copy may be from before a Stop.
      if (!list?.fromServer) continue
      // Stopped here, confirmed: only a list from the server asked after that can show it again.
      const removed = this.removedAt.get(item.id)
      if (removed !== undefined && this.listEpoch < removed) continue
      out.set(item.id, {
        id: item.id,
        featureId: '',
        sharedAt: item.sharedAt ?? item.madeAt,
        state: item.state === 'sent' ? 'sent' : 'waiting',
        busy: false,
        listed: list.crewKey === this.key ? item.state === 'sent' : null,
        elsewhere: false,
      })
    }
    for (const rec of this.snap.records) {
      out.set(rec.id, {
        id: rec.id,
        featureId: rec.featureId,
        sharedAt: rec.sharedAt,
        state: rec.state,
        busy: this.snap.busy.has(rec.id),
        listed: this.listedNow(rec.id, rec.crewKey),
        elsewhere: !!rec.crewKey && this.key !== undefined && rec.crewKey !== this.key,
      })
    }
    return [...out.values()].sort((a, b) => (b.sharedAt ?? 0) - (a.sharedAt ?? 0))
  }

  /** The states of the shares of these tracks (for what deleting them leaves with the crew). */
  sharesOf(featureIds: Iterable<string>): ShareState[] {
    const ids = new Set(featureIds)
    return this.snap.records.filter((r) => ids.has(r.featureId)).map((r) => r.state)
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
      return { ok: false, message: 'The phone can’t read which tracks you’ve shared just now, so nothing new is shared. Try again in a moment.' }
    const id = again?.id ?? this.opts.newId()
    const built = buildTrackItem(feature, id, new Date(this.now()))
    if (!built.ok) return { ok: false, message: built.message, code: built.problem }
    const replacing = again?.replaces ?? replaces
    const crewKey = again?.crewKey ?? this.key
    const rec: ShareRecord = {
      id,
      featureId: feature.id,
      sharedAt: again?.sharedAt ?? this.now(),
      state: 'sending',
      fingerprint: again?.fingerprint ?? trackFingerprint(feature),
      ...(replacing ? { replaces: replacing } : {}),
      ...(crewKey ? { crewKey } : {}),
    }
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

  /** Stop sharing: the app removes it from the crew, now or when it has signal. */
  async stopSharing(id: string): Promise<StopOutcome> {
    // A second tap while the first is on its way sends nothing: one remove(), one answer.
    if (this.stoppingNow.has(id)) return { ok: false, code: 'busy', message: 'Stopping is already on its way.' }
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
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }
}
