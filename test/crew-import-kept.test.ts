// @vitest-environment jsdom
/**
 * "Ask at the import" (Nick, 2026-12-29): a mark that came in from outside
 * this phone's Mark and drawing tools never goes to the crew by itself,
 * whatever kind is kept shared: not at the import, not after a restart, an
 * edit or a move, and not when the kind is switched off and on again. Only
 * a tap after the import shares it (crew-import-ask.test.ts).
 *
 * Through the real import (parse, then commitImport into a real, in-memory
 * database), the real load, and the session against the stand-in through
 * the real wrapper. Uses only what was already there before the change, so
 * each test here fails on that build on its own point. Everything made up.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore, type KindSettings } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'
import { parseImportedFile } from '../src/lib/importers'
import { commitImport, loadMyData } from '../src/lib/mydata'
import { listFeatures, saveFeature } from '../src/lib/store'

const T0 = Date.parse('2026-08-02T18:00:00Z')

/** A made-up GPX from another app: waypoints with our symbols' keys (any app's file names one of ours by key). */
function gpx(name: string, marks: { sym: string; lat: number; lon: number }[]): File {
  const wpts = marks.map((m, i) => `<wpt lat="${m.lat}" lon="${m.lon}"><name>Made-up ${m.sym} ${i + 1}</name><sym>${m.sym}</sym></wpt>`).join('')
  return new File([`<?xml version="1.0"?><gpx version="1.1" creator="Made-up app" xmlns="http://www.topografix.com/GPX/1/1">${wpts}</gpx>`], name)
}

let fileN = 0
/** Import a file the way the app does (App.handleImport): parse, then commitImport. */
async function importGpx(marks: { sym: string }[]): Promise<UserFeature[]> {
  fileN++
  const file = gpx(
    `made-up-${fileN}.gpx`,
    marks.map((m, i) => ({ ...m, lat: 50.4 + fileN * 0.01 + i * 0.001, lon: -120.6 - i * 0.001 })),
  )
  const result = await parseImportedFile(file)
  await commitImport(result)
  return result.features
}

let pinN = 0
/** A mark the person made here with Mark. */
const own = (id: string, symbol = 'hotspot'): UserFeature => {
  pinN++
  return {
    id,
    kind: 'pin',
    name: `Made-up own ${id}`,
    notes: '',
    color: '#f97316',
    coordinates: [-120.5 + pinN * 0.0007, 50.41],
    symbol,
    layerId: 'own-marks',
    createdAt: T0 - 60_000 + pinN,
    updatedAt: T0 - 60_000,
  }
}

const KEPT = (...kinds: string[]): KindSettings => ({
  kept: Object.fromEntries(kinds.map((k) => [k, { crewKey: 'standin-key-1', since: T0 - 1000, except: [] }])),
})

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...opts,
  })
  const calls = () => s.calls.filter((c) => c === 'share' || c === 'shareMany').length
  /** What the stand-in's "server" holds of this person's, by the feature each came from (its place). */
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { standin: s, crew, calls, mine }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[], open: string[] = []) {
  made.crew.setFeatures(features, open)
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}

/** Long enough for anything that goes by itself to have gone several times over. */
const aWhile = () => vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)

/** The features as the app has them after a restart: read back from the database. */
async function reloaded(ids: Set<string>): Promise<UserFeature[]> {
  const { features } = await loadMyData()
  return features.filter((f) => ids.has(f.id))
}

/** The records as stored, read straight from the database (no load-time rule in between). */
async function stored(ids: Set<string>): Promise<UserFeature[]> {
  return (await listFeatures()).filter((f) => ids.has(f.id))
}

beforeEach(() => {
  // The database's own scheduling stays real; the session's clock and waits are fake.
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  pinN = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ask at the import: nothing brought in goes to the crew by itself', () => {
  it('an import with its kind kept shared makes no share call; a mark made here of that kind still goes', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }, { sym: 'danger-tree' }])
    expect(brought.map((f) => f.symbol)).toEqual(['hotspot', 'hotspot', 'danger-tree'])
    const made = await started(setup({}, { kindStore: memoryKindStore(KEPT('m:hotspot', 'm:danger-tree')) }), [own('h-own'), ...brought])
    await aWhile()
    // Only the one made here went, in one call.
    expect(made.mine()).toHaveLength(1)
    expect(made.calls()).toBe(1)
    // Its sheet doesn't say it goes when closed: it goes only when shared.
    for (const f of brought) expect(made.crew.view(f)).not.toMatchObject({ kept: 'pending' })
  })

  it('the same after a restart: the mark is stored on each record (read straight from the database, and moved to a layer of the person’s own first), a new page, the kind still kept', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }])
    const ids = new Set(brought.map((f) => f.id))
    const kinds = memoryKindStore(KEPT('m:hotspot'))
    const store = memoryShareStore()
    const first = await started(setup({}, { kindStore: kinds, store }), brought)
    await aWhile()
    expect(first.calls()).toBe(0)
    first.crew.stop()

    // Moved out of the import's layer into one of the person's own: nothing at load could put the mark back.
    for (const f of brought) await saveFeature({ ...f, layerId: 'own-marks', updatedAt: T0 + 1 })
    const back = await stored(ids)
    expect(back.map((f) => f.id).sort()).toEqual([...ids].sort())
    for (const f of back) expect(f.importedAt).toBe(T0)
    const again = await started(setup({}, { kindStore: kinds, store }), back)
    await aWhile()
    expect(again.calls()).toBe(0)
    expect(again.mine()).toHaveLength(0)
  })

  it('the same after an edit of an imported mark: moved, renamed and given another kept type, saved, read back, its sheet closed', async () => {
    const [a, b] = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }])
    const made = await started(setup({}, { kindStore: memoryKindStore(KEPT('m:hotspot', 'm:danger-tree')) }), [a, b])
    await aWhile()
    expect(made.calls()).toBe(0)
    // Edited the way the pin sheet and Mark do (the rest of the pin kept): open in its sheet, then closed.
    const moved: UserFeature = { ...a, coordinates: [-120.7, 50.45], name: 'Made-up new name', updatedAt: T0 + 1000 }
    const retyped: UserFeature = { ...b, symbol: 'danger-tree', updatedAt: T0 + 1000 }
    made.crew.setFeatures([moved, retyped], [a.id, b.id])
    await vi.advanceTimersByTimeAsync(0)
    made.crew.setFeatures([moved, retyped], [])
    await aWhile()
    expect(made.calls()).toBe(0)
    // Saved and read back (a restart after the edit): still never by itself.
    await saveFeature(moved)
    await saveFeature(retyped)
    const back = await reloaded(new Set([a.id, b.id]))
    made.crew.setFeatures(back, [])
    await aWhile()
    expect(made.calls()).toBe(0)
    expect(made.mine()).toHaveLength(0)
  })

  it('the same after the kind is switched off and on: switching it on shares the marks made here, never those brought in', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }, { sym: 'hotspot' }])
    const mineHere = [own('h1'), own('h2')]
    const made = await started(setup({}, { kindStore: memoryKindStore(KEPT('m:hotspot')) }), [...mineHere, ...brought])
    await aWhile()
    expect(made.mine()).toHaveLength(2)
    await made.crew.stopKind('m:hotspot')
    expect(made.mine()).toHaveLength(0)
    expect(made.crew.isKept('m:hotspot')).toBe(false)

    const out = await made.crew.shareKind('m:hotspot')
    expect(out).toMatchObject({ ok: true, taken: 2 })
    await aWhile()
    expect(made.mine()).toHaveLength(2)
    expect(made.crew.isKept('m:hotspot')).toBe(true)
    // What went is what was made here, by place.
    const places = made.mine().map((i) => JSON.stringify((i.geojson as { geometry: { coordinates: number[] } }).geometry.coordinates))
    for (const f of brought) expect(places).not.toContain(JSON.stringify(f.coordinates))
  })

  it('kept on another deployment: after the deployment changes and the kind is switched on there, those brought in never go, on either', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }])
    const made = await started(setup({}, { kindStore: memoryKindStore(KEPT('m:hotspot')) }), [own('h1'), ...brought])
    await aWhile()
    expect(made.mine()).toHaveLength(1)
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.isKept('m:hotspot')).toBe(false)
    const before = made.calls()
    expect(await made.crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 1 })
    await aWhile()
    // Only the one made here went on the new deployment, in one call; nothing brought in, there or before.
    expect(made.calls()).toBe(before + 1)
    const places = made.mine().map((i) => JSON.stringify((i.geojson as { geometry: { coordinates: number[] } }).geometry.coordinates))
    for (const f of brought) expect(places).not.toContain(JSON.stringify(f.coordinates))
  })

  it('with the kind switched on for the first time after the import: the same, those brought in are left out', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }, { sym: 'hotspot' }])
    const made = await started(setup(), [own('h1'), ...brought])
    expect(await made.crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 1 })
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await aWhile()
    expect(made.mine()).toHaveLength(1)
  })

  it('with the rule off (new ones never kept): "Share" for a kind leaves those brought in out too', async () => {
    const brought = await importGpx([{ sym: 'hotspot' }])
    const made = await started(setup({}, { keepSharingNew: false }), [own('h1'), ...brought])
    expect(await made.crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 1 })
    expect(made.mine()).toHaveLength(1)
  })
})
