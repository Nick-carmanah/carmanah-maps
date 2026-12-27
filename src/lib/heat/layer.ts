/**
 * Heat detections on the map: what is shown, and what is said about it
 * (docs/heat-detections.md). No drawing here: src/map/heat-layers.ts draws,
 * components/HeatSheet.tsx and the Layers row say. This is the thinking.
 */
import { whenLabel } from '../feeds/age'
import { netFailure, netStatus } from '../net'
import { lowerFirst } from '../plain-errors'
import { HeatFileError, NOMINAL_KM, type Confidence, type HeatDetection, type HeatSet, type HeatSourceId } from './format'

// ---- Age ---------------------------------------------------------------------------

/**
 * How old a detection is now, in four steps. Counted from the phone's clock,
 * so a set downloaded yesterday shows yesterday's heat as a day old. Older
 * than the last step isn't shown at all: Nick's rule, 4 or 5 days.
 */
export type AgeClass = 'h12' | 'h24' | 'd2' | 'd5'

export interface AgeStep {
  key: AgeClass
  /** Up to this many hours old. */
  upToH: number
  /** For the key in Layers. */
  label: string
  /** The mark's size on the map, px, when zoomed out. Smaller as it gets older: not colour alone. */
  radius: number
  /** The newest have a white middle. */
  core: boolean
  /** How solid its square is up close. */
  fillOpacity: number
  /** The square's edge is dashed for the oldest. */
  dashed: boolean
}

export const AGE_STEPS: readonly AgeStep[] = [
  { key: 'h12', upToH: 12, label: 'Last 12 hours', radius: 6, core: true, fillOpacity: 0.7, dashed: false },
  { key: 'h24', upToH: 24, label: '12 to 24 hours ago', radius: 5, core: false, fillOpacity: 0.55, dashed: false },
  { key: 'd2', upToH: 48, label: '1 to 2 days ago', radius: 4, core: false, fillOpacity: 0.4, dashed: false },
  { key: 'd5', upToH: 120, label: '2 to 5 days ago', radius: 3, core: false, fillOpacity: 0.25, dashed: true },
]

/** The oldest shown, hours. */
export const SHOWN_HOURS = AGE_STEPS[AGE_STEPS.length - 1].upToH

/** Index into AGE_STEPS, or -1 when it's too old to show. A time ahead of the clock counts as new. */
export function ageStep(t: number, now: number): number {
  const hours = (now - t) / 3_600_000
  return AGE_STEPS.findIndex((s) => hours < s.upToH)
}

// ---- Saying when ---------------------------------------------------------------------

/** "just now", "25 min ago", "5 h ago", "2 days ago". */
export function agoText(t: number, now: number): string {
  const mins = Math.round((now - t) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return `${days} days ago`
}

/** "Sat 23 Sep, 3:28 a.m. PDT" in the phone's time zone. */
export function localTimeText(t: number, locale?: string, timeZone?: string): string {
  const fmt = new Intl.DateTimeFormat(locale ?? 'en-CA', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  })
  return fmt.format(new Date(t))
}

// ---- One detection ----------------------------------------------------------------

const SENSOR_NAME = { viirs: 'VIIRS', modis: 'MODIS' } as const

/** "VIIRS on NOAA-20", or "VIIRS" when the source doesn't say which satellite. */
export function satelliteText(d: Pick<HeatDetection, 'sensor' | 'sat'>): string {
  return d.sat ? `${SENSOR_NAME[d.sensor]} on ${d.sat}` : SENSOR_NAME[d.sensor]
}

const CONFIDENCE_TEXT: Record<Confidence, string> = {
  high: 'High: the satellite is sure it saw heat',
  nominal: 'Nominal: most likely heat',
  low: 'Low: may be something else, or nothing',
}

export function confidenceText(conf: Confidence | null): string {
  return conf ? CONFIDENCE_TEXT[conf] : 'Not given by this source'
}

/** The pixel's east–west and north–south size, metres: the source's, or the sensor's nominal size. */
export function pixelMetres(d: Pick<HeatDetection, 'sensor' | 'scanKm' | 'trackKm'>): { ew: number; ns: number; nominal: boolean } {
  const nominal = d.scanKm == null || d.trackKm == null
  return {
    ew: Math.round((d.scanKm ?? NOMINAL_KM[d.sensor]) * 1000),
    ns: Math.round((d.trackKm ?? NOMINAL_KM[d.sensor]) * 1000),
    nominal,
  }
}

/**
 * The one plain line about where the fire is: "Heat somewhere inside this
 * square, about 410 m by 450 m." `distance` writes a length in the person's units.
 */
export function squareText(d: Pick<HeatDetection, 'sensor' | 'scanKm' | 'trackKm'>, distance: (m: number) => string): string {
  const { ew, ns } = pixelMetres(d)
  const size = Math.abs(ew - ns) < 25 ? `about ${distance(Math.round((ew + ns) / 2))} across` : `about ${distance(ew)} by ${distance(ns)}`
  return `Heat somewhere inside this square, ${size}. The mark is the square's middle, not the fire.`
}

/** "58 MW". Fire radiative power: how much heat the satellite saw coming off the square. */
export function frpText(frp: number | null): string | null {
  if (frp == null) return null
  return `${frp < 10 ? frp.toFixed(1) : Math.round(frp)} MW`
}

/** What a pin made from a detection says in its notes. */
export function detectionNotes(d: HeatDetection, source: HeatSourceId, distance: (m: number) => string): string {
  const lines = [
    `Satellite heat detection (${SOURCE_NAME[source]}), seen ${new Date(d.t).toISOString().slice(0, 16).replace('T', ' ')} UTC by ${satelliteText(d)}.`,
    squareText(d, distance),
    `Confidence: ${d.conf ?? 'not given'}.`,
  ]
  const frp = frpText(d.frp)
  if (frp) lines.push(`Fire radiative power: ${frp}.`)
  return lines.join('\n')
}

// ---- The source and its credit --------------------------------------------------------

export const SOURCE_NAME: Record<HeatSourceId, string> = {
  'nasa-firms': 'NASA FIRMS',
  'nrcan-cwfis': 'NRCan CWFIS',
}

export const LANCE_DISCLAIMER_URL = 'https://www.earthdata.nasa.gov/data/projects/lance/disclaimer'
export const OGL_CANADA_URL = 'https://open.canada.ca/en/open-government-licence-canada'

/**
 * The credit in the map's corner while heat detections are shown, as each
 * source asks. NASA: "cite it as 'NASA FIRMS'", and read the LANCE
 * disclaimer, which is linked. NRCan: the Open Government Licence – Canada
 * with the citation CWFIS's licence.txt asks for.
 */
export const HEAT_CREDIT: Record<HeatSourceId, string> = {
  'nasa-firms':
    'Heat detections: <a href="https://firms.modaps.eosdis.nasa.gov/" target="_blank">NASA FIRMS</a> ' +
    `(<a href="${LANCE_DISCLAIMER_URL}" target="_blank">disclaimer</a>)`,
  'nrcan-cwfis':
    'Heat detections: Canadian Forest Service. Canadian Wildland Fire Information System (CWFIS), Natural Resources Canada, ' +
    'Canadian Forest Service, Northern Forestry Centre, Edmonton, Alberta. Contains information licensed under the ' +
    `<a href="${OGL_CANADA_URL}" target="_blank">Open Government Licence – Canada</a>`,
}

/**
 * The same on a printed map, with the time the set is from, and what was
 * left out: the oldest detections of a file cut to its newest, or squares
 * past the most one map draws (`squaresCapped`). "As of" is when the set was
 * last confirmed current against NASA's files (the daily job's last look),
 * the "updated" of the Layers row: not when a satellite last passed, nor
 * the newest detection, which can be hours older (passes are a few a day,
 * and NASA posts about 3 hours after one).
 */
export function heatPrintCredit(set: HeatSet, drawn: { squaresCapped?: boolean } = {}, at: number = updatedAt(set)): string {
  const utc = (t: number) => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`
  const day = (t: number) => new Date(t).toISOString().slice(5, 16).replace('T', ' ')
  // What the phone holds, when that is less than the 5 days shown: where it starts, and any gap.
  const span = heatSpan(set, at)
  const held = [
    !span.full && `data from ${day(span.from)}`,
    ...span.gaps.map((g) => `no data ${day(g.from)} to ${day(g.to)}`),
  ].filter(Boolean)
  const left = [
    set.thinned === 'oldest' && `only the newest ${count(set.detections.length)} of ${count(set.found)}: there may have been heat where there is no square`,
    drawn.squaresCapped && `only the newest ${count(HEAT_MAX_SQUARES_DRAWN)} squares drawn here`,
  ].filter(Boolean)
  const asOf = `as of ${utc(updatedAt(set))}${held.length ? ` (${held.join(', ')})` : ''}${left.length ? `, ${left.join('; ')}` : ''}`
  return set.source === 'nasa-firms'
    ? `Heat detections: NASA FIRMS, ${asOf}. Each square is the satellite pixel that saw heat. Not for tactical decisions.`
    : `Heat detections: Canadian Forest Service. Canadian Wildland Fire Information System (CWFIS), Natural Resources Canada, Canadian Forest Service, Northern Forestry Centre, Edmonton, Alberta; ${asOf}. Contains information licensed under the Open Government Licence – Canada.`
}

/** The most squares one map draws (src/map/heat-layers.ts, HEAT_MAX_SQUARES; here so this file needs no map code). */
export const HEAT_MAX_SQUARES_DRAWN = 20_000

// ---- What the layer says ---------------------------------------------------------------

/**
 * The short note people see beside the layer and under a detection. NASA's
 * own disclaimer says these data aren't advised "for tactical
 * decision-making or informing about conditions at a local scale".
 */
export const HEAT_NOTE = [
  'Not live: satellites pass over a few times a day, and the data arrive hours later.',
  'Cloud and thick smoke hide heat.',
  "Some marks aren't wildfire: a gas flare, a slash pile, a hot roof.",
  "No mark doesn't mean no fire.",
  'Use it to know where to look, not to make tactical calls.',
]

/** The same, short enough to stay in view under a tapped detection. */
export const HEAT_NOTE_SHORT =
  "Not live: seen from orbit, hours ago. Cloud and smoke hide heat, some marks aren't wildfire, and no mark doesn't mean no fire."

/** A set older than this is called old. */
export const HEAT_OLD_AFTER_MS = 24 * 3_600_000

export interface HeatStatus {
  /** The line under the layer's name. */
  line: string
  /** Old, or nothing left to show: said in the warning colour. */
  warn: boolean
  /** Detections shown now. */
  shown: number
}

const count = (n: number) => n.toLocaleString('en-CA')

/** When the set was last confirmed current: the daily job's last look on the phone, else when it was made. */
export const updatedAt = (set: HeatSet) => set.checkedAt ?? set.madeAt

/** "3 h ago"; a time "later" than the phone's clock (set back since) as the time itself, not "just now". */
export function agoOrWhen(t: number, now: number): string {
  return t > now + 10 * 60_000 ? `on ${whenLabel(t)}` : agoText(t, now)
}

/** Within this of the full 5 days counts as all of them (an hourly job's copies end on the hour). */
const FULL_SLACK_MS = 3_600_000

/**
 * What the set on the phone covers of the 5 days shown at `now`: from when
 * (`full` if that is all 5 days), and the gaps no copy covers. Never more
 * than the copies held (HeatSet.covers): a day file reaches back only to the
 * start of the day before, and earlier days may not be on the phone.
 */
export function heatSpan(set: HeatSet, now: number): { from: number; full: boolean; gaps: { from: number; to: number }[] } {
  const covers = set.covers ?? { from: set.madeAt - set.hours * 3_600_000, gaps: [] }
  const limit = now - SHOWN_HOURS * 3_600_000
  const from = Math.max(covers.from, limit)
  const gaps = covers.gaps.filter((g) => g.to > from).map((g) => ({ from: Math.max(g.from, from), to: g.to }))
  return { from, full: covers.from <= limit + FULL_SLACK_MS, gaps }
}

/** The key's steps the data reach: no "2 to 5 days ago" for a day and a half of data. */
export function heatKeySteps(set: HeatSet | null, now: number): readonly AgeStep[] {
  if (!set) return AGE_STEPS
  const { from } = heatSpan(set, now)
  return AGE_STEPS.filter((_, i) => now - (i ? AGE_STEPS[i - 1].upToH : 0) * 3_600_000 > from)
}

/** Under the key, when the phone holds less than the 5 days: since when, and any gap. Null when it holds them all. */
export function heatSpanText(set: HeatSet | null, now: number): string | null {
  if (!set) return null
  const span = heatSpan(set, now)
  const parts = [
    !span.full && `Data from ${whenLabel(span.from)}: nothing older is on this phone.`,
    ...span.gaps.map((g) => `No data ${whenLabel(g.from)} to ${whenLabel(g.to)}: there may have been heat then.`),
  ].filter(Boolean)
  return parts.length ? parts.join(' ') : null
}

export interface HeatStatusOptions {
  refreshing?: boolean
  /** Copies made more than a day after the phone's clock were left out (src/lib/heat/feed.ts, heatOnPhone). */
  clockBehind?: boolean
  /** The layer is off: nothing is on the map, whatever the phone holds. */
  off?: boolean
  /** The days kept on the phone are being read: nothing may be said about them yet. */
  reading?: boolean
}

/**
 * What the layer's row says about the set on the phone. It says only what
 * the phone holds: since when ("data from Dec 26, 00:00"), any gap, and "no
 * heat seen" only over the time it has looked at.
 */
export function heatStatus(set: HeatSet | null, now: number, opts: HeatStatusOptions = {}): HeatStatus {
  if (opts.refreshing) return { line: 'Updating…', warn: false, shown: opts.off ? 0 : shownCount(set, now) }
  if (opts.off) return { line: set ? `Off · updated ${agoOrWhen(updatedAt(set), now)}` : 'Off · satellite heat, from NASA', warn: false, shown: 0 }
  if (opts.reading) return { line: 'Reading the heat kept on this phone…', warn: false, shown: 0 }
  const shown = shownCount(set, now)
  if (opts.clockBehind) {
    const left = set ? ` · ${count(shown)} older shown, updated ${agoOrWhen(updatedAt(set), now)}` : ''
    return { line: `Some are dated after this phone's clock and aren't shown: check its date and time${left}.`, warn: true, shown }
  }
  if (!set) return { line: 'No heat data on this phone yet', warn: false, shown: 0 }
  const at = updatedAt(set)
  const updated = `updated ${agoOrWhen(at, now)}`
  if (now - at > SHOWN_HOURS * 3_600_000) {
    return { line: `Nothing to show: ${updated}, older than 5 days. Tap ↻ with signal.`, warn: true, shown: 0 }
  }
  const old = now - at > HEAT_OLD_AFTER_MS
  const span = heatSpan(set, now)
  // "No heat seen" only over time looked at without a break: with a gap, from its end ("the last 5
  // days" with a gap would claim the days the gap says are missing). The gap itself is said below.
  const looked = span.gaps.length ? span.gaps[span.gaps.length - 1].to : span.from
  const what =
    shown > 0
      ? `${count(shown)} shown${span.full ? '' : `, data from ${whenLabel(span.from)}`}`
      : old
        ? `no heat seen ${whenLabel(looked)} to ${whenLabel(at)}`
        : span.full && !span.gaps.length
          ? 'no heat seen in the last 5 days'
          : `no heat seen since ${whenLabel(looked)}`
  // A gap: heat then has no mark, and must not read as "no heat here".
  const gaps = span.gaps.length ? ` · no data ${span.gaps.map((g) => `${whenLabel(g.from)} to ${whenLabel(g.to)}`).join(', ')}` : ''
  // Cut to the newest: places seen only earlier have no mark, and must not read as "no heat here".
  const cut = set.thinned === 'oldest' ? ` · only the newest ${count(set.detections.length)} of ${count(set.found)}: older heat isn't shown` : ''
  if (old) return { line: `Old: ${updated} · ${what}${gaps}${cut}. Tap ↻ with signal.`, warn: true, shown }
  return { line: `${updated[0].toUpperCase()}${updated.slice(1)} · ${what}${gaps}${cut}`, warn: cut !== '' || gaps !== '', shown }
}

export function shownCount(set: HeatSet | null, now: number): number {
  if (!set) return 0
  const from = now - SHOWN_HOURS * 3_600_000
  let n = 0
  for (const d of set.detections) if (d.t >= from) n++
  return n
}

/** When some were left out to keep the file small: said under the key. */
export function thinnedText(set: HeatSet): string | null {
  if (set.thinned === 'none') return null
  const of = `${count(set.detections.length)} of ${count(set.found)} detections kept`
  return set.thinned === 'repeats'
    ? `A busy few days: where a spot was seen more than once, only the newest is shown (${of}).`
    : `A very busy few days: only the newest are shown (${of}). Where there is no mark, there may still have been heat earlier.`
}

/** What to say when heat detections couldn't be updated, and whether a saved set is still shown. */
export function heatProblem(err: unknown, savedAt: number | null, now: number): string {
  const failure = netFailure(err)
  // The server answered "not there" (no heat detections published there yet): signal isn't what to wait for.
  const notThere = failure === 'server' && netStatus(err) === 404
  // A copy that came but wasn't taken: its words for people, never the console's (sizes, checksums).
  const rejected = (err as { rejected?: unknown } | null)?.rejected === true
  const cause = (err as { cause?: unknown } | null)?.cause
  const why = notThere
    ? "the server doesn't have them yet"
    : failure === 'no-answer'
      ? "the signal is too weak: the server didn't answer"
      : failure === 'server'
        ? "the server isn't working right now"
        : failure === 'offline'
          ? 'there is no signal'
          : rejected
            ? ((err as { plain?: string }).plain ?? (cause instanceof HeatFileError ? lowerFirst(cause.message) : "what came from the server couldn't be used"))
            : err instanceof HeatFileError
              ? lowerFirst(err.message)
              : 'something went wrong'
  const again = failure && !notThere ? ' Tap ↻ in Layers to try again when you have signal.' : ''
  const why2 = /[.!?]$/.test(why) ? why : `${why}.`
  return savedAt != null
    ? `Couldn't update heat detections: ${why2} Showing the ones saved ${agoOrWhen(savedAt, now)}.`
    : `Couldn't load heat detections: ${why2} None are saved on this phone yet.${again}`
}

/** The heat came, but the phone wouldn't keep it (full, or private browsing). */
export function heatNotSaved(): string {
  return "Heat detections updated, but this phone couldn't save them: it may be full. They're shown until the app closes."
}
