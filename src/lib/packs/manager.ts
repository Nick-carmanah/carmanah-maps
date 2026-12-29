import type { FileStore } from '../storage/files'
import type { PackArea } from './area.ts'
import { packIdFor, parseManifest, type PackManifest } from './manifest.ts'
import { JOB_FILE, MANIFEST_FILE, packRegistry, type PackRegistry } from './registry'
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
  /** `id`: the name picked for the new map, held for it from the moment it is picked. */
  | { state: 'checking'; id?: string }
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

/** `base`, or `base-2`, `base-3`…: the first not taken. */
function firstFree(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

/**
 * Start a download and resolve once it is on the list (it carries on by
 * itself); reject with why if it ends, or fails, before it is: a download
 * that didn't start is never said to have.
 */
export function onList(go: (registered: () => void) => Promise<unknown>): Promise<void> {
  return new Promise((listed, failed) => {
    let on = false
    go(() => {
      on = true
      listed()
    }).then(
      () => {
        if (!on) failed(new Error('The download didn’t start.'))
      },
      (err) => {
        if (!on) failed(err)
      },
    )
  })
}

export interface SmallSources {
  tileJsonUrl: string
  terrainUrl: (z: number, x: number, y: number) => string
}

export class PackDownloads {
  active = new Map<string, ActiveDownload>()
  /** Updates being prepared, by the map they update. One that is checking or ready holds the map. */
  updatePlans = new Map<string, UpdatePlan>()
  /** Ids picked for downloads being put on the list: held from the moment they are picked until they are on it (or don't start). */
  private starting = new Set<string>()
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

  /**
   * Ids a map, download or update on the phone names as the map it
   * replaces: never handed out to a new map, which would be taken for the
   * old one (removed on its account, or called kept beside its update).
   */
  private named(): string[] {
    return [...this.registry.packs, ...this.registry.jobs, ...this.active.values()].map((x) => x.replaces).filter((r): r is string => !!r)
  }

  /**
   * Ids a new map can't be given now: every folder in the store (`listed`),
   * downloads on the list or being put there, the names held by updates
   * being planned, and names maps give as the map they replace.
   */
  private taken(listed: string[]): Set<string> {
    const planned = [...this.updatePlans.values()].flatMap((p) => (p.state === 'ready' ? [p.req.id] : p.state === 'checking' && p.id ? [p.id] : []))
    return new Set([...listed, ...this.active.keys(), ...this.starting, ...planned, ...this.named()])
  }

  /**
   * A pack id nothing on the phone has, holds or names: `c40983-20261118`,
   * then `-2`, `-3`… Not held for the caller: a download checks its id
   * again when it starts (claimId).
   */
  async freeId(label: string): Promise<string> {
    const listed = await (await this.store()).list('')
    return firstFree(packIdFor(label, new Date()), this.taken(listed))
  }

  /** The name for an update being planned, picked and held for it in one step: no other pick can come between. */
  async pickUpdateId(mapId: string, label: string): Promise<string> {
    const listed = await (await this.store()).list('')
    const id = firstFree(packIdFor(label, new Date()), this.taken(listed))
    if (this.updatePlans.get(mapId)?.state === 'checking') this.updatePlans.set(mapId, { state: 'checking', id })
    return id
  }

  /**
   * The id a download starts under, checked as it starts and held until it
   * is on the list: the one it was planned with, or a free one if that has
   * been taken since (a map updated or downloaded under it meanwhile, or
   * downloading under it now). A ready-made map's name is its own: if it is
   * downloading, saved, or its folder holds a download the list shows
   * (paused, failed or interrupted, this map's or another's), it doesn't
   * start, and that folder is left exactly as it is. A job file the list
   * wouldn't show (empty, broken, naming another folder: a first write cut
   * short) is no download: it starts, over it (folderHolds).
   */
  private async claimId(job: { id: string; name: string; fireNumber?: string; kind?: PackJob['kind'] }): Promise<string> {
    const store = await this.store()
    const listed = await store.list('')
    // From here until the id is held nothing waits: no other download can be given it meanwhile.
    if (job.kind === 'whole') {
      if (this.active.has(job.id) || this.starting.has(job.id)) throw new Error(`${job.name} is already downloading.`)
      this.starting.add(job.id)
      // Any download that could finish it, or write a job there, would be on the list: checked above.
      const holds = await folderHolds(store, job.id)
      if (holds !== 'nothing listed') {
        this.starting.delete(job.id)
        throw new Error(
          holds === 'a map'
            ? `${job.name} is already saved.`
            : holds === 'a download'
              ? `A download in the list has the same name as ${job.name}: resume or delete it there first.`
              : `Couldn’t check whether ${job.name} is already on this ${store.backend === 'native' ? 'phone' : 'browser'}: reading its folder failed. Try again.`,
        )
      }
      // What is there is nothing the list shows: a job file cut short, and parts no listed download can carry on.
      await clearUnlisted(store, job.id)
      return job.id
    }
    const taken = this.taken(listed)
    const id = taken.has(job.id) ? firstFree(packIdFor(job.fireNumber ?? job.name, new Date()), taken) : job.id
    this.starting.add(id)
    return id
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
   * planned has since been taken (the same fire downloaded meanwhile): the
   * download checks it as it starts. The map is let go if it can't start;
   * once it is on the list, its download holds the map. True once it is on
   * the list (resolves then, not when it ends); false if there was nothing
   * to start (no prepared update, or this one already being started).
   */
  async startUpdate(mapId: string, small: SmallSources): Promise<boolean> {
    const plan = this.updatePlans.get(mapId)
    if (plan?.state !== 'ready') return false
    // A second tap while this one is being put on the list starts nothing and changes nothing.
    this.updatePlans.set(mapId, { state: 'starting' })
    this.notify()
    try {
      await onList((registered) => (plan.planned ? this.start(plan.planned, registered) : this.startSmall(plan.req, small, registered)))
      return true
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
    // Held for this download since its id was picked (claimId): from here it is on the list, or it didn't start.
    this.starting.delete(id)
    if (this.active.has(id)) throw new Error(`${name} is already downloading.`)
    if (replaces) {
      // One update of a map at a time: a second can't start beside the first (a planning claim doesn't count).
      const other =
        [...this.active.values()].some((a) => a.replaces === replaces && a.id !== id) ||
        this.registry.jobs.some((j) => j.replaces === replaces && j.id !== id)
      if (other) throw new Error('This map is already being updated.')
    }
    const controller = new AbortController()
    // A small area (no job) counts tiles: its size isn't known until it is written.
    const progress: Progress = job ? { done: 0, total: job.bytesTotal, waiting: false } : { done: 0, total: 0, unit: 'tiles', waiting: false }
    const entry: ActiveDownload = { id, name, controller, progress, ...(replaces ? { replaces } : {}) }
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
          const outcome = await replacedOutcome(store, manifest.id)
          replaced = outcome === 'removed' || outcome === 'kept' ? outcome : undefined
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

  /**
   * Start a planned cut or ready-made pack download, under a free id if
   * the one it was planned with has been taken since (a ready-made map's is
   * its own). Resolves when it ends; `onRegistered` when it is on the list.
   * Rejects, before that, if it can't start.
   */
  async start(planned: PlannedDownload, onRegistered?: () => void): Promise<void> {
    const store = await this.store()
    const id = await this.claimId(planned.job)
    // Under another name: a job of its own (runJob writes each file's checksum into its list).
    const job = id === planned.job.id ? planned.job : { ...planned.job, id, files: planned.job.files.map((f) => ({ ...f })) }
    await this.run(id, job.name, job, (signal, onProgress) => runJob(job, { store, signal, onProgress, plans: planned.plans, deps: this.deps() }), job.replaces, onRegistered)
  }

  /** Start a small area straight from OpenFreeMap and AWS, under a free id if `req.id` has been taken since it was picked. */
  async startSmall(req: AreaRequest, sources: SmallSources, onRegistered?: () => void): Promise<void> {
    const store = await this.store()
    const id = await this.claimId(req)
    const r = id === req.id ? req : { ...req, id }
    await this.run(id, r.name, null, (signal, onProgress) => downloadSmallArea(r, { store, signal, onProgress, deps: this.deps(), ...sources }), r.replaces, onRegistered)
  }

  /** Carry on with a paused, failed or interrupted download. */
  async resume(id: string, small?: SmallSources): Promise<void> {
    // Already going, or being put on the list: nothing to do.
    if (this.active.has(id) || this.starting.has(id)) return
    const store = await this.store()
    const job = await readJob(store, id)
    if (this.active.has(id) || this.starting.has(id)) return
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
        ...(job.keptBeside ? { keptBeside: job.keptBeside } : {}),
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

/**
 * What a map's folder holds, as the offline maps list would show it (./registry.ts):
 * a map (a pack.json that reads, naming this folder), a download (a job.json
 * that reads, naming this folder), nothing the list shows (no such files, or
 * ones that are empty, broken or name another folder), or not known (reading
 * a file there failed).
 */
async function folderHolds(store: FileStore, id: string): Promise<'a map' | 'a download' | 'nothing listed' | 'not known'> {
  const read = async (name: string): Promise<unknown> => {
    let blob: Blob | null
    try {
      blob = await store.read(`${id}/${name}`)
    } catch {
      return NOT_READ
    }
    if (!blob) return null
    try {
      return JSON.parse(await blob.text())
    } catch {
      return null
    }
  }
  const manifest = await read(MANIFEST_FILE)
  if (manifest === NOT_READ) return 'not known'
  try {
    if (manifest && parseManifest(manifest).id === id) return 'a map'
  } catch {
    // Not a map the list shows.
  }
  const job = await read(JOB_FILE)
  if (job === NOT_READ) return 'not known'
  return (job as { id?: unknown } | null)?.id === id ? 'a download' : 'nothing listed'
}
const NOT_READ = Symbol('not read')

/**
 * Before a ready-made map downloads into a folder that holds nothing the list
 * shows: partial files there belong to no download anyone can carry on (its
 * job file was cut short), so they go, and the download starts clean. Its own
 * job file is written over as it starts.
 */
async function clearUnlisted(store: FileStore, id: string): Promise<void> {
  for (const name of await store.list(id)) if (name.endsWith('.part')) await store.remove(`${id}/${name}`)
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
