/**
 * Sharing with the crew while the map page is open: what the crew app last
 * said, this person's shares, and the crew-mates' tracks being drawn.
 * No React and no map here, so every rule is tested on its own
 * (test/crew-share.test.ts, test/crew-share-states.test.ts); useCrew
 * (src/hooks/useCrew.ts) shows it.
 *
 * The rules of the join (docs/crew-app-handoff.md §16):
 *  - Every call has our 10 s limit (bridge.ts); silence is "not available
 *    right now", and nothing waits on it.
 *  - Each call is asked at most once at a time and no more often than its
 *    pace: list() once a minute, status() and waiting() once every 5 s.
 *    A second ask inside the pace is answered when it is up. So a script
 *    that sends its change event from inside a call, or before every
 *    answer, can't make the page spin.
 *  - get() only for crew-mates' tracks about to be drawn, one at a time.
 *    One that can't be had is asked for again on a newer list, when the
 *    phone finds signal, and on the change event, at most every 30 s.
 *  - When crewKey changes (another deployment, another person) everything
 *    drawn is dropped and the list asked for again. A missing crewKey is
 *    not a change.
 *  - Asked again when the sheet or the layer opens, when the phone finds
 *    signal, when the page comes back into view, and on the app's change
 *    event. Nothing else polls.
 *  - Other people's tracks live in this object's memory only.
 *
 * What the screens say about a share is only what is known: "Shared" once
 * share() answered sent or a fresh list from the server has it as sent; a
 * share note goes only when remove() answered or a fresh list from the
 * server lacks it (shares.ts, ShareState).
 */
import type { UserFeature } from '../features'
import {
  CrewError,
  crewProblem,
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
  private fetching = false
  private fetchAgain = false
  /** No get() before this: the app went quiet on one. */
  private bodiesQuietUntil = 0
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
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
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
      this.bodiesQuietUntil = 0
    }
    if (reason === 'online' || reason === 'change' || reason === 'layer') void this.fetchBodies()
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
      void this.fetchBodies()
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
      (err: unknown) => this.set({ statusProblem: err instanceof CrewError ? err : new CrewError('unavailable') }),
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
        void this.fetchBodies()
      },
      (err: unknown) => this.set({ listProblem: err instanceof CrewError ? err : new CrewError('unavailable') }),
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

  /** Crew-mates' tracks to draw: tracks only, not this person's own, newest first. */
  private wanted(): CrewListItem[] {
    const items = this.snap.list?.items ?? []
    return items
      .filter((i) => i.kind === 'track' && !i.by.me)
      .sort((a, b) => (b.sharedAt ?? b.madeAt ?? 0) - (a.sharedAt ?? a.madeAt ?? 0))
  }

  private redraw(): void {
    const wanted = this.wanted()
    const ids = new Set(wanted.map((i) => i.id))
    // Stopped sharing, or gone from the list: no longer kept.
    for (const id of [...this.bodies.keys()]) if (!ids.has(id)) this.bodies.delete(id)
    for (const id of [...this.unavailable.keys()]) if (!ids.has(id)) this.unavailable.delete(id)
    const styles = crewStyles(wanted.map((i) => i.by.key))
    const drawn: DrawnTrack[] = []
    let positions = 0
    let notYet = 0
    let overLimit = Math.max(0, wanted.length - MAX_DRAWN)
    for (const item of wanted.slice(0, MAX_DRAWN)) {
      const track = this.bodies.get(item.id)
      if (!track) {
        // Not here yet; past the positions the map draws, it never will be.
        if (positions >= MAX_DRAWN_POSITIONS) overLimit++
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

  /** get() each track about to be drawn and not here yet, one at a time; once more if the list changed meanwhile. */
  private async fetchBodies(): Promise<void> {
    if (!this.snap.layerOn || this.stopped) return
    if (this.fetching) {
      this.fetchAgain = true
      return
    }
    this.fetching = true
    try {
      do {
        this.fetchAgain = false
        await this.fetchRound()
      } while (this.fetchAgain && !this.stopped)
    } finally {
      this.fetching = false
    }
  }

  private async fetchRound(): Promise<void> {
    const key = this.key
    for (const item of this.wanted().slice(0, MAX_DRAWN)) {
      if (this.stopped || !this.snap.layerOn || this.key !== key) return
      if (this.now() < this.bodiesQuietUntil) return
      if (this.bodies.has(item.id)) continue
      const failedAt = this.unavailable.get(item.id)
      if (failedAt !== undefined && this.now() >= failedAt && this.now() - failedAt < RETRY_BODY_MS) continue
      // No more than can be drawn is ever held.
      let held = 0
      for (const t of this.bodies.values()) held += t.positions
      if (held >= MAX_DRAWN_POSITIONS) return
      if (!this.wanted().some((i) => i.id === item.id)) continue
      try {
        const body = await this.bridge.get(item.id)
        if (this.key !== key) return
        this.bodies.set(item.id, body.track)
        this.unavailable.delete(item.id)
      } catch (err) {
        // Silence: the app is busy or gone quiet; asked again later, not at once.
        if (crewProblem(err) === 'no-answer') {
          this.bodiesQuietUntil = this.now() + RETRY_BODY_MS
          this.redraw()
          return
        }
        this.unavailable.set(item.id, this.now())
      }
      this.redraw()
    }
  }

  // ---- this person's shares ----

  /** The list in hand, if it came from the server and was asked for after this share last changed. */
  private freshServerList(id: string): CrewList | null {
    const list = this.snap.list
    return list?.fromServer && this.listEpoch >= (this.recEpoch.get(id) ?? 0) ? list : null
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
      let state: ShareState | 'drop' = rec.state
      if (queued) {
        if (queued.action === 'share' && (rec.state === 'sending' || rec.state === 'waiting')) state = 'waiting'
        if (queued.action === 'remove' && (rec.state === 'stopping' || rec.state === 'removing')) state = 'removing'
      } else if (rec.state === 'sending' || rec.state === 'waiting') {
        if (onServer?.state === 'sent') state = 'sent'
        // Left the app's queue unsent: not confirmed, with Try again.
        else if (rec.state === 'waiting' && notQueued) state = 'sending'
      } else if (rec.state === 'removing' || rec.state === 'stopping') {
        if (server && !onServer) state = 'drop'
        // The app doesn't hold the removal any more: stopping isn't confirmed until the server's list says so.
        else if (rec.state === 'removing' && notQueued) state = 'stopping'
      }
      if (state === 'drop') {
        dropped.push(rec.id)
        continue
      }
      if (state !== rec.state) {
        const r = { ...rec, state }
        changed.push(r)
        next.push(r)
      } else next.push(rec)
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

  /** Everything this person shared that this phone knows of, newest first: their notes, and the crew's list. */
  mine(): MyShare[] {
    const out = new Map<string, MyShare>()
    for (const item of this.snap.list?.items ?? []) {
      if (!item.by.me || item.kind !== 'track') continue
      out.set(item.id, {
        id: item.id,
        featureId: '',
        sharedAt: item.sharedAt ?? item.madeAt,
        state: item.state === 'sent' ? 'sent' : 'waiting',
        busy: false,
      })
    }
    for (const rec of this.snap.records) {
      out.set(rec.id, { id: rec.id, featureId: rec.featureId, sharedAt: rec.sharedAt, state: rec.state, busy: this.snap.busy.has(rec.id) })
    }
    return [...out.values()].sort((a, b) => (b.sharedAt ?? 0) - (a.sharedAt ?? 0))
  }

  /**
   * Share this saved track. The note is kept before the call, so an id is
   * never lost: a share that got no answer is sent again under the same id
   * (`again`), which the app counts as one item; a Try again that is refused
   * keeps its note, since the first try may have gone through.
   */
  async share(feature: UserFeature, again?: ShareRecord, replaces?: string): Promise<ShareOutcome> {
    if (this.snap.recordsUnreadable)
      return { ok: false, message: 'The phone can’t read which tracks you’ve shared just now, so nothing new is shared. Try again in a moment.' }
    const id = again?.id ?? this.opts.newId()
    const built = buildTrackItem(feature, id, new Date(this.now()))
    if (!built.ok) return { ok: false, message: built.message, code: built.problem }
    const replacing = again?.replaces ?? replaces
    const rec: ShareRecord = {
      id,
      featureId: feature.id,
      sharedAt: again?.sharedAt ?? this.now(),
      state: 'sending',
      fingerprint: again?.fingerprint ?? trackFingerprint(feature),
      ...(replacing ? { replaces: replacing } : {}),
    }
    try {
      await this.putRecord(rec)
    } catch {
      if (!again) await this.dropRecord(id)
      return { ok: false, message: 'The phone couldn’t keep a note of this share, so nothing was sent. It may be out of space.' }
    }
    this.setBusy(id, true)
    try {
      const answer = await this.bridge.share(built.item)
      await this.putRecord({ ...rec, state: answer.state }).catch(() => {})
      return { ok: true, state: answer.state }
    } catch (err) {
      const problem = crewProblem(err)
      // No answer, or one that can't be read: it may have gone. Not confirmed, with Try again under the same id.
      if (problem === 'no-answer' || problem === 'nonsense') return { ok: true, state: 'sending' }
      // Refused. A first try: nothing was shared. Said once, in the app's words; never sent again by itself.
      if (!again) await this.dropRecord(id)
      const message = (err as Error).message
      return { ok: false, message: problem === 'full' ? `${message} ${FULL_WAY_OUT}` : message, code: problem }
    } finally {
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
    const rec = this.snap.records.find((r) => r.id === id)
    const marked: ShareRecord = rec
      ? { ...rec, state: 'stopping' }
      : { id, featureId: '', sharedAt: this.now(), state: 'stopping', fingerprint: '' }
    await this.putRecord(marked).catch(() => {})
    this.setBusy(id, true)
    try {
      const answer = await this.bridge.remove(id)
      if (answer.state === 'removed') {
        await this.dropRecord(id)
        return { ok: true, removed: true }
      }
      await this.putRecord({ ...marked, state: 'removing' }).catch(() => {})
      return { ok: true, removed: false }
    } catch (err) {
      const problem = crewProblem(err)
      if (problem === 'gone') {
        // Not there: nothing is shared under this id.
        await this.dropRecord(id)
        return { ok: true, removed: true }
      }
      // Refused outright: still shared as it was. No answer: not confirmed, and the note stays (Stop again).
      if (problem !== 'no-answer' && problem !== 'nonsense') {
        if (rec) await this.putRecord(rec).catch(() => {})
        else await this.dropRecord(id)
      }
      return { ok: false, message: (err as Error).message, code: problem }
    } finally {
      this.setBusy(id, false)
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }
}
