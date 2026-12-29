/**
 * "Share with crew" against the stand-in for the crew app's script
 * (dev/crew-share-standin.ts), through the page's own wrapper
 * (src/lib/crew/bridge.ts) and the session that keeps the rules
 * (src/lib/crew/session.ts). docs/crew-app-handoff.md §16 is the join.
 *
 * Fake time throughout: the 10 s limit and the once-a-minute rule are
 * measured, not assumed. Everything here is made up: people, places, tracks.
 */
import 'fake-indexeddb/auto'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, STANDIN_REFUSALS, type StandinOptions } from '../dev/crew-share-standin'
import {
  CREW_CALL_MS,
  CREW_CHANGE_EVENT,
  CrewError,
  readStatus,
  REFUSAL_CODES,
  wrapBridge,
  type CrewBridge,
} from '../src/lib/crew/bridge'
import { CrewSession, FIRST_STATUS_WAIT_MS, FULL_WAY_OUT, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSnapshot } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'
import { memoryStorage } from './helpers/mock-capacitor'

const T0 = Date.parse('2026-08-02T18:00:00Z')

function walk(n: number, lon = -120.62, lat = 50.41): Position[] {
  return Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, lat + i * 1.5e-5])
}

const track = (id = 'trk-1', n = 400): UserFeature => {
  const coordinates = walk(n)
  return {
    id,
    kind: 'line',
    name: 'Made-up track',
    notes: 'not for the crew',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000),
    layerId: 'tracks',
    createdAt: T0,
    updatedAt: T0,
  }
}

/** Let every promise that can settle now settle. */
const settle = () => vi.advanceTimersByTimeAsync(0)

function setup(standin: StandinOptions = {}, session: { layerOn?: boolean } = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  const bridge = wrapBridge(s.bridge, target)!
  const store = memoryShareStore()
  let n = 0
  const crew = new CrewSession(bridge, {
    store,
    layerOn: session.layerOn ?? true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  return { standin: s, bridge, store, crew, target, calls }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------

describe('every call: our own 10 s limit, and the answer read as untrusted data', () => {
  const never = () => new Promise(() => {})
  const fake = (methods: Record<string, (...a: unknown[]) => unknown>) =>
    wrapBridge({ version: 1, status: never, share: never, list: never, get: never, remove: never, waiting: never, ...methods }, null)!

  it('a call that never answers is "no answer" at 10 s, not before', async () => {
    const bridge = fake({})
    for (const call of [() => bridge.status(), () => bridge.list(), () => bridge.waiting(), () => bridge.get('a'), () => bridge.remove('a')]) {
      let out: unknown = 'pending'
      call().then(
        () => (out = 'answered'),
        (e) => (out = e),
      )
      await vi.advanceTimersByTimeAsync(CREW_CALL_MS - 1)
      expect(out).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      expect(out).toBeInstanceOf(CrewError)
      expect((out as CrewError).code).toBe('no-answer')
    }
    expect(CREW_CALL_MS).toBe(10_000)
  })

  it('a call that throws at once, or isn’t a function any more, costs nothing: "broken" (not a refusal), in our words', async () => {
    const bridge = fake({
      status: () => {
        throw new Error('TypeError: internals of the crew app')
      },
    })
    const err = await bridge.status().catch((e: CrewError) => e)
    expect(err).toMatchObject({ code: 'broken', fromApp: false })
    expect((err as Error).message).not.toMatch(/internals/)
  })

  it('a refusal of the join’s keeps its code and the app’s words, as plain short text; anything else is "broken", not a refusal', async () => {
    for (const code of REFUSAL_CODES) {
      const bridge = fake({ share: () => Promise.reject({ code, message: `  App says\n${code}\u202e <b>x</b>  ` }) })
      const err = (await bridge.share({ id: 'a' } as never).catch((e) => e)) as CrewError
      expect(err.code).toBe(code)
      expect(err.fromApp).toBe(true)
      expect(err.message).toBe(`App says ${code} <b>x</b>`)
    }
    const long = fake({ share: () => Promise.reject({ code: 'full', message: 'x'.repeat(10_000) }) })
    expect(((await long.share({ id: 'a' } as never).catch((e) => e)) as Error).message.length).toBeLessThanOrEqual(240)
    for (const reason of [{ code: 'exploded', message: 'shown?' }, 'text', null, undefined, new Error('stack'), { code: { toString: () => 'full' } }]) {
      const bridge = fake({ share: () => Promise.reject(reason) })
      const err = (await bridge.share({ id: 'a' } as never).catch((e) => e)) as CrewError
      expect(err.code).toBe('broken')
      expect(err.fromApp).toBe(false)
    }
  })

  it('an answer of the wrong shape is "nonsense", never a crash', async () => {
    const answers = [null, 42, 'yes', [], { canShare: 'yes' }, { id: 'other', state: 'sent' }, { id: 'a', state: 'maybe' }]
    for (const answer of answers) {
      const bridge = fake({ status: () => Promise.resolve(answer), share: () => Promise.resolve(answer), get: () => Promise.resolve(answer), waiting: () => Promise.resolve(answer), list: () => Promise.resolve(answer), remove: () => Promise.resolve(answer) })
      for (const call of [() => bridge.status(), () => bridge.share({ id: 'a' } as never), () => bridge.get('a'), () => bridge.remove('a'), () => bridge.list()]) {
        const err = await call().then(
          () => null,
          (e: CrewError) => e,
        )
        expect(err?.code, JSON.stringify(answer)).toBe('nonsense')
      }
    }
    // A thenable whose `then` throws when read.
    const evil = { get then() { throw new Error('gotcha') } }
    const bridge = fake({ status: () => evil })
    expect(((await bridge.status().catch((e) => e)) as CrewError).code).not.toBe(undefined)
  })

  it('only a version-1 bridge with all six calls is a bridge', () => {
    const fn = () => Promise.resolve()
    const all = { version: 1, status: fn, share: fn, list: fn, get: fn, remove: fn, waiting: fn }
    expect(wrapBridge(all, null)).not.toBeNull()
    expect(wrapBridge({ ...all, version: 2 }, null)).toBeNull()
    expect(wrapBridge({ ...all, version: '1' }, null)).toBeNull()
    expect(wrapBridge({ ...all, waiting: 'no' }, null)).toBeNull()
    for (const raw of [null, undefined, 1, 'carmanahCrew', []]) expect(wrapBridge(raw, null)).toBeNull()
    const getter = { ...all }
    Object.defineProperty(getter, 'version', { get: () => { throw new Error('x') } })
    expect(wrapBridge(getter, null)).toBeNull()
  })

  it('reads the status’s words as text, short and clean, and the crewKey as it is, to compare', () => {
    const s = readStatus({
      canShare: false,
      why: 'Not on a deployment\u0000\u200b <script>alert(1)</script>',
      audience: 'everyone on K00000'.repeat(20),
      crewKey: 'opaque:key:1',
      asOf: '2026-08-02T17:00:00Z',
      appWaiting: 3.5,
      syncNote: 'Open Home\nto send',
    }, T0)
    expect(s.why).toBe('Not on a deployment <script>alert(1)</script>')
    expect(s.audience!.length).toBeLessThanOrEqual(120)
    expect(s.crewKey).toBe('opaque:key:1')
    expect(s.asOf).toBe(Date.parse('2026-08-02T17:00:00Z'))
    expect(s.appWaiting).toBe(0)
    expect(s.syncNote).toBe('Open Home to send')
    expect(readStatus({ canShare: true, appWaiting: 1e9, asOf: '3000-01-01T00:00:00Z' }, T0)).toMatchObject({ appWaiting: 999, asOf: null })
  })

  it('hands share() a copy of the item: nothing the script does to it reaches ours', async () => {
    let got: { geojson: { properties: Record<string, unknown> } } | null = null
    const bridge = fake({
      share: (item) => {
        got = item as never
        ;(item as { geojson: { properties: Record<string, unknown> } }).geojson.properties.kind = 'changed'
        return Promise.resolve({ id: 'a', state: 'sent' })
      },
    })
    const item = { id: 'a', kind: 'track', madeAt: '', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: { kind: 'track' } } }
    await bridge.share(item as never)
    expect(got).not.toBeNull()
    expect(item.geojson.properties.kind).toBe('track')
  })
})

// ---------------------------------------------------------------------------

describe('sharing a saved track', () => {
  it('with signal: sent at once; the phone keeps only the id, which track, when, and how it stands', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    const out = await crew.share(track())
    expect(out).toEqual({ ok: true, state: 'sent' })
    const [rec] = [...store.records.values()]
    // The deployment it was taken on (crewKey, compared only), so a list from another deployment never stands for it.
    expect(Object.keys(rec).sort()).toEqual(['crewKey', 'featureId', 'fingerprint', 'id', 'sharedAt', 'state'])
    expect(rec.crewKey).toBe(standin.state.crewKey)
    expect(rec).toMatchObject({ featureId: 'trk-1', state: 'sent', sharedAt: T0 })
    expect(standin.state.items.some((i) => i.id === rec.id && i.by.key === standin.state.me.key)).toBe(true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'sent', changed: false, listed: true })
  })

  it('with no signal: "Waiting for signal", counted on ‹ Home, the list is the phone’s own with an old "as of" and the app’s note; sent later', async () => {
    const reached = new Date(T0 - 5 * 3600_000).toISOString()
    const { crew, standin, target } = setup({ mode: 'no-signal', reachedAt: reached, otherWaiting: 1 })
    await crew.start()
    await settle()
    expect(crew.state.status).toMatchObject({ appWaiting: 1, asOf: Date.parse(reached) })
    expect(crew.state.status?.syncNote).toMatch(/Home/)
    expect(crew.state.list).toMatchObject({ fromServer: false, asOf: Date.parse(reached) })

    expect(await crew.share(track())).toEqual({ ok: true, state: 'waiting' })
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'waiting' })
    // The share is one more thing waiting in the app.
    expect(crew.state.status?.appWaiting).toBe(2)

    // Hours later the person visits Home with signal; back on the map, the app says so.
    standin.setMode('signal')
    standin.sendWaiting()
    target.dispatchEvent(new Event(CREW_CHANGE_EVENT))
    // "Shared" once the server's list has it (asked at the list's pace).
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.view(track())).toMatchObject({ state: 'sent' })
    expect(crew.state.status?.appWaiting).toBe(1)
  })

  it('waiting, then sent by itself: the app’s change event is enough', async () => {
    const { crew, standin } = setup({ mode: 'waiting-then-sent', sendAfterMs: 30_000 })
    const session = crew
    session.subscribe(() => {})
    await session.start()
    expect(await session.share(track())).toEqual({ ok: true, state: 'waiting' })
    await settle()
    expect(session.view(track())).toMatchObject({ state: 'waiting' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(standin.state.queue).toHaveLength(0)
    // Out of the app's queue: not confirmed until the server's list has it as sent.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(session.view(track())).toMatchObject({ state: 'sent' })
  })

  for (const code of STANDIN_REFUSALS) {
    it(`refused (${code}): nothing is kept as shared, and the app’s words are what the person reads`, async () => {
      const { crew, store } = setup({ mode: 'refuse', refuseCode: code })
      await crew.start()
      const out = await crew.share(track())
      expect(out).toEqual({ ok: false, code, message: `Stand-in refused: ${code}.${code === 'full' ? ` ${FULL_WAY_OUT}` : ''}` })
      expect(store.records.size).toBe(0)
      expect(crew.view(track())).toEqual({ kind: 'none' })
    })
  }

  it('not on a crew: the status says why, in the app’s words, and a share is refused', async () => {
    const { crew } = setup({ mode: 'not-on-a-crew' })
    await crew.start()
    await settle()
    expect(crew.state.status).toMatchObject({ canShare: false, why: 'You aren’t on a deployment right now (stand-in).' })
    expect(await crew.share(track())).toMatchObject({ ok: false, code: 'not-on-a-crew' })
  })

  it('the app never answers: "not confirmed" at 10 s, the id kept, and Try again sends the same id, which the app counts once', async () => {
    const { crew, store, standin, calls } = setup()
    await crew.start()
    // The deployment named once (a write always names one, §16.9 item 10); from then on nothing answers.
    await settle()
    standin.setMode('never-answers')
    const sharing = crew.share(track())
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    expect(await sharing).toEqual({ ok: true, state: 'sending' })
    const [rec] = [...store.records.values()]
    expect(rec.state).toBe('sending')
    expect(crew.view(track())).toMatchObject({ state: 'sending' })

    standin.setMode('signal')
    expect(await crew.share(track(), rec)).toEqual({ ok: true, state: 'sent' })
    expect(await crew.share(track(), rec)).toEqual({ ok: true, state: 'sent' })
    expect(standin.state.items.filter((i) => i.id === rec.id)).toHaveLength(1)
    expect(store.records.size).toBe(1)
    expect(calls('share')).toBe(3)
  })

  it('a script that throws on every call: not a refusal, so a share is "not confirmed" with its note kept; nothing else breaks', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    // The deployment named once (a write always names one, §16.9 item 10); from then on every call throws.
    await settle()
    standin.setMode('throws')
    crew.refresh('visible')
    // status() asked again at its pace (5 s).
    await vi.advanceTimersByTimeAsync(5_000)
    expect(crew.state.statusProblem?.code).toBe('broken')
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sending' })
    expect([...store.records.values()].map((r) => r.state)).toEqual(['sending'])
  })

  it('nonsense answers: the share is "not confirmed", never shown as sent', async () => {
    const { crew, standin } = setup()
    await crew.start()
    // The deployment named once (a write always names one, §16.9 item 10); from then on every answer is nonsense.
    await settle()
    standin.setMode('nonsense')
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sending' })
    await settle()
    expect(crew.view(track())).toMatchObject({ state: 'sending' })
  })

  it('a track still recording can’t be shared: only a saved track with a time for each point', async () => {
    const { crew } = setup()
    await crew.start()
    const recording = { ...track(), times: undefined }
    expect(await crew.share(recording)).toMatchObject({ ok: false, code: 'not-a-track' })
  })

  it('Stop sharing with signal: gone from the crew’s list and from the phone’s note', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    expect(await crew.stopSharing(rec.id)).toMatchObject({ ok: true, removed: true })
    expect(store.records.size).toBe(0)
    expect(standin.state.items.some((i) => i.id === rec.id)).toBe(false)
    expect(crew.view(track())).toEqual({ kind: 'none' })
  })

  it('Stop sharing with no signal: "Stopping", then done once the app has sent it', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    standin.setMode('no-signal')
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: false })
    await settle()
    expect(crew.view(track())).toMatchObject({ state: 'removing' })
    standin.setMode('signal')
    standin.sendWaiting()
    // The note goes once a fresh list from the server lacks it.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(store.records.size).toBe(0)
    expect(standin.state.items.some((i) => i.id === rec.id)).toBe(false)
  })

  it('a track changed since it was shared says so; sharing this version is a new id, and the old one is taken off', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [old] = [...store.records.values()]
    const moved = { ...track(), coordinates: walk(400, -120.6) }
    expect(crew.view(moved)).toMatchObject({ changed: true })
    expect(crew.view({ ...track(), name: 'renamed', notes: 'changed notes' })).toMatchObject({ changed: false })
    expect(await crew.shareChanged(moved, old)).toEqual({ ok: true, state: 'sent' })
    // The new one is sent, so the old one comes off.
    await settle()
    const now = [...store.records.values()]
    expect(now).toHaveLength(1)
    expect(now[0].id).not.toBe(old.id)
    expect(standin.state.items.some((i) => i.id === old.id)).toBe(false)
    expect(crew.view(moved)).toMatchObject({ changed: false, state: 'sent' })
  })

  it('stops sharing something it has no note of (shared from this person’s other phone): by its id from the list', async () => {
    const { crew, standin } = setup()
    standin.state.items.push({ ...standin.state.items[0], id: 'from-elsewhere', by: standin.state.me })
    await crew.start()
    expect(await crew.stopSharing('from-elsewhere')).toMatchObject({ ok: true, removed: true })
    expect(standin.state.items.some((i) => i.id === 'from-elsewhere')).toBe(false)
  })
})

// What the crew app refuses (docs/crew-app-handoff.md §16.3), as the person meets it.
describe('what the crew app refuses, as the person meets it', () => {
  it('6. full (100 tracks, or about 20 MB, per person per deployment): the app’s words and the way out; stopping one makes room; no retry', async () => {
    const { crew, standin, calls } = setup()
    const mine = standin.state.me
    for (let i = 0; i < 100; i++) standin.state.items.push({ ...standin.state.items[0], id: `mine-${String(i).padStart(3, '0')}`, by: mine })
    await crew.start()
    const out = await crew.share(track())
    expect(out).toEqual({
      ok: false,
      code: 'full',
      message: `You already share 100 tracks on this deployment (stand-in). ${FULL_WAY_OUT}`,
    })
    expect(FULL_WAY_OUT).toBe('To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you.')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 3)
    expect(calls('share')).toBe(1)
    // The way out works: stop one, share again.
    expect(await crew.stopSharing('mine-000')).toMatchObject({ ok: true, removed: true })
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sent' })
  })

  it('1. a track with times before 2020 never reaches the crew app: the sheet says why instead of offering the button', async () => {
    const { crew, calls } = setup()
    await crew.start()
    const old = { ...track(), times: track().times!.map((t) => t - 8 * 365 * 24 * 3600_000) }
    const view = crew.view(old)
    expect(view.kind).toBe('none')
    expect(view.kind === 'none' && view.problem).toMatch(/only tracks from 2020 on can be/)
    expect(await crew.share(old)).toMatchObject({ ok: false, code: 'times' })
    expect(calls('share')).toBe(0)
  })

  it('7. every share has a new id, a share again after Stop sharing too; the same id only for Try again', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [first] = [...store.records.values()]
    await crew.stopSharing(first.id)
    await crew.share(track())
    const [second] = [...store.records.values()]
    expect(second.id).not.toBe(first.id)
    for (const id of [first.id, second.id]) expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(standin.state.items.filter((i) => i.by.key === standin.state.me.key).map((i) => i.id)).toEqual([second.id])
  })

  it('the stand-in refuses, whole, what the crew app’s server refuses', async () => {
    const { bridge } = setup()
    const good = {
      id: '7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c04',
      kind: 'track',
      // The deployment it is for (§16.9 item 10), taken off before the server's checks.
      crewKey: 'standin-key-1',
      madeAt: '2026-08-02T18:00:00.000Z',
      geojson: {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[-120.5, 50.5], [-120.49, 50.51]] },
        properties: { kind: 'track', startedAt: '2026-08-02T15:00:00.000Z', endedAt: '2026-08-02T16:00:00.000Z', lengthM: 1300, pointCount: 2, v: 1 },
      },
    }
    expect(await bridge.share(good as never)).toEqual({ id: good.id, state: 'sent' })
    const variant = (change: (g: typeof good) => void) => {
      const g = JSON.parse(JSON.stringify(good)) as typeof good
      g.id = '8e1d2c5f-3a6b-4d40-8b62-4f9a7c3e2d15'
      change(g)
      return g
    }
    const refused = [
      variant((g) => (g.geojson.properties.startedAt = '2019-12-31T23:00:00.000Z')),
      variant((g) => (g.madeAt = '2026-08-04T18:00:00.000Z')),
      variant((g) => (g.geojson.properties.endedAt = '2026-08-02T14:00:00.000Z')),
      variant((g) => (g.geojson.properties.startedAt = '2026-08-02T15:00:00Z')),
      variant((g) => (g.geojson.geometry = { type: 'MultiLineString', coordinates: [[[-120.5, 50.5], [-120.49, 50.51]], [[-120.4, 50.5]]] } as never)),
      variant((g) => (g.geojson.geometry.coordinates = [[-120.5, 50.5, 9001], [-120.49, 50.51, 900]])),
      variant((g) => (g.geojson.geometry.coordinates = [[-120.123456, 50.5], [-120.49, 50.51]])),
      variant((g) => (g.geojson.properties.pointCount = 3)),
      variant((g) => (g.geojson.properties.lengthM = 10_000_001)),
      variant((g) => Object.assign(g.geojson, { bbox: [0, 0, 1, 1] })),
      variant((g) => (g.id = 'short')),
    ]
    for (const item of refused) {
      const err = (await bridge.share(item as never).catch((e) => e)) as CrewError
      expect(err.code, JSON.stringify(item).slice(0, 200)).toBe('not-valid')
    }
  })
})

// ---------------------------------------------------------------------------

describe('the Crew layer', () => {
  const drawnLabels = (s: CrewSnapshot) => s.drawn.map((d) => d.item.by.label)

  it('draws crew-mates’ tracks, newest first, never the person’s own; one look per person', async () => {
    const { crew, standin } = setup()
    await crew.start()
    await crew.share(track())
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(drawnLabels(crew.state)).toEqual(['Crew-mate A (stand-in)', 'Crew-mate B (stand-in)', 'Crew-mate C (stand-in)'])
    const looks = new Set(crew.state.drawn.map((d) => `${d.style.color}/${d.style.pattern}`))
    expect(looks.size).toBe(3)
    expect(crew.state.drawn.every((d) => !d.item.by.me)).toBe(true)
    expect(standin.state.items).toHaveLength(4)
  })

  it('asks for each track’s body only while the layer is on, one at a time', async () => {
    const target = new EventTarget()
    const s = createCrewStandin({ target })
    for (let i = 0; i < 5; i++) s.addCrewTrack(`Person ${i}`)
    let inFlight = 0
    let most = 0
    const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    const slow = {
      ...s.bridge,
      get: (id: unknown) => {
        inFlight++
        most = Math.max(most, inFlight)
        return new Promise((done) => setTimeout(done, 500)).then(() => raw.get(id)).finally(() => inFlight--)
      },
    }
    const crew = new CrewSession(wrapBridge(slow, target)!, { store: memoryShareStore(), layerOn: false, newId: () => 'x' })
    await crew.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(s.calls.filter((c) => c === 'get')).toHaveLength(0)
    crew.setLayerOn(true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(most).toBe(1)
    expect(crew.state.drawn).toHaveLength(8)
  })

  it('bodies the app can’t give: left out and counted, asked for again with each newer list, never in a loop', async () => {
    const { crew, calls } = setup({ mode: 'bodies-unavailable' })
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 5)
    expect(calls('get')).toBe(3)
    for (let i = 0; i < 10; i++) crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 5)
    expect(crew.state.drawn).toEqual([])
    expect(crew.state.notDrawn).toEqual({ notYet: 3, overLimit: 0 })
    // Two newer lists (the ten asks: one asked at once, one more when the minute was up), each asking the three once more.
    expect(calls('get')).toBe(9)
  })

  it('never asks for the list more than once a minute, however often something asks', async () => {
    const { crew, standin } = setup()
    const asked: number[] = []
    const raw = standin.bridge as unknown as { list: (ask?: { markTypes?: string[] }) => Promise<unknown> }
    const list = raw.list
    // One ask is two runs (§16.9 item 9: danger trees first, then the rest): an ask counted once, by its second run.
    raw.list = (ask) => {
      if (!(ask?.markTypes?.length === 1 && ask.markTypes[0] === 'danger-tree')) asked.push(Date.now())
      return list(ask)
    }
    await crew.start()
    // Ten minutes of the sheet and the layer opening, signal coming and going, the page coming back, and change events.
    for (let t = 0; t < 600; t++) {
      crew.refresh((['sheet', 'layer', 'online', 'visible', 'change'] as const)[t % 5])
      if (t % 7 === 0) crew.askList()
      await vi.advanceTimersByTimeAsync(1000)
    }
    for (let i = 1; i < asked.length; i++) expect(asked[i] - asked[i - 1]).toBeGreaterThanOrEqual(LIST_EVERY_MS)
    // Asked again when the minute is up, not dropped.
    expect(asked.length).toBeGreaterThanOrEqual(9)
    expect(asked.length).toBeLessThanOrEqual(11)
  })

  it('a new crewKey drops everything drawn and asks again: nothing of the old deployment stays on the map', async () => {
    const { crew, standin } = setup()
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS / 2)
    expect(crew.state.drawn).toHaveLength(3)
    standin.changeCrewKey()
    crew.refresh('visible')
    await settle()
    // The status brought the new key: the old tracks are gone at once…
    expect(crew.state.drawn).toEqual([])
    expect(crew.state.list).toBeNull()
    // …and the new list comes when the minute is up.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.list?.crewKey).toBe(standin.state.crewKey)
    expect(drawnLabels(crew.state)).toEqual(['Crew-mate A (stand-in)'])
  })

  it('hostile labels and tracks: shown as short clean text, only real tracks drawn, nothing thrown, nothing stored', async () => {
    const { crew, store, calls } = setup({ mode: 'hostile' })
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    const list = crew.state.list!
    expect(list.fromServer).toBe(false)
    expect(list.asOf).toBeNull()
    expect(list.crewKey).toBeNull()
    expect(list.items.length).toBeLessThanOrEqual(1000)
    expect(list.skipped).toBeGreaterThan(0)
    for (const item of list.items) {
      expect(item.by.label.length).toBeLessThanOrEqual(48)
      expect(item.by.label).not.toMatch(/[\u0000-\u001f\u202a-\u202e\u200b]/)
      expect(item.id).toMatch(/^[\x21-\x7e]+$/)
    }
    expect(new Set(list.items.map((i) => i.id)).size).toBe(list.items.length)
    // Of the six hostile tracks only the readable one is drawn; its extra properties are not kept.
    expect(crew.state.drawn).toHaveLength(1)
    expect(JSON.stringify(crew.state.drawn)).not.toMatch(/secret|should never/)
    expect(calls('get')).toBe(7)
    expect(store.records.size).toBe(0)
  })

  it('the app never answering: nothing drawn, the reason kept to say, and the page goes on', async () => {
    const { crew } = setup({ mode: 'never-answers' })
    await crew.start()
    // The first list waits a short while for the first status() answer (so danger trees come first), then goes.
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS + FIRST_STATUS_WAIT_MS)
    expect(crew.state.drawn).toEqual([])
    expect(crew.state.listProblem?.code).toBe('no-answer')
    expect(crew.state.statusProblem?.code).toBe('no-answer')
  })

  it('keeps no copy of anyone else’s track on the phone: only this person’s own share notes are written', async () => {
    const { crew, store } = setup()
    const put = vi.spyOn(store, 'put')
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.drawn).toHaveLength(3)
    expect(put).not.toHaveBeenCalled()
  })

  it('switching the layer off takes the tracks off the map and asks for no more bodies', async () => {
    const { crew, calls, standin } = setup()
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    crew.setLayerOn(false)
    expect(crew.state.drawn).toEqual([])
    standin.addCrewTrack()
    for (let i = 0; i < 3; i++) {
      crew.refresh('visible')
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    }
    expect(calls('get')).toBe(3)
  })
})

// ---------------------------------------------------------------------------

describe('a person removed from the phone takes their share notes with them', () => {
  let storage = memoryStorage()
  async function pageLoad(ownerId: string) {
    vi.resetModules()
    vi.stubGlobal('localStorage', storage)
    storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId, crewShare: 1 }))
    return {
      shares: await import('../src/lib/crew/shares'),
      prefs: await import('../src/lib/storage/prefs'),
    }
  }

  it('carmanahMapsRemovePerson removes u1’s notes and Crew layer setting; u12’s stay', async () => {
    vi.useRealTimers()
    storage = memoryStorage()
    const rec = (id: string, featureId: string) => ({ id, featureId, sharedAt: T0, state: 'sent' as const, fingerprint: 'abc' })

    const u12 = await pageLoad('u12')
    await u12.shares.ownerShareStore.put(rec('share-u12', 'trk-u12'))
    u12.prefs.writeOwnerPref('crew-layer', 'off')

    const u1 = await pageLoad('u1')
    await u1.shares.ownerShareStore.put(rec('share-a', 'trk-1'))
    await u1.shares.ownerShareStore.put(rec('share-b', 'trk-2'))
    u1.prefs.writeOwnerPref('crew-layer', 'off')
    expect((await u1.shares.ownerShareStore.list()).map((r) => r.id).sort()).toEqual(['share-a', 'share-b'])

    // The crew app's own page, with none of the map's code: the script, as it ships.
    vi.resetModules()
    await import('../src/remove-person')
    const remove = (globalThis as { carmanahMapsRemovePerson?: (id: string) => Promise<void> }).carmanahMapsRemovePerson!
    await remove('u1')

    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('carmanah-maps.u1')
    expect(storage.getItem('carmanah-maps.u1.crew-layer')).toBeNull()
    expect(storage.getItem('carmanah-maps.u12.crew-layer')).toBe('off')

    const again = await pageLoad('u1')
    expect(await again.shares.ownerShareStore.list()).toEqual([])
    const other = await pageLoad('u12')
    expect((await other.shares.ownerShareStore.list()).map((r) => r.id)).toEqual(['share-u12'])
  })
})

// ---------------------------------------------------------------------------

describe('the stand-in stays honest', () => {
  it('refuses an item with anything but the six properties, as the server will', async () => {
    const { bridge } = setup()
    const err = (await (bridge as CrewBridge)
      .share({ id: 'x', kind: 'track', madeAt: '', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: { kind: 'track', name: 'mine' } } } as never)
      .catch((e) => e)) as CrewError
    expect(err.code).toBe('not-valid')
  })
})
