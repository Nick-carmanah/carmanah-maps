// @vitest-environment jsdom
/**
 * "Ask at the import" and "the tree stays" (Nick, 2026-12-29), the rest of
 * it (the rule itself is in crew-import-kept.test.ts):
 *
 *  - every way a mark comes in from outside is marked as brought in
 *    (src/lib/arrived.ts), and a mark made here is not;
 *  - the import's own result asks once, by kind with counts, only for kinds
 *    the crew app takes and only where sharing is possible: who sees them,
 *    what goes, that danger trees stay, and the line about a crew-mate's
 *    file; two answers, anything else is Not now;
 *  - Share sends them as a batch does, and from then on they are ordinary
 *    shared marks; Not now leaves them unshared, counted apart on the share
 *    screen, which shares them on a tap, as their own sheets do;
 *  - a shared danger tree stays with the crew even after its maker's account
 *    is deleted, then without their name: said wherever staying is, in the
 *    hand-over's privacy line and in owner-data.md.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper,
 * with the real import and database. Everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, STANDIN_MAX_MARKS, type StandinOptions } from '../dev/crew-share-standin'
import { arrivedBefore, isImported } from '../src/lib/arrived'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore, type KindSettings } from '../src/lib/crew/kinds'
import { CrewSession, FULL_WAY_OUT_MARKS, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import {
  deletedMarkWords,
  IMPORT_DOUBLES,
  importedSheetLine,
  kindOutcomeWords,
  staysWords,
  stoppedKindWords,
} from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'
import { parseImportedFile } from '../src/lib/importers'
import { newLayer, type Layer } from '../src/lib/layers'
import { markedPin, markTypes } from '../src/lib/mark'
import { ImportAsks } from '../src/lib/import-asks'
import { ARRIVED_KEY, commitImport, loadMyData } from '../src/lib/mydata'
import { photoPlacemark } from '../src/lib/plot-photos'
import { copyToMyData, type ReferenceFeature } from '../src/lib/reference-layers'
import { listFeatures, setCached, writeBatch } from '../src/lib/store'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const T0 = Date.parse('2026-08-02T18:00:00Z')

let fileN = 0
/** A made-up GPX from another app, imported the way the app does: parse, then commitImport. */
async function importGpx(syms: string[]): Promise<UserFeature[]> {
  fileN++
  const wpts = syms
    .map((sym, i) => `<wpt lat="${50.3 + fileN * 0.01 + i * 0.001}" lon="${-120.6 - i * 0.001}"><name>Made-up ${i + 1}</name>${sym ? `<sym>${sym}</sym>` : ''}</wpt>`)
    .join('')
  const result = await parseImportedFile(
    new File([`<?xml version="1.0"?><gpx version="1.1" creator="Made-up app" xmlns="http://www.topografix.com/GPX/1/1">${wpts}</gpx>`], `made-up-${fileN}.gpx`),
  )
  await commitImport(result)
  return result.features
}

let pinN = 0
const own = (id: string, symbol = 'hotspot'): UserFeature => ({
  id,
  kind: 'pin',
  name: `Made-up own ${id}`,
  notes: '',
  color: '#f97316',
  coordinates: [-120.5 + ++pinN * 0.0007, 50.41],
  symbol,
  layerId: 'own-marks',
  createdAt: T0 - 60_000 + pinN,
  updatedAt: T0 - 60_000,
})

const KEPT = (...kinds: string[]): KindSettings => ({
  kept: Object.fromEntries(kinds.map((k) => [k, { crewKey: 'standin-key-1', since: T0 - 1000, except: [] }])),
})

async function started(
  features: UserFeature[],
  standin: StandinOptions = {},
  opts: Partial<CrewSessionOptions> = {},
  before: (s: ReturnType<typeof createCrewStandin>) => void = () => {},
) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  before(s)
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...opts,
  })
  crew.setFeatures(features, [])
  await crew.start()
  await vi.advanceTimersByTimeAsync(0)
  const calls = () => s.calls.filter((c) => c === 'share' || c === 'shareMany').length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { crew, standin: s, calls, mine }
}

const aWhile = () => vi.advanceTimersByTimeAsync(5 * LIST_EVERY_MS)

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const button = (text: string | RegExp) =>
  [...host.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')))
const text = () => host.textContent ?? ''

beforeEach(() => {
  // The database's own scheduling stays real; the session's clock and waits are fake.
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  pinN = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('every way a mark comes in from outside is marked as brought in; one made here is not', () => {
  it('a file or a link (KML, GPX, GeoJSON, CSV), saved by commitImport, the one place an import is saved', async () => {
    const files = [
      new File(
        [
          '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Made-up A</name><Point><coordinates>-120.6,50.4</coordinates></Point></Placemark></Document></kml>',
        ],
        'made-up.kml',
      ),
      new File(
        [
          '<?xml version="1.0"?><gpx version="1.1" creator="x" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="50.4" lon="-120.6"><name>B</name><sym>hotspot</sym></wpt></gpx>',
        ],
        'made-up.gpx',
      ),
      new File(
        [JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'C' }, geometry: { type: 'Point', coordinates: [-120.6, 50.4] } }] })],
        'made-up.geojson',
      ),
      new File(['name,lat,lon\nD,50.4,-120.6\n'], 'made-up.csv'),
    ]
    for (const file of files) {
      const result = await parseImportedFile(file)
      expect(result.features.length, file.name).toBeGreaterThan(0)
      await commitImport(result)
      for (const f of result.features) expect(f.importedAt, file.name).toBe(T0)
      // And stored so: read back after a restart.
      const back = (await loadMyData()).features.filter((x) => result.features.some((f) => f.id === x.id))
      expect(back.every(isImported), file.name).toBe(true)
    }
  })

  it('plotted photos and a built-in pin’s copy are brought in; a pin made with Mark is not', () => {
    const photo = photoPlacemark('made-up.jpg', { lat: 50.4, lon: -120.6 }, 'photos', '#ffffff', T0)
    expect(photo.importedAt).toBe(T0)
    const builtIn = { ...own('ref-1', 'medical'), packId: 'made-up-pack' } as ReferenceFeature
    expect(copyToMyData(builtIn, 'mine', T0).importedAt).toBe(T0)
    const type = markTypes().find((t) => t.key === 'hotspot')!
    const marked = markedPin({ id: 'm1', position: [-120.6, 50.4], type, layer: undefined, layerId: 'l', taken: [], now: T0 })
    expect(marked.importedAt).toBeUndefined()
  })

  it('the places that save a feature are these, and only imports, plotted photos and copies of built-in pins are brought in', () => {
    // Every writer of features in the app: if one is added, it is decided here whether what it saves is brought in.
    const app = read('src/App.tsx')
    expect(app.match(/commitImport\(/g)).toHaveLength(1)
    // Four since a heat square stopped making a hotspot pin (Nick, 2026-12-29).
    expect(app.match(/saveFeature\(|\(opts\.write \?\? saveFeature\)/g)?.length).toBe(4)
    expect(read('src/hooks/useGpsTools.tsx')).toMatch(/plotPhotos\([\s\S]*writeBatch\(\{ features: plot\.features/)
    expect(read('src/lib/plot-photos.ts')).toMatch(/importedAt: now/)
    expect(read('src/lib/reference-layers.ts')).toMatch(/importedAt: now/)
    expect(read('src/lib/mydata.ts')).toMatch(/markArrived\(result\.features, Date\.now\(\)\)\s+await writeBatch/)
  })

  it('things imported before the mark existed: marked once, on the first load of this build, and stored so; a pin made after that import is not', async () => {
    // Data from before this build: the first load on it hasn't happened yet.
    await setCached(ARRIVED_KEY, false)
    const layer: Layer = { ...newLayer('Made-up old import'), source: { kind: 'import', fileName: 'old.kml', importedAt: T0 - 10_000 } }
    const old: UserFeature = { ...own('old-1'), layerId: layer.id, createdAt: T0 - 10_000, updatedAt: T0 - 10_000 }
    const later: UserFeature = { ...own('later-1'), layerId: layer.id, createdAt: T0 - 5_000, updatedAt: T0 - 5_000 }
    await writeBatch({ layers: [layer], features: [old, later] })
    const { features } = await loadMyData()
    expect(features.find((f) => f.id === 'old-1')?.importedAt).toBe(T0 - 10_000)
    expect(features.find((f) => f.id === 'later-1')?.importedAt).toBeUndefined()
    // Stored, so it holds without the rule: moved to a layer of the person's own, still brought in.
    const stored = await listFeatures()
    expect(stored.find((f) => f.id === 'old-1')?.importedAt).toBe(T0 - 10_000)
    expect(stored.find((f) => f.id === 'later-1')?.importedAt).toBeUndefined()
    // Pure, too: a layer the person made carries no source.
    const mine = newLayer('Mine')
    const f = { ...own('x'), layerId: mine.id }
    arrivedBefore([mine], [f])
    expect(f.importedAt).toBeUndefined()
  })
})

describe('the import asks once, by kind with counts, only where sharing is possible', () => {
  it('asks for the kinds this crew app takes, with counts and who sees them; nothing goes while it is asked', async () => {
    const brought = await importGpx(['hotspot', 'hotspot', 'danger-tree', 'water-source', ''])
    const made = await started(brought, { markTypes: ['hotspot', 'danger-tree'] }, { kindStore: memoryKindStore(KEPT('m:hotspot')) })
    const ask = await made.crew.importAsk(brought)
    expect(ask).not.toBeNull()
    expect(ask!.kinds).toEqual([
      { kind: 'm:hotspot', count: 2 },
      { kind: 'm:danger-tree', count: 1 },
    ])
    expect(ask!.ids).toHaveLength(3)
    expect(ask!.stays).toBe(true)
    expect(ask!.status.audience).toBeTruthy()
    await aWhile()
    expect(made.calls()).toBe(0)
  })

  it('asks nothing where the person can’t share at all, or nothing brought in could go', async () => {
    const brought = await importGpx(['hotspot'])
    expect(await (await started(brought, { tracksOnly: true })).crew.importAsk(brought)).toBeNull()
    expect(await (await started(brought, { mode: 'not-on-a-crew' })).crew.importAsk(brought)).toBeNull()
    expect(await (await started(brought, { markTypes: ['danger-tree'] })).crew.importAsk(brought)).toBeNull()
    const plain = await importGpx([''])
    expect(await (await started(plain)).crew.importAsk(plain)).toBeNull()
    // A mark made here is never asked about: it isn't brought in.
    const here = [own('h1')]
    expect(await (await started(here)).crew.importAsk(here)).toBeNull()
    // Before the session has started (no page yet): nothing.
    const target = new EventTarget()
    const cold = new CrewSession(wrapBridge(createCrewStandin({ target }).bridge, target)!, {
      store: memoryShareStore(),
      kindStore: memoryKindStore(),
      layerOn: true,
      newId: () => 'x',
    })
    expect(await cold.importAsk(brought)).toBeNull()
  })

  it('Share: as a batch does, in one call; from then on ordinary shared marks (a move of one goes when its sheet closes)', async () => {
    const brought = await importGpx(['hotspot', 'hotspot', 'hotspot'])
    const made = await started(brought, {}, { kindStore: memoryKindStore(KEPT('m:hotspot')) })
    const ask = (await made.crew.importAsk(brought))!
    const out = await made.crew.shareImported({ ids: ask.ids })
    expect(out).toMatchObject({ ok: true, taken: 3 })
    expect(made.standin.calls.filter((c) => c === 'shareMany')).toHaveLength(1)
    expect(made.mine()).toHaveLength(3)
    const before = made.calls()
    const moved = { ...brought[0], coordinates: [-120.7, 50.45], updatedAt: T0 + 1000 }
    made.crew.setFeatures([moved, brought[1], brought[2]], [moved.id])
    await vi.advanceTimersByTimeAsync(0)
    made.crew.setFeatures([moved, brought[1], brought[2]], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.calls()).toBe(before + 1)
    expect(made.mine()).toHaveLength(3)
    expect(made.crew.view(moved)).toMatchObject({ kind: 'shared', state: 'sent' })
  })

  it('Share with no signal: waiting in the crew app; refused `full`: said item by item, with the way out', async () => {
    const brought = await importGpx(['hotspot', 'hotspot'])
    const quiet = await started(brought, { mode: 'no-signal' })
    expect(await quiet.crew.shareImported({ ids: brought.map((f) => f.id) })).toMatchObject({ ok: true, waiting: 2, taken: 0 })

    // One short of the crew app's limit: the first goes, the second is refused `full`, item by item.
    const others = await importGpx(['hotspot', 'hotspot'])
    const full = await started(others, {}, {}, (s) => {
      const like = (id: string) => ({
        id,
        kind: 'mark',
        by: s.state.me,
        sharedAt: new Date(T0 - 1000).toISOString(),
        madeAt: new Date(T0 - 1000).toISOString(),
        geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.9, 50.1] }, properties: { kind: 'mark', type: 'hotspot', markedAt: new Date(T0 - 1000).toISOString(), v: 1 } },
      })
      s.state.items = Array.from({ length: STANDIN_MAX_MARKS - 1 }, (_, i) => like(`made-up-earlier-${i}`)) as typeof s.state.items
    })
    const out = await full.crew.shareImported({ ids: others.map((f) => f.id) })
    expect(out).toMatchObject({ ok: false, taken: 1 })
    expect(out.refused).toHaveLength(1)
    expect(out.refused[0].message).toContain(FULL_WAY_OUT_MARKS)
    expect(kindOutcomeWords(out)).toMatch(/^1 shared\. 1 not shared: /)
    const refusedOne = others.find((f) => f.id === out.refused[0].featureId)!
    expect(full.crew.view(refusedOne)).toMatchObject({ kind: 'none', refused: expect.stringContaining(FULL_WAY_OUT_MARKS) })
  })

  it('Not now: unshared across switching the kind on; counted apart on the share screen; shared there, or on its own sheet, on a tap', async () => {
    const brought = await importGpx(['hotspot', 'hotspot', 'hotspot'])
    const made = await started([own('h1'), ...brought])
    await made.crew.shareKind('m:hotspot')
    await aWhile()
    expect(made.mine()).toHaveLength(1)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ total: 4, sent: 1, imported: 3, unshared: 0 })
    expect(made.crew.view(brought[0])).toEqual({ kind: 'none', item: 'mark', imported: true })
    // Its own sheet: Share, by itself.
    expect(await made.crew.share(made.crew.importedUnshared({ ids: [brought[0].id] })[0])).toMatchObject({ ok: true })
    expect(made.crew.kindSummary('m:hotspot').imported).toBe(2)
    // The share screen's "Share the 2 brought in".
    expect(await made.crew.shareImported({ kind: 'm:hotspot' })).toMatchObject({ ok: true, taken: 2 })
    expect(made.mine()).toHaveLength(4)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ imported: 0, sent: 4 })
  })
})

describe('more than one file: one ask for the files of one pick, asks one after another, an open ask never changes', () => {
  it('three files in one pick are asked about together; a link while it is open waits; Share on the first sends only its own; then the link’s shows', async () => {
    const made = await started([])
    const asks = new ImportAsks(async () => made.crew)
    const seen: (number | null)[] = []
    asks.subscribe(() => seen.push(asks.current()?.n ?? null))
    const pick = asks.pick()
    const files = [await importGpx(['hotspot']), await importGpx(['hotspot', 'danger-tree']), await importGpx(['hotspot'])]
    for (const brought of files) pick.add(brought)
    made.crew.setFeatures(files.flat(), [])
    expect(asks.current()).toBeNull()
    await pick.done()
    const first = asks.current()!
    expect([...first.ask.ids].sort()).toEqual(files.flat().map((f) => f.id).sort())
    expect(first.ask.kinds).toEqual([
      { kind: 'm:hotspot', count: 3 },
      { kind: 'm:danger-tree', count: 1 },
    ])

    const link = await importGpx(['hotspot', 'hotspot'])
    made.crew.setFeatures([...files.flat(), ...link], [])
    await asks.about(link)
    // The open ask is the same, with the same marks: the link's waits.
    expect(asks.current()).toBe(first)
    expect(first.ask.ids).toHaveLength(4)

    const out = await made.crew.shareImported({ ids: first.ask.ids, crewKey: first.ask.status.crewKey })
    expect(out).toMatchObject({ ok: true, taken: 4 })
    expect(made.mine()).toHaveLength(4)
    asks.answered(first.n)
    // The link's ask is counted again before it shows.
    expect(asks.current()).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    const second = asks.current()!
    expect([...second.ask.ids].sort()).toEqual(link.map((f) => f.id).sort())
    asks.answered(second.n)
    expect(asks.current()).toBeNull()
    expect(seen).toEqual([first.n, first.n, null, second.n, null])
  })

  it('App: the files of one pick go through one pick; the sheet is keyed by its ask; each answer takes only its own', () => {
    const app = read('src/App.tsx')
    // Each file goes through the pick (wrapped with the pick's switched-off fences, lib/fence-offer.ts).
    expect(app).toMatch(
      /const pick = importAsks\.pick\(\)[\s\S]*const along: ImportPick = \{ add: \(features\) => pick\.add\(features\), fences \}[\s\S]*importFile\(file, undefined, show, along\)[\s\S]*void pick\.done\(\)/,
    )
    expect(app).toMatch(/if \(pick\) pick\.add\(result\.features\)\s+else void importAsks\.about\(result\.features\)/)
    expect(app).toMatch(/<crew\.ui\.CrewImportAskSheet\s+key=\{shownAsk\.n\}/)
    expect(app).toMatch(/importAsks\.answered\(shownAsk\.n\)/)
  })
})

describe('on screen', () => {
  it('the ask: by kind with counts, who sees them, what goes, danger trees stay, the crew-mate’s file; Not now and the backdrop send nothing', async () => {
    const { CrewImportAskSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx(['hotspot', 'hotspot', 'danger-tree'])
    const made = await started(brought)
    const ask = (await made.crew.importAsk(brought))!
    const done = vi.fn()
    const show = async () => {
      await act(async () => root.render(createElement(CrewImportAskSheet, { session: made.crew, ask, onDone: done })))
      await flush()
    }
    await show()
    expect(text()).toContain('Share the 3 marks you brought in with your crew?')
    expect(text()).toContain('From what you brought in: 2 Hotspot marks, 1 Danger tree mark.')
    expect(text()).toContain('Who will see it: ')
    expect(text()).toContain('What the crew gets of a mark: its type, where it is and when it was made.')
    expect(text()).toContain(staysWords('Danger tree marks'))
    expect(text()).toContain('nor when your account is deleted: then they’re shown without your name')
    expect(text()).toContain(IMPORT_DOUBLES)
    expect(button('Share 3')).toBeTruthy()
    await click(button('Not now'))
    expect(done).toHaveBeenLastCalledWith()
    await show()
    await click(host.querySelector('.sheet-backdrop'))
    expect(done).toHaveBeenCalledTimes(2)
    expect(done).toHaveBeenLastCalledWith()
    await aWhile()
    expect(made.calls()).toBe(0)
    await show()
    await click(button('Share 3'))
    await flush()
    expect(done).toHaveBeenLastCalledWith({ text: '3 shared.', error: false })
    expect(made.mine()).toHaveLength(3)
  })

  it('the share screen: "N imported, not shared", a button for them, and switching a kind on says those brought in aren’t part of it', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx(['hotspot', 'hotspot'])
    const made = await started([own('h1'), ...brought])
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    expect(text()).toContain('1 not shared, 2 imported, not shared.')
    await click(button('Keep Hotspot marks shared…'))
    await flush()
    expect(text()).toContain('The 2 you brought in (from a file, a link or QR code, a photo, or a built-in pin) aren’t part of this.')
    expect(text()).toContain(
      'Hotspot marks you bring in never go by themselves: a file or link that brings some asks you then, and any can be shared later from its own sheet or from here.',
    )
    await click(button('Cancel'))
    await click(button('Share the 2 brought in…'))
    await flush()
    expect(text()).toContain(IMPORT_DOUBLES)
    await click(button('Share 2 Hotspot marks'))
    await flush()
    expect(made.mine()).toHaveLength(2)
    expect(text()).toContain('2 shared.')
  })

  it('a mark brought in, its kind kept: its sheet offers Share (never “shared when you close this”), says why, and its confirm has the crew-mate line', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const [b] = await importGpx(['hotspot'])
    const made = await started([b], {}, { kindStore: memoryKindStore(KEPT('m:hotspot')) })
    const view = made.crew.view(b)
    await act(async () => root.render(createElement(CrewShareSection, { feature: b, view, session: made.crew, status: made.crew.state.status })))
    await flush()
    expect(text()).toContain(importedSheetLine('Hotspot marks'))
    expect(text()).not.toContain('Shared when you close this')
    await click(button('Share with crew'))
    await flush()
    expect(text()).toContain(IMPORT_DOUBLES)
  })
})

describe('the tree stays: a shared danger tree stays with the crew after its maker’s account is deleted, then without their name', () => {
  const AFTER = 'even after your account is deleted, then without your name'
  it('said before one is shared, on the share screen, on its sheet, and when one is deleted or its kind stopped', async () => {
    const { markConfirmLines } = await import('../src/components/CrewShare')
    expect(markConfirmLines('danger-tree', 'Danger tree marks').join(' ')).toContain('nor when your account is deleted: then they’re shown without your name')
    expect(staysWords('Danger tree marks')).toMatch(/^Once the crew app has them/)
    expect(deletedMarkWords({ stopped: 0, waiting: 0, notConfirmed: 0, stayed: 1 })).toContain(`stays with the crew, ${AFTER}.`)
    expect(deletedMarkWords({ stopped: 0, waiting: 0, notConfirmed: 0, stayedPending: 1 })).toContain(`danger trees stay, ${AFTER}.`)
    expect(stoppedKindWords({ stopped: 0, waiting: 0, notConfirmed: 0, stayed: 2 }, 'Danger tree marks')).toContain(`stay with the crew, ${AFTER}:`)
  })

  it('the hand-over says it as decided, in its privacy line, and owner-data.md says it', () => {
    const doc = read('docs/crew-app-handoff.md')
    expect(doc).toContain('**Decided** (Nick, 2026-12-29, to the maps master): "ask at the import"')
    expect(doc).toContain('**Decided** (Nick, 2026-12-29, to the maps master): "the tree stays"')
    expect(doc).not.toContain('**Open:** marks brought in from a file')
    // The privacy line (§9), read as one line.
    expect(doc.replace(/\n> /g, ' ')).toContain('A danger tree you share stays with your crew even after your account is deleted, then without your name.')
    expect(doc.replace(/\n> /g, ' ')).toContain('marks you bring in from a file or link go only when you say so.')
    expect(read('docs/owner-data.md').replace(/\s+/g, ' ')).toContain('A danger tree they shared stays with the crew even after their account is deleted, then without their name')
    // §16 keeps to the join's terms (no account wording there).
    const s16 = doc.slice(doc.indexOf('## 16. '))
    expect(s16).not.toMatch(/account/i)
    expect(s16.replace(/\s+/g, ' ')).toContain('after the crew app has removed them too, then without their name')
  })
})
