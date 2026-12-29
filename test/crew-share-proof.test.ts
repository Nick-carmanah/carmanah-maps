/**
 * A share is said to be gone, or still there, only on proof (second review
 * of PR #44, 2026-12-27): after a confirmed Stop nothing says "Shared"; a
 * note being stopped is dropped for being absent from a list only when that
 * list is whole, from the deployment it was shared on, and the app's queue is
 * known not to hold it; an error that isn't one of the join's refusals is
 * "not confirmed"; and a crew-mate's track that is slow, or a list that comes
 * during a wait, never leaves others unfetched.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { CREW_CALL_MS, wrapBridge } from '../src/lib/crew/bridge'
import { CrewSession, LIST_EVERY_MS, MAX_DRAWN_POSITIONS, RETRY_BODY_MS, STATUS_EVERY_MS } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

const T0 = Date.parse('2026-08-02T18:00:00Z')

const walk = (n: number, lon = -120.62): Position[] =>
  Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, 50.41 + i * 1.5e-5])

const track = (): UserFeature => {
  const coordinates = walk(400)
  return {
    id: 'trk-1',
    kind: 'line',
    name: 'Made-up track',
    notes: '',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000),
    layerId: 'tracks',
    createdAt: T0,
    updatedAt: T0,
  }
}

function setup(standin: StandinOptions = {}, initial: ShareRecord[] = [], now?: () => number) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  const store = memoryShareStore(initial)
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store,
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...(now ? { now } : {}),
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  return { standin: s, store, crew, target, calls, raw }
}

const held = (standin: ReturnType<typeof createCrewStandin>, id: string) => standin.state.items.some((i) => i.id === id)
const listed = (crew: CrewSession, id: string) => crew.mine().find((m) => m.id === id)

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('1. after a confirmed Stop, nothing says "Shared"', () => {
  it('the row from the list in hand goes at once, and "stopped" is kept to say; only a list asked afterwards can bring it back', async () => {
    const { crew, store, standin, raw } = setup()
    await crew.start()
    crew.setPanelOpen(true)
    await crew.share(track())
    const [rec] = [...store.records.values()]
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(listed(crew, rec.id)).toMatchObject({ state: 'sent' })
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: true })
    expect(held(standin, rec.id)).toBe(false)
    // The list in hand still has it; the page knows better.
    expect(crew.state.list?.items.some((i) => i.id === rec.id)).toBe(true)
    expect(listed(crew, rec.id)).toBeUndefined()
    expect(crew.state.stopped.map((s) => s.id)).toEqual([rec.id])
    expect(crew.view(track())).toEqual({ kind: 'none' })
    // A list asked after the Stop that still has it (the removal didn't take): shown again.
    const list = raw.list
    raw.list = () =>
      list().then((l) => ({
        ...(l as object),
        items: [...((l as { items: unknown[] }).items ?? []), { id: rec.id, kind: 'track', by: { label: 'You', key: standin.state.me.key, me: true }, sharedAt: new Date(T0).toISOString(), state: 'sent' }],
      }))
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(listed(crew, rec.id)).toMatchObject({ state: 'sent' })
  })

  it('gone ("not there") counts as a confirmed Stop too', async () => {
    const { crew, store, raw } = setup()
    await crew.start()
    crew.setPanelOpen(true)
    await crew.share(track())
    const [rec] = [...store.records.values()]
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    raw.remove = () => Promise.reject({ code: 'gone', message: 'Not there (stand-in).' })
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: true })
    expect(listed(crew, rec.id)).toBeUndefined()
  })
})

describe('3. a note being stopped is dropped for being absent only on proof', () => {
  async function stoppingNote(options: StandinOptions = {}) {
    const made = setup(options)
    await made.crew.start()
    await made.crew.share(track())
    const [rec] = [...made.store.records.values()]
    made.standin.state.mode = 'never-answers'
    const stopping = made.crew.stopSharing(rec.id)
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    await stopping
    made.standin.state.mode = 'signal'
    expect(made.crew.view(track())).toMatchObject({ state: 'stopping' })
    return { ...made, rec }
  }

  it('a. another deployment’s list lacking it proves nothing: the note stays, Stop again', async () => {
    const { crew, standin, store, rec } = await stoppingNote()
    standin.changeCrewKey()
    expect(held(standin, rec.id)).toBe(false)
    for (let i = 0; i < 3; i++) {
      crew.refresh('visible')
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    }
    expect(crew.state.list?.crewKey).toBe(standin.state.crewKey)
    expect(store.records.get(rec.id)).toMatchObject({ state: 'stopping' })
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'stopping' })
  })

  it('a. a note from before notes carried their deployment is never dropped by absence', async () => {
    const before = await stoppingNote()
    const old = { ...before.rec, state: 'stopping' as const }
    delete (old as { crewKey?: string }).crewKey
    const { crew, store } = setup({ items: [], me: before.standin.state.me }, [old])
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    expect(store.records.get(old.id)).toMatchObject({ state: 'stopping' })
  })

  it('b. a list that isn’t whole proves nothing', async () => {
    const { crew, store, raw, rec } = await stoppingNote()
    const list = raw.list
    raw.list = () => list().then((l) => ({ ...(l as object), items: [...(l as { items: unknown[] }).items.filter((i) => (i as { id: string }).id !== rec.id), null, { id: 'x y' }] }))
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    expect(crew.state.list?.skipped).toBeGreaterThan(0)
    expect(store.records.get(rec.id)).toMatchObject({ state: 'stopping' })
  })

  it('c. with the app’s queue not known, a share still queued isn’t taken for gone, and is sent later', async () => {
    const { crew, store, standin, raw } = setup({ mode: 'no-signal' })
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    standin.state.mode = 'never-answers'
    const stopping = crew.stopSharing(rec.id)
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    await stopping
    // The app's queue can't be read; its list comes from the server, without the share (still queued).
    standin.state.mode = 'signal'
    raw.waiting = () => new Promise(() => {})
    const list = raw.list
    raw.list = () => list().then((l) => ({ ...(l as object), items: (l as { items: { id: string }[] }).items.filter((i) => i.id !== rec.id) }))
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    expect(crew.state.list?.fromServer).toBe(true)
    expect(store.records.get(rec.id)).toMatchObject({ state: 'stopping' })
    // And when it holds the share: the same.
    raw.waiting = () => Promise.resolve([{ id: rec.id, kind: 'track', action: 'share', since: new Date(T0).toISOString() }])
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(store.records.get(rec.id)?.state).toMatch(/stopping|removing/)
  })

  it('with every proof (whole list, this deployment, queue known not to hold it): the note goes', async () => {
    const { crew, store, standin, rec } = await stoppingNote()
    standin.state.items = standin.state.items.filter((i) => i.id !== rec.id)
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(store.records.has(rec.id)).toBe(false)
  })
})

describe('an error that isn’t one of the join’s refusals is "not confirmed"', () => {
  it('a first try that throws after the app took it keeps the note, with Try again, not a fresh Share', async () => {
    const { crew, store, standin, raw } = setup()
    await crew.start()
    const share = raw.share
    raw.share = (item: unknown) => share(item).then(() => Promise.reject(new TypeError('boom')))
    expect(await crew.share(track())).toEqual({ ok: true, state: 'sending' })
    const [rec] = [...store.records.values()]
    expect(held(standin, rec.id)).toBe(true)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'sending' })
  })

  it('a Stop that throws keeps "Stopping not confirmed"', async () => {
    const { crew, store, raw } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    raw.remove = () => {
      throw new Error('script fault')
    }
    expect(await crew.stopSharing(rec.id)).toMatchObject({ ok: false })
    expect(store.records.get(rec.id)).toMatchObject({ state: 'stopping' })
  })

  it('remove() answering gone while that id’s share is still on its way doesn’t drop the note', async () => {
    const { crew, store, raw } = setup()
    await crew.start()
    raw.share = () => new Promise(() => {})
    void crew.share(track())
    await vi.advanceTimersByTimeAsync(0)
    const [rec] = [...store.records.values()]
    raw.remove = () => Promise.reject({ code: 'gone', message: 'Not there yet (stand-in).' })
    await crew.stopSharing(rec.id)
    expect(store.records.get(rec.id)).toMatchObject({ state: 'stopping' })
  })
})

describe('crew-mates’ tracks: nothing left unfetched by one slow track, a wait or the limits', () => {
  it('one get() that never answers doesn’t hold up the older tracks', async () => {
    const { crew, standin, raw } = setup()
    const silent = standin.addCrewTrack('Silent one', 30)
    const get = raw.get
    raw.get = (id: unknown) => (id === silent ? new Promise(() => {}) : get(id))
    await crew.start()
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS * 2)
    expect(crew.state.drawn.map((d) => d.item.by.label).sort()).toEqual(['Crew-mate A (stand-in)', 'Crew-mate B (stand-in)', 'Crew-mate C (stand-in)'])
    expect(crew.state.notDrawn).toEqual({ notYet: 1, overLimit: 0 })
  })

  it('a wait never runs past 30 s when the phone’s clock goes back', async () => {
    let clock = T0
    const { crew, standin, raw } = setup({}, [], () => clock)
    const get = raw.get
    let silent = true
    raw.get = (id: unknown) => (silent ? new Promise(() => {}) : get(id))
    await crew.start()
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS * 4)
    expect(crew.state.drawn).toEqual([])
    silent = false
    clock -= 24 * 3600_000
    void standin
    await vi.advanceTimersByTimeAsync(RETRY_BODY_MS + 1000)
    crew.refresh('change')
    await vi.advanceTimersByTimeAsync(1000)
    expect(crew.state.drawn).toHaveLength(3)
  })

  it('a change event inside the wait is kept for when the wait is up', async () => {
    const { crew, standin, target } = setup({ mode: 'bodies-unavailable' })
    await crew.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(crew.state.notDrawn.notYet).toBe(3)
    standin.state.mode = 'signal'
    await vi.advanceTimersByTimeAsync(5000)
    target.dispatchEvent(new Event('carmanahcrewchange'))
    await vi.advanceTimersByTimeAsync(RETRY_BODY_MS)
    expect(crew.state.drawn).toHaveLength(3)
  })

  it('past 300,000 positions: older tracks are over the limit, not "asked for again", and a newly shared one is fetched', async () => {
    const { crew, standin } = setup()
    for (let i = 0; i < 9; i++) {
      vi.setSystemTime(T0 + i * 60_000)
      standin.addCrewTrack(`Long ${i}`, 40_000)
    }
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const drawnPositions = crew.state.drawn.reduce((n, d) => n + d.track.positions, 0)
    expect(drawnPositions).toBeLessThanOrEqual(MAX_DRAWN_POSITIONS)
    expect(crew.state.notDrawn.notYet).toBe(0)
    expect(crew.state.notDrawn.overLimit).toBe(12 - crew.state.drawn.length)
    vi.setSystemTime(Date.now() + 3600_000)
    standin.addCrewTrack('Newest', 500)
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.drawn[0].item.by.label).toBe('Newest')
    expect(crew.state.notDrawn.notYet).toBe(0)
  })
})

describe('the counts are real, not only ceilings', () => {
  it('spin: the calls are still made, at their pace', async () => {
    const { crew, calls } = setup({ mode: 'spin' })
    await crew.start()
    await crew.share(track())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls('status')).toBeGreaterThanOrEqual(6)
    expect(calls('status')).toBeLessThanOrEqual(14)
    expect(calls('waiting')).toBeGreaterThanOrEqual(2)
    expect(calls('list')).toBeGreaterThanOrEqual(1)
    void STATUS_EVERY_MS
  })
})

describe('third review: a Stop is proof only where it can be', () => {
  it('1. "gone" from another deployment isn’t proof: the note stays as it was, and says it may still be shared on the one it was made on', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    crew.setPanelOpen(true)
    await crew.share(track())
    const [rec] = [...store.records.values()]
    expect(rec.crewKey).toBe(standin.state.crewKey)
    // Another deployment is shown now; the crew app looks there and doesn't find it.
    standin.changeCrewKey()
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const out = await crew.stopSharing(rec.id)
    expect(out).toMatchObject({ ok: false, code: 'gone' })
    if (!out.ok) expect(out.message).toMatch(/can’t find it from this deployment.*may still be shared on the one it was made on/)
    expect(store.records.get(rec.id)).toMatchObject({ state: 'sent' })
    expect(crew.state.stopped).toEqual([])
    expect(crew.mine().find((m) => m.id === rec.id)).toMatchObject({ elsewhere: true, state: 'sent' })
  })

  it('1. "removed" is proof anywhere; a note on this deployment, or with none, takes "gone" as before', async () => {
    const { crew, store, standin, raw } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    standin.changeCrewKey()
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    raw.remove = (id: unknown) => Promise.resolve({ id, state: 'removed' })
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: true })
    expect(store.records.has(rec.id)).toBe(false)
  })

  it('2. with no signal after a Stop, the phone’s copy of the list (made before it) doesn’t bring "Shared" back; a reload neither', async () => {
    const { crew, store, standin, raw } = setup()
    await crew.start()
    crew.setPanelOpen(true)
    await crew.share(track())
    const [rec] = [...store.records.values()]
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const stale = crew.state.list!
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: true })
    // No signal now: the app's copy on the phone, from before the Stop, still holds it. Stamped after the list held (the
    // crew app reached the server in between), so the page takes it: the Stop still stands.
    const keptCopy = (asOf: () => number) => () =>
      Promise.resolve({ asOf: new Date(asOf()).toISOString(), fromServer: false, crewKey: stale.crewKey, items: stale.items.map((i) => ({ ...i, sharedAt: new Date(i.sharedAt ?? T0).toISOString(), madeAt: new Date(i.madeAt ?? T0).toISOString() })) })
    raw.list = keptCopy(() => Date.now())
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.list?.fromServer).toBe(false)
    expect(crew.mine().find((m) => m.id === rec.id)).toBeUndefined()
    // The page reloads: no note of it, the same copy (stamped as of before; nothing held to be newer than it).
    raw.list = keptCopy(() => T0)
    const next = setup({ items: standin.state.items, me: standin.state.me }, [...store.records.values()])
    next.raw.list = raw.list
    await next.crew.start()
    next.crew.setPanelOpen(true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(next.crew.mine().find((m) => m.id === rec.id)).toBeUndefined()
  })

  it('the stopped mark is set before the note goes: nothing says "Shared" even while the phone is slow to delete the note', async () => {
    const { crew, store } = setup()
    await crew.start()
    crew.setPanelOpen(true)
    await crew.share(track())
    const [rec] = [...store.records.values()]
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    store.drop = () => new Promise(() => {})
    const seen: string[] = []
    crew.subscribe(() => {
      const row = crew.mine().find((m) => m.id === rec.id)
      if (row && !crew.state.records.some((r) => r.id === rec.id)) seen.push(row.state)
    })
    void crew.stopSharing(rec.id)
    await vi.advanceTimersByTimeAsync(1000)
    expect(seen).toEqual([])
    expect(crew.mine().find((m) => m.id === rec.id)).toBeUndefined()
    expect(crew.state.stopped.map((s) => s.id)).toEqual([rec.id])
  })

  it('a fast second tap doesn’t send remove() twice, and a late answer can’t bring the note back', async () => {
    const { crew, store, calls, raw } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    const remove = raw.remove
    raw.remove = (id: unknown) => new Promise((done) => setTimeout(done, 3000)).then(() => remove(id))
    const first = crew.stopSharing(rec.id)
    const second = crew.stopSharing(rec.id)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await first).toEqual({ ok: true, removed: true })
    expect(await second).toMatchObject({ ok: false })
    expect(calls('remove')).toBe(1)
    expect(store.records.has(rec.id)).toBe(false)
    expect(crew.state.records).toEqual([])
  })
})
