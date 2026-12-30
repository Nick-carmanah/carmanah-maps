import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { FeatureCollection, Position } from 'geojson'
import './OfflineMapsSheet.css'
import type { LiveFires } from '../lib/livefires'
import type { UserFeature } from '../lib/features'
import { areaBbox, bboxRing, ringsFromGeoJSON, ringsHectares, type Bbox, type LonLat, type PackArea } from '../lib/packs/area'
import { loadCatalog, resolveUrl, sourceFor, PACKS_URL, type LoadedCatalog } from '../lib/packs/catalog'
import { OFM_MAX_TILES, planCut, planSmall, planWhole, type AreaRequest, type PlannedDownload } from '../lib/packs/download'
import { fireAreaWatch } from '../lib/packs/fire-watch'
import { followText, keepTilesOf, keptBesideLineOf, noPerimetersText, UPDATE_LABEL, updateConfirmText, updateRequest, type FireAreaState } from '../lib/packs/follow'
import { isFresh, whenLabel } from '../lib/feeds/age'
import type { PackManifest } from '../lib/packs/manifest'
import { onList, packDownloads, type SmallSources } from '../lib/packs/manager'
import { myAreaPackRequest, uniqueName } from '../lib/packs/my-area'
import { packRegistry } from '../lib/packs/registry'
import { formatMB } from '../lib/packs/format'
import { formatArea } from '../lib/units'
import { lowerFirst, plainError } from '../lib/plain-errors'
import { stopFollowing } from '../map/locate'

/**
 * Offline maps: the packs saved on this phone, and "Download this fire":
 * a live BCWS fire's perimeter, one of the person's areas, or the map view,
 * plus a buffer. The size is worked out before anything downloads.
 */

interface Props {
  map: MlMap | null
  liveFires: LiveFires | null
  userFeatures: UserFeature[]
  native: boolean
  small: SmallSources
  onClose: () => void
  onNotify: (message: string, isError?: boolean) => void
}

type Choice = 'fire' | 'area' | 'view'

/**
 * "Download an area": what to save. The second is one of the person's own
 * areas, drawn (or imported): said so, since "My area" read as where they are.
 */
export const DOWNLOAD_CHOICES: [Choice, string][] = [
  ['fire', 'A fire'],
  ['area', 'A drawn area'],
  ['view', 'This view'],
]

type Check =
  | { state: 'idle' }
  | { state: 'checking' }
  /** `failed`: Download was tapped and the download didn't start, and why: the same panel, to try again. */
  | { state: 'cut'; planned: PlannedDownload; partial: boolean; failed?: string }
  | { state: 'small'; tiles: number; estimate: number; failed?: string }
  /** Download tapped: being put on the list (a second tap starts nothing). */
  | { state: 'starting' }
  | { state: 'error'; message: string }

const BUFFERS = [0, 2, 5, 10]

const formatDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Live fires with a perimeter, nearest to the map centre first. */
function firesWithPerimeters(live: LiveFires | null, center: LonLat | null) {
  if (!live) return []
  const names = new Map<string, string>()
  for (const f of live.points.features) {
    const p = f.properties ?? {}
    if (p.FIRE_NUMBER && p.INCIDENT_NAME) names.set(String(p.FIRE_NUMBER), String(p.INCIDENT_NAME))
  }
  const byFire = new Map<string, FeatureCollection>()
  for (const f of live.perimeters.features) {
    const num = String(f.properties?.FIRE_NUMBER ?? '')
    if (!num) continue
    const fc = byFire.get(num) ?? { type: 'FeatureCollection', features: [] }
    fc.features.push(f)
    byFire.set(num, fc)
  }
  const out = [...byFire.entries()].map(([fireNumber, fc]) => {
    const rings = ringsFromGeoJSON(fc)
    const bbox = areaBbox({ rings, bufferM: 0 })
    const mid: LonLat = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2]
    const dist = center ? Math.hypot((mid[0] - center[0]) * Math.cos((center[1] * Math.PI) / 180), mid[1] - center[1]) : 0
    const name = names.get(fireNumber)
    return { fireNumber, rings, name: name ? `${name} (${fireNumber})` : `Fire ${fireNumber}`, hectares: ringsHectares(rings), dist }
  })
  return out.filter((f) => f.rings.length).sort((a, b) => a.dist - b.dist)
}

export default function OfflineMapsSheet({ map, liveFires, userFeatures, native, small, onClose, onNotify }: Props) {
  const [choice, setChoice] = useState<Choice>('fire')
  const [fireNumber, setFireNumber] = useState<string | null>(null)
  const [areaId, setAreaId] = useState<string | null>(null)
  const [bufferKm, setBufferKm] = useState(5)
  const [check, setCheck] = useState<Check>({ state: 'idle' })
  const [catalog, setCatalog] = useState<LoadedCatalog | null | 'error'>(null)
  const [supported, setSupported] = useState<boolean | null>(null)
  // Each fire map against today's fire data (lib/packs/follow.ts).
  const watched = useSyncExternalStore(fireAreaWatch.subscribe, fireAreaWatch.snapshot)

  // Re-render when packs or downloads change.
  const version = useSyncExternalStore(
    (fn) => {
      const a = packRegistry.subscribe(fn)
      const b = packDownloads.subscribe(fn)
      return () => {
        a()
        b()
      }
    },
    () =>
      `${packRegistry.packs.length}/${packRegistry.jobs.length}/${[...packDownloads.active.values()].map((d) => `${d.id}:${d.progress.done}/${d.progress.total}:${d.progress.waiting}`).join()}` +
      `/${[...packDownloads.updatePlans].map(([id, p]) => `${id}:${p.state}`).join()}`,
  )

  useEffect(() => {
    void packRegistry.store().then((s) => setSupported(!!s))
    if (PACKS_URL) {
      loadCatalog()
        .then((c) => setCatalog(c))
        .catch(() => setCatalog('error'))
    }
  }, [])

  const center = useMemo<LonLat | null>(() => {
    const c = map?.getCenter()
    return c ? [c.lng, c.lat] : null
  }, [map])
  const fires = useMemo(() => firesWithPerimeters(liveFires, center), [liveFires, center])
  const areas = useMemo(() => userFeatures.filter((f) => f.kind === 'area' && (f.coordinates as Position[]).length >= 3), [userFeatures])

  useEffect(() => {
    if (!fireNumber && fires[0]) setFireNumber(fires[0].fireNumber)
  }, [fires, fireNumber])
  useEffect(() => {
    if (!areaId && areas[0]) setAreaId(areas[0].id)
  }, [areas, areaId])
  // Any change of area or buffer needs a new size check.
  useEffect(() => setCheck({ state: 'idle' }), [choice, fireNumber, areaId, bufferKm])

  /** Names on the list already, so a new one can be told apart from them. */
  const takenNames = () => [
    ...packRegistry.packs.map((p) => p.name),
    ...packRegistry.jobs.map((j) => j.name),
    ...[...packDownloads.active.values()].map((a) => a.name),
  ]

  /** The area chosen, as a pack request (without its id). */
  const request = (): { name: string; fireNumber?: string; area: PackArea } | null => {
    const bufferM = bufferKm * 1000
    if (choice === 'fire') {
      const f = fires.find((x) => x.fireNumber === fireNumber)
      return f ? { name: f.name, fireNumber: f.fireNumber, area: { rings: f.rings, bufferM } } : null
    }
    if (choice === 'area') {
      // Offline maps are shared by everyone on the phone: the pack gets the
      // box around the area and a name by where it is, never the person's
      // shape or the name they gave it (lib/packs/my-area.ts).
      const f = areas.find((x) => x.id === areaId)
      if (!f) return null
      return myAreaPackRequest({ name: f.name, coordinates: (f.coordinates as Position[]).map(([x, y]) => [x, y] as LonLat) }, bufferM, takenNames())
    }
    const b = map?.getBounds()
    if (!b) return null
    const bbox: Bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
    const mid = `${((bbox[1] + bbox[3]) / 2).toFixed(3)}, ${((bbox[0] + bbox[2]) / 2).toFixed(3)}`
    return { name: uniqueName(`Map view ${mid}`, takenNames()), area: { rings: [bboxRing(bbox)], bufferM } }
  }

  /** How an area would download: cut from the hosted maps, tile by tile, or not at all (too big). Throws if it can't tell (no signal). */
  const planFor = async (req: AreaRequest): Promise<Check> => {
    const loaded = catalog && catalog !== 'error' ? catalog : null
    const bbox = areaBbox(req.area)
    const b = loaded && sourceFor(loaded.catalog.sources.basemap, bbox)
    const t = loaded && sourceFor(loaded.catalog.sources.terrain, bbox)
    if (loaded && b && t) {
      const planned = await planCut(req, { url: resolveUrl(b.url, loaded.url), build: b.build }, { url: resolveUrl(t.url, loaded.url), version: t.version })
      const inside = (s: { bounds: Bbox }) => bbox[0] >= s.bounds[0] && bbox[1] >= s.bounds[1] && bbox[2] <= s.bounds[2] && bbox[3] <= s.bounds[3]
      return { state: 'cut', planned, partial: !inside(b) }
    }
    const tiles = planSmall(req.area, req.keep)
    if (tiles.basemap.length > OFM_MAX_TILES) {
      // An update can't be made smaller: it must hold all of the map it updates.
      if (req.replaces) {
        return {
          state: 'error',
          message: `This update is too big to save straight from the map server (${tiles.basemap.length.toLocaleString()} tiles with all of the map you have; the limit is ${OFM_MAX_TILES.toLocaleString()}). The map you have stays as it is. Save a new map of the fire above instead, or update this one once hosted offline maps are set up.`,
        }
      }
      return {
        state: 'error',
        message: PACKS_URL
          ? `This area isn't in the hosted offline maps yet, and it's too big to save straight from the map server (${tiles.basemap.length.toLocaleString()} tiles; the limit is ${OFM_MAX_TILES.toLocaleString()}). Choose a smaller area.`
          : `Too big to save without hosted offline maps (${tiles.basemap.length.toLocaleString()} tiles; the limit is ${OFM_MAX_TILES.toLocaleString()}). Zoom in or choose a smaller area.`,
      }
    }
    // Measured: ~6 kB per vector tile as served, ~40 kB per terrain tile.
    return { state: 'small', tiles: tiles.basemap.length + tiles.terrain.length, estimate: tiles.basemap.length * 6000 + tiles.terrain.length * 40000 }
  }

  const checkSize = async () => {
    const r = request()
    if (!r) return
    setCheck({ state: 'checking' })
    try {
      const id = await packDownloads.freeId(r.fireNumber ?? r.name)
      setCheck(await planFor({ id, ...r }))
    } catch (err) {
      setCheck({ state: 'error', message: `Couldn't work out the size: ${lowerFirst(plainError(err))}` })
    }
  }

  /**
   * Update, step one: work out what it really downloads. The fire as it is
   * now with the same buffer, plus everything the old map covers, plus
   * every tile the old map holds (lib/packs/follow.ts): the whole map again,
   * beside the old one. Nothing downloads until the person has seen the
   * size. The plan is kept by the download manager, not this sheet, so it
   * survives the sheet closing (lib/packs/manager.ts updatePlans).
   */
  const planUpdate = async (pack: PackManifest, state: Extract<FireAreaState, { kind: 'grown' }>) => {
    // One update of a map at a time, whatever was tapped before (closed sheet, restarted app).
    if (!packDownloads.claimUpdate(pack.id)) return
    try {
      const store = await packRegistry.store()
      if (!store) throw new Error('This browser can’t keep offline maps.')
      // Held for this update while it is planned; checked again when it starts.
      const id = await packDownloads.pickUpdateId(pack.id, state.fireNumber)
      // What this map's line keeps beside it goes with the update from now on: it holds even if this map is deleted before the update is complete.
      const keptBeside = await keptBesideLineOf(store, pack)
      const req: AreaRequest = { id, ...updateRequest(pack, state), keep: await keepTilesOf(store, pack), ...(keptBeside.length ? { keptBeside } : {}) }
      const planned = await planFor(req)
      if (planned.state === 'error') throw new Error(planned.message)
      packDownloads.setUpdatePlan(pack.id, {
        state: 'ready',
        req,
        planned: planned.state === 'cut' ? planned.planned : null,
        partial: planned.state === 'cut' && planned.partial,
        small: planned.state === 'small' ? { tiles: planned.tiles, estimate: planned.estimate } : null,
        at: Date.now(),
      })
    } catch (err) {
      packDownloads.setUpdatePlan(pack.id, { state: 'failed', message: `Couldn’t work out the update: ${lowerFirst(plainError(err))}` })
    }
  }

  /** Update, step two: the person has seen the size. The old map stays, and works offline, until the new one is complete. */
  const startUpdate = (pack: PackManifest) => {
    void packDownloads.startUpdate(pack.id, small).then(
      // Said only once its download is on the list: nothing started, nothing said.
      (started) => started && onNotify(`Updating ${pack.name}. The map you have stays until the new one is complete.`),
      (err) => onNotify(`Couldn’t start the update: ${lowerFirst(plainError(err))}`, true),
    )
  }

  /** The note under a fire's map: does it still hold the fire, as of when? */
  const followNote = (packId: string) => {
    void watched
    const pack = packRegistry.packs.find((p) => p.id === packId)
    const state = fireAreaWatch.states.get(packId)
    if (!pack || !state) return null
    const now = Date.now()
    const plan = packDownloads.updatePlan(packId, now)
    const said = followText(state, now, (h) => formatArea(h * 10_000), formatMB)
    // An update downloading, paused or interrupted: its job names this map (lib/packs/manager.ts).
    // Said so even after a step of this sheet's failed ("already being updated"): never an Update that can't start.
    const job = packRegistry.jobs.find((j) => j.replaces === packId)
    const downloading = [...packDownloads.active.values()].some((a) => a.replaces === packId)
    if ((!plan || plan.state === 'failed') && (downloading || job)) {
      return (
        <div className="pack-follow">
          {job?.state === 'failed' && !downloading
            ? `The update of this map stopped (${job.error ?? 'it failed'}). Retry it, or delete it, in the list.`
            : 'Updating: this map stays until the new one is complete.'}
        </div>
      )
    }
    if (plan?.state === 'starting') return <div className="pack-follow">Starting the update…</div>
    if (state.kind === 'grown') {
      const ready = plan?.state === 'ready' ? plan : null
      const size = ready?.planned ? ready.planned.job.bytesTotal : (ready?.small?.estimate ?? 0)
      return (
        <div className="pack-follow">
          {said && <span className="warn">{said.text}</span>}
          {plan?.state === 'failed' && <div className="warn">{plan.message}</div>}
          {!ready && (
            <button className="btn small primary" disabled={plan?.state === 'checking'} onClick={() => void planUpdate(pack, state)}>
              {plan?.state === 'checking' ? 'Working out the size…' : UPDATE_LABEL}
            </button>
          )}
          {ready && (
            <div className="offline-confirm">
              <div>
                {updateConfirmText({
                  bytes: size,
                  approx: !ready.planned,
                  oldBytes: pack.bytes,
                  keepMissing: ready.planned?.keepMissing ?? 0,
                  asOf: state.asOf,
                  now,
                  where: native ? 'phone' : 'browser',
                  mb: formatMB,
                })}
              </div>
              {ready.partial && (
                <div className="muted">Part of this area is outside the hosted maps; that part will need signal.</div>
              )}
              {ready.small && <div className="muted">{ready.small.tiles.toLocaleString()} tiles from the map server.</div>}
              <div className="pack-actions">
                <button className="btn small primary" onClick={() => startUpdate(pack)}>
                  Download
                </button>
                <button className="btn small" onClick={() => packDownloads.releaseUpdate(pack.id)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )
    }
    return said ? <div className="pack-follow">{said.text}</div> : null
  }

  // Fire data the fire maps were compared with: as of when, and a way to check again.
  const fireMaps = packRegistry.packs.some((p) => !!p.fireNumber)
  const fireDataOld = fireMaps && !isFresh(fireAreaWatch.asOf, Date.now())

  /**
   * Download the area whose size is showing. Its name was picked when the
   * size was worked out; the download checks it again as it starts (a map
   * may have been updated, or be downloading, under it since) and takes a
   * free one if it has been taken. "Downloading" is said once it is on the
   * list, never before.
   */
  const download = async () => {
    const r = request()
    const sized = check
    if (!r || (sized.state !== 'cut' && sized.state !== 'small')) return
    setCheck({ state: 'starting' })
    try {
      if (sized.state === 'cut') {
        await onList((registered) => packDownloads.start(sized.planned, registered))
      } else {
        const id = await packDownloads.freeId(r.fireNumber ?? r.name)
        await onList((registered) => packDownloads.startSmall({ id, ...r }, small, registered))
      }
      setCheck({ state: 'idle' })
      onNotify(`Downloading ${r.name}. It carries on if you close this.`)
    } catch (err) {
      // The same size panel, saying why, with Download to try again: no need to change the area first.
      setCheck({ ...sized, failed: `Couldn’t start the download: ${lowerFirst(plainError(err))}` })
      onNotify(plainError(err), true)
    }
  }

  const downloadReady = async (url: string, name: string) => {
    try {
      const planned = await planWhole(url)
      if (packRegistry.packs.some((p) => p.id === planned.job.id)) {
        onNotify(`${name} is already saved`)
        return
      }
      await onList((registered) => packDownloads.start(planned, registered))
      onNotify(`Downloading ${name}`)
    } catch (err) {
      onNotify(`Couldn't start ${name}: ${lowerFirst(plainError(err))}`, true)
    }
  }

  const remove = async (id: string, name: string, bytes: number) => {
    if (!window.confirm(`Delete the offline map "${name}"${bytes ? ` (${formatMB(bytes)})` : ''} from this ${native ? 'phone' : 'browser'}?`)) return
    await packDownloads.remove(id)
    onNotify(`Deleted ${name}`)
  }

  const showOnMap = (bbox: Bbox) => {
    if (map) {
      // Showing it stops following, as a drag does (map/locate.ts).
      stopFollowing(map)
      map.fitBounds([bbox[0], bbox[1], bbox[2], bbox[3]], { padding: 30, duration: 600 })
    }
    onClose()
  }

  // Rows: finished packs, then partial downloads (running or not).
  void version
  const rows = [
    ...packRegistry.packs.map((p) => ({ id: p.id, name: p.name, done: true as const, bytes: p.bytes, created: p.created, bbox: p.bbox, job: null })),
    ...packRegistry.jobs.map((j) => ({ id: j.id, name: j.name, done: false as const, bytes: j.bytesTotal, created: '', bbox: null, job: j })),
    ...[...packDownloads.active.values()]
      .filter((a) => !packRegistry.jobs.some((j) => j.id === a.id) && !packRegistry.packs.some((p) => p.id === a.id))
      // A small area counts tiles while it downloads: no size to say yet.
      .map((a) => ({ id: a.id, name: a.name, done: false as const, bytes: a.progress.unit === 'tiles' ? 0 : a.progress.total, created: '', bbox: null, job: null })),
  ]
  const bytesSoFar = (id: string) => {
    const p = packDownloads.active.get(id)?.progress
    return p && p.unit !== 'tiles' ? p.done : (packRegistry.sizes.get(id) ?? 0)
  }
  const totalBytes = rows.reduce((s, r) => s + (r.done ? r.bytes : bytesSoFar(r.id)), 0)
  const fire = fires.find((f) => f.fireNumber === fireNumber)
  const readyPacks = catalog && catalog !== 'error' ? catalog.catalog.packs : []

  return (
    <div className="sheet-wrap">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="offline-sheet" role="dialog" aria-label="Offline maps">
        <div className="offline-head">
          <h2>Offline maps</h2>
          <button className="btn small" onClick={onClose}>
            Done
          </button>
        </div>

        {supported === false && (
          <p className="offline-note warn">
            This browser can’t keep offline maps. Use the Carmanah app, or Chrome, Firefox or Safari 26 and later.
          </p>
        )}

        {rows.length > 0 && (
          <section>
            <h3>
              Saved here <span className="muted">{formatMB(totalBytes)}</span>
            </h3>
            {fireDataOld && (
              <div className="offline-note">
                {fireAreaWatch.asOf != null
                  ? `Fire maps compared with fire data from ${whenLabel(fireAreaWatch.asOf)}.`
                  : 'No fire data on this phone yet to compare the fire maps with.'}{' '}
                {fireAreaWatch.canCheck && (
                  <button className="btn small" disabled={fireAreaWatch.checking} onClick={() => void fireAreaWatch.check()}>
                    {fireAreaWatch.checking ? 'Checking…' : 'Check now'}
                  </button>
                )}
              </div>
            )}
            <ul className="pack-list saved">
              {rows.map((r) => {
                const active = packDownloads.active.get(r.id)
                const pct = active && active.progress.total ? Math.floor((100 * active.progress.done) / active.progress.total) : 0
                return (
                  <li key={r.id} className="pack-row">
                    <div className="pack-main">
                      <div className="pack-name">{r.name}</div>
                      <div className="pack-meta">
                        {r.done && `${formatMB(r.bytes)} · ${formatDate(r.created)}`}
                        {!r.done &&
                          active &&
                          (active.progress.waiting
                            ? `Waiting for signal… ${pct}%`
                            : `Downloading ${pct}% of ${active.progress.unit === 'tiles' ? `${active.progress.total.toLocaleString()} tiles` : formatMB(active.progress.total)}`)}
                        {!r.done && !active && r.job?.state === 'failed' && <span className="warn">Stopped: {r.job.error}</span>}
                        {!r.done && !active && r.job?.state !== 'failed' && `Paused · ${formatMB(packRegistry.sizes.get(r.id) ?? 0)} of ${formatMB(r.bytes)}`}
                        {r.done && followNote(r.id)}
                      </div>
                      {!r.done && active && (
                        <div className="pack-bar">
                          <div style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>
                    <div className="pack-actions">
                      {r.done && r.bbox && (
                        <button className="btn small" onClick={() => showOnMap(r.bbox!)}>
                          Show
                        </button>
                      )}
                      {!r.done && active && (
                        <button className="btn small" onClick={() => packDownloads.pause(r.id)}>
                          Pause
                        </button>
                      )}
                      {!r.done && !active && (
                        <button className="btn small" onClick={() => void packDownloads.resume(r.id, small)}>
                          {r.job?.state === 'failed' ? 'Retry' : 'Resume'}
                        </button>
                      )}
                      <button className="btn small danger" aria-label={`Delete ${r.name}`} onClick={() => void remove(r.id, r.name, r.bytes)}>
                        Delete
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {supported !== false && (
          <section>
            <h3>Download an area</h3>
            <div className="offline-seg" role="tablist">
              {DOWNLOAD_CHOICES.map(([c, label]) => (
                <button key={c} role="tab" aria-selected={choice === c} className={`btn small${choice === c ? ' active' : ''}`} onClick={() => setChoice(c)}>
                  {label}
                </button>
              ))}
            </div>

            {choice === 'fire' &&
              (fires.length ? (
                <select className="offline-select" value={fireNumber ?? ''} onChange={(e) => setFireNumber(e.target.value)} aria-label="Fire">
                  {fires.map((f) => (
                    <option key={f.fireNumber} value={f.fireNumber}>
                      {f.name} · {formatArea(f.hectares * 10_000)}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="offline-note">
                  {liveFires ? noPerimetersText(liveFires.fetchedAt, Date.now()) : 'Turn on Live fires (Layers) to choose a fire perimeter.'}
                </p>
              ))}
            {choice === 'area' &&
              (areas.length ? (
                <select className="offline-select" value={areaId ?? ''} onChange={(e) => setAreaId(e.target.value)} aria-label="Area">
                  {areas.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name || 'Unnamed area'}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="offline-note">No areas drawn yet. Draw one, or import a perimeter (KML, KMZ, shapefile).</p>
              ))}
            {choice === 'area' && areas.length > 0 && (
              <p className="offline-note">
                Saved for everyone on this phone as a box around the area you drew, named by where it is. The area’s name and
                shape stay yours.
              </p>
            )}
            {choice === 'view' && <p className="offline-note">Everything on screen now.</p>}

            <div className="offline-seg" aria-label="Buffer">
              <span className="muted">Plus</span>
              {BUFFERS.map((km) => (
                <button key={km} className={`btn small${bufferKm === km ? ' active' : ''}`} onClick={() => setBufferKm(km)}>
                  {km} km
                </button>
              ))}
            </div>

            {check.state === 'idle' && (
              <button className="btn primary wide" disabled={!request()} onClick={() => void checkSize()}>
                Check size
              </button>
            )}
            {check.state === 'checking' && <p className="offline-note">Working out the size…</p>}
            {check.state === 'starting' && <p className="offline-note">Starting the download…</p>}
            {check.state === 'error' && (
              <>
                <p className="offline-note warn">{check.message}</p>
                <button className="btn primary wide" disabled={!request()} onClick={() => void checkSize()}>
                  Check size again
                </button>
              </>
            )}
            {(check.state === 'cut' || check.state === 'small') && (
              <div className="offline-confirm">
                <div>
                  {choice === 'fire' && fire ? `${fire.name}, ${formatArea(fire.hectares * 10_000)}` : request()?.name}
                  {bufferKm > 0 && ` + ${bufferKm} km`}
                </div>
                <div className="offline-size">
                  {check.state === 'cut'
                    ? `${formatMB(check.planned.job.bytesTotal)} · ${check.planned.job.files.reduce((s, f) => s + f.tiles, 0).toLocaleString()} tiles`
                    : `About ${formatMB(check.estimate)} · ${check.tiles.toLocaleString()} tiles from the map server`}
                </div>
                {check.state === 'cut' && check.partial && <div className="muted">Part of this area is outside the hosted maps; that part will need signal.</div>}
                {check.failed && <div className="warn">{check.failed}</div>}
                <button className="btn primary wide" onClick={() => void download()}>
                  {check.failed ? 'Try again' : 'Download'}
                </button>
              </div>
            )}
          </section>
        )}

        {readyPacks.length > 0 && (
          <section>
            <h3>Ready-made</h3>
            <ul className="pack-list ready">
              {readyPacks.map((p) => (
                <li key={p.id} className="pack-row">
                  <div className="pack-main">
                    <div className="pack-name">{p.name}</div>
                    <div className="pack-meta">
                      {formatMB(p.bytes)} · {formatDate(p.created)}
                    </div>
                  </div>
                  <div className="pack-actions">
                    {packRegistry.packs.some((x) => x.id === p.id) ? (
                      <span className="muted">Saved</span>
                    ) : (
                      <button className="btn small" onClick={() => void downloadReady(resolveUrl(p.url, (catalog as LoadedCatalog).url), p.name)}>
                        Download
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="offline-note">
          {native
            ? 'Saved on this phone for everyone who signs in on it. Basemap and terrain only; satellite needs signal.'
            : 'Saved in this browser. It may clear them if the phone runs short of space: the Carmanah app keeps them safely. Basemap and terrain only; satellite needs signal.'}
          {catalog === 'error' && ' Hosted offline maps can’t be reached right now, so only small areas can be saved.'}
        </p>
      </div>
    </div>
  )
}
