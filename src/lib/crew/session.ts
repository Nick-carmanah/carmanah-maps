/**
 * Sharing with the crew while the map page is open: what the crew app last
 * said, this person's shares, and the crew-mates' tracks being drawn.
 * No React and no map here, so every rule is tested on its own
 * (test/crew-share.test.ts); useCrew (src/hooks/useCrew.ts) shows it.
 *
 * The rules of the join (docs/crew-app-handoff.md §16):
 *  - Every call has our 10 s limit (bridge.ts); silence is "not available
 *    right now", and nothing waits on it.
 *  - list() is never asked more than once a minute, whatever asks for it:
 *    a second ask inside the minute is answered when the minute is up.
 *  - get() only for crew-mates' tracks about to be drawn, one at a time.
 *    One that can't be had is left out and said, never retried in a loop.
 *  - When crewKey changes (another deployment, another person, a new
 *    sign-in) everything drawn is dropped and the list asked for again.
 *  - Asked again when the sheet or the layer opens, when the phone finds
 *    signal, when the page comes back into view, and on the app's change
 *    event. Nothing else polls.
 *  - Other people's tracks live in this object's memory only.
 */
import type { UserFeature } from '../features'
import {
  CrewError,
  crewProblem,
  type CrewBridge,
  type CrewList,
  type CrewListItem,
  type CrewStatus,
  type WaitingEntry,
} from './bridge'
import { buildTrackItem, trackFingerprint, trackShareProblem, type CrewTrackShape } from './item'
import type { ShareRecord, ShareState, ShareStore } from './shares'
import { crewStyles, type CrewStyle } from './styles'

/** list() at most this often. */
export const LIST_EVERY_MS = 60_000
/** Crew-mates' tracks drawn at most, newest first. */
export const MAX_DRAWN = 100
/** Positions drawn at most, all crew tracks together. */
export const MAX_DRAWN_POSITIONS = 300_000

/** Said after the crew app's own words when it has no room for another share ("full"). */
export const FULL_WAY_OUT = 'To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you.'

/** Why a track can't be shared, kept per version of the track (a change makes a new feature object). */
const problems = new WeakMap<UserFeature, string | null>()
function problemOf(feature: UserFeature, now: number): string | null {
  let problem = problems.get(feature)
  if (problem === undefined) {
    problem = trackShareProblem(feature, now)?.message ?? null
    problems.set(feature, problem)
  }
  return problem
}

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
  waiting: WaitingEntry[] | null
  layerOn: boolean
  /** Crew-mates' tracks on the map, newest first. */
  drawn: DrawnTrack[]
  /** Crew-mates' tracks in the list that aren't drawn: can't be had right now, or past the limits. */
  notDrawn: number
  /** This person's shares on this phone. */
  records: ShareRecord[]
  /** Share ids with a call in flight. */
  busy: ReadonlySet<string>
}

/** What a track's sheet says about sharing it. */
export type ShareView =
  /** Not shared. `problem`: why it can't be, said instead of offering the button. */
  | { kind: 'none'; problem?: string }
  | {
      kind: 'shared'
      record: ShareRecord
      state: ShareState
      /** The line has changed since it was shared: the crew has the old one. */
      changed: boolean
      /** In the crew's list from the server (true), missing from it (false), or not known (null). */
      listed: boolean | null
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

export class CrewSession {
  private readonly bridge: CrewBridge
  private readonly opts: CrewSessionOptions
  private snap: CrewSnapshot
  private readonly listeners = new Set<() => void>()
  /** The crewKey last seen; undefined until one is. */
  private key: string | null | undefined = undefined
  private listLast = -Infinity
  private listTimer: ReturnType<typeof setTimeout> | null = null
  private listInFlight = false
  private listAgain = false
  private statusInFlight: Promise<void> | null = null
  private statusAgain = false
  private waitingInFlight: Promise<void> | null = null
  private waitingAgain = false
  private readonly bodies = new Map<string, CrewTrackShape>()
  private readonly unavailable = new Set<string>()
  private fetching = false
  private stopped = false
  private panelOpen = false
  private offChange: (() => void) | null = null
  /** Goes up whenever a share record changes: a waiting() or list() asked before that is out of date for it. */
  private epoch = 0
  /** The epoch each share last changed at. */
  private readonly recEpoch = new Map<string, number>()
  /** The epoch when the list in hand was asked for. */
  private listEpoch = -1

  constructor(bridge: CrewBridge, opts: CrewSessionOptions) {
    this.bridge = bridge
    this.opts = opts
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
      notDrawn: 0,
      records: [],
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
    try {
      this.set({ records: await this.opts.store.list() })
    } catch {
      // Their database can't be read just now: nothing is shown as shared, and nothing breaks.
    }
    this.refresh('start')
  }

  stop(): void {
    this.stopped = true
    this.offChange?.()
    this.offChange = null
    if (this.listTimer) clearTimeout(this.listTimer)
    this.listeners.clear()
  }

  /**
   * Ask again, for one of the join's reasons: the sheet or the layer opened,
   * the phone found signal, the page came back into view, the app said
   * something changed, or the page started.
   */
  refresh(_reason: 'start' | 'sheet' | 'layer' | 'online' | 'visible' | 'change'): void {
    void this.askStatus()
    if (this.snap.records.length) void this.askWaiting()
    if (this.wantsList()) this.askList()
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
      this.askList()
      void this.fetchBodies()
    }
  }

  // ---- status ----

  private askStatus(): Promise<void> {
    // Asked while one is on its way (less than 10 s ago): that one's answer is what the
    // caller gets, and it is asked again after it, so nothing newer is missed.
    if (this.statusInFlight) {
      this.statusAgain = true
      return this.statusInFlight
    }
    const asking = this.bridge
      .status()
      .then(
        (status) => {
          this.noteKey(status.crewKey, 'status')
          this.set({ status, statusProblem: null })
        },
        (err: unknown) => this.set({ statusProblem: err instanceof CrewError ? err : new CrewError('unavailable') }),
      )
      .finally(() => {
        this.statusInFlight = null
        if (this.statusAgain && !this.stopped) {
          this.statusAgain = false
          void this.askStatus()
        }
      })
    this.statusInFlight = asking
    return asking
  }

  /** Ask the app's status now (the confirm sheet needs the audience). */
  status(): Promise<CrewStatus | null> {
    return this.askStatus().then(() => (this.snap.statusProblem ? null : this.snap.status))
  }

  // ---- crewKey ----

  /** A crewKey seen in an answer. A new one drops everything drawn and asks again. */
  private noteKey(key: string | null, from: 'status' | 'list'): void {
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
      this.set({ list: null, drawn: [], notDrawn: 0 })
      if (this.wantsList()) this.askList()
    } else {
      this.set({ drawn: [], notDrawn: 0 })
    }
  }

  // ---- list: never more than once a minute ----

  /** Ask for the list now, or when the minute since the last ask is up. */
  askList(): void {
    if (this.stopped) return
    if (this.listInFlight) {
      this.listAgain = true
      return
    }
    const wait = this.listLast + LIST_EVERY_MS - this.now()
    if (wait > 0) {
      this.listTimer ??= setTimeout(() => {
        this.listTimer = null
        this.askList()
      }, wait)
      return
    }
    this.listInFlight = true
    this.listLast = this.now()
    const epoch = this.epoch
    this.set({ listAskedAt: this.listLast })
    this.bridge
      .list()
      .then(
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
      .finally(() => {
        this.listInFlight = false
        if (this.listAgain) {
          this.listAgain = false
          this.askList()
        }
      })
  }

  // ---- waiting ----

  private askWaiting(): Promise<void> {
    if (this.waitingInFlight) {
      this.waitingAgain = true
      return this.waitingInFlight
    }
    const epoch = this.epoch
    const asking = this.bridge
      .waiting()
      .then(
        (waiting) => {
          // A share changed while this was asked: this answer may not have it yet.
          if (epoch !== this.epoch) {
            this.waitingAgain = true
            return
          }
          this.set({ waiting })
          this.reconcile()
        },
        () => {
          // Not known right now: the shares keep their last state.
        },
      )
      .finally(() => {
        this.waitingInFlight = null
        if (this.waitingAgain && !this.stopped) {
          this.waitingAgain = false
          void this.askWaiting()
        }
      })
    this.waitingInFlight = asking
    return asking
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
    const styles = crewStyles(wanted.map((i) => i.by.key))
    const drawn: DrawnTrack[] = []
    let positions = 0
    for (const item of wanted) {
      if (drawn.length >= MAX_DRAWN) break
      const track = this.bodies.get(item.id)
      if (!track) continue
      if (positions + track.positions > MAX_DRAWN_POSITIONS) continue
      positions += track.positions
      drawn.push({ item, track, style: styles.get(item.by.key)! })
    }
    this.set({ drawn: this.snap.layerOn ? drawn : [], notDrawn: wanted.length - drawn.length })
  }

  /** get() each track about to be drawn and not here yet, one at a time. */
  private async fetchBodies(): Promise<void> {
    if (this.fetching || !this.snap.layerOn) return
    this.fetching = true
    try {
      const key = this.key
      for (const item of this.wanted().slice(0, MAX_DRAWN)) {
        if (this.stopped || !this.snap.layerOn || this.key !== key) break
        if (this.bodies.has(item.id) || this.unavailable.has(item.id)) continue
        // No more than can be drawn is ever held.
        let held = 0
        for (const t of this.bodies.values()) held += t.positions
        if (held >= MAX_DRAWN_POSITIONS) break
        if (!this.wanted().some((i) => i.id === item.id)) continue
        try {
          const body = await this.bridge.get(item.id)
          if (this.key !== key) break
          this.bodies.set(item.id, body.track)
          this.redraw()
        } catch (err) {
          // Silence: the app is busy or gone quiet; the next ask tries again. Anything else: left out until the list changes.
          if (crewProblem(err) === 'no-answer') break
          this.unavailable.add(item.id)
          this.redraw()
        }
      }
    } finally {
      this.fetching = false
    }
  }

  // ---- this person's shares ----

  private async saveRecords(records: ShareRecord[], changed: ShareRecord[], dropped: string[]): Promise<void> {
    this.set({ records })
    for (const r of changed) await this.opts.store.put(r).catch(() => {})
    for (const id of dropped) await this.opts.store.drop(id).catch(() => {})
  }

  /** Bring the shares up to date with what the app says is waiting and what the crew's list has. */
  private reconcile(): void {
    const waiting = this.snap.waiting
    const list = this.snap.list
    if (!waiting && !list) return
    const fromServer = list?.fromServer ? new Set(list.items.map((i) => i.id)) : null
    /** In the server's list, not in it, or not known (no such list, or asked before this share last changed). */
    const listed = (id: string): boolean | null => (fromServer && this.listFresh(id) ? fromServer.has(id) : null)
    const changed: ShareRecord[] = []
    const dropped: string[] = []
    const next: ShareRecord[] = []
    for (const rec of this.snap.records) {
      if (this.snap.busy.has(rec.id)) {
        next.push(rec)
        continue
      }
      const w = waiting?.find((e) => e.id === rec.id)
      let state: ShareState | 'drop' = rec.state
      if (w) state = w.action === 'share' ? 'waiting' : 'removing'
      else if (waiting && rec.state === 'removing') state = listed(rec.id) ? 'removing' : 'drop'
      else if (waiting && rec.state === 'waiting') state = 'sent'
      else if (rec.state === 'sending' && listed(rec.id)) state = 'sent'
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
    if (changed.length || dropped.length) void this.saveRecords(next, changed, dropped)
  }

  private setBusy(id: string, busy: boolean): void {
    const next = new Set(this.snap.busy)
    if (busy) next.add(id)
    else next.delete(id)
    this.set({ busy: next })
  }

  /** The list in hand was asked for after this share last changed. */
  private listFresh(id: string): boolean {
    return this.listEpoch >= (this.recEpoch.get(id) ?? 0)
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

  /** The share of this track to show on its sheet: the newest that isn't on its way out, else the one that is. */
  view(feature: UserFeature): ShareView {
    const mine = this.snap.records.filter((r) => r.featureId === feature.id).sort((a, b) => b.sharedAt - a.sharedAt)
    const rec = mine.find((r) => r.state !== 'removing') ?? mine[0]
    if (!rec) {
      const problem = problemOf(feature, this.now())
      return problem ? { kind: 'none', problem } : { kind: 'none' }
    }
    const list = this.snap.list
    const listed =
      list?.fromServer && list.crewKey === this.key && this.listFresh(rec.id) ? list.items.some((i) => i.id === rec.id) : null
    return {
      kind: 'shared',
      record: rec,
      state: rec.state,
      changed: rec.state !== 'removing' && rec.fingerprint !== trackFingerprint(feature),
      listed,
      busy: this.snap.busy.has(rec.id),
    }
  }

  /**
   * Share this saved track. The record is kept before the call, so an id is
   * never lost: a share that got no answer is sent again under the same id
   * (`again`), which the app counts as one item.
   */
  async share(feature: UserFeature, again?: ShareRecord): Promise<ShareOutcome> {
    const id = again?.id ?? this.opts.newId()
    const built = buildTrackItem(feature, id, new Date(this.now()))
    if (!built.ok) return { ok: false, message: built.message, code: built.problem }
    const rec: ShareRecord = {
      id,
      featureId: feature.id,
      sharedAt: again?.sharedAt ?? this.now(),
      state: 'sending',
      fingerprint: again?.fingerprint ?? trackFingerprint(feature),
    }
    try {
      await this.putRecord(rec)
    } catch {
      await this.dropRecord(id)
      return { ok: false, message: 'The phone couldn’t keep a note of this share, so nothing was sent. It may be out of space.' }
    }
    this.setBusy(id, true)
    try {
      const answer = await this.bridge.share(built.item)
      await this.putRecord({ ...rec, state: answer.state }).catch(() => {})
      return { ok: true, state: answer.state }
    } catch (err) {
      const problem = crewProblem(err)
      if (problem === 'no-answer' || problem === 'nonsense') {
        // It may have gone: kept as "not confirmed", with Try again under the same id.
        return { ok: true, state: 'sending' }
      }
      // Refused: nothing was shared. Said once, in the app's words; never sent again by itself.
      await this.dropRecord(id)
      const message = (err as Error).message
      return { ok: false, message: problem === 'full' ? `${message} ${FULL_WAY_OUT}` : message, code: problem }
    } finally {
      this.setBusy(id, false)
      void this.askStatus()
      void this.askWaiting()
      if (this.wantsList()) this.askList()
    }
  }

  /** Share the track as it is now under a new id, then stop sharing the old one (there is no update). */
  async shareChanged(feature: UserFeature, old: ShareRecord): Promise<ShareOutcome> {
    const out = await this.share(feature)
    if (out.ok) await this.stopSharing(old.id)
    return out
  }

  /** Stop sharing: the app removes it from the crew, now or when it has signal. */
  async stopSharing(id: string): Promise<ShareOutcome & { removed?: boolean }> {
    const rec = this.snap.records.find((r) => r.id === id)
    const marked: ShareRecord = rec
      ? { ...rec, state: 'removing' }
      : { id, featureId: '', sharedAt: this.now(), state: 'removing', fingerprint: '' }
    await this.putRecord(marked).catch(() => {})
    this.setBusy(id, true)
    try {
      const answer = await this.bridge.remove(id)
      if (answer.state === 'removed') {
        await this.dropRecord(id)
        return { ok: true, state: 'sent', removed: true }
      }
      return { ok: true, state: 'waiting' }
    } catch (err) {
      const problem = crewProblem(err)
      if (problem === 'gone') {
        // Not there: nothing is shared under this id.
        await this.dropRecord(id)
        return { ok: true, state: 'sent', removed: true }
      }
      if (problem !== 'no-answer' && problem !== 'nonsense' && rec) await this.putRecord(rec).catch(() => {})
      return { ok: false, message: (err as Error).message, code: problem }
    } finally {
      this.setBusy(id, false)
      void this.askStatus()
      void this.askWaiting()
      if (this.wantsList()) this.askList()
    }
  }
}
