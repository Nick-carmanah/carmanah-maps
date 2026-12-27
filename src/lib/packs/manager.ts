import type { FileStore } from '../storage/files'
import type { PackArea } from './area.ts'
import { packIdFor, type PackManifest } from './manifest.ts'
import { packRegistry, type PackRegistry } from './registry'
import {
  defaultDeps,
  downloadSmallArea,
  readJob,
  runJob,
  saveJob,
  type AreaRequest,
  type Deps,
  type PackJob,
  type PlannedDownload,
  type Progress,
} from './download'
import { plainError } from '../plain-errors'
import { removeReplaced, replacedOutcome } from './follow.ts'

/**
 * Downloads in progress, for the offline-maps sheet. A download keeps going
 * while the sheet is closed; it pauses when the app is closed or the phone
 * suspends it, and carries on from where it stopped next time (by itself if
 * it was running, or with Resume).
 */

/**
 * An update of a fire's map being prepared, kept here rather than in the
 * sheet, so closing and reopening Offline maps shows the same step:
 * working out the size, or the size with Download and Cancel.
 */
export type UpdatePlan =
  | { state: 'checking' }
  | {
      state: 'ready'
      req: AreaRequest
      planned: PlannedDownload | null
      /** Part of the area is outside the hosted maps (that part will need signal). */
      partial: boolean
      small: { tiles: number; estimate: number } | null
      at: number
    }
  /** Download tapped: being put on the list (a second tap starts nothing). */
  | { state: 'starting' }
  | { state: 'failed'; message: string }

/** A size worked out longer ago than this is worked out again. */
export const PLAN_KEEPS_MS = 30 * 60_000

export interface ActiveDownload {
  id: string
  name: string
  progress: Progress
  controller: AbortController
  /** An update of a fire's map: the map it replaces. */
  replaces?: string
}

type Listener = () => void

export interface SmallSources {
  tileJsonUrl: string
  terrainUrl: (z: number, x: number, y: number) => string
}

export class PackDownloads {
  active = new Map<string, ActiveDownload>()
  /** Updates being prepared, by the map they update. One that is checking or ready holds the map. */
  updatePlans = new Map<string, UpdatePlan>()
  private listeners = new Set<Listener>()
  private resumed = false

  constructor(
    private registry: PackRegistry = packRegistry,
    private deps: () => Deps = defaultDeps,
    private onDone: (m: PackManifest, replaced?: 'removed' | 'kept') => void = () => {},
    private onFail: (name: string, message: string) => void = () => {},
  ) {}

  /** Toasts from the app: set once by the UI. */
  setNotifier(onDone: (m: PackManifest, replaced?: 'removed' | 'kept') => void, onFail: (name: string, message: string) => void) {
    this.onDone = onDone
    this.onFail = onFail
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private notify() {
    for (const fn of this.listeners) fn()
  }

  private async store(): Promise<FileStore> {
    const store = await this.registry.store()
    if (!store) throw new Error('This browser can’t keep offline maps. Use the Carmanah app, or Chrome, Firefox or Safari 26+.')
    return store
  }

  /** A pack id not already on the phone: `c40983-20261118`, then `-2`, `-3`… */
  /**
   * Ids a map, download or update on the phone names as the map it
   * replaces: never handed out to a new map, which would be taken for the
   * old one (removed on its account, or called kept beside its update).
   */
  private named(): string[] {
    return [...this.registry.packs, ...this.registry.jobs, ...this.active.values()].map((x) => x.replaces).filter((r): r is string => !!r)
  }

  async freeId(label: string): Promise<string> {
    const store = await this.store()
    const base = packIdFor(label, new Date())
    const taken = new Set([...(await store.list('')), ...this.named()])
    if (!taken.has(base)) return base
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
  }

  /**
   * Is this map being updated: an update planned, downloading, or left
   * paused or interrupted (its job names it, which survives a restart)?
   * `except` leaves out the download asking.
   */
  isUpdating(mapId: string, except?: string): boolean {
    const plan = this.updatePlans.get(mapId)
    if (plan && plan.state !== 'failed') return true
    for (const a of this.active.values()) if (a.replaces === mapId && a.id !== except) return true
    return this.registry.jobs.some((j) => j.replaces === mapId && j.id !== except)
  }

  /** Hold a map for an update while it is planned. False if it is already being updated: nothing to start. */
  claimUpdate(mapId: string): boolean {
    if (this.isUpdating(mapId)) return false
    this.updatePlans.set(mapId, { state: 'checking' })
    this.notify()
    return true
  }

  /** The update's size is known (or it can't be made): kept for the sheet, open or not. */
  setUpdatePlan(mapId: string, plan: UpdatePlan): void {
    if (!this.updatePlans.has(mapId)) return // cancelled meanwhile
    this.updatePlans.set(mapId, plan)
    this.notify()
  }

  /** The prepared update, or null; one ready too long ago is let go (sizes go stale). */
  updatePlan(mapId: string, now = Date.now()): UpdatePlan | null {
    const plan = this.updatePlans.get(mapId) ?? null
    if (plan?.state === 'ready' && now - plan.at > PLAN_KEEPS_MS) {
      this.updatePlans.delete(mapId)
      return null
    }
    return plan
  }

  releaseUpdate(mapId: string): void {
    if (this.updatePlans.delete(mapId)) this.notify()
  }

  /**
   * Start a prepared update. Under a free id if the one picked when it was
   * planned has since been taken (the same fire downloaded meanwhile). The
   * map is let go if it can't start; once it is on the list, its download
   * holds the map.
   */
  async startUpdate(mapId: string, small: SmallSources): Promise<void> {
    const plan = this.updatePlans.get(mapId)
    if (plan?.state !== 'ready') return
    // A second tap while this one is being put on the list starts nothing and changes nothing.
    this.updatePlans.set(mapId, { state: 'starting' })
    this.notify()
    try {
      const store = await this.store()
      const taken = new Set([...(await store.list('')), ...this.active.keys(), ...this.named()])
      const id = taken.has(plan.req.id) ? await this.freeId(plan.req.fireNumber ?? plan.req.name) : plan.req.id
      // Resolves when the download is on the list (so "Updating…" is said as it starts), not when it ends.
      await new Promise<void>((registered, failed) => {
        const go = plan.planned
          ? this.start({ ...plan.planned, job: { ...plan.planned.job, id } }, registered)
          : this.startSmall({ ...plan.req, id }, small, registered)
        go.then(() => registered(), failed)
      })
    } catch (err) {
      this.updatePlans.set(mapId, { state: 'failed', message: plainError(err) })
      this.notify()
      throw err
    } finally {
      // On the list (the download now holds the map) or not: the plan has done its part.
      if (this.updatePlans.get(mapId)?.state === 'starting') this.updatePlans.delete(mapId)
      this.notify()
    }
  }

  private async run(
    id: string,
    name: string,
    job: PackJob | null,
    work: (signal: AbortSignal, onProgress: (p: Progress) => void) => Promise<PackManifest>,
    replaces?: string,
    onRegistered?: () => void,
  ) {
    if (this.active.has(id)) return
    if (replaces) {
      // One update of a map at a time: a second can't start beside the first (a planning claim doesn't count).
      const other =
        [...this.active.values()].some((a) => a.replaces === replaces && a.id !== id) ||
        this.registry.jobs.some((j) => j.replaces === replaces && j.id !== id)
      if (other) throw new Error('This map is already being updated.')
    }
    const controller = new AbortController()
    const entry: ActiveDownload = { id, name, controller, progress: { done: 0, total: job?.bytesTotal ?? 0, waiting: false }, ...(replaces ? { replaces } : {}) }
    this.active.set(id, entry)
    // The download now holds the map: its prepared plan has done its part.
    if (replaces && this.updatePlans.get(replaces)?.state !== 'failed') this.updatePlans.delete(replaces)
    this.notify()
    onRegistered?.()
    void requestPersistence()
    try {
      const manifest = await work(controller.signal, (p) => {
        entry.progress = p
        this.notify()
      })
      // An update of a fire's map: the new one is complete and checked, so the old one goes now
      // (or, if the app stops first, at the next start: follow.ts).
      let replaced: 'removed' | 'kept' | undefined
      if (manifest.replaces) {
        this.registry.forget(manifest.replaces)
        const store = await this.registry.store()
        if (store) {
          await removeReplaced(store, manifest).catch((err) => console.warn('Old offline map not removed yet:', err))
          replaced = (await replacedOutcome(store, manifest.id)) ?? undefined
        }
      }
      this.onDone(manifest, replaced)
    } catch (err) {
      const paused = (err as Error)?.name === 'AbortError'
      const store = await this.registry.store()
      const saved = store ? await readJob(store, id) : null
      if (store && saved) {
        saved.state = paused ? 'paused' : 'failed'
        saved.wasRunning = false
        if (!paused) saved.error = plainError(err)
        await saveJob(store, saved).catch(() => {})
      }
      // In plain words: a full phone says so, not "exceed its storage quota".
      if (!paused) this.onFail(name, plainError(err))
    } finally {
      this.active.delete(id)
      await this.registry.refresh()
      this.notify()
    }
  }

  /** Start a planned cut or ready-made pack download. Resolves when it ends; `onRegistered` when it is on the list. */
  async start(planned: PlannedDownload, onRegistered?: () => void): Promise<void> {
    const store = await this.store()
    await this.run(
      planned.job.id,
      planned.job.name,
      planned.job,
      (signal, onProgress) => runJob(planned.job, { store, signal, onProgress, plans: planned.plans, deps: this.deps() }),
      planned.job.replaces,
      onRegistered,
    )
  }

  /** Start a small area straight from OpenFreeMap and AWS. */
  async startSmall(req: AreaRequest, sources: SmallSources, onRegistered?: () => void): Promise<void> {
    const store = await this.store()
    await this.run(req.id, req.name, null, (signal, onProgress) => downloadSmallArea(req, { store, signal, onProgress, deps: this.deps(), ...sources }), req.replaces, onRegistered)
  }

  /** Carry on with a paused, failed or interrupted download. */
  async resume(id: string, small?: SmallSources): Promise<void> {
    const store = await this.store()
    const job = await readJob(store, id)
    if (!job) return
    if (job.kind === 'small') {
      if (!small || !job.area) return
      // Small areas aren't resumable: start again from the area. Cleared
      // inside the download, so it is on the list (active) throughout.
      const area: PackArea = { rings: job.area.rings, bufferM: job.area.bufferM }
      const req: AreaRequest = {
        id,
        name: job.name,
        fireNumber: job.fireNumber,
        area,
        ...(job.replaces ? { replaces: job.replaces } : {}),
        ...(job.bufferKm != null ? { bufferKm: job.bufferKm } : {}),
        ...(job.areaHa != null ? { areaHa: job.areaHa } : {}),
        ...(job.keep ? { keep: job.keep } : {}),
      }
      return this.run(
        id,
        job.name,
        null,
        async (signal, onProgress) => {
          await store.removeDir(id)
          return downloadSmallArea(req, { store, signal, onProgress, deps: this.deps(), ...small })
        },
        job.replaces,
      )
    }
    await this.run(id, job.name, job, (signal, onProgress) => runJob(job, { store, signal, onProgress, deps: this.deps() }), job.replaces)
  }

  pause(id: string): void {
    this.active.get(id)?.controller.abort()
  }

  /** Delete a pack or a partial download. */
  async remove(id: string): Promise<void> {
    const running = this.active.get(id)
    if (running) {
      running.controller.abort()
      await new Promise<void>((resolve) => {
        const stop = this.subscribe(() => {
          if (!this.active.has(id)) {
            stop()
            resolve()
          }
        })
      })
    }
    await this.registry.remove(id)
  }

  /** On start: carry on with downloads the app was in the middle of when it closed. */
  async resumeInterrupted(small?: SmallSources): Promise<void> {
    if (this.resumed) return
    this.resumed = true
    await this.registry.load()
    const store = await this.registry.store()
    if (!store) return
    for (const summary of this.registry.jobs) {
      const job = await readJob(store, summary.id)
      if (job?.wasRunning && job.state !== 'failed') void this.resume(job.id, small)
    }
  }
}

/** Ask the browser not to clear website storage under pressure (no-op in the app). */
async function requestPersistence() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist()
    }
  } catch {
    // Best-effort.
  }
}

export const packDownloads = new PackDownloads()
