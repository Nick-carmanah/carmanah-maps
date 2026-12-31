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
 * (`canChange`: anyone on the crew), and a maker whose name is no longer
 * available at all comes with `by: { left: true }` (someone who has only
 * left the crew keeps their name). A change goes like an item, kind "change", sent once
 * under its id; the script adds the time it sat in its own queue to the
 * page's `waitedMs`; the later-made of two changes stands, a danger of
 * unknown age counts as made when it arrives, and a safe of unknown age
 * stands only when no danger change is stored for that tree. `changes` come
 * in that order, the last one standing. Its "server" refuses a mark the way
 * the proposal says the crew app's would (exactly kind, type, markedAt and v:
 * nothing typed; a type from its own table, STANDIN_MARK_TYPES, listed in
 * status() as `markTypes`), up to 2,000 marks per person; a mark naming the
 * version it `replaces` takes that one off as it is stored.
 * `refuseWaiting(code)` plays a share refused after it was queued;
 * `crewMateMarks(id, state)` a crew-mate changing a tree; `leave()` this
 * person leaving the deployment (their items stay, with their name);
 * `forgetName()` their name no longer available at all.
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
  /** A mark's new version: the id of the version it replaced (§16.9 `replaces`). */
  replaces?: string
  /** Where it stands in the order the "server" stored things, oldest first: given as it is first listed, never changed. */
  seq?: number
  /**
   * The deployment it is kept for (the stand-in's own note, never the item's `crewKey` field, which is taken off): listed,
   * got, changed or removed there only (none: kept before the stand-in kept them apart).
   */
  deployment?: string
}

export interface StandinChange {
  id: string
  state: 'danger' | 'safe'
  /** Who made it. */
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
  /** A mark's new version: the one it takes off as it is stored. */
  replaces?: string
  /** A mark's held version: the stored version it rests on (the live one of the mark when it was held), if any. */
  base?: string
  /** A held remove of a mark (§16.9 item 6): decided when it goes, as things stand then. */
  takeOff?: { chain: string; asked: string; held: { type: string; base?: string } | null }
  /** The deployment it was taken for (§16.9 item 10): it goes there only, however late. */
  crewKey?: string
}

export interface StandinState {
  mode: StandinMode
  /** A crew app whose script takes tracks only (no `kinds`): read when the bridge is made. */
  tracksOnly: boolean
  /**
   * A script that doesn't take `crewKey` on writes yet (§16.9 item 10): it ignores the field (taking it off) and checks
   * nothing. Otherwise (and never with tracksOnly) every write must name the deployment it is for.
   */
  ignoresCrewKey: boolean
  /** Crew-mates' marks in the made-up deployment (and hostile ones in mode hostile): on the dev page, and in tests that ask. */
  withMarks: boolean
  /** People (by key) whose name is no longer available at all: their items stay, shown with `by: { left: true }`. */
  nameGone: string[]
  /** The mark types this script takes (`markTypes` in status()): its table, or fewer to play an older script. */
  markTypes: string[]
  /** Each version of this person's marks on this deployment, by id: the mark it is a version of (the first version's id). */
  chains: Record<string, string>
  /** Marks whose every version is no longer shared (stopped, cleared): `replaces` naming one is refused `nothing-to-replace`. */
  stoppedChains: string[]
  /** Every version of this person's marks ever stored (live now or not). */
  stored: string[]
  /** What each version of a mark named when it was taken (`replaces`), by id. */
  named: Record<string, string>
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
  /** Entries in one page of list() (§16.9 item 9): 500 here, the stand-in's own choice (the page reads up to 1,000). */
  pageSize: number
  /** The last place in the stored order given out (ServerItem.seq). */
  storedSeq: number
  /** A script that lists marks the old way: their entries without bodies. */
  oldList: boolean
  /** The page of a run (1, 2, …) that fails, to play a run broken half way; 0: none. */
  breakAtPage: number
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

/** Types whose marks stay with the crew (§16.9): anyone on the crew can mark one safe; only its maker takes one off. */
export const STANDIN_STAYING = ['danger-tree']

/**
 * The crew app's own copy of the join's mark types (§16.9): it refuses any
 * key not on it. Written out, not imported: the type list binds both sides,
 * and test/crew-share-kinds-safety.test.ts holds the two copies equal.
 */
export const STANDIN_MARK_TYPES: readonly string[] = [
  'hotspot', 'spot-fire', 'fire-origin', 'smoke', 'ash-pit', 'hazard', 'wasp-nest', 'danger-tree', 'power-line', 'downed-line',
  'propane-tank', 'hazmat', 'steep-ground', 'washout', 'bear', 'aerial-hazard', 'bridge', 'culvert', 'gate', 'locked-gate',
  'road-closed', 'checkpoint', 'turnaround', 'no-turnaround', 'parking', 'stream-crossing', 'boat-launch', 'water', 'pump',
  'water-tank', 'hydrant', 'sprinkler', 'hose-lay', 'dip-site', 'camp', 'staging', 'drop-point', 'helispot', 'safety-zone',
  'lookout', 'command-post', 'fuel-cache', 'equipment-cache', 'heavy-equipment', 'water-tender', 'crew', 'radio-tower',
  'cell-signal', 'no-signal', 'weather-station', 'weather-unit', 'rain-gauge', 'medical', 'hospital', 'medevac', 'structure',
  'cabin', 'beehive', 'livestock', 'power-site', 'cultural-site', 'log-deck', 'photo-point', 'note', 'sample-plot', 'question',
]
/** Changes one tree takes before `full`. */
export const STANDIN_MAX_CHANGES = 50
/** A waiting time past this is not known. */
const WAITED_MAX_MS = 30 * 24 * 3600_000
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
    ignoresCrewKey: false,
    withMarks,
    nameGone: [],
    markTypes: [...STANDIN_MARK_TYPES],
    chains: {},
    stoppedChains: [],
    stored: [],
    named: {},
    changes: {},
    refuseCode: 'full',
    crewKey: 'standin-key-1',
    reachedAt: iso(now),
    me: { label: 'You (stand-in)', key: 'standin-me' },
    items: seedItems(now, withMarks),
    queue: [],
    otherWaiting: 0,
    sendAfterMs: 20_000,
    pageSize: 500,
    storedSeq: 0,
    oldList: false,
    breakAtPage: 0,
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
function markCheck(it: Record<string, unknown>, now: number, taken: readonly string[]): { code: string; message: string } | null {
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
  if (!STANDIN_MARK_TYPES.includes(type)) return notValid(`a type that is not on the join’s list (${type})`)
  if (!taken.includes(type)) return notValid(`a type this crew app doesn’t take yet (${type})`)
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
function serverCheck(item: unknown, now: number, taken: readonly string[]): { code: string; message: string } | null {
  const notValid = (why: string) => ({ code: 'not-valid', message: `Stand-in server: ${why}.` })
  const it = item as Record<string, unknown>
  // A mark may name the version it replaces (an id only); a track's item is as first agreed.
  const replacing = it && typeof it === 'object' && it.kind === 'mark' && 'replaces' in it
  if (!keysAre(it, ['geojson', 'id', 'kind', 'madeAt', ...(replacing ? ['replaces'] : [])])) return notValid('fields other than id, kind, madeAt, geojson (and a mark’s replaces)')
  if (typeof it.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(it.id)) return notValid('the id is not 8 to 64 letters, digits, dashes or underscores')
  if (replacing && (typeof it.replaces !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(it.replaces))) return notValid('replaces is not an id')
  if (it.kind === 'mark') return markCheck(it, now, taken)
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
      // Whole in the list (§16.9 item 9): bodies of every wrong shape.
      geojson: (hostileMarkBody(`hostile-mark-${i}`) as { geojson?: unknown }).geojson,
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
  /** Each held take-off of a mark is refused when it is carried out: it stays in waiting() with the refusal until remove(id). */
  refuseWaitingRemoves(code?: string, message?: string): void
  /** A crew-mate changes a tree's condition, stored at once. */
  crewMateMarks(id: string, state: 'danger' | 'safe', label?: string): void
  /** A crew-mate moves one of their marks: a new version (a new id, stored now, naming the old in `replaces`) takes the old one's place. */
  crewMateMoves(id: string): string
  /** This person leaves the deployment: another crewKey for them; their items stay for the crew, with their name. */
  leave(): void
  /** This person's name (or `key`'s) is no longer available at all: shown as `by: { left: true }`. */
  forgetName(key?: string): void
  /** Send what is waiting (what waiting-then-sent does after its time). */
  sendWaiting(): void
  /** Let go of what is waiting without sending it (the server refused it later, or the app was reset). */
  dropWaiting(): void
  /** Every shared version of this person's mark (by any of its ids) is cleared on the crew's side: no longer shared. */
  clearMark(id: string): void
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
  // Each item kept for one deployment (§16.9 item 10): the seeds for the one held at the start.
  state.items = state.items.map((i) => (i.deployment ? i : { ...i, deployment: state.crewKey }))
  /** Kept (or queued) for the deployment held now. */
  const here = (i: { deployment?: string; crewKey?: string }) => {
    const of = i.deployment ?? i.crewKey
    return !of || of === state.crewKey
  }
  const calls: string[] = []
  /** Runs of list() under way, by the `next` handed out: what each asked for, its deployment and origin, and where it is. */
  const runs = new Map<string, { crewKey: string; fromServer: boolean; kinds: unknown; markTypes: unknown; after: number; page: number }>()
  let runCount = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  /** Who may change a tree's condition: anyone on the crew, for as long as they may share. */
  const canChange = (i: ServerItem) => i.kind === 'mark' && STANDIN_STAYING.includes(typeOf(i)) && state.mode !== 'not-on-a-crew' && !state.nameGone.includes(state.me.key)
  /**
   * A tree's changes in the script's order, the last one standing (§16.9):
   * the later-made of two; a danger of unknown age counts as made when it
   * arrives (it is stored with that time), so it stands; a safe of unknown
   * age stands only when no danger change is stored for that tree, and
   * otherwise goes just behind the last one.
   */
  const inOrder = (id: string): StandinChange[] => {
    const all = state.changes[id] ?? []
    const known = all.filter((c) => c.madeAt !== null).sort((a, b) => Date.parse(a.madeAt!) - Date.parse(b.madeAt!))
    for (const c of all.filter((x) => x.madeAt === null)) {
      const lastDanger = known.map((k) => k.state).lastIndexOf('danger')
      if (lastDanger >= 0) known.splice(lastDanger, 0, c)
      else {
        const at = known.findIndex((k) => Date.parse(k.madeAt!) > Date.parse(c.storedAt))
        known.splice(at < 0 ? known.length : at, 0, c)
      }
    }
    return known
  }
  /** The state the crew sees: the last change's; danger with none. */
  const conditionOf = (id: string): 'danger' | 'safe' => inOrder(id).slice(-1)[0]?.state ?? 'danger'
  /**
   * Store a change. `waitedMs` is the page's; the script adds the time the
   * change sat in its own queue (`queuedMs`). Null from the page, a clock
   * that went back while queued, or a total over 30 days: not known.
   */
  const storeChange = (changeId: string, item: string, to: 'danger' | 'safe', by: Person, waitedMs: number | null, queuedMs = 0) => {
    const storedAt = now()
    const total = waitedMs === null || queuedMs < 0 ? null : waitedMs + queuedMs
    const known = total !== null && total <= WAITED_MAX_MS
    // A danger of unknown age counts as made when it arrives.
    const madeAt = known ? iso(storedAt - total) : to === 'danger' ? iso(storedAt) : null
    state.changes = { ...state.changes, [item]: [...(state.changes[item] ?? []), { id: changeId, state: to, by, madeAt, storedAt: iso(storedAt) }] }
  }
  /** A change of a tree's condition, as the crew app's server takes it: refused whole, or stored (queued with no signal). */
  const changeOne = (it: Record<string, unknown>): unknown => {
    if (!keysAre(it, ['id', 'item', 'kind', 'state', 'waitedMs'])) return refuse('not-valid', 'Stand-in server: a change other than id, kind, item, state and waitedMs.')
    if (typeof it.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(it.id)) return refuse('not-valid', 'Stand-in server: a change id that is not one.')
    if (it.state !== 'danger' && it.state !== 'safe') return refuse('not-valid', 'Stand-in server: a state that is not danger or safe.')
    const w = it.waitedMs
    if (w !== null && !(typeof w === 'number' && Number.isFinite(w) && w >= 0)) return refuse('not-valid', 'Stand-in server: waitedMs is not a time or null.')
    const tree = state.items.find((i) => i.id === it.item && here(i))
    if (!tree || typeOf(tree) !== 'danger-tree') return refuse('gone', 'Stand-in: no such danger tree.')
    if (!canChange(tree)) return refuse('not-allowed', 'Stand-in: you can’t change this tree.')
    const isNewChange = !Object.values(state.changes).some((list) => list.some((c) => c.id === it.id))
    if (isNewChange && (state.changes[it.item as string] ?? []).length >= STANDIN_MAX_CHANGES)
      return refuse('full', 'This tree has had all the changes it can take on this deployment (stand-in).')
    // Sent once: the same change id again changes nothing and answers the same.
    if (Object.values(state.changes).some((list) => list.some((c) => c.id === it.id))) return { id: it.id, state: 'sent' }
    if (sends()) {
      // `sent` means stored, never "this is the tree now": the list says what stands.
      storeChange(it.id, it.item as string, it.state, state.me, w as number | null)
      changed()
      return { id: it.id, state: 'sent' }
    }
    queue({ id: it.id, kind: 'change', action: 'share', since: iso(now()), change: { item: it.item as string, state: it.state, waitedMs: w as number | null, by: state.me } })
    return { id: it.id, state: 'waiting' }
  }
  const save = () => {
    if (persist) localStorage.setItem(CREW_STANDIN_KEY, JSON.stringify(state))
  }
  /** The deployment a change event was last fired for. */
  let toldKey = state.crewKey
  const changed = () => {
    toldKey = state.crewKey
    save()
    try {
      target?.dispatchEvent(new Event('carmanahcrewchange'))
    } catch {
      // no window
    }
  }
  const refuse = (code: string, message: string) => Promise.reject({ code, message })
  /**
   * A write names the deployment it is for (§16.9 item 10): none, or not a text, refused `not-valid`; another than the
   * one held now, `crew-changed`, nothing kept or sent, and a change event follows if none was fired for that move.
   */
  const deploymentRefusal = (item: unknown): Promise<never> | null => {
    if (state.ignoresCrewKey || state.tracksOnly) return null
    const key = (item as { crewKey?: unknown } | null)?.crewKey
    if (typeof key !== 'string' || !key) return refuse('not-valid', 'Stand-in server: a write that doesn’t name the deployment it is for.')
    if (key === state.crewKey) return null
    if (toldKey !== state.crewKey) changed()
    return refuse('crew-changed', 'You’re on another deployment in the crew app now (stand-in), so nothing was kept or sent.')
  }
  /** The field is taken off before anything is kept or sent as content: no list() or get() carries it. */
  const withoutKey = (item: unknown): unknown => {
    if (!item || typeof item !== 'object' || !('crewKey' in item)) return item
    const { crewKey: _key, ...rest } = item as Record<string, unknown>
    void _key
    return rest
  }
  /** The live (stored) version of a mark, if any. */
  const liveOf = (chain: string | undefined) =>
    chain === undefined ? undefined : state.items.find((i) => i.kind === 'mark' && state.chains[i.id] === chain)
  /** Stored at some time (live now or not): kept as it is stored, or an item put in place by hand (another phone's). */
  const wasStored = (id: string) => state.stored.includes(id) || state.items.some((i) => i.id === id)
  /**
   * The stored version a version rests on: what it names, or, through versions never stored (held, or refused), what they
   * name in turn; none when nothing under it was ever stored.
   */
  const restsOn = (named: string | undefined): string | undefined => {
    const seen = new Set<string>()
    let x = named
    while (x !== undefined && !seen.has(x) && !wasStored(x)) {
      seen.add(x)
      x = state.named[x]
    }
    return x !== undefined && wasStored(x) ? x : undefined
  }
  const keptStored = (id: string) => {
    if (!state.stored.includes(id)) state.stored = [...state.stored, id]
  }
  /** A live danger tree comes off through that very version, or a held tree version newer than it naming it (§16.9 item 6). */
  const treeOff = (live: ServerItem, asked: string, held: { type: string; base?: string } | null) =>
    live.id === asked || (!!held && STANDIN_STAYING.includes(held.type) && held.base === live.id)
  const sendWaiting = () => {
    /** Taken for another deployment than the one held now: it stays, and goes once that one is held again. */
    const elsewhere = (q: Queued) => !!q.crewKey && q.crewKey !== state.crewKey
    for (const q of state.queue) {
      if (elsewhere(q)) continue
      if (q.change) {
        // The time it sat in this queue is added to the page's; a clock that went back meanwhile makes it not known.
        if (!q.refused) storeChange(q.id, q.change.item, q.change.state, q.change.by, q.change.waitedMs, now() - Date.parse(q.since))
        continue
      }
      if (q.refused) continue
      if (q.action === 'share' && q.item) {
        const chain = q.item.kind === 'mark' ? state.chains[q.id] : undefined
        // Stopped or cleared meanwhile: nothing to replace; refused, and it stays in waiting() until remove(id).
        if (q.replaces !== undefined && chain !== undefined && state.stoppedChains.includes(chain)) {
          q.refused = { code: 'nothing-to-replace', message: 'Stand-in: nothing of this mark is shared any more.' }
          continue
        }
        // A new version and whichever version of the mark is live: stored and taken out together. Its entry names the
        // version it actually took the place of (§16.9 item 9).
        const live = chain === undefined ? undefined : state.items.find((i) => i.kind === 'mark' && i.id !== q.id && state.chains[i.id] === chain)
        state.items = [...state.items.filter((i) => i.id !== q.id && i !== live), { ...q.item, ...(live ? { replaces: live.id } : {}) }]
        keptStored(q.id)
      }
      if (q.action === 'remove' && q.takeOff) {
        // A mark's: decided when it goes, as things stand then (§16.9 item 6): whichever version is live comes off, but a
        // danger tree only through that very version or a held tree version naming it; else nothing comes off (gone).
        const { chain, asked, held } = q.takeOff
        const live = liveOf(chain)
        if (live && (!STANDIN_STAYING.includes(typeOf(live)) || treeOff(live, asked, held))) {
          state.items = state.items.filter((i) => i !== live)
          state.stoppedChains = [...state.stoppedChains, chain]
        }
      } else if (q.action === 'remove') {
        const chain = state.chains[q.id]
        state.items = state.items.filter((i) => i.id !== q.id && !(chain !== undefined && state.chains[i.id] === chain))
      }
    }
    // What was refused stays until remove(id), and what is for another deployment until it is held; the rest has gone.
    state.queue = state.queue.filter((q) => q.refused || elsewhere(q))
    state.reachedAt = iso(now())
    changed()
  }
  const queue = (q: Queued) => {
    q = { ...q, crewKey: q.crewKey ?? state.crewKey }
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
  const shareOne = (named: unknown): unknown => {
    if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
    if (state.mode === 'not-on-a-crew') return refuse('not-on-a-crew', 'You aren’t on a deployment right now (stand-in).')
    const elsewhere = deploymentRefusal(named)
    if (elsewhere) return elsewhere
    const item = withoutKey(named)
    // A script of version 1 as first agreed takes tracks only.
    if (state.tracksOnly && (item as { kind?: unknown })?.kind !== 'track') return refuse('not-valid', 'Stand-in server: not a track.')
    if ((item as { kind?: unknown })?.kind === 'change') return changeOne(item as Record<string, unknown>)
    const bad = serverCheck(item, now(), state.markTypes)
    if (bad) return refuse(bad.code, bad.message)
    const it = item as { id: string; kind: string; madeAt: string; geojson: unknown; replaces?: string }
    // The same id twice is one item (§16.9 item 3), and answers what share() answers for it at that moment: `sent`, `waiting`,
    // or the refusal it already has; never a second item. Its `replaces` may name another earlier version of the same mark
    // (the one a refused version named) and changes nothing held. Everything else is as the first time: for a mark, a
    // different Feature or madeAt under an id already used is refused as not valid, nothing touched (what a track's same id
    // promises beyond one item isn't said). An id is one item, on the deployment it was taken for: the same id for another
    // one is refused, never answered as taken.
    const taken = state.items.find((i) => i.id === it.id)
    const inQueue = state.queue.find((q) => q.id === it.id && q.action === 'share')
    const before = taken ?? inQueue?.item
    if (before && it.kind === 'mark') {
      if (before.kind !== it.kind || before.madeAt !== it.madeAt || JSON.stringify(before.geojson) !== JSON.stringify(it.geojson))
        return refuse('not-valid', 'Stand-in: that id was used for something else.')
      const ofMark = state.chains[it.id]
      if (it.replaces !== before.replaces && (it.replaces === undefined || ofMark === undefined || state.chains[it.replaces] !== ofMark))
        return refuse('not-valid', 'Stand-in: that id was used for something else.')
    }
    if (taken) return here(taken) ? { id: it.id, state: 'sent' } : refuse('not-valid', 'Stand-in: that id was taken for another deployment.')
    if (inQueue && !here(inQueue)) return refuse('not-valid', 'Stand-in: that id was taken for another deployment.')
    if (inQueue?.refused) return refuse(inQueue.refused.code, inQueue.refused.message)
    if (inQueue) return { id: it.id, state: 'waiting' }
    // An id whose take-off is held (its Stop asked with no signal): never shared again under it; the take-off stays.
    if (state.queue.some((q) => q.id === it.id && q.action === 'remove'))
      return refuse('not-valid', 'Stand-in: that id is being taken off.')
    // A new version may name any earlier version of the mark; when the mark is no longer shared, or never was this person's, nothing is stored.
    const chain = it.kind === 'mark' ? (it.replaces !== undefined ? state.chains[it.replaces] : it.id) : undefined
    if (it.replaces !== undefined && (chain === undefined || state.stoppedChains.includes(chain)))
      return refuse('nothing-to-replace', 'Stand-in: nothing of this mark is shared any more.')
    // One whose earlier version sits on another deployment (§16.9 item 10): nothing to replace here.
    if (it.replaces !== undefined) {
      const earlier = [...state.items, ...state.queue].filter((i) => i.id === it.replaces || (chain !== undefined && state.chains[i.id] === chain))
      if (earlier.length && earlier.every((i) => !here(i)))
        return refuse('nothing-to-replace', 'Stand-in: the version this replaces sits on another deployment.')
    }
    const liveOf = (c: string | undefined) => (c === undefined ? undefined : state.items.find((i) => i.kind === 'mark' && here(i) && state.chains[i.id] === c))
    const all = [...state.items.filter((i) => i.by.key === state.me.key && here(i)), ...state.queue.filter((q) => q.action === 'share' && q.item && here(q)).map((q) => q.item!)]
    // Tracks and marks are counted apart (§16.9, proposed).
    const mine = all.filter((i) => (i.kind === 'mark') === (it.kind === 'mark'))
    // A swap is one in, one out: never counted against the limit.
    const isNew = !all.some((i) => i.id === it.id) && !(it.replaces !== undefined && (liveOf(chain) || state.queue.some((q) => q.item && state.chains[q.id] === chain)))
    if (it.kind === 'mark' && isNew && mine.length >= STANDIN_MAX_MARKS)
      return refuse('full', `You already share ${STANDIN_MAX_MARKS} marks on this deployment (stand-in).`)
    if (it.kind !== 'mark' && isNew && mine.length >= STANDIN_MAX_SHARED)
      return refuse('full', `You already share ${STANDIN_MAX_SHARED} tracks on this deployment (stand-in).`)
    if (it.kind !== 'mark' && isNew && mine.reduce((n, i) => n + JSON.stringify(i.geojson).length, 0) + JSON.stringify(it.geojson).length > STANDIN_MAX_TOTAL_BYTES)
      return refuse('full', 'You already share 20 MB of tracks on this deployment (stand-in).')
    const shared: ServerItem = {
      id: it.id,
      kind: it.kind,
      by: state.me,
      sharedAt: iso(now()),
      madeAt: it.madeAt,
      geojson: it.geojson,
      deployment: state.crewKey,
    }
    if (chain !== undefined) state.chains = { ...state.chains, [it.id]: chain }
    if (it.kind === 'mark' && it.replaces !== undefined) state.named = { ...state.named, [it.id]: it.replaces }
    if (sends()) {
      // Stored, and whichever version of the mark was live taken out, together. Its entry names the version it actually
      // took the place of (§16.9 item 9), not necessarily the one named; a version never stored is named by none.
      const live = liveOf(chain)
      state.items = [...state.items.filter((i) => i !== live), { ...shared, ...(live ? { replaces: live.id } : {}) }]
      if (it.kind === 'mark') keptStored(it.id)
      changed()
      return { id: it.id, state: 'sent' }
    }
    // The stored version it rests on: what it names (through versions never stored), not whatever is live when it is held.
    const base = it.kind === 'mark' ? restsOn(it.replaces) : undefined
    // A queued version of the same mark that hasn't started going is skipped: this one takes its place.
    if (chain !== undefined) state.queue = state.queue.filter((q) => !(q.action === 'share' && q.item && !q.refused && state.chains[q.id] === chain))
    queue({ id: it.id, kind: it.kind, action: 'share', since: iso(now()), item: shared, ...(it.replaces ? { replaces: it.replaces } : {}), ...(base ? { base } : {}) })
    return { id: it.id, state: 'waiting' }
  }

  const bridge = {
    version: 1 as const,
    status: () =>
      call('status', () => ({
        canShare: state.mode !== 'not-on-a-crew',
        why: state.mode === 'not-on-a-crew' ? 'You aren’t on a deployment right now (stand-in).' : undefined,
        // Each made-up deployment its own made-up crew: K00000 for the first, K00001 after changeCrewKey(), …
        audience: `everyone on K${String(Math.max(0, Number(state.crewKey.split('-').pop()) - 1) || 0).padStart(5, '0')} (stand-in)`,
        crewKey: state.crewKey,
        asOf: online() ? iso(now()) : state.reachedAt,
        appWaiting: state.queue.length + state.otherWaiting,
        syncNote: online() ? undefined : 'The crew app sends these next time you open Home with signal (stand-in).',
        // What this script takes (§16.9); a script of version 1 as first agreed says nothing.
        ...(state.tracksOnly ? {} : { kinds: ['track', 'mark'], markTypes: state.markTypes }),
      })),
    share: (item: unknown) => call('share', () => shareOne(item)),
    list: (ask?: unknown) =>
      call('list', () => {
        if (state.mode === 'hostile') return hostileList(now(), state.withMarks)
        const asked = (typeof ask === 'object' && ask !== null ? ask : {}) as { next?: unknown; kinds?: unknown; markTypes?: unknown }
        // A run is continued with `list({ next })` alone: what it asked for is kept behind its `next` (§16.9 item 9).
        const run = typeof asked.next === 'string' ? runs.get(asked.next) : undefined
        if (typeof asked.next === 'string' && (!run || run.crewKey !== state.crewKey))
          return refuse('not-valid', 'Stand-in: that page is from a run that is over, or from another deployment.')
        // Signal dropped (or came back) during a run: that call fails as unavailable, never a page of another origin.
        if (run && run.fromServer !== online()) return refuse('unavailable', 'Stand-in: the signal changed during this list.')
        const a = run ? { kinds: run.kinds, markTypes: run.markTypes } : asked
        const mine = state.queue
          // Only what was taken for this deployment is in its list.
          .filter((q) => q.action === 'share' && q.item && (!q.crewKey || q.crewKey === state.crewKey))
          .map((q) => ({ ...q.item!, state: 'waiting' }))
        // A mark's entry carries its type and, whole (§16.9 item 9), its body; a script listing the old way carries no body.
        const typeOfItem = (i: ServerItem) => (i.kind === 'mark' ? { type: typeOf(i), ...(state.oldList ? {} : { geojson: i.geojson }) } : {})
        const shown = (i: ServerItem) => !state.tracksOnly || i.kind === 'track'
        // The kinds and mark types asked for; the person's own items whatever is named.
        const kinds = Array.isArray(a.kinds) ? (a.kinds as unknown[]) : null
        const types = Array.isArray(a.markTypes) ? (a.markTypes as unknown[]) : null
        const wanted = (i: ServerItem) =>
          i.by.key === state.me.key || ((!kinds || kinds.includes(i.kind)) && (i.kind !== 'mark' || !types || types.includes(typeOf(i))))
        // A name no longer available at all comes as { left: true }; someone who has only come off the crew keeps theirs.
        const by = (i: ServerItem) =>
          state.nameGone.includes(i.by.key) ? { left: true } : { label: i.by.label, key: i.by.key, me: i.by.key === state.me.key }
        const entry = (i: ServerItem) => ({
          id: i.id,
          kind: i.kind,
          ...typeOfItem(i),
          ...(i.kind === 'mark' && STANDIN_STAYING.includes(typeOf(i))
            ? {
                condition: conditionOf(i.id),
                canChange: canChange(i),
                changes: inOrder(i.id).map((c) => ({
                  state: c.state,
                  by: c.by && !state.nameGone.includes(c.by.key) ? { label: c.by.label } : { left: true },
                  madeAt: c.madeAt,
                  storedAt: c.storedAt,
                })),
              }
            : {}),
          by: by(i),
          sharedAt: i.sharedAt,
          madeAt: i.madeAt,
          ...(i.replaces !== undefined ? { replaces: i.replaces } : {}),
          state: 'sent',
        })
        // A run holds still (§16.9 item 9): it goes in the order the "server" stored things, oldest first, an order that never
        // changes (a change of condition never moves a tree). `next` says where it is in that order, so it only goes forward:
        // everything there for the whole run comes in it once, one stored meanwhile comes at its end, one taken off meanwhile
        // just isn't there, and a mark moved meanwhile comes again later as its new version, which carries `replaces`.
        for (const i of state.items) if (i.seq === undefined) i.seq = ++state.storedSeq
        const stored = state.items.filter(here).filter(shown).filter(wanted)
        const after = run ? run.after : -1
        const pageNo = run ? run.page : 1
        if (state.breakAtPage && pageNo === state.breakAtPage) return refuse('unavailable', 'Stand-in: that page couldn’t be had.')
        const rest = stored.filter((i) => i.seq! > after)
        const these = rest.slice(0, state.pageSize)
        const more = rest.length > state.pageSize
        // What of this person's is still in the crew app's queue (not stored yet) comes on the last page.
        const waitingOnes = more
          ? []
          : mine
              .filter(shown)
              .map((i) => ({ id: i.id, kind: i.kind, ...typeOfItem(i), by: { ...i.by, me: true }, sharedAt: i.sharedAt, madeAt: i.madeAt, state: 'waiting' }))
        return {
          asOf: online() ? iso(now()) : state.reachedAt,
          fromServer: online(),
          crewKey: state.crewKey,
          items: [...these.map(entry), ...waitingOnes],
          // `next`: letters, digits, `-` and `_` only, and only forward.
          ...(more
            ? {
                next: (() => {
                  const next = `run-${++runCount}-${these[these.length - 1].seq}`
                  runs.set(next, { crewKey: state.crewKey, fromServer: online(), kinds: a.kinds, markTypes: a.markTypes, after: these[these.length - 1].seq!, page: pageNo + 1 })
                  // A few runs' places at most.
                  if (runs.size > 64) runs.delete(runs.keys().next().value!)
                  return next
                })(),
              }
            : {}),
        }
      }),
    get: (id: unknown) =>
      call('get', () => {
        if (state.mode === 'hostile') return hostileBody(String(id))
        if (state.mode === 'bodies-unavailable') return refuse('gone', 'Stand-in: that track isn’t on the phone yet.')
        const item = state.items.find((i) => i.id === id && here(i) && (!state.tracksOnly || i.kind === 'track'))
        if (!item) return refuse('gone', 'Stand-in: no such item.')
        return { id: item.id, kind: item.kind, geojson: item.geojson }
      }),
    remove: (id: unknown) =>
      call('remove', () => {
        if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
        // By id alone (§16.9 item 10): an earlier version kept for another deployment is stopped this way too.
        const item = state.items.find((i) => i.id === id)
        const queued = state.queue.find((q) => q.id === id && q.action === 'share')
        // A take-off held under this very id (a Stop asked with no signal): the mark's, though the version itself was cancelled.
        const heldUnder = state.queue.find((q) => q.id === id && q.action === 'remove' && q.takeOff)
        // Any version of a mark, one swapped out too, is a Stop of the mark (§16.9 item 6).
        const anyVersion = state.chains[String(id)] !== undefined
        if (!item && !queued && !anyVersion && !heldUnder) return refuse('gone', 'Stand-in: that isn’t shared.')
        // Only its maker takes an item off; a tree's condition is changed, never taken off by others.
        if (item && item.by.key !== state.me.key) return refuse('not-allowed', 'Stand-in: only its maker can take this off.')
        const cancel = (ids: string[]) => {
          state.queue = state.queue.filter((q) => !(q.action === 'share' && ids.includes(q.id)))
          // Never sent: no part of the mark from then on (a later remove of it is gone; a version naming it, nothing to replace).
          state.chains = Object.fromEntries(Object.entries(state.chains).filter(([k]) => !ids.includes(k)))
        }
        // A held take-off refused when it was carried out (§16.9 item 6): its entry stays, under the first id asked, until
        // remove(id) clears it; that only clears it, asks nothing, and answers gone.
        if (heldUnder?.refused) {
          state.queue = state.queue.filter((q) => q !== heldUnder)
          save()
          return refuse('gone', 'Stand-in: cleared; nothing was asked.')
        }
        // A refused entry is a notice, not a held version (§16.9 item 6): remove(id) clears it at the call and touches nothing
        // else. It answers gone when it names a version that was stored (through versions never stored), else removed.
        if (queued?.refused) {
          cancel([queued.id])
          save()
          return queued.item?.kind === 'mark' && restsOn(queued.replaces ?? state.named[queued.id]) !== undefined
            ? refuse('gone', 'Stand-in: cleared; the version it named stays as it was.')
            : { id: String(id), state: 'removed' }
        }
        const chain = heldUnder?.takeOff?.chain ?? state.chains[String(id)]
        if (chain !== undefined) {
          // A Stop of the mark, whichever of its versions the id names (§16.9 item 6). Its outcome is told under the id asked.
          const asked = String(id)
          const held = queued ? { type: typeOf(queued.item!), ...(queued.base ? { base: queued.base } : {}) } : null
          const live = liveOf(chain)
          // The mark's refused entries on this phone are cleared at the call (a refused take-off's too): once the Stop is
          // decided, nothing of it waits.
          cancel(state.queue.filter((q) => q.action === 'share' && q.refused && state.chains[q.id] === chain).map((q) => q.id))
          state.queue = state.queue.filter((q) => !(q.action === 'remove' && q.refused && q.takeOff?.chain === chain))
          // A take-off of the mark already held: nothing is added. Asked again through the id it was asked under, or through
          // the live version, waiting; through a version that couldn't itself take the mark off (an older one, or one of
          // another type than a live danger tree), gone, and the held take-off stands.
          const heldStop = state.queue.find((q) => q.action === 'remove' && !q.refused && q.takeOff?.chain === chain)
          if (heldStop?.takeOff) {
            save()
            const could =
              asked === heldStop.takeOff.asked
                ? !live || !STANDIN_STAYING.includes(typeOf(live)) || treeOff(live, asked, heldStop.takeOff.held)
                : !!live && live.id === asked
            return could ? { id: asked, state: 'waiting' } : refuse('gone', 'Stand-in: that isn’t the live version of the mark.')
          }
          // A danger tree with the crew comes off only through that very version, or a held tree version newer than it
          // naming it, by its maker. Through any other version (an older one, or a held one of a type that doesn't stay): that
          // version is cancelled if held, nothing stored comes off, and the answer is gone (at once when the script can tell,
          // which the stand-in can with signal; else waiting, and gone when it goes).
          if (live && STANDIN_STAYING.includes(typeOf(live)) && !treeOff(live, asked, held)) {
            if (queued) cancel([asked])
            save()
            if (sends() || !queued) return refuse('gone', 'Stand-in: that isn’t the live version of the mark.')
            queue({ id: asked, kind: 'mark', action: 'remove', since: iso(now()), takeOff: { chain, asked, held } })
            return { id: asked, state: 'waiting' }
          }
          // Every version of the mark held on this phone is cancelled at the call, and the take-off of the stored one is asked.
          const heldOfMark = state.queue.filter((q) => q.action === 'share' && !!q.item && !q.refused && state.chains[q.id] === chain).map((q) => q.id)
          cancel(heldOfMark)
          if (!live) {
            save()
            // Nothing stored: a held one that named nothing (a new mark never sent) is cancelled, removed; else already off, gone.
            return heldOfMark.length ? { id: asked, state: 'removed' } : refuse('gone', 'Stand-in: that isn’t shared.')
          }
          if (sends()) {
            state.items = state.items.filter((i) => i !== live)
            state.stoppedChains = [...state.stoppedChains, chain]
            changed()
            return { id: asked, state: 'removed' }
          }
          // No signal: the take-off is held, under the id asked, and decided when it goes.
          queue({ id: asked, kind: 'mark', action: 'remove', since: iso(now()), takeOff: { chain, asked, held } })
          return { id: asked, state: 'waiting' }
        }
        if (queued) {
          // Never sent (a track's, a change's): taken off the queue.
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
        // One deployment a batch (§16.9 item 10): items naming different ones refused whole as not valid, before anything
        // is compared or kept; one other than the deployment held now refused whole as crew-changed.
        if (!state.ignoresCrewKey && items.length) {
          if (new Set(items.map((i) => (i as { crewKey?: unknown } | null)?.crewKey)).size > 1)
            return refuse('not-valid', 'Stand-in server: a batch whose items name different deployments.')
          const elsewhere = deploymentRefusal(items[0])
          if (elsewhere) return elsewhere
        }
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
      // A new deployment starts with one made-up item of its own (a quiet move, setting crewKey alone, keeps the items apart).
      state.items = seedItems(now(), state.withMarks)
        .slice(0, 1)
        .map((i) => ({ ...i, deployment: state.crewKey }))
      state.chains = {}
      state.stoppedChains = []
      state.stored = []
      state.named = {}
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
          deployment: state.crewKey,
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
          deployment: state.crewKey,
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
    refuseWaitingRemoves(code = 'not-allowed', message = 'The crew app’s server didn’t take this off (stand-in).') {
      state.queue = state.queue.map((q) => (q.action === 'remove' && q.takeOff ? { ...q, refused: { code, message } } : q))
      changed()
    },
    crewMateMoves(id) {
      const old = state.items.find((i) => i.id === id && i.kind === 'mark')
      if (!old) return ''
      const moved: ServerItem = {
        id: `standin-moved-${now().toString(36)}-${state.items.length}`,
        kind: 'mark',
        by: old.by,
        deployment: state.crewKey,
        sharedAt: iso(now()),
        madeAt: old.madeAt,
        geojson: (() => {
          const g = JSON.parse(JSON.stringify(old.geojson)) as { geometry: { coordinates: number[] } }
          g.geometry.coordinates = [g.geometry.coordinates[0] + 0.0005, g.geometry.coordinates[1]]
          return g
        })(),
        replaces: id,
      }
      state.items = [...state.items.filter((i) => i !== old), moved]
      changed()
      return moved.id
    },
    crewMateMarks(id, to, label = 'Crew-mate B (stand-in)') {
      storeChange(`standin-change-${now().toString(36)}-${Object.keys(state.changes).length}-${(state.changes[id] ?? []).length}`, id, to, { label, key: `standin-${label}` }, 0)
      changed()
    },
    leave() {
      // Off the crew: another deployment for them. What they shared stays, with their name.
      state.crewKey = `standin-key-left-${now()}`
      changed()
    },
    forgetName(key = state.me.key) {
      state.nameGone = [...state.nameGone, key]
      changed()
    },
    sendWaiting,
    dropWaiting() {
      state.queue = []
      changed()
    },
    clearMark(id) {
      const chain = state.chains[id]
      if (chain === undefined) return
      state.items = state.items.filter((i) => state.chains[i.id] !== chain)
      state.stoppedChains = [...state.stoppedChains, chain]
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
