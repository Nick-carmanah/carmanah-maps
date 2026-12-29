/**
 * What a share's screens say is always true (review of PR #44, 2026-12-27):
 * "Shared" only when confirmed, a Stop that got no answer never reads as
 * "not shared", a refused Try again keeps its note, a crew-mate's track that
 * couldn't be had is asked for again, a person can always see and stop what
 * they shared, the crew app's script can't make the page spin, and "Share
 * this version" takes the old one off only once the new one is confirmed.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { CREW_CALL_MS, wrapBridge } from '../src/lib/crew/bridge'
import { CrewSession, LIST_EVERY_MS, MAX_DRAWN, RETRY_BODY_MS, STATUS_EVERY_MS } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

const T0 = Date.parse('2026-08-02T18:00:00Z')

const walk = (n: number, lon = -120.62): Position[] =>
  Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, 50.41 + i * 1.5e-5])

const track = (coordinates = walk(400)): UserFeature => ({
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
})

const settle = () => vi.advanceTimersByTimeAsync(0)

function setup(standin: StandinOptions = {}, initial: ShareRecord[] = []) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  const store = memoryShareStore(initial)
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store,
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  return { standin: s, store, crew, target, calls, raw }
}

const held = (standin: ReturnType<typeof createCrewStandin>, id: string) => standin.state.items.some((i) => i.id === id)

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('1. a Stop that got no answer never reads as "not shared"', () => {
  it('the note stays, the sheet says stopping isn’t confirmed, and Stop again works', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    standin.setMode('never-answers')
    const stopping = crew.stopSharing(rec.id)
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    expect(await stopping).toMatchObject({ ok: false, code: 'no-answer' })
    standin.setMode('signal')
    for (let i = 0; i < 3; i++) {
      crew.refresh('visible')
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    }
    // The crew still has it, and the sheet doesn't say otherwise.
    expect(held(standin, rec.id)).toBe(true)
    expect(store.records.has(rec.id)).toBe(true)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'stopping' })
    expect(await crew.stopSharing(rec.id)).toMatchObject({ ok: true, removed: true })
    expect(held(standin, rec.id)).toBe(false)
    expect(crew.view(track())).toMatchObject({ kind: 'none' })
  })

  it('a removal the app was holding and let go of unsent is "not confirmed", with Stop again, not a dead end', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [rec] = [...store.records.values()]
    standin.setMode('no-signal')
    expect(await crew.stopSharing(rec.id)).toEqual({ ok: true, removed: false })
    await settle()
    expect(crew.view(track())).toMatchObject({ state: 'removing' })
    standin.dropWaiting()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(held(standin, rec.id)).toBe(true)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'stopping' })
    expect(store.records.has(rec.id)).toBe(true)
  })

  for (const left of ['stopping', 'removing'] as const)
  it(`closed in the middle of a Stop (note left ${left}): the next page says stopping isn’t confirmed while the crew has it, and lets the note go once a fresh list lacks it`, async () => {
    const before = setup()
    await before.crew.start()
    await before.crew.share(track())
    const [rec] = [...before.store.records.values()]
    // The page closed with the Stop asked and no answer: the note as it was left.
    const { crew, store, standin } = setup({ items: before.standin.state.items, me: before.standin.state.me }, [{ ...rec, state: left }])
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(held(standin, rec.id)).toBe(true)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'stopping' })
    // The crew app takes it off by other means; a fresh list without it lets the note go.
    standin.state.items = standin.state.items.filter((i) => i.id !== rec.id)
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(store.records.has(rec.id)).toBe(false)
    expect(crew.view(track())).toMatchObject({ kind: 'none' })
  })
})

describe('2. "Shared" only when confirmed', () => {
  it('a waiting share that leaves the app’s queue unsent is "Not confirmed" (with Try again), never "Shared"', async () => {
    const { crew, standin } = setup({ mode: 'no-signal' })
    await crew.start()
    expect(await crew.share(track())).toEqual({ ok: true, state: 'waiting' })
    await settle()
    // The server refused it later (full, a clock a day ahead): the app lets go of it.
    standin.dropWaiting()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'sending' })
    // Try again under the same id: now the app's answer (here: sent) decides.
    standin.setMode('signal')
    const view = crew.view(track())
    if (view.kind !== 'shared') throw new Error('not shared')
    expect(await crew.share(track(), view.record)).toEqual({ ok: true, state: 'sent' })
  })

  it('an unreadable or cut-off waiting() doesn’t count as sent', async () => {
    const { crew, raw } = setup({ mode: 'no-signal' })
    await crew.start()
    await crew.share(track())
    await settle()
    const id = (crew.view(track()) as { record: ShareRecord }).record.id
    raw.waiting = () => Promise.resolve([{ id, kind: 'track', action: 42, since: 'x' }])
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(crew.view(track())).toMatchObject({ state: 'waiting' })
    raw.waiting = () => Promise.resolve(Array.from({ length: 1500 }, (_, i) => ({ id: i === 1400 ? id : `other-${i}`, kind: 'track', action: 'share' })))
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(crew.view(track())).toMatchObject({ state: 'waiting' })
  })

  it('a share with no answer found in the server’s list is "Shared" only if that item says sent', async () => {
    const { crew, standin, raw } = setup()
    await crew.start()
    // The deployment named once (a write always names one, §16.9 item 10); from then on nothing answers.
    await vi.advanceTimersByTimeAsync(1_000)
    standin.setMode('never-answers')
    const sharing = crew.share(track())
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    await sharing
    const id = (crew.view(track()) as { record: ShareRecord }).record.id
    standin.setMode('signal')
    raw.list = () =>
      Promise.resolve({
        asOf: new Date(Date.now()).toISOString(),
        fromServer: true,
        crewKey: standin.state.crewKey,
        items: [{ id, kind: 'track', by: { label: 'You', key: standin.state.me.key, me: true }, sharedAt: new Date(T0).toISOString(), state: 'checking' }],
      })
    raw.waiting = () => Promise.resolve([])
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.view(track())).toMatchObject({ state: 'sending' })
  })
})

describe('3. a Try again that is refused keeps the note', () => {
  it('the first try may have gone: the id is kept, with Try again and Stop sharing', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    // The deployment named once (a write always names one, §16.9 item 10); from then on nothing answers.
    await vi.advanceTimersByTimeAsync(1_000)
    standin.setMode('never-answers')
    const sharing = crew.share(track())
    await vi.advanceTimersByTimeAsync(CREW_CALL_MS)
    await sharing
    const [rec] = [...store.records.values()]
    standin.state.mode = 'refuse'
    standin.state.refuseCode = 'unavailable'
    expect(await crew.share(track(), rec)).toMatchObject({ ok: false, code: 'unavailable' })
    expect(store.records.get(rec.id)).toMatchObject({ id: rec.id, state: 'sending' })
    expect(crew.view(track())).toMatchObject({ kind: 'shared', state: 'sending' })
  })
})

describe('5. a crew-mate’s track that couldn’t be had is asked for again', () => {
  it('on a newer list, when the phone finds signal, and on the change event: one at a time, never in a loop', async () => {
    const { crew, standin, calls, target } = setup({ mode: 'bodies-unavailable' })
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.drawn).toEqual([])
    standin.state.mode = 'signal'
    window_online(crew)
    await vi.advanceTimersByTimeAsync(1000)
    expect(crew.state.drawn).toHaveLength(3)
    // And on the change event, for one that failed later.
    standin.addCrewTrack('Late one')
    standin.state.mode = 'bodies-unavailable'
    // The crew app had the newer list (the stand-in's kept copy carries it), as of now; only bodies can't be had.
    standin.state.reachedAt = new Date().toISOString()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.drawn).toHaveLength(3)
    standin.state.mode = 'signal'
    const listsBefore = calls('list')
    target.dispatchEvent(new Event('carmanahcrewchange'))
    // The event fetches it, once the 30 s since its last try are up: before the next list could be asked.
    await vi.advanceTimersByTimeAsync(RETRY_BODY_MS + 1000)
    expect(crew.state.drawn).toHaveLength(4)
    // No list was asked in between: the event did it.
    expect(calls('list')).toBe(listsBefore)
    // Ten minutes of asking with nothing to have: gets stay few.
    standin.state.mode = 'bodies-unavailable'
    standin.addCrewTrack('Never comes')
    const before = calls('get')
    for (let i = 0; i < 60; i++) {
      crew.refresh('visible')
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(calls('get') - before).toBeLessThanOrEqual(12)
    // …and are made: the track is still asked for, on each newer list.
    expect(calls('get') - before).toBeGreaterThanOrEqual(3)
  })

  it('a list that arrives while a get() is running doesn’t leave its new tracks unfetched', async () => {
    const { crew, standin, raw } = setup()
    for (let i = 0; i < 10; i++) standin.addCrewTrack(`Early ${i}`, 50)
    // Each get() takes 8 s (under our 10 s limit): thirteen of them run past the next list.
    const get = raw.get
    raw.get = (id: unknown) => new Promise((done) => setTimeout(done, 8000)).then(() => get(id))
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS - 1000)
    expect(crew.state.drawn.length).toBeLessThan(13)
    standin.addCrewTrack('Arrives later', 50)
    crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    expect(crew.state.drawn.map((d) => d.item.by.label)).toContain('Arrives later')
    expect(crew.state.drawn).toHaveLength(14)
  })

  it('tracks past the limits are said apart from ones that can’t be had yet', async () => {
    const { crew, standin } = setup()
    for (let i = 0; i < MAX_DRAWN + 5; i++) standin.addCrewTrack(`Person ${i}`, 20)
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)
    expect(crew.state.drawn).toHaveLength(MAX_DRAWN)
    expect(crew.state.notDrawn).toEqual({ notYet: 0, overLimit: 3 + 5 })
  })
})

describe('6. a person can always see and stop what they shared', () => {
  it('"Shared by you" comes from the person’s own notes too: with no list at all, and for a track no longer on the phone', async () => {
    const { crew, standin, store } = setup()
    await crew.start()
    await crew.share(track())
    // Another page load, with the crew app silent: no list at all, and the track deleted from the map.
    const next = setup({ mode: 'never-answers', items: standin.state.items, me: standin.state.me }, [...store.records.values()])
    await next.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(next.crew.state.list).toBeNull()
    const mine = next.crew.mine()
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ featureId: 'trk-1', state: 'sent' })
  })
})

describe('7. the crew app’s script can’t make the page spin', () => {
  it('a script that sends the change event inside status() and before every answer: each call at most once at a time, at a fixed rate', async () => {
    const { crew, calls } = setup({ mode: 'spin' })
    const errors: unknown[] = []
    const onError = (e: unknown) => errors.push(e)
    process.on('uncaughtException', onError)
    try {
      await crew.start()
      await crew.share(track())
      await vi.advanceTimersByTimeAsync(60_000)
    } finally {
      process.off('uncaughtException', onError)
    }
    expect(errors).toEqual([])
    expect(calls('status')).toBeLessThanOrEqual(14)
    expect(calls('waiting')).toBeLessThanOrEqual(14)
    // At most two asks, each of two runs (danger trees first, then the rest).
    expect(calls('list')).toBeLessThanOrEqual(4)
    expect(crew.state.status?.canShare).toBe(true)
  })
})

describe('8. "Share this version" takes the old one off only once the new one is confirmed', () => {
  it('while the new one waits, the crew keeps the old one; once it is sent, the old one goes', async () => {
    const { crew, store, standin } = setup()
    await crew.start()
    await crew.share(track())
    const [old] = [...store.records.values()]
    const moved = track(walk(400, -120.6))
    standin.setMode('no-signal')
    expect(await crew.shareChanged(moved, old)).toEqual({ ok: true, state: 'waiting' })
    await settle()
    expect(held(standin, old.id)).toBe(true)
    expect(store.records.get(old.id)?.state).toBe('sent')
    standin.setMode('signal')
    standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(held(standin, old.id)).toBe(false)
    expect(store.records.has(old.id)).toBe(false)
    expect(crew.view(moved)).toMatchObject({ state: 'sent', older: [] })
  })

  it('when taking the old one off fails, the sheet says the old one is still shared', async () => {
    const { crew, store, standin, raw } = setup()
    await crew.start()
    await crew.share(track())
    const [old] = [...store.records.values()]
    raw.remove = () => Promise.reject({ code: 'unavailable', message: 'Not now (stand-in).' })
    const moved = track(walk(400, -120.6))
    expect(await crew.shareChanged(moved, old)).toEqual({ ok: true, state: 'sent' })
    await settle()
    expect(held(standin, old.id)).toBe(true)
    const view = crew.view(moved)
    expect(view).toMatchObject({ state: 'sent' })
    expect(view.kind === 'shared' && view.older.map((r) => r.id)).toEqual([old.id])
  })
})

describe('follow-ups', () => {
  it('a status without a crewKey is not a new deployment: the layer stays', async () => {
    const { crew, raw } = setup()
    await crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(crew.state.drawn).toHaveLength(3)
    const status = raw.status
    raw.status = () => status().then((s) => ({ ...(s as object), crewKey: undefined }))
    for (let i = 0; i < 3; i++) {
      crew.refresh('visible')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(crew.state.drawn).toHaveLength(3)
    }
  })

  it('the list’s wait is never more than a minute, even when the phone’s clock goes back', async () => {
    let clock = T0
    const target = new EventTarget()
    const s = createCrewStandin({ target })
    const crew = new CrewSession(wrapBridge(s.bridge, target)!, { store: memoryShareStore(), layerOn: true, newId: () => 'x', now: () => clock })
    await crew.start()
    await settle()
    clock -= 24 * 3600_000
    crew.refresh('visible')
    const before = s.calls.filter((c) => c === 'list').length
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1000)
    // One ask: two runs (danger trees first, then the rest).
    expect(s.calls.filter((c) => c === 'list').length).toBe(before + 2)
  })

  it('a reason a track can’t be shared follows the clock: a clock put right makes it shareable', async () => {
    let clock = T0 - 3 * 24 * 3600_000
    const target = new EventTarget()
    const s = createCrewStandin({ target })
    const crew = new CrewSession(wrapBridge(s.bridge, target)!, { store: memoryShareStore(), layerOn: true, newId: () => 'x', now: () => clock })
    await crew.start()
    const f = track()
    expect(crew.view(f)).toMatchObject({ kind: 'none', problem: expect.stringMatching(/after today/) })
    clock = T0
    expect(crew.view(f)).toEqual({ kind: 'none' })
  })

  it('share notes the phone can’t read: the sheet says so, and offers no new Share', async () => {
    const target = new EventTarget()
    const s = createCrewStandin({ target })
    const store = { ...memoryShareStore(), list: () => Promise.reject(new Error('blocked')) }
    const crew = new CrewSession(wrapBridge(s.bridge, target)!, { store, layerOn: true, newId: () => 'x' })
    await crew.start()
    expect(crew.view(track())).toMatchObject({ kind: 'unknown' })
  })

  it('a track of more than 500 parts, which no crew-mate’s page would draw, is not offered', async () => {
    const { crew } = setup()
    await crew.start()
    const coords = walk(1010)
    const f = { ...track(coords), segmentStarts: Array.from({ length: 501 }, (_, i) => (i + 1) * 2) }
    expect(crew.view(f)).toMatchObject({ kind: 'none', problem: expect.stringMatching(/more than 500 parts/) })
  })
})

/** The phone finds signal, as useCrew passes it on. */
function window_online(crew: CrewSession) {
  crew.refresh('online')
}
