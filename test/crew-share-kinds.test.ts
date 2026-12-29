/**
 * Sharing by kind (docs/crew-app-handoff.md §16.9): marks as well as tracks,
 * all of a kind, a kind of mark kept shared, edits and deletes of a shared
 * mark, a switch per kind on the Crew layer, and a crew app script that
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
import { wrapBridge, readKinds, V1_KINDS } from '../src/lib/crew/bridge'
import { CrewSession, LIST_EVERY_MS, MAX_DRAWN_MARKS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { keptShared, kindOf, memoryKindStore, NO_KINDS, readKindSettings, sortKinds, TRACK_KIND } from '../src/lib/crew/kinds'
import { buildMarkItem, checkCrewMark, markFingerprint, NOTES_MAX, plainName, plainNotes } from '../src/lib/crew/mark-item'
import { deletedMarkWords } from '../src/lib/crew/words'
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
    notes: 'Made-up notes.',
    color: '#f97316',
    coordinates: [-120.61 + pinN * 0.0007, 50.412 + pinN * 0.0003],
    symbol,
    layerId: 'marks',
    createdAt: T0 - 60_000,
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
const props = (item: { geojson: unknown }) => (item.geojson as { properties: Record<string, unknown> }).properties

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  pinN = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the join: a script says which kinds it takes, and one of version 1 takes tracks only', () => {
  it('reads `kinds` once, and anything missing or unreadable means tracks only, never more', () => {
    expect(readKinds({ version: 1 })).toBe(V1_KINDS)
    expect([...readKinds({ kinds: ['track', 'mark'] })]).toEqual(['track', 'mark'])
    expect([...readKinds({ kinds: ['mark'] })]).toEqual(['mark'])
    for (const kinds of ['track,mark', 42, null, {}, ['pin'], [], { length: 1e9 }]) expect(readKinds({ kinds })).toBe(V1_KINDS)
    const throws = Object.defineProperty({}, 'kinds', { get: () => { throw new Error('boom') }, enumerable: true })
    expect(readKinds(throws)).toBe(V1_KINDS)
  })

  it('a v1 script (tracks only): no mark is offered or sent, tracks share as before', async () => {
    const made = await started(setup({ tracksOnly: true, withMarks: true }), [track(), pin('h1')])
    const { crew, calls, standin } = made
    expect(crew.takesMarks).toBe(false)
    expect([...crew.kindsHere().keys()]).toEqual([TRACK_KIND])
    expect(crew.unshareable().marksNotTaken).toBe(1)
    // Asked anyway, nothing reaches the script.
    expect(await crew.share(pin('h1'))).toMatchObject({ ok: false })
    expect((await crew.shareKind('m:hotspot')).ok).toBe(false)
    expect(calls('share')).toBe(0)
    // Its list has no marks, and the page draws none of anyone's.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.crewMarkTypes().size).toBe(0)
    expect(crew.state.drawnMarks).toEqual([])
    // Tracks: as #44.
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sent' })
    expect(standin.state.items.some((i) => i.kind === 'track' && i.by.key === standin.state.me.key)).toBe(true)
  })

  it('marks shared before, with a script that now takes tracks only: still shown and stoppable; its list proves nothing of them', async () => {
    const before = await started(setup(), [pin('h1')])
    await before.crew.share(pin('h1'))
    const records = [...before.store.records.values()]
    // The same deployment, now through a script that lists no marks.
    const made = await started(setup({ tracksOnly: true, items: before.standin.state.items }, {}, records), [pin('h1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.hasShareOf('h1')).toBe(true)
    expect(made.crew.view(pin('h1'))).toMatchObject({ kind: 'shared', item: 'mark', state: 'sent', listed: null })
    expect(made.crew.mine()[0]).toMatchObject({ item: 'mark', listed: null })
    // A Stop with no answer, then the list again: the note stays (a list without marks is not whole for marks).
    made.standin.setMode('never-answers')
    const stopping = made.crew.stopSharing(records[0].id)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await stopping).toMatchObject({ ok: false })
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.store.records.get(records[0].id)).toMatchObject({ state: 'stopping' })
  })

  it('the wrapper never hands a mark to a script that doesn’t take them', async () => {
    const s = createCrewStandin({ target: new EventTarget(), tracksOnly: true })
    const bridge = wrapBridge(s.bridge, new EventTarget())!
    const built = buildMarkItem(pin('h1'), '00000000-0000-4000-8000-000000000001', new Date(T0))
    if (!built.ok) throw new Error(built.message)
    await expect(bridge.share(built.item)).rejects.toMatchObject({ code: 'not-valid' })
    expect(s.calls).not.toContain('share')
  })
})

describe('share one mark: the building block', () => {
  it('sends exactly the mark: where it is, its symbol, its name and notes, and when it was made; no photos, nothing else', async () => {
    const made = await started(setup(), [pin('h1', 'hotspot', { name: ' Hot \u202espot\u200b ', notes: 'Line one  \r\nLine two\u0007\n\n\n\nend', attributes: [{ k: 'Crew', v: 'x' }] })])
    const { crew, mine } = made
    const f = pin('h1', 'hotspot', { name: ' Hot \u202espot\u200b ', notes: 'Line one  \r\nLine two\u0007\n\n\n\nend', attributes: [{ k: 'Crew', v: 'x' }] })
    expect(await crew.share(f)).toEqual({ ok: true, state: 'sent' })
    const [item] = mine()
    expect(item.kind).toBe('mark')
    expect(Object.keys(item.geojson as object).sort()).toEqual(['geometry', 'properties', 'type'])
    expect(props(item)).toEqual({
      kind: 'mark',
      symbol: 'hotspot',
      name: 'Hot spot',
      notes: 'Line one\nLine two\n\nend',
      markedAt: new Date(f.createdAt).toISOString(),
      v: 1,
    })
    const [lon, lat] = (item.geojson as { geometry: { coordinates: number[] } }).geometry.coordinates
    expect([lon, lat]).toEqual([Math.round((f.coordinates as number[])[0] * 1e5) / 1e5, Math.round((f.coordinates as number[])[1] * 1e5) / 1e5])
    expect(JSON.stringify(item)).not.toMatch(/Crew|photo|color|#f97316/)
    expect(crew.view(f)).toMatchObject({ kind: 'shared', item: 'mark', state: 'sent' })
  })

  it('a pin whose picture came in a file, notes too long, or a time before 2020: not offered, with why', async () => {
    const { crew } = await started(setup())
    expect(crew.view(pin('a', 'icon-123'))).toMatchObject({ kind: 'none', problem: expect.stringContaining('picture came in a file') })
    expect(crew.view(pin('b', 'hotspot', { notes: 'x'.repeat(NOTES_MAX + 1) }))).toMatchObject({ problem: expect.stringContaining('notes are longer') })
    expect(crew.view(pin('c', 'hotspot', { createdAt: Date.UTC(2019, 0, 1) }))).toMatchObject({ problem: expect.stringContaining('before 2020') })
    // Exactly at the limit is fine.
    expect(crew.view(pin('d', 'hotspot', { notes: 'x'.repeat(NOTES_MAX) }))).toEqual({ kind: 'none', item: 'mark' })
  })

  it('the stand-in’s server takes what the page sends for every mark type, and refuses what the proposal refuses', async () => {
    const { crew, mine } = await started(setup())
    for (const symbol of ['hotspot', 'danger-tree', '', 'nwcg-aerial-hazard', 'some-key-from-a-newer-version'])
      expect(await crew.share(pin(`p-${symbol || 'plain'}`, symbol)), symbol).toMatchObject({ ok: true, state: 'sent' })
    expect(mine().map((i) => props(i).symbol)).toEqual(['hotspot', 'danger-tree', '', 'nwcg-aerial-hazard', 'some-key-from-a-newer-version'])
  })
})

describe('share a kind', () => {
  it('tracks: the finished tracks there are now, one after another; a drawn line isn’t one; a new track is never shared by itself', async () => {
    const drawnLine: UserFeature = { ...track('drawn'), times: undefined }
    const made = await started(setup(), [track('t1'), track('t2', -120.6), drawnLine, pin('h1')])
    const { crew, mine, calls } = made
    expect(crew.kindSummary(TRACK_KIND)).toMatchObject({ total: 2, unshared: 2 })
    expect(crew.unshareable().linesAndAreas).toBe(1)
    expect(await crew.shareKind(TRACK_KIND)).toMatchObject({ ok: true, tried: 2, refused: 0 })
    expect(mine().map((i) => i.kind)).toEqual(['track', 'track'])
    expect(crew.kindSummary(TRACK_KIND)).toMatchObject({ total: 2, sent: 2, unshared: 0 })
    // A track saved afterwards: on the map, never sent by itself.
    crew.setFeatures([track('t1'), track('t2', -120.6), drawnLine, pin('h1'), track('t3', -120.58)], [])
    await vi.advanceTimersByTimeAsync(10 * LIST_EVERY_MS)
    expect(calls('share')).toBe(2)
    expect(crew.kindSummary(TRACK_KIND)).toMatchObject({ total: 3, unshared: 1 })
  })

  it('a track being recorded is never shared: the session only ever sees the person’s saved things, and App hands it nothing else', () => {
    // App gives the session its saved features only; the recording lives in the recorder (useTrackRecorder) until it is saved.
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8')
    expect(app).toContain('crewSession?.setFeatures(userFeatures, [editingId, markingPinId, ...undoing]')
    // A pin Mark's Undo is taking away counts as open until it is gone: its sheet closes first.
    expect(app).toContain('removeFeature: undoMark,')
    const crewLines = app.split('\n').filter((l) => /crewSession|crew\.session|crewRef\.current/.test(l))
    expect(crewLines.join('\n')).not.toMatch(/recorder|trackTail|liveTrack|recording/i)
    // And no rule shares a track by itself.
    expect(
      keptShared({
        keepSharingNew: true,
        settings: { kept: { track: { since: 0, except: [] } } },
        features: [track()],
        records: [],
        open: new Set(),
        problem: () => null,
        tried: new Map(),
        fingerprint: () => 'x',
      }),
    ).toEqual([])
    expect(readKindSettings({ v: 1, kept: { track: { since: 1, except: [] } } })).toEqual({ kept: {} })
  })

  it('a kind of mark kept shared: all of it now; then a new one once its sheet is closed; another kind’s new one never', async () => {
    const h = [pin('h1'), pin('h2'), pin('h3')]
    const d = pin('d1', 'danger-tree')
    const made = await started(setup(), [...h, d])
    const { crew, kinds, mine } = made
    expect(sortKinds(crew.kindsHere().keys())).toEqual(['m:hotspot', 'm:danger-tree'])
    await crew.shareKind('m:hotspot')
    expect(mine().map((i) => props(i).symbol)).toEqual(['hotspot', 'hotspot', 'hotspot'])
    expect(Object.keys(kinds.settings.kept)).toEqual(['m:hotspot'])
    expect(crew.isKept('m:hotspot')).toBe(true)

    // A new hotspot while its Mark sheet is open: not yet; the sheet says it goes when closed.
    const h4 = pin('h4')
    crew.setFeatures([...h, d, h4], ['h4'])
    await settle()
    expect(mine()).toHaveLength(3)
    expect(crew.view(h4)).toEqual({ kind: 'none', item: 'mark', kept: 'pending' })
    // Closed: shared.
    crew.setFeatures([...h, d, h4], [])
    await settle()
    expect(mine()).toHaveLength(4)
    expect(crew.view(h4)).toMatchObject({ kind: 'shared', kept: true, state: 'sent' })

    // A new danger tree: its kind isn't kept shared.
    const d2 = pin('d2', 'danger-tree')
    crew.setFeatures([...h, d, h4, d2], [])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(mine().filter((i) => props(i).symbol === 'danger-tree')).toHaveLength(0)
    expect(crew.view(d2)).toEqual({ kind: 'none', item: 'mark' })
  })

  it('the rule switched off in one place (keepSharingNew false): a kind shares what there is at the tap, and no new one', async () => {
    const made = await started(setup({}, { keepSharingNew: false }), [pin('h1'), pin('h2')])
    const { crew, kinds, mine } = made
    expect(crew.keepsNewMarks).toBe(false)
    expect(await crew.shareKind('m:hotspot')).toMatchObject({ ok: true, tried: 2 })
    expect(mine()).toHaveLength(2)
    expect(kinds.settings).toEqual(NO_KINDS)
    crew.setFeatures([pin('h1'), pin('h2'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)
    expect(mine()).toHaveLength(2)
    // Even with a setting stored by a build that had the rule on.
    const again = await started(setup({}, { keepSharingNew: false, kindStore: memoryKindStore({ kept: { 'm:hotspot': { since: 0, except: [] } } }) }), [pin('x1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(again.mine()).toHaveLength(0)
    expect(again.crew.isKept('m:hotspot')).toBe(false)
  })

  it('kept shared goes on after a page closes half way: the next page shares the rest', async () => {
    const kinds = memoryKindStore({ kept: { 'm:hotspot': { since: T0 - 1000, except: [] } } })
    const made = await started(setup({}, { kindStore: kinds }), [pin('h1'), pin('h2')])
    await settle()
    expect(made.mine()).toHaveLength(2)
  })

  it('the phone can’t read which kinds are kept: none is shared by itself', async () => {
    const broken = { read: async () => Promise.reject(new Error('no')), write: async () => {} }
    const made = await started(setup({}, { kindStore: broken }), [pin('h1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.keptUnreadable).toBe(true)
    expect(made.mine()).toHaveLength(0)
    expect((await made.crew.shareKind('m:hotspot')).ok).toBe(false)
  })
})

describe('no signal, then signal', () => {
  it('a kind shared with no signal waits in the crew app’s queue; with signal it is sent, and the page says so only then', async () => {
    const made = await started(setup({ mode: 'no-signal' }), [pin('h1'), pin('h2')])
    const { crew, standin, mine, queued } = made
    await crew.shareKind('m:hotspot')
    expect(queued()).toHaveLength(2)
    expect(mine()).toHaveLength(0)
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ waiting: 2, sent: 0 })
    // A new one with no signal: waits too.
    crew.setFeatures([pin('h1'), pin('h2'), pin('h3')], [])
    await settle()
    expect(queued()).toHaveLength(3)
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(mine()).toHaveLength(3)
    expect(crew.kindSummary('m:hotspot')).toMatchObject({ sent: 3, waiting: 0 })
  })

  it('a share that leaves the queue unsent is "not confirmed", never "Shared", and the rule doesn’t send it again by itself', async () => {
    const made = await started(setup({ mode: 'no-signal' }), [pin('h1')])
    await made.crew.shareKind('m:hotspot')
    made.standin.dropWaiting()
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.view(pin('h1'))).toMatchObject({ kind: 'shared', state: 'sending' })
    expect(made.calls('share')).toBe(1)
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
    expect(mine().map((i) => i.id)).not.toContain(rec.id)
    expect(mine()).toHaveLength(1)
    expect(crew.view(pin('h1'))).toEqual({ kind: 'none', item: 'mark', kept: 'stopped' })
    // Shared again by hand: no longer left out.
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
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('d1', 'danger-tree')])
    const { crew, kinds, mine } = made
    await crew.shareKind('m:hotspot')
    await crew.shareKind('m:danger-tree')
    expect(mine()).toHaveLength(3)
    expect(await crew.stopKind('m:hotspot')).toEqual({ stopped: 2, waiting: 0, notConfirmed: 0 })
    expect(Object.keys(kinds.settings.kept)).toEqual(['m:danger-tree'])
    expect(mine().map((i) => props(i).symbol)).toEqual(['danger-tree'])
    crew.setFeatures([pin('h1'), pin('h2'), pin('d1', 'danger-tree'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(mine().map((i) => props(i).symbol)).toEqual(['danger-tree'])
  })

  it('stop a kind with no signal: "stopping", not stopped; the crew keeps them until the app sends it', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    await made.crew.shareKind('m:hotspot')
    made.standin.setMode('no-signal')
    expect(await made.crew.stopKind('m:hotspot')).toEqual({ stopped: 0, waiting: 2, notConfirmed: 0 })
    expect(made.mine()).toHaveLength(2)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ stopping: 2, sent: 0 })
  })

  it('stop all tracks', async () => {
    const made = await started(setup(), [track('t1'), track('t2', -120.6)])
    await made.crew.shareKind(TRACK_KIND)
    expect(await made.crew.stopKind(TRACK_KIND)).toEqual({ stopped: 2, waiting: 0, notConfirmed: 0 })
    expect(made.mine()).toHaveLength(0)
  })
})

describe('edit and delete of a shared mark', () => {
  it('an edit goes once its sheet is closed: a new version, the old one off once the new one is sent; the crew never has two', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const { crew, mine, store } = made
    await crew.share(h1)
    const [first] = mine()
    // Typing in its sheet: nothing goes.
    const edited = { ...h1, notes: 'Out now, cold-trailed.', updatedAt: T0 }
    crew.setFeatures([edited], ['h1'])
    await settle()
    expect(mine().map((i) => i.id)).toEqual([first.id])
    expect(crew.view(edited)).toMatchObject({ kind: 'shared', changed: true })
    // Closed: the change goes, and the old one comes off.
    crew.setFeatures([edited], [])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(mine()).toHaveLength(1)
    expect(mine()[0].id).not.toBe(first.id)
    expect(props(mine()[0]).notes).toBe('Out now, cold-trailed.')
    expect([...store.records.values()].map((r) => r.state)).toEqual(['sent'])
    expect(crew.view(edited)).toMatchObject({ kind: 'shared', changed: false, state: 'sent' })
  })

  it('edits with no signal: the version not sent yet is taken back, so the crew gets the latest only, and the first comes off', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const { crew, standin, mine, queued } = made
    await crew.share(h1)
    const [first] = mine()
    standin.setMode('no-signal')
    const v2 = { ...h1, notes: 'v2' }
    crew.setFeatures([v2], [])
    await settle()
    expect(queued().map((q) => props(q.item!).notes)).toEqual(['v2'])
    const v3 = { ...h1, notes: 'v3' }
    crew.setFeatures([v3], [])
    await settle()
    await settle()
    // v2 was never sent: taken back; v3 waits; the crew still has the first.
    expect(queued().map((q) => props(q.item!).notes)).toEqual(['v3'])
    expect(mine().map((i) => i.id)).toEqual([first.id])
    expect(crew.view(v3)).toMatchObject({ kind: 'shared', state: 'waiting', older: [expect.objectContaining({ id: first.id, state: 'sent' })] })
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await settle()
    expect(mine().map((i) => props(i).notes)).toEqual(['v3'])
  })

  it('a change the crew app refuses is said on the mark, the crew keeps the version before, and it isn’t sent again by itself', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const [first] = made.mine()
    const tooLong = { ...h1, name: 'n'.repeat(100) + '\u{1F525}'.repeat(10) }
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-valid'
    made.crew.setFeatures([tooLong], [])
    await settle()
    await settle()
    expect(made.crew.view(tooLong)).toMatchObject({ kind: 'shared', changed: true, changeRefused: expect.stringContaining('refused') })
    made.crew.setFeatures([tooLong], [])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.calls('share')).toBe(2)
    expect(made.mine().map((i) => i.id)).toEqual([first.id])
  })

  it('deleting a shared mark stops it: said as far as it is known (stopped, waiting for signal, or not confirmed)', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3')])
    const { crew, standin, mine, store } = made
    await crew.shareKind('m:hotspot')
    // With signal: stopped, proven by the app's answer.
    const out1 = await crew.deleted(['h1'])
    expect(out1).toEqual({ stopped: 1, waiting: 0, notConfirmed: 0 })
    expect(deletedMarkWords(out1)).toBe('Deleted, and stopped sharing it with the crew.')
    expect(mine()).toHaveLength(2)
    // No signal: waiting.
    standin.setMode('no-signal')
    const out2 = await crew.deleted(['h2'])
    expect(out2).toEqual({ stopped: 0, waiting: 1, notConfirmed: 0 })
    expect(deletedMarkWords(out2)).toMatch(/^Deleted\. Stopping sharing it: the crew app does it when it has signal\./)
    // No answer at all: not confirmed, the note kept, Stop again offered in Shared by you.
    standin.setMode('never-answers')
    const stopping = crew.deleted(['h3'])
    await vi.advanceTimersByTimeAsync(10_000)
    const out3 = await stopping
    expect(out3).toEqual({ stopped: 0, waiting: 0, notConfirmed: 1 })
    expect(deletedMarkWords(out3)).toMatch(/isn’t confirmed, so the crew may still have it/)
    expect([...store.records.values()].find((r) => r.featureId === 'h3')).toMatchObject({ state: 'stopping' })
    expect(crew.mine().find((m) => m.featureId === 'h3')).toMatchObject({ item: 'mark', symbol: 'hotspot', state: 'stopping' })
  })

  it('deleting a shared track doesn’t stop it (#44: the crew keeps it until it is stopped)', async () => {
    const made = await started(setup(), [track()])
    await made.crew.share(track())
    expect(await made.crew.deleted(['trk-1'])).toEqual({ stopped: 0, waiting: 0, notConfirmed: 0 })
    expect(made.mine()).toHaveLength(1)
    expect(made.crew.sharesOf(['trk-1'])).toEqual(['sent'])
  })
})

describe('nothing is shared by itself before it is known what is', () => {
  it('until the person’s share notes are read, a kind kept shared sends nothing, even with the status in hand', async () => {
    let release: (() => void) | null = null
    const store = memoryShareStore()
    const slow = { ...store, list: () => new Promise<ShareRecord[]>((done) => (release = () => done([]))) }
    const made = setup({}, { store: slow, kindStore: memoryKindStore({ kept: { 'm:hotspot': { since: 0, except: [] } } }) })
    made.crew.setFeatures([pin('h1')], [])
    const starting = made.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.calls('share')).toBe(0)
    release!()
    await starting
    await settle()
    expect(made.mine()).toHaveLength(1)
  })

  it('a changed mark whose share isn’t confirmed has no Try again (same id, old item): its change goes as a new version once closed', async () => {
    const h1 = pin('h1')
    const made = await started(setup({ mode: 'never-answers' }), [h1])
    const sharing = made.crew.share(h1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await sharing).toEqual({ ok: true, state: 'sending' })
    const edited = { ...h1, notes: 'changed' }
    const { shareStateLine } = await import('../src/lib/crew/words')
    const view = made.crew.view(edited)
    expect(view).toMatchObject({ kind: 'shared', state: 'sending', changed: true })
    expect(shareStateLine(view as Extract<typeof view, { kind: 'shared' }>, null)).toMatch(/goes again, as it is now, when you close this sheet/)
    // Signal again: once the app's status says it can share, the change goes, as a new version.
    made.standin.setMode('signal')
    made.crew.setFeatures([edited], [])
    made.crew.refresh('online')
    // The status asked while it had no signal runs out its 10 s first.
    await vi.advanceTimersByTimeAsync(10_000 + STATUS_EVERY_MS)
    await settle()
    expect(made.mine().map((i) => props(i).notes)).toEqual(['changed'])
    expect(made.crew.view(edited)).toMatchObject({ kind: 'shared', state: 'sent', changed: false })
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
    expect(crew.mine().find((m) => m.id === r2.id)).toMatchObject({ elsewhere: true })
  })

  it('a list that isn’t from the server says nothing of a mark being sent', async () => {
    const made = await started(setup({ mode: 'no-signal' }), [pin('h1')])
    await made.crew.share(pin('h1'))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.view(pin('h1'))).toMatchObject({ state: 'waiting' })
  })

  it('the crew app full: said once, nothing more shared by itself until something is stopped', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3')])
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'full'
    await made.crew.shareKind('m:hotspot')
    expect(made.calls('share')).toBe(1)
    expect(made.crew.state.keptHeld).toMatch(/refused: full/)
    made.crew.setFeatures([pin('h1'), pin('h2'), pin('h3'), pin('h4')], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.calls('share')).toBe(1)
  })
})

describe('receiving: the Crew layer has a switch per kind there is', () => {
  it('crew-mates’ marks drawn with their type; switching one type off takes only it off and asks for no more of it; tracks apart', async () => {
    const made = await started(setup({ withMarks: true }))
    const { crew, calls } = made
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(Object.fromEntries(crew.crewMarkTypes())).toEqual({ hotspot: 2, 'danger-tree': 1 })
    expect(crew.state.drawnMarks.map((d) => d.mark.symbol).sort()).toEqual(['danger-tree', 'hotspot', 'hotspot'])
    expect(crew.state.drawn).toHaveLength(3)
    // One look per person across their tracks and marks.
    const a = crew.state.drawnMarks.find((d) => d.item.by.key === 'standin-person-a')!
    expect(crew.state.drawn.find((d) => d.item.by.key === 'standin-person-a')!.style).toEqual(a.style)

    // Crew danger trees without everyone's tracks.
    crew.setLayerOn(false)
    crew.setMarksShown('hotspot', false)
    await settle()
    expect(crew.state.drawn).toEqual([])
    expect(crew.state.drawnMarks.map((d) => d.mark.symbol)).toEqual(['danger-tree'])
    const gets = calls('get')
    made.standin.addCrewMark('Crew-mate D (stand-in)', 'hotspot')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(calls('get')).toBe(gets)
    expect(crew.state.marksOff.has('hotspot')).toBe(true)
    // On again: fetched and drawn.
    crew.setMarksShown('hotspot', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(crew.state.drawnMarks.filter((d) => d.mark.symbol === 'hotspot')).toHaveLength(3)
  })

  it('remembers the switches where it is told, and only types there are have one', async () => {
    const saved: string[][] = []
    const made = await started(setup({}, { marksOff: ['danger-tree'], saveMarksOff: (off) => saved.push(off) }))
    expect(made.crew.crewMarkTypes().size).toBe(0)
    made.crew.setMarksShown('hotspot', false)
    expect(saved).toEqual([['danger-tree', 'hotspot']])
  })

  it('hostile marks: their words shown as short clean text, symbols that aren’t keys drawn as a plain pin, bad ones left out, nothing thrown', async () => {
    const made = await started(setup({ mode: 'hostile', withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const marks = made.crew.state.drawnMarks
    expect(marks.length).toBeGreaterThan(0)
    for (const d of marks) {
      expect(d.mark.name).not.toMatch(/[\u202e\u202c\u200b\u0007]/)
      expect(d.mark.notes).not.toMatch(/[\u202e\u0007\u200b]|\n\n\n/)
      expect(Array.from(d.mark.notes).length).toBeLessThanOrEqual(NOTES_MAX)
      expect(d.mark.symbol === '' || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(d.mark.symbol)).toBe(true)
      expect(Array.from(d.item.by.label).length).toBeLessThanOrEqual(48)
    }
    expect(made.crew.crewMarkTypes().has('constructor')).toBe(false)
    expect(made.store.records.size).toBe(0)
  })

  it('no more than the map draws: the newest 500 marks', async () => {
    expect(MAX_DRAWN_MARKS).toBe(500)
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
    const kept = { kept: { 'm:hotspot': { since: T0, except: ['h9'] } } }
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

describe('reading and writing a mark, alone', () => {
  it('names and notes as plain text; the mark of a change follows what the crew sees, not the photos or the colour', () => {
    expect(plainName('  A \n  b\u202e\u200b  ')).toBe('A b')
    expect(plainNotes('one \r\n two\u0007\n\n\n\nthree  ')).toBe('one\ntwo\n\nthree')
    const a = pin('a')
    expect(markFingerprint({ ...a, color: '#000000', updatedAt: 1 })).toBe(markFingerprint(a))
    expect(markFingerprint({ ...a, notes: 'changed' })).not.toBe(markFingerprint(a))
    expect(markFingerprint({ ...a, symbol: 'danger-tree' })).not.toBe(markFingerprint(a))
    expect(markFingerprint({ ...a, coordinates: [-120, 50] })).not.toBe(markFingerprint(a))
    expect(kindOf(a)).toBe('m:hotspot')
    expect(kindOf(pin('b', ''))).toBe('m:')
  })

  it('a crew-mate’s mark is checked as strictly as an import', () => {
    const ok = { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.5, 50.5] }, properties: { symbol: 'hotspot', name: 'n', notes: 'a\nb', markedAt: '2026-08-02T17:00:00.000Z' } }
    expect(checkCrewMark(ok, T0)).toEqual({ position: [-120.5, 50.5], symbol: 'hotspot', name: 'n', notes: 'a\nb', markedAt: Date.parse('2026-08-02T17:00:00.000Z') })
    for (const bad of [null, {}, { type: 'Feature' }, { ...ok, geometry: { type: 'LineString', coordinates: [] } }, { ...ok, geometry: { type: 'Point', coordinates: [NaN, 1] } }, { ...ok, geometry: { type: 'Point', coordinates: [200, 1] } }])
      expect(() => checkCrewMark(bad, T0)).toThrow(/Not a mark that can be drawn/)
    expect(checkCrewMark({ ...ok, properties: { symbol: '<b>', name: '<i>x</i>' } }, T0)).toMatchObject({ symbol: '', name: '<i>x</i>' })
  })
})
