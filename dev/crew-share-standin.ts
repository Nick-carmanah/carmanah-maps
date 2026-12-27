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
 * medical report, not yet sent: the Home count), `addCrewTrack()`, and
 * `dropWaiting()` (the app lets go of what it held without sending it, as
 * when the server refuses it later).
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

interface Queued {
  id: string
  kind: string
  action: 'share' | 'remove'
  since: string
  item?: ServerItem
}

export interface StandinState {
  mode: StandinMode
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

/** Three made-up crew-mates near a made-up spot, one track each. */
function seedItems(now: number): ServerItem[] {
  const people: Person[] = [
    { label: 'Crew-mate A (stand-in)', key: 'standin-person-a' },
    { label: 'Crew-mate B (stand-in)', key: 'standin-person-b' },
    { label: 'Crew-mate C (stand-in)', key: 'standin-person-c' },
  ]
  return people.map((by, i) => ({
    id: `standin-seed-${i + 1}`,
    kind: 'track',
    by,
    sharedAt: iso(now - (i + 1) * 3600_000),
    madeAt: iso(now - (i + 1) * 3600_000 - 60_000),
    geojson: trackFeature(madeUpTrack(-120.62 + i * 0.01, 50.41 + i * 0.006, 300 + i * 120, i + 3), now - (i + 2) * 3600_000),
  }))
}

function defaults(now: number): StandinState {
  return {
    mode: 'signal',
    refuseCode: 'full',
    crewKey: 'standin-key-1',
    reachedAt: iso(now),
    me: { label: 'You (stand-in)', key: 'standin-me' },
    items: seedItems(now),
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
function hostileList(now: number): unknown {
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
  for (let i = 0; i < 1100; i++) items.push({ id: `many-${i}`, kind: 'pin', by: { label: 'Many', key: 'many' }, sharedAt: iso(now) })
  return { asOf: 'yesterday', fromServer: 'yes', crewKey: { not: 'text' }, items }
}

function hostileBody(id: string): unknown {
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
  const state: StandinState = { ...defaults(now()), ...stored, ...given }
  const calls: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null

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
      })),
    share: (item: unknown) =>
      call('share', () => {
        if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
        if (state.mode === 'not-on-a-crew') return refuse('not-on-a-crew', 'You aren’t on a deployment right now (stand-in).')
        const bad = serverCheck(item, now())
        if (bad) return refuse(bad.code, bad.message)
        const it = item as { id: string; kind: string; madeAt: string; geojson: unknown }
        const mine = [...state.items.filter((i) => i.by.key === state.me.key), ...state.queue.filter((q) => q.action === 'share' && q.item).map((q) => q.item!)]
        const isNew = !mine.some((i) => i.id === it.id)
        if (isNew && mine.length >= STANDIN_MAX_SHARED)
          return refuse('full', `You already share ${STANDIN_MAX_SHARED} tracks on this deployment (stand-in).`)
        if (isNew && mine.reduce((n, i) => n + JSON.stringify(i.geojson).length, 0) + JSON.stringify(it.geojson).length > STANDIN_MAX_TOTAL_BYTES)
          return refuse('full', 'You already share 20 MB of tracks on this deployment (stand-in).')
        const shared: ServerItem = { id: it.id, kind: it.kind, by: state.me, sharedAt: iso(now()), madeAt: it.madeAt, geojson: it.geojson }
        // The same id twice is one item.
        if (state.items.some((i) => i.id === it.id)) return { id: it.id, state: 'sent' }
        if (sends()) {
          state.items = [...state.items, shared]
          changed()
          return { id: it.id, state: 'sent' }
        }
        queue({ id: it.id, kind: 'track', action: 'share', since: iso(now()), item: shared })
        return { id: it.id, state: 'waiting' }
      }),
    list: () =>
      call('list', () => {
        if (state.mode === 'hostile') return hostileList(now())
        const mine = state.queue
          .filter((q) => q.action === 'share' && q.item)
          .map((q) => ({ ...q.item!, state: 'waiting' }))
        return {
          asOf: online() ? iso(now()) : state.reachedAt,
          fromServer: online(),
          crewKey: state.crewKey,
          items: [
            ...state.items.map((i) => ({
              id: i.id,
              kind: i.kind,
              by: { label: i.by.label, key: i.by.key, me: i.by.key === state.me.key },
              sharedAt: i.sharedAt,
              madeAt: i.madeAt,
              state: 'sent',
            })),
            ...mine.map((i) => ({ id: i.id, kind: i.kind, by: { ...i.by, me: true }, sharedAt: i.sharedAt, madeAt: i.madeAt, state: 'waiting' })),
          ],
        }
      }),
    get: (id: unknown) =>
      call('get', () => {
        if (state.mode === 'hostile') return hostileBody(String(id))
        if (state.mode === 'bodies-unavailable') return refuse('gone', 'Stand-in: that track isn’t on the phone yet.')
        const item = state.items.find((i) => i.id === id)
        if (!item) return refuse('gone', 'Stand-in: no such item.')
        return { id: item.id, kind: item.kind, geojson: item.geojson }
      }),
    remove: (id: unknown) =>
      call('remove', () => {
        if (state.mode === 'refuse') return refuse(state.refuseCode, `Stand-in refused: ${state.refuseCode}.`)
        const item = state.items.find((i) => i.id === id)
        const queued = state.queue.find((q) => q.id === id && q.action === 'share')
        if (!item && !queued) return refuse('gone', 'Stand-in: that isn’t shared.')
        if (item && item.by.key !== state.me.key) return refuse('not-allowed', 'Stand-in: only your own.')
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
        queue({ id: String(id), kind: 'track', action: 'remove', since: iso(now()) })
        return { id: String(id), state: 'waiting' }
      }),
    waiting: () => call('waiting', () => state.queue.map(({ id, kind, action, since }) => ({ id, kind, action, since }))),
  }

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
      state.items = seedItems(now()).slice(0, 1)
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
