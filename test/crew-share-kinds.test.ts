/**
 * Sharing by kind (docs/crew-app-handoff.md §16.9): marks as well as tracks,
 * all of a kind in batches, a kind of mark kept shared on one deployment,
 * edits and deletes of a shared mark, danger trees that stay and that anyone
 * on the crew can mark safe and back, a switch per kind on the Crew layer, and a script that
 * takes tracks only. Every case the screens state has a test here; what the
 * screens say is in crew-share-kinds-ui.test.ts.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { BATCH_MAX, NO_NAME_LABEL, readKinds, readStatus, V1_KINDS, wrapBridge } from '../src/lib/crew/bridge'
import { CrewSession, LIST_EVERY_MS, MAX_DRAWN_MARKS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { keptShared, kindOf, memoryKindStore, readKindSettings, sortKinds, TRACK_KIND } from '../src/lib/crew/kinds'
import { buildMarkItem, checkCrewMark, MARK_TYPES, markFingerprint, STAYING_TYPES } from '../src/lib/crew/mark-item'
import { changeItem, memoryChangeStore, waitedFor } from '../src/lib/crew/condition'
import { conditionLine, deletedMarkWords, kindOutcomeWords, stoppedKindWords } from '../src/lib/crew/words'
import { FIELD_SYMBOLS } from '../src/lib/symbol-set'
import type { UserFeature } from '../src/lib/features'

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')

const walk = (n: number, lon = -120.62): Position[] =>
  Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, 50.41 + i * 1.5e-5])

const track = (id = 'trk-1', lon = -120.62): UserFeature => {
  const coordinates = walk(300, lon)
  return {
    id,
    kind: 'line',
    name: `Made-up track ${id}`,
    notes: '',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000),
    layerId: 'tracks',
    createdAt: T0 - 3600_000,
    updatedAt: T0,
  }
}

let pinN = 0
const pin = (id: string, symbol = 'hotspot', extra: Partial<UserFeature> = {}): UserFeature => {
  pinN++
  return {
    id,
    kind: 'pin',
    name: `Made-up ${symbol || 'pin'} ${id}`,
    notes: 'Made-up notes that must stay on this phone.',
    color: '#f97316',
    coordinates: [-120.61 + pinN * 0.0007, 50.412 + pinN * 0.0003],
    symbol,
    layerId: 'marks',
    createdAt: T0 - 60_000 + pinN,
    updatedAt: T0 - 60_000,
    ...extra,
  }
}

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}, initial: ShareRecord[] = []) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  const store = memoryShareStore(initial)
  const kinds = memoryKindStore()
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store,
    kindStore: kinds,
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...opts,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  /** What the stand-in's "server" holds of this person's. */
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  const queued = () => s.state.queue.filter((q) => q.action === 'share')
  return { standin: s, store, kinds, crew, calls, mine, queued }
}

/** Start, and let the first status() and list() come in. */
async function started(made: ReturnType<typeof setup>, features: UserFeature[] = [], open: string[] = []) {
  made.crew.setFeatures(features, open)
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}

const settle = () => vi.advanceTimersByTimeAsync(0)
/** What goes by itself goes only after a status() answer asked for then, at status()'s pace: up to STATUS_EVERY_MS. */
const goes = () => vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
const props = (item: { geojson: unknown }) => (item.geojson as { properties: Record<string, unknown> }).properties

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  pinN = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the join: status() says which kinds a script takes; one of version 1 takes tracks only', () => {
  it('reads `kinds` from status(), and anything missing or unreadable means tracks only, never more', () => {
    expect(readStatus({ canShare: true, crewKey: 'k' }).kinds).toBe(V1_KINDS)
    expect([...readStatus({ canShare: true, crewKey: 'k', kinds: ['track', 'mark'] }).kinds]).toEqual(['track', 'mark'])
    expect([...readKinds(['mark'])]).toEqual(['mark'])
    for (const kinds of ['track,mark', 42, null, {}, ['pin'], [], { length: 1e9 }]) expect(readKinds(kinds)).toBe(V1_KINDS)
  })

  it('the mark types are the field symbols but a safe tree, written out in §16.9, and only danger trees stay', () => {
    expect(MARK_TYPES).toEqual(FIELD_SYMBOLS.map((s) => s.key).filter((k) => k !== 'safe-tree'))
    expect(MARK_TYPES).not.toContain('safe-tree')
    expect(STAYING_TYPES).toEqual(['danger-tree'])
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const proposal = doc.slice(doc.indexOf('### 16.9'))
    for (const key of MARK_TYPES) expect(proposal, key).toContain(`\`${key}\``)
  })

  it('a v1 script (tracks only): no mark is offered or sent, tracks share as before', async () => {
    const made = await started(setup({ tracksOnly: true, withMarks: true }), [track(), pin('h1')])
    const { crew, calls, standin } = made
    expect(crew.takesMarks).toBe(false)
    expect([...crew.kindsHere().keys()]).toEqual([TRACK_KIND])
    expect(crew.unshareable().marksNotTaken).toBe(1)
    expect(await crew.share(pin('h1'))).toMatchObject({ ok: false })
    expect((await crew.shareKind('m:hotspot')).ok).toBe(false)
    expect(calls('share') + calls('shareMany')).toBe(0)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.crewMarkTypes().size).toBe(0)
    expect(crew.state.drawnMarks).toEqual([])
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sent' })
    expect(standin.state.items.some((i) => i.kind === 'track' && i.by.key === standin.state.me.key)).toBe(true)
  })

  it('marks shared before, with a script that now takes tracks only: still shown and stoppable; its list proves nothing of them', async () => {
    const before = await started(setup(), [pin('h1')])
    await before.crew.share(pin('h1'))
    const records = [...before.store.records.values()]
    const made = await started(setup({ tracksOnly: true, items: before.standin.state.items }, {}, records), [pin('h1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.hasShareOf('h1')).toBe(true)
    expect(made.crew.view(pin('h1'))).toMatchObject({ kind: 'shared', item: 'mark', state: 'sent', listed: null })
    made.standin.setMode('never-answers')
    const stopping = made.crew.stopSharing(records[0].id)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await stopping).toMatchObject({ ok: false })
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.store.records.get(records[0].id)).toMatchObject({ state: 'stopping' })
  })
})

describe('share one mark: type, place and time, nothing typed', () => {
  it('sends exactly kind, type, markedAt and v: no name, no notes (not even empty), no photos, nothing else', async () => {
    const f = pin('h1', 'hotspot', { name: 'Widowmaker over the trail', notes: 'Leaning hard.\nWatch it.' })
    const { crew, mine } = await started(setup(), [f])
    expect(await crew.share(f)).toEqual({ ok: true, state: 'sent' })
    const [item] = mine()
    expect(item.kind).toBe('mark')
    expect(Object.keys(item.geojson as object).sort()).toEqual(['geometry', 'properties', 'type'])
    expect(props(item)).toEqual({ kind: 'mark', type: 'hotspot', markedAt: new Date(f.createdAt).toISOString(), v: 1 })
    expect(JSON.stringify(item)).not.toMatch(/Widowmaker|Leaning|name|notes/)
    expect(crew.view(f)).toMatchObject({ kind: 'shared', item: 'mark', state: 'sent' })
  })

  it('a mark imported from a file, with a name, notes, attributes, an icon link and a colour: shared with exactly the join’s fields', () => {
    const imported = pin('imp', 'danger-tree', {
      name: 'From a KML',
      notes: 'Imported notes',
      attributes: [{ k: 'Crew', v: 'x' }, { k: 'Status', v: 'y' }],
      iconHref: 'https://example.invalid/icon.png',
      color: '#123456',
      width: 4,
      geofence: { enabled: true, radiusM: 50 },
    })
    const built = buildMarkItem(imported, '00000000-0000-4000-8000-000000000001', new Date(T0))
    if (!built.ok) throw new Error(built.message)
    expect(Object.keys(built.item).sort()).toEqual(['geojson', 'id', 'kind', 'madeAt'])
    expect(Object.keys(built.item.geojson.properties).sort()).toEqual(['kind', 'markedAt', 'type', 'v'])
    expect(built.item.geojson.geometry.coordinates).toHaveLength(2)
    expect(JSON.stringify(built.item)).not.toMatch(/KML|Imported|Crew|Status|example|123456|geofence/)
  })

  it('a plain pin, an NWCG symbol, a picture from a file, a time before 2020: not offered, with why', async () => {
    const { crew } = await started(setup())
    expect(crew.view(pin('a', ''))).toMatchObject({ kind: 'none', problem: expect.stringContaining('plain pin') })
    expect(crew.view(pin('b', 'nwcg-aerial-hazard'))).toMatchObject({ problem: expect.stringContaining('isn’t one the crew app takes') })
    expect(crew.view(pin('c', 'icon-123'))).toMatchObject({ problem: expect.stringContaining('picture came in a file') })
    expect(crew.view(pin('d', 'hotspot', { createdAt: Date.UTC(2019, 0, 1) }))).toMatchObject({ problem: expect.stringContaining('before 2020') })
    expect(kindOf(pin('e', ''))).toBeNull()
  })

  it('the stand-in’s server takes what the page sends for every mark type', async () => {
    const pins = MARK_TYPES.map((t) => pin(`p-${t}`, t))
    const { crew, mine } = await started(setup(), pins)
    for (const f of pins) expect(await crew.share(f), f.symbol).toMatchObject({ ok: true, state: 'sent' })
    expect(mine().map((i) => props(i).type)).toEqual(MARK_TYPES)
  })
})

describe('share a kind', () => {
  it('tracks: the finished tracks there are now, one at a time; a drawn line isn’t one; a new track is never shared by itself', async () => {
    const drawnLine: UserFeature = { ...track('drawn'), times: undefined }
    const made = await started(setup(), [track('t1'), track('t2', -120.6), drawnLine, pin('h1')])
    const { crew, mine, calls } = made
    expect(await crew.shareKind(TRACK_KIND)).toMatchObject({ ok: true, taken: 2, refused: [] })
    expect(mine().map((i) => i.kind)).toEqual(['track', 'track'])
    expect(calls('shareMany')).toBe(0)
    crew.setFeatures([track('t1'), track('t2', -120.6), drawnLine, pin('h1'), track('t3', -120.58)], [])
    await vi.advanceTimersByTimeAsync(10 * LIST_EVERY_MS)
    expect(calls('share')).toBe(2)
  })

  it('a track being recorded is never shared: the session only ever sees the person’s saved things', () => {
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8')
    expect(app).toContain('crewSession?.setFeatures(userFeatures, [editingId, markingPinId, ...undoing]')
    // A pin Mark's Undo is taking away counts as open until it is gone: its sheet closes first.
    expect(app).toContain('removeFeature: undoMark,')
    const crewLines = app.split('\n').filter((l) => /crewSession|crew\.session|crewRef\.current/.test(l))
    expect(crewLines.join('\n')).not.toMatch(/recorder|trackTail|liveTrack|recording/i)
    expect(
      keptShared({
        keepSharingNew: true,
        crewKey: 'k',
        settings: { kept: { track: { crewKey: 'k', since: 0, except: [] } } },
        features: [track()],
        records: [],
        open: new Set(),
        problem: () => null,
        tried: new Map(),
        fingerprint: () => 'x',
      }),
    ).toEqual([])
    expect(readKindSettings({ v: 1, kept: { track: { crewKey: 'k', since: 1, except: [] } } })).toMatchObject({ kept: {} })
  })

  it('marks go in batches of 100 through shareMany, one batch after another, each item with its own outcome', async () => {
    const pins = Array.from({ length: 250 }, (_, i) => pin(`h${i}`))
    const target = new EventTarget()
    const s = createCrewStandin({ target })
    const raw = s.bridge as Record<string, unknown>
    const real = raw.shareMany as (items: unknown[]) => Promise<unknown>
    let inFlight = 0
    let most = 0
    const sizes: number[] = []
    raw.shareMany = (items: unknown[]) => {
      inFlight++
      most = Math.max(most, inFlight)
      sizes.push(items.length)
      return new Promise((done) => setTimeout(() => done(real(items)), 50)).finally(() => inFlight--)
    }
    let k = 0
    const crew = new CrewSession(wrapBridge(raw, target)!, {
      store: memoryShareStore(),
      kindStore: memoryKindStore(),
      layerOn: false,
      newId: () => `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`,
    })
    crew.setFeatures(pins, [])
    await crew.start()
    await settle()
    const sharing = crew.shareKind('m:hotspot')
    // Each batch after the first waits for a status() answer asked for then.
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(await sharing).toMatchObject({ ok: true, taken: 250, refused: [] })
    expect(sizes).toEqual([BATCH_MAX, BATCH_MAX, 50])
    expect(most).toBe(1)
    expect(s.state.items.filter((i) => i.by.key === s.state.me.key)).toHaveLength(250)
  })

  it('a batch that runs into the limit: those that fit go, the rest each say why, and the page says which', async () => {
    const full = Array.from({ length: 1990 }, (_, i) => ({
      id: `already-${i}`,
      kind: 'mark',
      by: { label: 'You (stand-in)', key: 'standin-me' },
      sharedAt: new Date(T0 - 1000).toISOString(),
      madeAt: new Date(T0 - 1000).toISOString(),
      geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.6, 50.4] }, properties: { kind: 'mark', type: 'hotspot', markedAt: new Date(T0 - 2000).toISOString(), v: 1 } },
    }))
    const pins = Array.from({ length: 25 }, (_, i) => pin(`h${i}`))
    const made = await started(setup({ items: full }), pins)
    const out = await made.crew.shareKind('m:hotspot')
    expect(out).toMatchObject({ ok: false, taken: 10 })
    expect(out.refused).toHaveLength(15)
    expect(out.refused[0].message).toMatch(/2000 marks.*To make room, stop sharing some of your marks/)
    expect(kindOutcomeWords(out)).toMatch(/^10 shared\. 15 not shared: You already share/)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 10, refused: 15 })
  })

  it('a kind of mark kept shared: all of it now; then a new one once its sheet is closed; another kind’s new one never', async () => {
    const h = [pin('h1'), pin('h2'), pin('h3')]
    const d = pin('d1', 'danger-tree')
    const made = await started(setup(), [...h, d])
    const { crew, kinds, mine } = made
    expect(sortKinds(crew.kindsHere().keys())).toEqual(['m:hotspot', 'm:danger-tree'])
    await crew.shareKind('m:hotspot')
    expect(mine().map((i) => props(i).type)).toEqual(['hotspot', 'hotspot', 'hotspot'])
    expect(kinds.settings.kept['m:hotspot']).toMatchObject({ crewKey: 'standin-key-1', except: [] })
    expect(crew.isKept('m:hotspot')).toBe(true)
    expect(crew.keptKinds()).toEqual(['m:hotspot'])

    const h4 = pin('h4')
    crew.setFeatures([...h, d, h4], ['h4'])
    await settle()
    expect(mine()).toHaveLength(3)
    expect(crew.view(h4)).toEqual({ kind: 'none', item: 'mark', kept: 'pending' })
    crew.setFeatures([...h, d, h4], [])
    await goes()
    expect(mine()).toHaveLength(4)
    expect(crew.view(h4)).toMatchObject({ kind: 'shared', kept: true, state: 'sent' })

    const d2 = pin('d2', 'danger-tree')
    crew.setFeatures([...h, d, h4, d2], [])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(mine().filter((i) => props(i).type === 'danger-tree')).toHaveLength(0)
  })

  it('switched on while one of the kind is open in its sheet: that one is said to go when the sheet closes, never "nothing to share"', async () => {
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup(), both, ['h2'])
    const out = await made.crew.shareKind('m:hotspot')
    expect(out).toMatchObject({ ok: true, taken: 1, pending: 1 })
    expect(kindOutcomeWords(out)).toBe('1 shared, 1 goes when you close its sheet.')
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 1, pending: 1 })
    made.crew.setFeatures(both, [])
    await goes()
    expect(made.mine()).toHaveLength(2)
  })

  it('off to start: nothing of a kind goes until the person switches it on', async () => {
    const made = await started(setup(), [pin('h1'), pin('d1', 'danger-tree')])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(made.calls('share') + made.calls('shareMany')).toBe(0)
    expect(made.crew.keptKinds()).toEqual([])
  })

  it('kept on one deployment only: when crewKey changes it reads as ended, and a mark made then stays on the phone unshared', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const { crew, standin, mine } = made
    await crew.shareKind('m:hotspot')
    expect(mine()).toHaveLength(1)
    standin.changeCrewKey()
    crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(crew.isKept('m:hotspot')).toBe(false)
    expect(crew.keptEnded('m:hotspot')).toBe(true)
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ kept: false, ended: true })
    const before = made.calls('shareMany') + made.calls('share')
    const h2 = pin('h2')
    crew.setFeatures([h1, h2], [])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(made.calls('shareMany') + made.calls('share')).toBe(before)
    expect(crew.view(h2)).toEqual({ kind: 'none', item: 'mark' })
  })

  it('the rule switched off in one place (keepSharingNew false): a kind shares what there is at the tap, and no new one', async () => {
    const made = await started(setup({}, { keepSharingNew: false }), [pin('h1'), pin('h2')])
    const { crew, kinds, mine } = made
    expect(crew.keepsNewMarks).toBe(false)
    expect(await crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 2 })
    expect(kinds.settings.kept).toEqual({})
    crew.setFeatures([pin('h1'), pin('h2'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(mine()).toHaveLength(2)
  })

  it('kept shared goes on after a page closes half way: the next page shares the rest, on the same deployment', async () => {
    const kinds = memoryKindStore({ kept: { 'm:hotspot': { crewKey: 'standin-key-1', since: T0 - 1000, except: [] } } })
    const made = await started(setup({}, { kindStore: kinds }), [pin('h1'), pin('h2')])
    await settle()
    expect(made.mine()).toHaveLength(2)
  })

  it('a setting from an earlier build without its deployment is not kept', () => {
    expect(readKindSettings({ v: 1, kept: { 'm:hotspot': { since: 1, except: [] } } })).toMatchObject({ kept: {} })
  })

  it('the phone can’t read which kinds are kept: none is shared by itself', async () => {
    const broken = { read: async () => Promise.reject(new Error('no')), write: async () => {} }
    const made = await started(setup({}, { kindStore: broken }), [pin('h1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.keptUnreadable).toBe(true)
    expect(made.mine()).toHaveLength(0)
    expect((await made.crew.shareKind('m:hotspot')).ok).toBe(false)
  })

  it('until the person’s share notes are read, a kind kept shared sends nothing', async () => {
    let release: (() => void) | null = null
    const store = memoryShareStore()
    const slow = { ...store, list: () => new Promise<ShareRecord[]>((done) => (release = () => done([]))) }
    const made = setup({}, { store: slow, kindStore: memoryKindStore({ kept: { 'm:hotspot': { crewKey: 'standin-key-1', since: 0, except: [] } } }) })
    made.crew.setFeatures([pin('h1')], [])
    const starting = made.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.calls('shareMany')).toBe(0)
    release!()
    await starting
    await settle()
    expect(made.mine()).toHaveLength(1)
  })
})

describe('no signal, then signal', () => {
  it('a kind shared with no signal waits in the crew app’s queue; with signal it is sent, and the page says so only then', async () => {
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup({ mode: 'no-signal' }), both)
    const { crew, standin, mine, queued } = made
    expect(await crew.shareKind('m:hotspot')).toMatchObject({ waiting: 2 })
    expect(queued()).toHaveLength(2)
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ waiting: 2, sent: 0 })
    crew.setFeatures([...both, pin('h3')], [])
    await goes()
    expect(queued()).toHaveLength(3)
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(mine()).toHaveLength(3)
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ sent: 3, waiting: 0 })
  })

  it('refused after it was queued: said on the mark, cleared off the phone with remove(id), not sent again by itself', async () => {
    const made = await started(setup({ mode: 'no-signal' }), [pin('h1'), pin('h2')])
    const { crew, standin, store, calls } = made
    await crew.shareKind('m:hotspot')
    standin.refuseWaiting('full', 'No room for more marks (stand-in).')
    crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await settle()
    expect(calls('remove')).toBe(2)
    expect(standin.state.queue).toHaveLength(0)
    expect(store.records.size).toBe(0)
    expect(crew.view(pin('h1'))).toMatchObject({ kind: 'none', item: 'mark', kept: 'held', held: 'No room for more marks (stand-in).' })
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ refused: 2, waiting: 0 })
    const before = calls('shareMany')
    standin.setMode('signal')
    crew.setFeatures([pin('h1'), pin('h2')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(calls('shareMany')).toBe(before)
  })
})

describe('stop one, stop a kind', () => {
  it('a mark stopped on its own sheet stays stopped: its kind stays kept, and it isn’t shared again', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    const { crew, kinds, mine, store } = made
    await crew.shareKind('m:hotspot')
    const rec = [...store.records.values()].find((r) => r.featureId === 'h1')!
    expect(await crew.stopSharing(rec.id, { byPerson: true })).toEqual({ ok: true, removed: true })
    expect(kinds.settings.kept['m:hotspot'].except).toEqual(['h1'])
    crew.setFeatures([pin('h1'), pin('h2')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(mine()).toHaveLength(1)
    expect(crew.view(pin('h1'))).toEqual({ kind: 'none', item: 'mark', kept: 'stopped' })
    expect(await crew.share(pin('h1'))).toMatchObject({ ok: true })
    expect(kinds.settings.kept['m:hotspot'].except).toEqual([])
  })

  it('"Don’t share this one" before it goes: left out, never sent', async () => {
    const made = await started(setup(), [pin('h1')])
    await made.crew.shareKind('m:hotspot')
    made.crew.setFeatures([pin('h1'), pin('h2')], ['h2'])
    await settle()
    await made.crew.leaveOut('h2')
    made.crew.setFeatures([pin('h1'), pin('h2')], [])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(1)
  })

  it('stop a kind: switched off and every one of it stopped; new ones of it aren’t shared; other kinds untouched', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('s1', 'structure')])
    const { crew, kinds, mine } = made
    await crew.shareKind('m:hotspot')
    await crew.shareKind('m:structure')
    expect(await crew.stopKind('m:hotspot')).toEqual({ stopped: 2, waiting: 0, notConfirmed: 0, stayed: 0, stayedPending: 0, elsewhere: 0 })
    expect(Object.keys(kinds.settings.kept)).toEqual(['m:structure'])
    expect(mine().map((i) => props(i).type)).toEqual(['structure'])
    crew.setFeatures([pin('h1'), pin('h2'), pin('s1', 'structure'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(mine().map((i) => props(i).type)).toEqual(['structure'])
  })

  it('stop a kind with no signal: "stopping", not stopped', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    await made.crew.shareKind('m:hotspot')
    made.standin.setMode('no-signal')
    expect(await made.crew.stopKind('m:hotspot')).toEqual({ stopped: 0, waiting: 2, notConfirmed: 0, stayed: 0, stayedPending: 0, elsewhere: 0 })
    expect(made.mine()).toHaveLength(2)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ stopping: 2, sent: 0 })
  })

  it('stop all tracks', async () => {
    const made = await started(setup(), [track('t1'), track('t2', -120.6)])
    await made.crew.shareKind(TRACK_KIND)
    expect(await made.crew.stopKind(TRACK_KIND)).toMatchObject({ stopped: 2 })
    expect(made.mine()).toHaveLength(0)
  })
})

describe('edit and delete of a shared mark', () => {
  it('a move goes once its sheet is closed: a new version, the old one off once the new one is sent; the crew never has two', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const { crew, mine, store } = made
    await crew.share(h1)
    const [first] = mine()
    const moved = { ...h1, coordinates: [-120.5, 50.5], updatedAt: T0 }
    crew.setFeatures([moved], ['h1'])
    await settle()
    expect(mine().map((i) => i.id)).toEqual([first.id])
    expect(crew.view(moved)).toMatchObject({ kind: 'shared', changed: true })
    crew.setFeatures([moved], [])
    await goes()
    await settle()
    expect(mine()).toHaveLength(1)
    expect(mine()[0].id).not.toBe(first.id)
    expect((mine()[0].geojson as { geometry: { coordinates: number[] } }).geometry.coordinates).toEqual([-120.5, 50.5])
    expect([...store.records.values()].map((r) => r.state)).toEqual(['sent'])
  })

  it('a new name or note changes nothing the crew has: nothing is sent', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const before = made.calls('share') + made.calls('shareMany')
    const renamed = { ...h1, name: 'Renamed', notes: 'New notes' }
    expect(markFingerprint(renamed)).toBe(markFingerprint(h1))
    made.crew.setFeatures([renamed], [])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.calls('share') + made.calls('shareMany')).toBe(before)
    expect(made.crew.view(renamed)).toMatchObject({ changed: false })
  })

  it('edits with no signal: the version not sent yet is taken back, so the crew gets the latest only, and the first comes off', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const { crew, standin, mine, queued } = made
    await crew.share(h1)
    const [first] = mine()
    standin.setMode('no-signal')
    crew.setFeatures([{ ...h1, symbol: 'structure' }], [])
    await goes()
    expect(queued().map((q) => props(q.item!).type)).toEqual(['structure'])
    crew.setFeatures([{ ...h1, symbol: 'camp' }], [])
    await goes()
    await settle()
    expect(queued().map((q) => props(q.item!).type)).toEqual(['camp'])
    expect(mine().map((i) => i.id)).toEqual([first.id])
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await settle()
    expect(mine().map((i) => props(i).type)).toEqual(['camp'])
  })

  it('deleting a shared hotspot stops it: said as far as it is known (stopped, waiting for signal, or not confirmed)', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3')])
    const { crew, standin, mine, store } = made
    await crew.shareKind('m:hotspot')
    const out1 = await crew.deleted(['h1'])
    expect(out1).toEqual({ stopped: 1, waiting: 0, notConfirmed: 0, stayed: 0, stayedPending: 0 })
    expect(deletedMarkWords(out1)).toBe('Deleted, and stopped sharing it with the crew.')
    expect(mine()).toHaveLength(2)
    standin.setMode('no-signal')
    const out2 = await crew.deleted(['h2'])
    expect(out2).toMatchObject({ waiting: 1 })
    expect(deletedMarkWords(out2)).toMatch(/^Deleted\. Stopping sharing it: the crew app does it when it has signal\./)
    standin.setMode('never-answers')
    const stopping = crew.deleted(['h3'])
    await vi.advanceTimersByTimeAsync(10_000)
    const out3 = await stopping
    expect(out3).toMatchObject({ notConfirmed: 1 })
    expect(deletedMarkWords(out3)).toMatch(/isn’t confirmed, so the crew may still have it/)
    expect([...store.records.values()].find((r) => r.featureId === 'h3')).toMatchObject({ state: 'stopping' })
  })

  it('deleting a shared track doesn’t stop it (#44: the crew keeps it until it is stopped)', async () => {
    const made = await started(setup(), [track()])
    await made.crew.share(track())
    expect(await made.crew.deleted(['trk-1'])).toMatchObject({ stopped: 0, stayed: 0 })
    expect(made.mine()).toHaveLength(1)
  })
})

describe('danger trees stay; anyone on the crew can mark one safe, and back', () => {
  it('deleting your own shared danger tree leaves it with the crew, and says so', async () => {
    const made = await started(setup(), [pin('d1', 'danger-tree')])
    await made.crew.share(pin('d1', 'danger-tree'))
    const out = await made.crew.deleted(['d1'])
    expect(out).toEqual({ stopped: 0, waiting: 0, notConfirmed: 0, stayed: 1, stayedPending: 0 })
    expect(deletedMarkWords(out)).toMatch(
      /danger-tree mark stays with the crew, even after your account is deleted, then without your name\. To take it off: Layers → Crew → Shared by you\./,
    )
    expect(made.calls('remove')).toBe(0)
    expect(made.mine()).toHaveLength(1)
  })

  it('switching the kind off stops new ones only: shared danger trees stay in place, and the words say so', async () => {
    const made = await started(setup(), [pin('d1', 'danger-tree'), pin('d2', 'danger-tree')])
    await made.crew.shareKind('m:danger-tree')
    const out = await made.crew.stopKind('m:danger-tree')
    expect(out).toEqual({ stopped: 0, waiting: 0, notConfirmed: 0, stayed: 2, stayedPending: 0, elsewhere: 0 })
    expect(stoppedKindWords(out, 'Danger tree marks')).toMatch(
      /New Danger tree marks won’t be shared\. The 2 shared stay with the crew, even after your account is deleted, then without your name: anyone on it can mark one safe/,
    )
    expect(made.calls('remove')).toBe(0)
    expect(made.mine()).toHaveLength(2)
    expect(made.crew.isKept('m:danger-tree')).toBe(false)
    made.crew.setFeatures([pin('d1', 'danger-tree'), pin('d2', 'danger-tree'), pin('d3', 'danger-tree')], [])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(2)
  })

  it('the maker can still take one off on purpose (their own sheet)', async () => {
    const made = await started(setup(), [pin('d1', 'danger-tree')])
    await made.crew.share(pin('d1', 'danger-tree'))
    const [rec] = [...made.store.records.values()]
    expect(made.crew.view(pin('d1', 'danger-tree'))).toMatchObject({ kind: 'shared', stays: true })
    expect(await made.crew.stopSharing(rec.id, { byPerson: true })).toEqual({ ok: true, removed: true })
    expect(made.mine()).toHaveLength(0)
  })

  it('a crew-mate marks a danger tree safe: stored, and every phone’s list then shows it safe, with who and when', async () => {
    const made = await started(setup({ withMarks: true, me: { label: 'Crew-mate B (stand-in)', key: 'standin-person-b' } }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    expect(tree.canChange).toBe(true)
    expect(crew.conditionShown(tree)).toBe('danger')
    const at = Date.now()
    expect(await crew.changeCondition(tree.id, 'safe')).toEqual({ ok: true, stored: true })
    // Stored, but the page keeps no "safe" of its own: the list it had still says danger, and so does this phone by it.
    expect(crew.conditionShown(tree)).toBe('danger')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const after = crew.state.list!.items.find((i) => i.id === tree.id)!
    expect(after.condition).toMatchObject({ state: 'safe', by: 'Crew-mate B (stand-in)', madeAt: at })
    expect(crew.state.drawnMarks.find((d) => d.item.id === tree.id)!.shownAs).toBe('safe-tree')
    expect(conditionLine(after.condition, at)).toMatch(/^Marked safe by Crew-mate B \(stand-in\), /)
    // Another phone on the same deployment (Crew-mate C) reads the same from its list.
    const other = await started(setup({ withMarks: true, items: standin.state.items, changes: standin.state.changes, me: { label: 'Crew-mate C (stand-in)', key: 'standin-person-c' } }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const seen = other.crew.state.drawnMarks.find((d) => d.item.id === tree.id)!
    expect(seen.shownAs).toBe('safe-tree')
    expect(seen.item.condition).toMatchObject({ state: 'safe', by: 'Crew-mate B (stand-in)' })
    // The tree's item never changed: the same id, the same place, the same type.
    expect(standin.state.items.find((i) => i.id === tree.id)!.geojson).toEqual(other.standin.state.items.find((i) => i.id === tree.id)!.geojson)
  })

  it('with no signal the change waits, and the tree still reads as a danger tree, here and to everyone, until it has gone', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    standin.setMode('no-signal')
    expect(await crew.changeCondition(tree.id, 'safe')).toEqual({ ok: true, stored: false })
    expect(crew.pendingChange(tree.id)).toMatchObject({ to: 'safe', state: 'waiting' })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.conditionShown(crew.state.list!.items.find((i) => i.id === tree.id)!)).toBe('danger')
    expect(standin.state.changes[tree.id] ?? []).toHaveLength(0)
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.pendingChange(tree.id)).toBeUndefined()
    expect(crew.conditionShown(crew.state.list!.items.find((i) => i.id === tree.id)!)).toBe('safe')
  })

  it('no answer: not confirmed, kept, and Try again sends the same change id with how long it has waited', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    standin.setMode('never-answers')
    const asking = crew.changeCondition(tree.id, 'safe')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await asking).toMatchObject({ ok: false, code: 'no-answer' })
    const note = crew.pendingChange(tree.id)!
    expect(note).toMatchObject({ to: 'safe', state: 'sending' })
    standin.setMode('signal')
    const raw = standin.bridge as Record<string, (...a: unknown[]) => unknown>
    const real = raw.share
    const sent: unknown[] = []
    raw.share = (item: unknown) => (sent.push(item), real(item))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await crew.retryChange(note.id)).toEqual({ ok: true, stored: true })
    // Naming the deployment the tree was shown on (§16.9 item 10).
    expect(sent).toEqual([{ id: note.id, kind: 'change', item: tree.id, state: 'safe', waitedMs: 15_000, crewKey: 'standin-key-1' }])
    // Sent once: the same id again changes nothing.
    expect(standin.state.changes[tree.id]).toHaveLength(1)
  })

  it('the script says this person may not change it: nothing is offered and nothing is sent', async () => {
    const made = await started(setup({ withMarks: true, nameGone: ['standin-me'] }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    expect(tree.canChange).toBe(false)
    expect(await made.crew.changeCondition(tree.id, 'safe')).toMatchObject({ ok: false, code: 'not-allowed' })
    expect(made.calls('share')).toBe(0)
    // A hotspot has no condition at all.
    const hot = made.crew.state.list!.items.find((i) => i.symbol === 'hotspot')!
    expect(hot.condition).toBeUndefined()
    expect(await made.crew.changeCondition(hot.id, 'safe')).toMatchObject({ ok: false, code: 'not-allowed' })
  })

  it('changed back to a danger tree: the same way, with who and when; ahead of the list it shows as danger on this phone only', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    standin.crewMateMarks(tree.id, 'safe', 'Crew-mate B (stand-in)')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.conditionShown(crew.state.list!.items.find((i) => i.id === tree.id)!)).toBe('safe')
    standin.setMode('no-signal')
    expect(await crew.changeCondition(tree.id, 'danger')).toEqual({ ok: true, stored: false })
    const listed = crew.state.list!.items.find((i) => i.id === tree.id)!
    // The crew still has it as safe (the list), this phone shows it as a danger tree at once: the safe way to be wrong.
    expect(listed.condition!.state).toBe('safe')
    expect(crew.conditionShown(listed)).toBe('danger')
    expect(crew.state.drawnMarks.find((d) => d.item.id === tree.id)!.shownAs).toBe('danger-tree')
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const back = crew.state.list!.items.find((i) => i.id === tree.id)!
    expect(back.condition).toMatchObject({ state: 'danger', by: 'You (stand-in)' })
    expect(conditionLine(back.condition)).toMatch(/^Marked a danger tree again by You \(stand-in\)/)
  })

  it('the maker has left the crew: their danger tree stays with their name and can still be marked safe; a name no longer available reads “no name given”', async () => {
    const maker = await started(setup(), [pin('d1', 'danger-tree')])
    await maker.crew.shareKind('m:danger-tree')
    maker.standin.leave()
    maker.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(maker.calls('remove')).toBe(0)
    const mate = await started(setup({ items: maker.standin.state.items, me: { label: 'Crew-mate B (stand-in)', key: 'standin-person-b' } }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = mate.crew.state.drawnMarks.find((d) => d.mark.type === 'danger-tree')!
    // Someone who has only come off the crew keeps their name.
    expect(tree.item.by).toMatchObject({ label: 'You (stand-in)', me: false })
    expect(tree.item.by.noName).toBeUndefined()
    expect(await mate.crew.changeCondition(tree.item.id, 'safe')).toEqual({ ok: true, stored: true })
    // Names no longer available at all (accounts deleted): the tree and the change stay; the names go, said only as "no name given".
    const third = await started(
      setup({
        items: mate.standin.state.items,
        changes: mate.standin.state.changes,
        nameGone: ['standin-me', 'standin-person-b'],
        me: { label: 'Crew-mate C (stand-in)', key: 'standin-person-c' },
      }),
    )
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const seen = third.crew.state.list!.items.find((i) => i.id === tree.item.id)!
    expect(seen.by).toMatchObject({ label: NO_NAME_LABEL, left: true, noName: true })
    expect(seen.condition).toMatchObject({ state: 'safe', byLeft: true })
    expect(conditionLine(seen.condition)).toMatch(/^Marked safe by a crew-mate \(no name given\)/)
    expect(conditionLine(seen.condition)).not.toMatch(/no longer on the crew/)
  })

  it('the maker’s own sheet says what the crew sees: safe, by whom and when', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    const [rec] = [...made.store.records.values()]
    made.standin.crewMateMarks(rec.id, 'safe', 'Crew-mate B (stand-in)')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const view = made.crew.view(d1)
    expect(view).toMatchObject({ kind: 'shared', stays: true, canChange: true, condition: { state: 'safe', by: 'Crew-mate B (stand-in)' } })
    expect(made.crew.conditionShownFor(view as Extract<typeof view, { kind: 'shared' }>)).toBe('safe')
    // Their own mark on their own map is untouched: still the danger tree they made.
    expect(made.mine()).toHaveLength(1)
  })

  it('a change refused after it was held: off the app’s queue with remove(id), said in the app’s words until dismissed; the tree stays a danger tree', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    standin.setMode('no-signal')
    await crew.changeCondition(tree.id, 'safe')
    standin.refuseWaiting('not-allowed', 'You can’t change trees on this deployment (stand-in).')
    crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await settle()
    expect(standin.state.queue).toHaveLength(0)
    expect(crew.pendingChange(tree.id)).toMatchObject({ state: 'refused', refused: { code: 'not-allowed', message: 'You can’t change trees on this deployment (stand-in).' } })
    expect(crew.conditionShown(tree)).toBe('danger')
    await crew.dismissChange(crew.pendingChange(tree.id)!.id)
    expect(crew.pendingChange(tree.id)).toBeUndefined()
  })

  it('crew-mates can hide safe trees on their own map and keep danger trees showing', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    standin.addCrewMark('Crew-mate D (stand-in)', 'danger-tree')
    standin.crewMateMarks(tree.id, 'safe')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(Object.fromEntries(crew.crewMarkTypes())).toMatchObject({ 'safe-tree': 1, 'danger-tree': 1 })
    crew.setMarksShown('safe-tree', false)
    expect(crew.state.drawnMarks.map((d) => d.shownAs).sort()).toEqual(['danger-tree', 'hotspot', 'hotspot'])
  })

  it('how long a change waited: a number only on the page it was made on, with the steady count and the clock agreeing; never negative, at most a week; else null', () => {
    const note = { id: 'c1', item: 't1', to: 'safe' as const, tappedAt: T0, mono: 1000, page: 'p1', state: 'sending' as const }
    // The same page, the two agreeing: the larger of the two.
    expect(waitedFor(note, { page: 'p1', mono: 61_000, clock: T0 + 60_400 })).toBe(60_400)
    // The steady count stopped while the phone slept (or the clock was set): the page can't stand behind a number.
    expect(waitedFor(note, { page: 'p1', mono: 61_000, clock: T0 + 3 * 3600_000 })).toBeNull()
    expect(waitedFor(note, { page: 'p1', mono: 61_000, clock: T0 - 999_999 })).toBeNull()
    // After a reopen: not known.
    expect(waitedFor(note, { page: 'p2', mono: 5, clock: T0 + 3600_000 })).toBeNull()
    // Never negative, never past a week.
    expect(waitedFor(note, { page: 'p1', mono: 500, clock: T0 - 500 })).toBeNull()
    expect(waitedFor(note, { page: 'p1', mono: 1000 + 8 * 24 * 3600_000, clock: T0 + 8 * 24 * 3600_000 })).toBeNull()
    expect(changeItem(note, { page: 'p2', mono: 5, clock: T0 - 1 })).toEqual({ id: 'c1', kind: 'change', item: 't1', state: 'safe', waitedMs: null })
  })

  it('two changes made with no signal: the later-made stands; when that can’t be told, danger stands (as the stand-in plays the crew app)', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, standin } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    // A safe made long ago and stored late, a danger made later and stored first: danger stands.
    const sinceSafe = Date.now()
    standin.state.changes = {
      [tree.id]: [
        { id: 'x-danger', state: 'danger', by: { label: 'C', key: 'c' }, madeAt: new Date(sinceSafe - 1000).toISOString(), storedAt: new Date(sinceSafe).toISOString() },
        { id: 'x-safe', state: 'safe', by: { label: 'B', key: 'b' }, madeAt: new Date(sinceSafe - 5000).toISOString(), storedAt: new Date(sinceSafe + 10).toISOString() },
      ],
    }
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.list!.items.find((i) => i.id === tree.id)!.condition!.state).toBe('danger')
    // A safe whose making time can't be told, stored last: danger stands.
    standin.state.changes = {
      [tree.id]: [{ id: 'y-safe', state: 'safe', by: { label: 'B', key: 'b' }, madeAt: null, storedAt: new Date(sinceSafe).toISOString() }],
    }
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.list!.items.find((i) => i.id === tree.id)!.condition!.state).toBe('danger')
  })

  it('a change is kept on the phone until it is stored, refused or taken back (the person’s own database)', async () => {
    const store = memoryChangeStore()
    const made = await started(setup({ withMarks: true }, { changeStore: store }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(tree.id, 'safe')
    expect([...store.notes.values()]).toMatchObject([{ item: tree.id, to: 'safe', state: 'waiting' }])
  })

})

describe('the proof rules hold for marks as for tracks', () => {
  it('"removed" is proof anywhere; "gone" from another deployment isn’t: the mark’s note stays', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    const { crew, standin, store } = made
    await crew.share(pin('h1'))
    await crew.share(pin('h2'))
    const [r1, r2] = [...store.records.values()]
    expect(await crew.stopSharing(r1.id)).toEqual({ ok: true, removed: true })
    standin.changeCrewKey()
    crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(await crew.stopSharing(r2.id)).toMatchObject({ ok: false, code: 'gone' })
    expect(store.records.get(r2.id)).toMatchObject({ state: 'sent' })
  })

  it('a changed mark whose share isn’t confirmed has no Try again (same id, old item): its change goes as a new version naming it; a script that never took it answers nothing-to-replace, and the plain share is offered', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    made.standin.setMode('never-answers')
    const sharing = made.crew.share(h1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await sharing).toEqual({ ok: true, state: 'sending' })
    const moved = { ...h1, coordinates: [-120.5, 50.5] }
    const { shareStateLine } = await import('../src/lib/crew/words')
    const view = made.crew.view(moved)
    expect(view).toMatchObject({ kind: 'shared', state: 'sending', changed: true })
    expect(shareStateLine(view as Extract<typeof view, { kind: 'shared' }>, null)).toBe('Not confirmed: the crew app hasn’t said it has this.')
    expect(made.crew.editOutcome(moved, (view as Extract<typeof view, { kind: 'shared' }>).record)).toEqual({ will: 'go' })
    made.standin.setMode('signal')
    made.crew.setFeatures([moved], [])
    made.crew.refresh('online')
    await vi.advanceTimersByTimeAsync(10_000 + STATUS_EVERY_MS)
    await settle()
    // The stand-in in "never answers" never took the first: the new version names it, and nothing is there to replace.
    expect(made.mine()).toHaveLength(0)
    expect(made.crew.view(moved)).toMatchObject({ kind: 'none', replaceGone: true })
    expect(await made.crew.share(moved)).toEqual({ ok: true, state: 'sent' })
    expect(made.mine()).toHaveLength(1)
    expect(made.crew.view(moved)).toMatchObject({ kind: 'shared', state: 'sent', changed: false })
  })

  it('the crew app full: said once, nothing more shared by itself until something is stopped', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3')])
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'full'
    await made.crew.shareKind('m:hotspot')
    expect(made.calls('shareMany')).toBe(1)
    expect(made.crew.state.keptHeld).toMatch(/refused: full/)
    made.crew.setFeatures([pin('h1'), pin('h2'), pin('h3'), pin('h4')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.calls('shareMany')).toBe(1)
  })
})

describe('receiving: the Crew layer has a switch per kind there is', () => {
  it('crew-mates’ marks drawn with their type; switching one type off takes only it off and asks for no more of it; tracks apart', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, calls } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(Object.fromEntries(crew.crewMarkTypes())).toEqual({ hotspot: 2, 'danger-tree': 1 })
    expect(crew.state.drawnMarks.map((d) => d.mark.type).sort()).toEqual(['danger-tree', 'hotspot', 'hotspot'])
    const a = crew.state.drawnMarks.find((d) => d.item.by.key === 'standin-person-a')!
    expect(crew.state.drawn.find((d) => d.item.by.key === 'standin-person-a')!.style).toEqual(a.style)
    crew.setLayerOn(false)
    crew.setMarksShown('hotspot', false)
    await settle()
    expect(crew.state.drawn).toEqual([])
    expect(crew.state.drawnMarks.map((d) => d.mark.type)).toEqual(['danger-tree'])
    const gets = calls('get')
    made.standin.addCrewMark('Crew-mate D (stand-in)', 'hotspot')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(calls('get')).toBe(gets)
    crew.setMarksShown('hotspot', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(crew.state.drawnMarks.filter((d) => d.mark.type === 'hotspot')).toHaveLength(3)
  })

  it('remembers the switches where it is told', async () => {
    const saved: string[][] = []
    const made = await started(setup({}, { marksOff: ['danger-tree'], saveMarksOff: (off) => saved.push(off) }))
    made.crew.setMarksShown('hotspot', false)
    expect(saved).toEqual([['danger-tree', 'hotspot']])
  })

  it('hostile marks: types that aren’t the join’s drawn as a plain dot, their words never read, nothing thrown or stored', async () => {
    const made = await started(setup({ mode: 'hostile', withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const marks = made.crew.state.drawnMarks
    expect(marks.length).toBeGreaterThan(0)
    for (const d of marks) {
      expect(d.mark.type === '' || MARK_TYPES.includes(d.mark.type)).toBe(true)
      expect(Object.keys(d.mark).sort()).toEqual(['markedAt', 'position', 'type'])
      expect(Array.from(d.item.by.label).length).toBeLessThanOrEqual(48)
    }
    // Their names are shown as text (cleaned); nothing anyone typed in the mark itself is ever read.
    expect(JSON.stringify(marks.map((d) => d.mark))).not.toMatch(/never to be read|KCART|onerror|name|notes/)
    expect(made.crew.crewMarkTypes().has('constructor')).toBe(false)
    expect(made.store.records.size).toBe(0)
  })

  it('a maker with no name and no key: shown as “no name given”, never empty, "undefined" or "no longer on the crew"', async () => {
    const made = await started(setup({ withMarks: true, nameGone: ['standin-person-a'] }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const theirs = made.crew.state.drawnMarks.filter((d) => d.item.by.left)
    expect(theirs.length).toBe(2)
    for (const d of theirs) expect(d.item.by).toMatchObject({ label: NO_NAME_LABEL, noName: true })
    expect(JSON.stringify(made.crew.state.drawnMarks)).not.toMatch(/undefined/)
  })

  it('no more than the map draws: the newest 500 marks', () => {
    expect(MAX_DRAWN_MARKS).toBe(500)
  })

  it('a crew-mate’s mark is checked as strictly as an import, and only its type, place and time are kept', () => {
    const ok = { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.5, 50.5] }, properties: { type: 'hotspot', markedAt: '2026-08-02T17:00:00.000Z', name: 'x', notes: 'y' } }
    expect(checkCrewMark(ok, T0)).toEqual({ position: [-120.5, 50.5], type: 'hotspot', markedAt: Date.parse('2026-08-02T17:00:00.000Z') })
    for (const bad of [null, {}, { type: 'Feature' }, { ...ok, geometry: { type: 'LineString', coordinates: [] } }, { ...ok, geometry: { type: 'Point', coordinates: [NaN, 1] } }, { ...ok, geometry: { type: 'Point', coordinates: [200, 1] } }])
      expect(() => checkCrewMark(bad, T0)).toThrow(/Not a mark that can be drawn/)
    expect(checkCrewMark({ ...ok, properties: { type: '<b>' } }, T0).type).toBe('')
  })
})

describe('a person removed from the phone takes their kinds with them', () => {
  it('carmanahMapsRemovePerson removes u1’s kinds kept shared and crew-mark switches; u12’s stay', async () => {
    vi.useRealTimers()
    const { memoryStorage } = await import('./helpers/mock-capacitor')
    const storage = memoryStorage()
    const pageLoad = async (ownerId: string) => {
      vi.resetModules()
      vi.stubGlobal('localStorage', storage)
      storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId, crewShare: 1 }))
      return { kinds: await import('../src/lib/crew/kinds'), prefs: await import('../src/lib/storage/prefs') }
    }
    const kept = { kept: { 'm:hotspot': { crewKey: 'k1', since: T0, except: ['h9'] } } }
    const u12 = await pageLoad('u12')
    await u12.kinds.ownerKindStore.write(kept)
    u12.prefs.writeOwnerPref('crew-layer-marks-off', '["hotspot"]')
    const u1 = await pageLoad('u1')
    await u1.kinds.ownerKindStore.write(kept)
    u1.prefs.writeOwnerPref('crew-layer-marks-off', '["hotspot"]')
    expect(await u1.kinds.ownerKindStore.read()).toEqual(kept)
    vi.resetModules()
    await import('../src/remove-person')
    await (globalThis as { carmanahMapsRemovePerson?: (id: string) => Promise<void> }).carmanahMapsRemovePerson!('u1')
    expect(storage.getItem('carmanah-maps.u1.crew-layer-marks-off')).toBeNull()
    expect(storage.getItem('carmanah-maps.u12.crew-layer-marks-off')).toBe('["hotspot"]')
    expect(await (await pageLoad('u1')).kinds.ownerKindStore.read()).toEqual({ kept: {} })
    expect(await (await pageLoad('u12')).kinds.ownerKindStore.read()).toEqual(kept)
    vi.unstubAllGlobals()
  })
})
