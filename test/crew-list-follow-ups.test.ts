// @vitest-environment jsdom
/**
 * Follow-ups from #53 (2026-12-29), each against main as #53 merged it
 * (af5430d):
 *
 *  - A1: with both danger-tree switches off, crew-mates' trees aren't
 *    counted or listed; switched on again, none is drawn from memory
 *    before a run naming danger trees answers;
 *  - A2: a tree a newer run proved gone, or replaced, isn't brought back by
 *    an older run;
 *  - A3: a danger trees' run no longer asked for doesn't count against a
 *    newer whole run's proof;
 *  - A4: with every run cut, a tree taken off can't be told gone: it stays,
 *    and the page says so;
 *  - A5: between two kept copies, one with no time never beats one with a
 *    time.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper, its answers replayed as the crew app's kept copy where the point
 * is an older run. Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'
type Page = { asOf?: string; fromServer: boolean; crewKey?: string; items: Record<string, unknown>[]; next?: string }
type Answered = { danger: boolean; asOf: number; items: Record<string, unknown>[] }

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
  const asks: { at: number; ask: Record<string, unknown> }[] = []
  const answered: Answered[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push({ at: Date.now(), ask: a })
    const answer = Promise.resolve(script ? script(a) : realList(ask)) as Promise<Page>
    return answer.then((page) => {
      if (a.next === undefined) answered.push({ danger: isDangerRun(a), asOf: Date.parse(page.asOf ?? ''), items: [...page.items] })
      else answered.at(-1)?.items.push(...page.items)
      return page
    })
  }
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  return {
    standin: s,
    crew,
    asks,
    lastRun: (danger: boolean) => answered.filter((r) => r.danger === danger).at(-1)!,
    listAs: (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn),
    realList: (ask?: unknown) => realList(ask) as Promise<Page>,
  }
}

/** A run answered before, given again as one page: the crew app's kept copy of then, by default. */
const again = (run: Answered, over: Partial<Page> = {}): Page => ({ asOf: iso(run.asOf), fromServer: false, crewKey: 'standin-key-1', items: run.items, ...over })

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(5_000)
  return made
}

async function askNow(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(5_000)
}

const CREW_TREE = 'standin-mark-2'
const listed = (made: ReturnType<typeof setup>, id: string) => made.crew.state.list?.items.some((i) => i.id === id) ?? false
const drawnTree = (made: ReturnType<typeof setup>, id: string) => made.crew.state.drawnMarks.find((d) => d.item.id === id)
/** A crew-mate's tree taken off the stand-in's crew (its maker taking it off, say). */
const takeOff = (made: ReturnType<typeof setup>, id: string) => void (made.standin.state.items = made.standin.state.items.filter((i) => i.id !== id))
/** An entry the page can't read, on each page: every run comes cut. */
const unreadable = { id: 42 }

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
async function layers(made: ReturnType<typeof setup>) {
  const { CrewLayerSection } = await import('../src/components/CrewShare')
  await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
}
/** The Crew layer's row for a type: its label and what it says. */
const row = (label: string) =>
  [...host.querySelectorAll('label')].map((l) => (l.textContent ?? '').trim()).find((t) => t.startsWith(`Crew: ${label}`)) ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('A1: both danger-tree switches off, crew-mates’ trees aren’t counted or listed', () => {
  it('switched off: the row says hidden with no number, whatever the crew adds; switched on: none drawn from memory until a run naming danger trees answers', async () => {
    const made = await started(setup({ withMarks: true }))
    expect(listed(made, CREW_TREE)).toBe(true)
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    made.standin.addCrewMark('Crew-mate T (stand-in)', 'danger-tree')
    await askNow(made)
    expect(listed(made, CREW_TREE)).toBe(false)
    await layers(made)
    expect(row('Danger tree')).toContain('hidden on your map only')
    expect(row('Danger tree')).not.toContain('shared')
    // On again: nothing of crew-mates' trees from memory, until the next ask's danger trees' run answers.
    made.crew.setMarksShown('danger-tree', true)
    expect(drawnTree(made, CREW_TREE)).toBeUndefined()
    expect(listed(made, CREW_TREE)).toBe(false)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(drawnTree(made, CREW_TREE)?.shownAs).toBe('danger-tree')
  })
})

describe('A2: gone is a word too', () => {
  it('a server danger trees’ run comes uncut without a tree; the kept copy of an earlier ask, taken because it names more (Hotspots on), doesn’t bring it back', async () => {
    const made = await started(setup({ withMarks: true }))
    await askNow(made)
    const dangerThen = made.lastRun(true)
    const restThen = made.lastRun(false)
    expect(listed(made, CREW_TREE)).toBe(true)
    made.crew.setMarksShown('hotspot', false)
    takeOff(made, CREW_TREE)
    await askNow(made)
    expect(listed(made, CREW_TREE)).toBe(false)
    // No signal: both runs the kept copy of the first ask (the tree there); Hotspots on, so the rest's is taken.
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen) : again(restThen)))
    made.crew.setMarksShown('hotspot', true)
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(false)
    expect(listed(made, CREW_TREE)).toBe(false)
    expect(drawnTree(made, CREW_TREE)).toBeUndefined()
  })

  it('a tree moved (a newer version naming it in `replaces`): the kept copy of before doesn’t draw it again at its old place', async () => {
    const made = await started(setup({ withMarks: true }))
    await askNow(made)
    const dangerThen = made.lastRun(true)
    const restThen = made.lastRun(false)
    made.crew.setMarksShown('hotspot', false)
    const moved = made.standin.crewMateMoves(CREW_TREE)
    await askNow(made)
    expect(listed(made, moved)).toBe(true)
    expect(listed(made, CREW_TREE)).toBe(false)
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen) : again(restThen)))
    made.crew.setMarksShown('hotspot', true)
    await askNow(made)
    expect(listed(made, CREW_TREE)).toBe(false)
    expect(listed(made, moved)).toBe(true)
  })
})

describe('A3: a danger trees’ run no longer asked for doesn’t count against a newer whole run', () => {
  it('a danger trees’ run with an entry it couldn’t read; both switches off; the next whole run of the rest: nothing counted as left out', async () => {
    const made = await started(setup({ withMarks: true }))
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      return isDangerRun(ask) ? { ...page, items: [...page.items, unreadable] } : page
    })
    await askNow(made)
    expect(made.crew.state.list!.skipped).toBeGreaterThan(0)
    made.listAs(null)
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    await askNow(made)
    expect(made.crew.state.list!.skipped).toBe(0)
  })
})

describe('A4: every run cut, a tree taken off can’t be told gone', () => {
  it('it stays, and the page says entries couldn’t be read, so something taken off may still show', async () => {
    const made = await started(setup({ withMarks: true }))
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      return { ...page, items: [...page.items, unreadable] }
    })
    await askNow(made)
    takeOff(made, CREW_TREE)
    await askNow(made)
    await askNow(made)
    expect(listed(made, CREW_TREE)).toBe(true)
    await layers(made)
    expect(text()).toContain('of the crew’s list couldn’t be read, so something taken off since may still show.')
  })
})

describe('A5: between two kept copies, one with no time never beats one with a time', () => {
  it('a kept copy (with a time) says danger; then one with no time says safe: it reads danger', async () => {
    const made = await started(setup({ withMarks: true }))
    made.standin.crewMateMarks(CREW_TREE, 'safe')
    await askNow(made)
    const dangerSafe = made.lastRun(true)
    const restSafe = made.lastRun(false)
    made.standin.crewMateMarks(CREW_TREE, 'danger')
    // No signal: the kept copy, as of now (newer than the runs held), says danger.
    made.listAs(async (ask) => ({ ...(await made.realList(ask)), fromServer: false }))
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(false)
    expect(drawnTree(made, CREW_TREE)?.shownAs).toBe('danger-tree')
    // A kept copy with no time, saying safe.
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerSafe, { asOf: undefined }) : again(restSafe, { asOf: undefined })))
    await askNow(made)
    expect(drawnTree(made, CREW_TREE)?.shownAs).toBe('danger-tree')
  })
})
