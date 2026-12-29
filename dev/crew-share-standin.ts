/**
 * A STAND-IN for the crew app's `/crew-share.js` (docs/crew-app-handoff.md
 * §16), for the tests and for trying "Share with crew" on the dev server.
 * It is never in a build: nothing in src/ imports it, the dev server serves
 * it at /crew-share.js (build/crew-share-dev.ts, `apply: 'serve'`), and a
 * build that pulls in anything from dev/ fails (test/crew-share-build.test.ts
 * proves both builds are free of it).
 *
 * It keeps a made-up deployment in memory (or, on the dev server, in its own
 * localStorage key, CREW_STANDIN_KEY): a server's list of shared items, the
 * app's queue of things not sent yet, and a few made-up crew-mates' tracks.
 * Nothing real: no names, no places, no fires of anyone's.
 *
 * What it plays (`mode`):
 *   signal             everything is sent at once; the list comes from the server
 *   no-signal          shares wait; the list is the phone's copy with an old
 *                      "as of", and syncNote says to visit Home
 *   waiting-then-sent  shares wait, then are sent after `sendAfterMs`, with the
 *                      change event
 *   refuse             share() and remove() refuse with `refuseCode`
 *   not-on-a-crew      status says no, share refuses not-on-a-crew
 *   bodies-unavailable get() refuses ("gone") for every track
 *   never-answers      no call ever answers
 *   throws             every call throws at once
 *   nonsense           every answer is the wrong shape
 *   hostile            labels and tracks built to hurt: markup, reversed and
 *                      invisible text, huge strings, NaN, wrong types, getters
 *                      that throw, Proxies, 60,000 positions, a thousand items
 *   spin               as signal, but status(), waiting() and list() send the
 *                      change event from inside the call and again just before
 *                      each answer: a script that would make the page spin
 * Plus `changeCrewKey()`, `otherWaiting` (things saved in the crew app, like a
 * medical report, not yet sent: the Home count), `addCrewTrack()`,
 * `addCrewMark()`, and `dropWaiting()` (the app lets go of what it held
 * without sending it, as when the server refuses it later).
 *
 * Marks (§16.9, a proposal): status() says `kinds: ['track', 'mark']`,
 * `shareMany(items)` takes up to 100 at once with an outcome each, its list
 * gives a mark's `type`, a danger tree its `condition`, its `changes` (who,
 * when made, when stored) and whether this person may change it
 * (`canChange`: anyone on the crew), and a maker who left comes with
 * `by: { left: true }`. A change goes like an item, kind "change", sent once
 * under its id; the later-made of two changes stands, and when that can't be
 * told (no `waitedMs`), danger stands. Its "server" refuses a mark the way the
 * proposal says the crew app's would (exactly kind, type, markedAt and v:
 * nothing typed), up to 2,000 marks per person. `refuseWaiting(code)` plays
 * a share refused after it was queued; `crewMateMarks(id, state)` a
 * crew-mate changing a tree; `leave()` this person leaving the deployment
 * (their items stay).
 * `tracksOnly` plays a script of version 1 as first agreed: no `kinds`, no
 * `shareMany`, no marks in its list, and a mark refused as not valid.
 *
 * Self-contained (no imports), so the dev server can serve it as one plain
 * script.
 */

export type StandinMode =
  | 'signal'
  | 'no-signal'
  | 'waiting-then-sent'
  | 'refuse'
  | 'not-on-a-crew'
  | 'bodies-unavailable'
  | 'never-answers'
  | 'throws'
  | 'nonsense'
  | 'hostile'
  | 'spin'

export const STANDIN_MODES: readonly StandinMode[] = [
  'signal',
  'no-signal',
  'waiting-then-sent',
  'refuse',
  'not-on-a-crew',
  'bodies-unavailable',
  'never-answers',
  'throws',
  'nonsense',
  'hostile',
  'spin',
]

export const STANDIN_REFUSALS = ['unavailable', 'not-on-a-crew', 'too-big', 'not-allowed', 'gone', 'not-valid', 'full'] as const

/** The stand-in's own storage on the dev server. Never the map page's. */
export const CREW_STANDIN_KEY = 'carmanah-crew-standin'

interface Person {
  label: string
  key: string
}

interface ServerItem {
  id: string
  kind: string
  by: Person
  sharedAt: string
  madeAt: string
  geojson: unknown
}

export interface StandinChange {
  id: string
  state: 'danger' | 'safe'
  /** Who made it; null: no longer on the crew. */
  by: Person | null
  /** When it was made (stored less how long it waited), or null when that can't be told. */
  madeAt: string | null
  storedAt: string
}

interface Queued {
  id: string
  kind: string
  action: 'share' | 'remove'
  since: string
  item?: ServerItem
  /** Refused after it was queued: stays until remove(id). */
  refused?: { code: string; message: string }
  /** A change of a tree's condition, waiting to go. */
  change?: { item: string; state: 'danger' | 'safe'; waitedMs: number | null; by: Person }
}

export interface StandinState {
  mode: StandinMode
  /** A crew app whose script takes tracks only (no `kinds`): read when the bridge is made. */
  tracksOnly: boolean
  /** Crew-mates' marks in the made-up deployment (and hostile ones in mode hostile): on the dev page, and in tests that ask. */
  withMarks: boolean
  /** People (by key) no longer on the crew: their items stay, shown with `by: { left: true }`. */
  left: string[]
  /** Each danger tree's changes, by item id: only ever added to. */
  changes: Record<string, StandinChange[]>
  refuseCode: (typeof STANDIN_REFUSALS)[number]
  crewKey: string
  /** When the "server" was last reached. */
  reachedAt: string
  /** The person signed in on this phone. */
  me: Person
  items: ServerItem[]
  queue: Queued[]
  /** Things saved in the crew app, of other kinds, not sent yet. */
  otherWaiting: number
  sendAfterMs: number
}

export interface StandinOptions extends Partial<StandinState> {
  /** Keep the state in localStorage under CREW_STANDIN_KEY (the dev server). */
  persist?: boolean
  now?: () => number
  /** Where the change event goes. */
  target?: { dispatchEvent(e: Event): boolean } | null
}

const iso = (ms: number) => new Date(ms).toISOString()

/** A made-up walk: a wiggly line of `n` positions starting near (lon, lat). */
export function madeUpTrack(lon: number, lat: number, n: number, seed = 1): number[][] {
  const out: number[][] = []
  let x = lon
  let y = lat
  let a = seed
  for (let i = 0; i < n; i++) {
    a = (a * 9301 + 49297) % 233280
    const turn = (a / 233280 - 0.5) * 0.6
    x += 0.00012 * Math.cos(i / 40 + turn)
    y += 0.00008 * Math.sin(i / 55 + turn)
    out.push([Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5])
  }
  return out
}

function trackFeature(coords: number[][], startMs: number): unknown {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: {
      kind: 'track',
      startedAt: iso(startMs),
      endedAt: iso(startMs + coords.length * 5000),
      lengthM: coords.length * 11,
      pointCount: coords.length,
      v: 1,
    },
  }
}

/** A made-up mark: a point with a type and the time it was made. Nothing typed. */
export function markFeature(lon: number, lat: number, type: string, markedMs: number): unknown {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] },
    properties: { kind: 'mark', type, markedAt: iso(markedMs), v: 1 },
  }
}

/** Types whose marks stay with the crew until someone takes them off (§16.9): anyone on the crew may. */
export const STANDIN_STAYING = ['danger-tree']
const typeOf = (i: ServerItem) => ((i.geojson as { properties?: { type?: unknown } })?.properties?.type as string) ?? ''

const SEED_PEOPLE: Person[] = [
  { label: 'Crew-mate A (stand-in)', key: 'standin-person-a' },
  { label: 'Crew-mate B (stand-in)', key: 'standin-person-b' },
  { label: 'Crew-mate C (stand-in)', key: 'standin-person-c' },
]

/** Three made-up crew-mates near a made-up spot, one track each, and (`withMarks`) three made-up marks. */
function seedItems(now: number, withMarks = false): ServerItem[] {
  if (!withMarks) return seedTracks(SEED_PEOPLE, now)
  const people = SEED_PEOPLE
  const marks: ServerItem[] = [
    { by: people[0], type: 'hotspot', lon: -120.615, lat: 50.413 },
    { by: people[0], type: 'danger-tree', lon: -120.608, lat: 50.417 },
    { by: people[1], type: 'hotspot', lon: -120.601, lat: 50.419 },
  ].map((m, i) => ({
    id: `standin-mark-${i + 1}`,
    kind: 'mark',
    by: m.by,
    sharedAt: iso(now - (i + 1) * 1800_000),
    madeAt: iso(now - (i + 1) * 1800_000),
    geojson: markFeature(m.lon, m.lat, m.type, now - (i + 1) * 1800_000 - 120_000),
  }))
  return [...seedTracks(people, now), ...marks]
}

function seedTracks(people: Person[], now: number): ServerItem[] {
  return people.map((by, i) => ({
    id: `standin-seed-${i + 1}`,
    kind: 'track',
    by,
    sharedAt: iso(now - (i + 1) * 3600_000),
    madeAt: iso(now - (i + 1) * 3600_000 - 60_000),
    geojson: trackFeature(madeUpTrack(-120.62 + i * 0.01, 50.41 + i * 0.006, 300 + i * 120, i + 3), now - (i + 2) * 3600_000),
  }))
}

function defaults(now: number, withMarks: boolean): StandinState {
  return {
    mode: 'signal',
    tracksOnly: false,
    withMarks,
    left: [],
    changes: {},
    refuseCode: 'full',
    crewKey: 'standin-key-1',
    reachedAt: iso(now),
    me: { label: 'You (stand-in)', key: 'standin-me' },
    items: seedItems(now, withMarks),
    queue: [],
    otherWaiting: 0,
    sendAfterMs: 20_000,
  }
}

const ITEM_PROPS = ['kind', 'startedAt', 'endedAt', 'lengthM', 'pointCount', 'v']
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const keysAre = (o: unknown, keys: string[]) =>
  !!o && typeof o === 'object' && Object.keys(o).sort().join() === [...keys].sort().join()
const fiveDecimals = (v: number) => Math.round(v * 1e5) / 1e5 === v

/** Per person per deployment, as the crew app's server allows (docs/crew-app-handoff.md §16.3). */
export const STANDIN_MAX_SHARED = 100
export const STANDIN_MAX_TOTAL_BYTES = 20_000_000
/** Marks per person per deployment, the crew app's working number (§16.9): counted apart from tracks. */
export const STANDIN_MAX_MARKS = 2000
/** Items in one shareMany(). */
export const STANDIN_BATCH_MAX = 100

const MARK_PROPS = ['kind', 'type', 'markedAt', 'v']
const SYMBOL_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** What the proposal says the crew app's server refuses of a mark, whole (§16.9). */
function markCheck(it: Record<string, unknown>, now: number): { code: string; message: string } | null {
  const notValid = (why: string) => ({ code: 'not-valid', message: `Stand-in server: ${why}.` })
  const gj = it.geojson as Record<string, unknown>
  if (!keysAre(gj, ['geometry', 'properties', 'type']) || gj.type !== 'Feature') return notValid('not one Feature of type, geometry and properties')
  const geom = gj.geometry as Record<string, unknown>
  if (!keysAre(geom, ['coordinates', 'type']) || geom.type !== 'Point') return notValid('not a Point')
  const p = geom.coordinates
  if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) return notValid('a position is not [lon, lat]')
  if (p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90 || !fiveDecimals(p[0]) || !fiveDecimals(p[1]))
    return notValid('a longitude or latitude out of range, or with more than 5 decimals')
  const props = gj.properties as Record<string, unknown>
  // Nothing typed: a name or a note, even an empty one, is refused whole.
  if (!keysAre(props, MARK_PROPS)) return notValid('properties other than kind, type, markedAt and v')
  if (props.kind !== 'mark' || props.v !== 1) return notValid('kind or v')
  const type = props.type
  if (typeof type !== 'string' || !SYMBOL_KEY.test(type) || type.length < 2 || type.length > 64) return notValid('a type that is not one of the join’s')
  const times = [props.markedAt, it.madeAt]
  if (!times.every((t) => typeof t === 'string' && ISO_MS.test(t))) return notValid('a time not in ISO form with milliseconds and Z')
  if (times.map((t) => Date.parse(t as string)).some((t) => t < Date.UTC(2020, 0, 1) || t > now + 24 * 3600_000)) return notValid('a time before 2020 or more than a day ahead')
  return null
}

/**
 * What the crew app's server refuses, whole, with words that say what is
 * wrong (agreed with the Carmanah App master, 2026-12-27). The stand-in
 * plays it so the tests hold the page to it.
 */
function serverCheck(item: unknown, now: number): { code: string; message: string } | null {
  const notValid = (why: string) => ({ code: 'not-valid', message: `Stand-in server: ${why}.` })
  const it = item as Record<string, unknown>
  if (!keysAre(it, ['geojson', 'id', 'kind', 'madeAt'])) return notValid('fields other than id, kind, madeAt, geojson')
  if (typeof it.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(it.id)) return notValid('the id is not 8 to 64 letters, digits, dashes or underscores')
  if (it.kind === 'mark') return markCheck(it, now)
  if (it.kind !== 'track') return notValid('not a track')
  const gj = it.geojson as Record<string, unknown>
  if (!keysAre(gj, ['geometry', 'properties', 'type']) || gj.type !== 'Feature') return notValid('not one Feature of type, geometry and properties')
  const geom = gj.geometry as { type?: unknown; coordinates?: unknown }
  const props = gj.properties as Record<string, unknown>
  if (!keysAre(props, ITEM_PROPS)) return notValid('properties other than the six')
  const lines =
    geom?.type === 'LineString' ? [geom.coordinates] : geom?.type === 'MultiLineString' && Array.isArray(geom.coordinates) ? geom.coordinates : null
  if (!lines || !lines.length) return notValid('not a LineString or MultiLineString')
  let positions = 0
  for (const line of lines) {
    if (!Array.isArray(line) || line.length < 2) return notValid('a line with fewer than 2 positions')
    for (const p of line) {
      if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3) || !p.every((v) => typeof v === 'number' && Number.isFinite(v)))
        return notValid('a position is not [lon, lat] or [lon, lat, height]')
      if (p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90 || !fiveDecimals(p[0]) || !fiveDecimals(p[1]))
        return notValid('a longitude or latitude out of range, or with more than 5 decimals')
      if (p.length === 3 && (p[2] < -500 || p[2] > 9000)) return notValid('a height outside -500 to 9,000 m')
      positions++
    }
  }
  if (positions > 50_000) return { code: 'too-big', message: 'Stand-in server: more than 50,000 positions.' }
  const times = [props.startedAt, props.endedAt, it.madeAt]
  if (!times.every((t) => typeof t === 'string' && ISO_MS.test(t))) return notValid('a time not in ISO form with milliseconds and Z')
  const [start, end, made] = times.map((t) => Date.parse(t as string))
  if ([start, end, made].some((t) => t < Date.UTC(2020, 0, 1) || t > now + 24 * 3600_000)) return notValid('a time before 2020 or more than a day ahead')
  if (end < start) return notValid('it ends before it starts')
  if (props.kind !== 'track' || props.v !== 1) return notValid('kind or v')
  if (typeof props.lengthM !== 'number' || props.lengthM < 0 || props.lengthM > 10_000_000) return notValid('a length outside 0 to 10,000 km')
  if (props.pointCount !== positions) return notValid('pointCount is not the positions sent')
  if (new TextEncoder().encode(JSON.stringify(gj)).length > 1_000_000) return { code: 'too-big', message: 'Stand-in server: more than 1 MB.' }
  return null
}

/** Labels and tracks built to hurt the page. */
function hostileList(now: number, withMarks: boolean): unknown {
  const evil = [
    '<img src=x onerror="alert(1)">',
    '\u202eKCART\u202c reversed',
    'A'.repeat(5000),
    'Bell\u0007\u0000 and\nnew line',
    '__proto__',
    '\u200b\u200b\u200b',
    'Crew-mate 🔥 with a fine name',
  ]
  const items: unknown[] = evil.map((label, i) => ({
    id: `hostile-${i}`,
    kind: 'track',
    by: { label, key: `hostile-key-${i}`, me: false },
    sharedAt: iso(now - i * 60_000),
    madeAt: 'not a date',
    state: 'sent',
  }))
  items.push(
    { id: 'has space', kind: 'track', by: { label: 'x', key: 'k' } },
    { id: 'no-by', kind: 'track' },
    { id: 'hostile-0', kind: 'track', by: { label: 'duplicate id', key: 'k' } },
    null,
    42,
    'a string',
    { id: 'getter', kind: 'track', get by() { throw new Error('boom') } },
    new Proxy({}, { get() { throw new Error('proxy') }, ownKeys() { throw new Error('proxy') }, getOwnPropertyDescriptor() { throw new Error('proxy') } }),
  )
  // Marks built to hurt: a header's symbol that isn't a key, and bodies of every wrong shape (hostileMarkBody).
  for (let i = 0; i < (withMarks ? 8 : 0); i++)
    items.push({
      id: `hostile-mark-${i}`,
      kind: 'mark',
      type: ['hotspot', '<script>', 'constructor', '__proto__', 42, 'danger-tree', '', 'x'.repeat(500)][i],
      by: { label: evil[i % evil.length], key: `hostile-mark-key-${i}`, me: false },
      sharedAt: iso(now - i * 60_000),
      madeAt: iso(now),
      state: 'sent',
    })
  for (let i = 0; i < 1100; i++) items.push({ id: `many-${i}`, kind: 'pin', by: { label: 'Many', key: 'many' }, sharedAt: iso(now) })
  return { asOf: 'yesterday', fromServer: 'yes', crewKey: { not: 'text' }, items }
}

function hostileMarkBody(id: string): unknown {
  const n = Number(id.split('-')[2]) || 0
  const point = { type: 'Point', coordinates: [-120.61, 50.41] }
  const bodies: unknown[] = [
    // Readable, with words built to hurt: shown as text, cleaned, cut.
    {
      id,
      kind: 'mark',
      geojson: {
        type: 'Feature',
        geometry: point,
        properties: {
          kind: 'mark',
          type: 'hotspot',
          name: '<img src=x onerror="alert(1)"> \u202eKCART\u202c',
          notes: `<b>bold?</b> never to be read`,
          markedAt: 'yesterday',
          v: 1,
          extra: 'never read',
        },
      },
    },
    { id, kind: 'mark', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [NaN, 1] } } },
    { id, kind: 'mark', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: ['-120.6', '50.4'] } } },
    { id, kind: 'mark', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [[-120, 50], [-120.1, 50]] } } },
    { id, kind: 'mark', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120, 200] } } },
    { id, kind: 'mark', geojson: { type: 'Feature', get geometry() { throw new Error('getter') } } },
    { id, kind: 'track', geojson: { type: 'Feature', geometry: point } },
    { id, kind: 'mark', geojson: { type: 'Feature', geometry: point, properties: { type: { toString: () => 'hotspot' }, name: 42, notes: ['a'] } } },
  ]
  return bodies[n % bodies.length]
}

function hostileBody(id: string): unknown {
  if (id.startsWith('hostile-mark-')) return hostileMarkBody(id)
  const n = Number(id.split('-')[1]) || 0
  const bodies: unknown[] = [
    { id, kind: 'track', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [[NaN, 1], [2, 3]] } } },
    { id, kind: 'track', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [['-120.6', '50.4'], [-120.59, 50.41]] } } },
    { id, kind: 'track', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: madeUpTrack(-120.6, 50.4, 60_000) } } },
    { id, kind: 'track', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120, 50] } } },
    { id, kind: 'track', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [[-120, 200], [-120, 50]] } } },
    { id, kind: 'track', geojson: { type: 'Feature', get geometry() { throw new Error('getter') } } },
    // Readable, with extra properties that must not be used: drawn, nothing else.
    {
      id,
      kind: 'track',
      geojson: {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[-120.6, 50.4], [-120.59, 50.41]] },
        properties: { name: '<b>secret</b>', notes: 'should never be read' },
      },
    },
  ]
  return bodies[n % bodies.length]
}

export interface Standin {
  /** What the crew app's script defines as window.carmanahCrew. */
  bridge: Record<string, unknown> & { version: 1 }
  state: StandinState
  calls: string[]
  setMode(mode: StandinMode): void
  changeCrewKey(): void
  /** A crew-mate shares a track. */
  addCrewTrack(label?: string, positions?: number): string
  /** A crew-mate shares a mark. */
  addCrewMark(label?: string, type?: string): string
  /** What waits in the app is refused by its server: each share stays in waiting() with the refusal until remove(id). */
  refuseWaiting(code?: string, message?: string): void
  /** A crew-mate changes a tree's condition, stored at once. */
  crewMateMarks(id: string, state: 'danger' | 'safe', label?: string): void
  /** This person leaves the deployment: another crewKey for them; their items stay for the crew, maker shown as left. */
  leave(): void
  /** Send what is waiting (what waiting-then-sent does after its time). */
  sendWaiting(): void
  /** Let go of what is waiting without sending it (the server refused it later, or the app was reset). */
  dropWaiting(): void
}

export function createCrewStandin(options: StandinOptions = {}): Standin {
  const now = options.now ?? (() => Date.now())
  const target = options.target === undefined ? (typeof window === 'undefined' ? null : window) : options.target
  const { persist, now: _n, target: _t, ...given } = options
  void _n
  void _t
  let stored: Partial<StandinState> = {}
  if (persist) {
    try {
      stored = JSON.parse(localStorage.getItem(CREW_STANDIN_KEY) ?? '{}') as Partial<StandinState>
    } catch {
      stored = {}
    }
  }
  const withMarks = given.withMarks ?? stored.withMarks ?? !!persist
  const state: StandinState = { ...defaults(now(), withMarks), ...stored, ...given }
  const calls: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null

  /** Who may change a tree's condition: anyone on the crew, for as long as they may share. */
  const canChange = (i: ServerItem) => i.kind === 'mark' && STANDIN_STAYING.includes(typeOf(i)) && state.mode !== 'not-on-a-crew' && !state.left.includes(state.me.key)
  /**
   * The change that stands: the later-made one; when that can't be told (a
   * change whose making time isn't known, stored after the newest known one),
   * the latest-stored danger change, or none (then danger).
   */
  const standingChange = (id: string): StandinChange | null => {
    const all = state.changes[id] ?? []
    if (!all.length) return null
    const known = all.filter((c) => c.madeAt !== null)
    const newestKnown = known.reduce((m, c) => (Date.parse(c.storedAt) > m ? Date.parse(c.storedAt) : m), -Infinity)
    if (known.length !== all.length && all.some((c) => c.madeAt === null && Date.parse(c.storedAt) >= newestKnown))
      return [...all].reverse().find((c) => c.state === 'danger') ?? null
    return known.reduce((a, b) => (Date.parse(b.madeAt!) >= Date.parse(a.madeAt!) ? b : a))
  }
  /** The state the crew sees: the standing change's; danger with none. */
  const conditionOf = (id: string): 'danger' | 'safe' => standingChange(id)?.state ?? 'danger'
  /** A tree's changes as the list gives them: in the order stored, but the standing one last (§16.9: the last stands). */
  const changesListed = (id: string): StandinChange[] => {
    const all = state.changes[id] ?? []
    const stands = standingChange(id)
    return stands ? [...all.filter((c) => c !== stands), stands] : all
  }
  const storeChange = (changeId: string, item: string, to: 'danger' | 'safe', by: Person, waitedMs: number | null, sinceMs: number) => {
    const storedAt = now()
    state.changes = {
      ...state.changes,
      [item]: [...(state.changes[item] ?? []), { id: changeId, state: to, by, madeAt: waitedMs === null ? null : iso(sinceMs - waitedMs), storedAt: iso(storedAt) }],
    }
  }
  /** A change of a tree's condition, as the crew app's server takes it: refused whole, or stored (queued with no signal). */
  const changeOne = (it: Record<string, unknown>): unknown => {
    if (!keysAre(it, ['id', 'item', 'kind', 'state', 'waitedMs'])) return refuse('not-valid', 'Stand-in server: a change other than id, kind, item, state and waitedMs.')
    if (typeof it.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(it.id)) return refuse('not-valid', 'Stand-in server: a change id that is not one.')
    if (it.state !== 'danger' && it.state !== 'safe') return refuse('not-valid', 'Stand-in server: a state that is not danger or safe.')
    const w = it.waitedMs
    if (w !== null && !(typeof w === 'number' && Number.isFinite(w) && w >= 0)) return refuse('not-valid', 'Stand-in server: waitedMs is not a time or null.')
    const tree = state.items.find((i) => i.id === it.item)
    if (!tree || typeOf(tree) !== 'danger-tree') return refuse('gone', 'Stand-in: no such danger tree.')
    if (!canChange(tree)) return refuse('not-allowed', 'Stand-in: you can’t change this tree.')
    // Sent once: the same change id again changes nothing and answers the same.
    if (Object.values(state.changes).some((list) => list.some((c) => c.id === it.id))) return { id: it.id, state: 'sent' }
    if (sends()) {
      storeChange(it.id, it.item as string, it.state, state.me, w as number | null, now())
      changed()
      return { id: it.id, state: 'sent' }
    }
    queue({ id: it.id, kind: 'change', action: 'share', since: iso(now()), change: { item: it.item as string, state: it.state, waitedMs: w as number | null, by: state.me } })
    return { id: it.id, state: 'waiting' }
  }
  const save = () => {
    if (persist) localStorage.setItem(CREW_STANDIN_KEY, JSON.stringify(state))
  }
  const changed = () => {
    save()
    try {
      target?.dispatchEvent(new Event('carmanahcrewchange'))
    } catch {
      // no window
    }
  }
  const refuse = (code: string, message: string) => Promise.reject({ code, message })
  const sendWaiting = () => {
    for (const q of state.queue) {
      if (q.change) {
        if (!q.refused) storeChange(q.id, q.change.item, q.change.state, q.change.by, q.change.waitedMs, Date.parse(q.since))
        continue
      }
      if (q.action === 'share' && q.item) state.items = [...state.items.filter((i) => i.id !== q.id), q.item]
      if (q.action === 'remove') state.items = state.items.filter((i) => i.id !== q.id)
    }
    state.queue = []
    state.reachedAt = iso(now())
    changed()
  }
  const queue = (q: Queued) => {
    state.queue = [...state.queue.filter((e) => e.id !== q.id), q]
    save()
    if (state.mode === 'waiting-then-sent' && !timer) {
      timer = setTimeout(() => {
        timer = null
        sendWaiting()
      }, state.sendAfterMs)
    }
  }
  /** Shares and removals go at once. */
  const sends = () => state.mode === 'signal' || state.mode === 'spin'
  /** The app reaches the server (on its own time in waiting-then-sent): its list is the server's. */
  const online = () => sends() || state.mode === 'waiting-then-sent'

  /** Every call goes through here, so the modes that break calls break them all. */
  const call = <T>(name: string, answer: () => T | Promise<T>): Promise<T> => {
    calls.push(name)
    if (state.mode === 'never-answers') return new Promise<T>(() => {})
    if (state.mode === 'throws') throw new Error(`stand-in ${name} threw`)
    if (state.mode === 'nonsense') return Promise.resolve({ nonsense: true, items: 'no' } as unknown as T)
    if (state.mode === 'spin' && (name === 'status' || name === 'waiting' || name === 'list')) {
      // From inside the call, then again just before the answer.
      changed()
      return Promise.resolve().then(() => {
        changed()
        return answer()
      })
    }
    try {
      return Promise.resolve(answer())
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /** One item, as the crew app's server takes it: refused whole, or taken (sent with signal, else queued). */
  const shareOne = (item: unknown): unknown => {
    if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
    if (state.mode === 'not-on-a-crew') return refuse('not-on-a-crew', 'You aren’t on a deployment right now (stand-in).')
    // A script of version 1 as first agreed takes tracks only.
    if (state.tracksOnly && (item as { kind?: unknown })?.kind !== 'track') return refuse('not-valid', 'Stand-in server: not a track.')
    if ((item as { kind?: unknown })?.kind === 'change') return changeOne(item as Record<string, unknown>)
    const bad = serverCheck(item, now())
    if (bad) return refuse(bad.code, bad.message)
    const it = item as { id: string; kind: string; madeAt: string; geojson: unknown }
    const all = [...state.items.filter((i) => i.by.key === state.me.key), ...state.queue.filter((q) => q.action === 'share' && q.item).map((q) => q.item!)]
    // Tracks and marks are counted apart (§16.9, proposed).
    const mine = all.filter((i) => (i.kind === 'mark') === (it.kind === 'mark'))
    const isNew = !all.some((i) => i.id === it.id)
    if (it.kind === 'mark' && isNew && mine.length >= STANDIN_MAX_MARKS)
      return refuse('full', `You already share ${STANDIN_MAX_MARKS} marks on this deployment (stand-in).`)
    if (it.kind !== 'mark' && isNew && mine.length >= STANDIN_MAX_SHARED)
      return refuse('full', `You already share ${STANDIN_MAX_SHARED} tracks on this deployment (stand-in).`)
    if (it.kind !== 'mark' && isNew && mine.reduce((n, i) => n + JSON.stringify(i.geojson).length, 0) + JSON.stringify(it.geojson).length > STANDIN_MAX_TOTAL_BYTES)
      return refuse('full', 'You already share 20 MB of tracks on this deployment (stand-in).')
    const shared: ServerItem = { id: it.id, kind: it.kind, by: state.me, sharedAt: iso(now()), madeAt: it.madeAt, geojson: it.geojson }
    // The same id twice is one item.
    if (state.items.some((i) => i.id === it.id)) return { id: it.id, state: 'sent' }
    if (sends()) {
      state.items = [...state.items, shared]
      changed()
      return { id: it.id, state: 'sent' }
    }
    queue({ id: it.id, kind: it.kind, action: 'share', since: iso(now()), item: shared })
    return { id: it.id, state: 'waiting' }
  }

  const bridge = {
    version: 1 as const,
    status: () =>
      call('status', () => ({
        canShare: state.mode !== 'not-on-a-crew',
        why: state.mode === 'not-on-a-crew' ? 'You aren’t on a deployment right now (stand-in).' : undefined,
        audience: 'everyone on K00000 (stand-in)',
        crewKey: state.crewKey,
        asOf: online() ? iso(now()) : state.reachedAt,
        appWaiting: state.queue.length + state.otherWaiting,
        syncNote: online() ? undefined : 'The crew app sends these next time you open Home with signal (stand-in).',
        // What this script takes (§16.9); a script of version 1 as first agreed says nothing.
        ...(state.tracksOnly ? {} : { kinds: ['track', 'mark'] }),
      })),
    share: (item: unknown) => call('share', () => shareOne(item)),
    list: () =>
      call('list', () => {
        if (state.mode === 'hostile') return hostileList(now(), state.withMarks)
        const mine = state.queue
          .filter((q) => q.action === 'share' && q.item)
          .map((q) => ({ ...q.item!, state: 'waiting' }))
        // A mark's entry carries its type and whether this person may take it off (§16.9); a script of version 1 lists no marks.
        const typeOfItem = (i: ServerItem) => (i.kind === 'mark' ? { type: typeOf(i) } : {})
        const shown = (i: ServerItem) => !state.tracksOnly || i.kind === 'track'
        const by = (i: ServerItem) =>
          state.left.includes(i.by.key) ? { left: true } : { label: i.by.label, key: i.by.key, me: i.by.key === state.me.key }
        return {
          asOf: online() ? iso(now()) : state.reachedAt,
          fromServer: online(),
          crewKey: state.crewKey,
          items: [
            ...state.items.filter(shown).map((i) => ({
              id: i.id,
              kind: i.kind,
              ...typeOfItem(i),
              ...(i.kind === 'mark' && STANDIN_STAYING.includes(typeOf(i))
                ? {
                    condition: conditionOf(i.id),
                    canChange: canChange(i),
                    changes: changesListed(i.id).map((c) => ({
                      state: c.state,
                      by: c.by && !state.left.includes(c.by.key) ? { label: c.by.label } : { left: true },
                      madeAt: c.madeAt,
                      storedAt: c.storedAt,
                    })),
                  }
                : {}),
              by: by(i),
              sharedAt: i.sharedAt,
              madeAt: i.madeAt,
              state: 'sent',
            })),
            ...mine.filter(shown).map((i) => ({ id: i.id, kind: i.kind, ...typeOfItem(i), by: { ...i.by, me: true }, sharedAt: i.sharedAt, madeAt: i.madeAt, state: 'waiting' })),
          ],
        }
      }),
    get: (id: unknown) =>
      call('get', () => {
        if (state.mode === 'hostile') return hostileBody(String(id))
        if (state.mode === 'bodies-unavailable') return refuse('gone', 'Stand-in: that track isn’t on the phone yet.')
        const item = state.items.find((i) => i.id === id && (!state.tracksOnly || i.kind === 'track'))
        if (!item) return refuse('gone', 'Stand-in: no such item.')
        return { id: item.id, kind: item.kind, geojson: item.geojson }
      }),
    remove: (id: unknown) =>
      call('remove', () => {
        if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
        const item = state.items.find((i) => i.id === id)
        const queued = state.queue.find((q) => q.id === id && q.action === 'share')
        if (!item && !queued) return refuse('gone', 'Stand-in: that isn’t shared.')
        // Only its maker takes an item off; a tree's condition is changed, never taken off by others.
        if (item && item.by.key !== state.me.key) return refuse('not-allowed', 'Stand-in: only its maker can take this off.')
        if (queued) {
          // Never sent: taken off the queue.
          state.queue = state.queue.filter((q) => q !== queued)
          save()
          return { id: String(id), state: 'removed' }
        }
        if (sends()) {
          state.items = state.items.filter((i) => i.id !== id)
          changed()
          return { id: String(id), state: 'removed' }
        }
        queue({ id: String(id), kind: item?.kind ?? 'track', action: 'remove', since: iso(now()) })
        return { id: String(id), state: 'waiting' }
      }),
    waiting: () =>
      call('waiting', () => state.queue.map(({ id, kind, action, since, refused }) => ({ id, kind, action, since, ...(refused ? { refused } : {}) }))),
  } as Record<string, unknown> & { version: 1 }
  // Up to 100 items, each with its own outcome; a limit takes those that fit and refuses the rest, item by item.
  if (!state.tracksOnly)
    bridge.shareMany = (items: unknown) =>
      call('shareMany', () => {
        if (!Array.isArray(items) || items.length > STANDIN_BATCH_MAX) return refuse('not-valid', 'Stand-in server: not a list of up to 100 items.')
        if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
        if (state.mode === 'not-on-a-crew') return refuse('not-on-a-crew', 'You aren’t on a deployment right now (stand-in).')
        return Promise.all(
          items.map((item) =>
            Promise.resolve()
              .then(() => shareOne(item))
              .then(
                (answer) => answer,
                (refusal: { code: string; message: string }) => ({ id: (item as { id?: unknown })?.id, refused: refusal }),
              ),
          ),
        )
      })
  // What the script takes (§16.9): a script of version 1 as first agreed says nothing, and takes tracks.
  if (!state.tracksOnly) bridge.kinds = ['track', 'mark']

  return {
    bridge,
    state,
    calls,
    setMode(mode) {
      state.mode = mode
      changed()
    },
    changeCrewKey() {
      state.crewKey = `standin-key-${Number(state.crewKey.split('-').pop() ?? 0) + 1}`
      state.items = seedItems(now(), state.withMarks).slice(0, 1)
      changed()
    },
    addCrewTrack(label = 'Crew-mate D (stand-in)', positions = 400) {
      const id = `standin-${now().toString(36)}-${state.items.length}`
      state.items = [
        ...state.items,
        {
          id,
          kind: 'track',
          by: { label, key: `standin-${label}` },
          sharedAt: iso(now()),
          madeAt: iso(now()),
          geojson: trackFeature(madeUpTrack(-120.6 + Math.random() * 0.03, 50.4 + Math.random() * 0.02, positions, state.items.length + 7), now() - 3600_000),
        },
      ]
      changed()
      return id
    },
    addCrewMark(label = 'Crew-mate D (stand-in)', type = 'hotspot') {
      const id = `standin-mark-${now().toString(36)}-${state.items.length}`
      state.items = [
        ...state.items,
        {
          id,
          kind: 'mark',
          by: { label, key: `standin-${label}` },
          sharedAt: iso(now()),
          madeAt: iso(now()),
          geojson: markFeature(-120.6 + Math.random() * 0.03, 50.4 + Math.random() * 0.02, type, now() - 60_000),
        },
      ]
      changed()
      return id
    },
    refuseWaiting(code = 'full', message = 'The crew app has no room for more marks on this deployment (stand-in).') {
      state.queue = state.queue.map((q) => (q.action === 'share' ? { ...q, refused: { code, message } } : q))
      changed()
    },
    crewMateMarks(id, to, label = 'Crew-mate B (stand-in)') {
      storeChange(`standin-change-${now().toString(36)}-${Object.keys(state.changes).length}`, id, to, { label, key: `standin-${label}` }, 0, now())
      changed()
    },
    leave() {
      state.left = [...state.left, state.me.key]
      state.crewKey = `standin-key-left-${now()}`
      changed()
    },
    sendWaiting,
    dropWaiting() {
      state.queue = []
      changed()
    },
  }
}

/** Put the stand-in on the page as the crew app's script would: window.carmanahCrew. */
export function installCrewStandin(win: Window & Record<string, unknown>, options: StandinOptions = {}): Standin {
  const standin = createCrewStandin({ target: win, ...options })
  win.carmanahCrew = standin.bridge
  win.carmanahCrewStandin = standin
  return standin
}
