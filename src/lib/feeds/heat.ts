// Satellite heat detections as a daily feed (docs/heat-detections.md, "The
// daily feed"): NASA FIRMS's Canada 7-day files, read by the daily job only,
// since NASA's server sends no CORS headers. The heat code itself is in
// src/lib/heat/; this is the feed's side of it (./source.ts says what each
// field is).
//
// Shared by the app and the job: no DOM, no Node, imports carry .ts.

import { inputKind, splitCsvLine } from '../heat/convert.ts'
import {
  FIRMS_CANADA_7D,
  FIRMS_FILE_MAX_BYTES,
  firmsFileProblem,
  HEAT_FEED_ID,
  HEAT_FEED_MAX_BYTES,
  heatFeedData,
  heatImplausible,
  parseHeatFeedData,
  sameHeatData,
  type FirmsFile,
} from '../heat/feed.ts'
import { decodeHeatFile, type HeatFileJson } from '../heat/format.ts'
import type { FeedSource, GetJson } from './source.ts'

/** The credit a copy carries (plain text; the map shows its own, linked: src/lib/heat/layer.ts). */
export const HEAT_FEED_CREDIT = {
  'nasa-firms': 'Heat detections: NASA FIRMS. Not for tactical decisions (LANCE disclaimer).',
  'nrcan-cwfis':
    'Heat detections: Canadian Forest Service. Canadian Wildland Fire Information System (CWFIS), Natural Resources Canada, Canadian Forest Service, Northern Forestry Centre, Edmonton, Alberta. Contains information licensed under the Open Government Licence – Canada.',
} as const

/** Wait before asking NASA again, once: a passing fault shouldn't turn the run red (GitHub emails each red run). */
const RETRY_WAIT_MS = 20_000

/** One of NASA's files, asked for again once if it fails. */
async function getOnce(get: GetJson, f: FirmsFile, retryWaitMs: number): Promise<string> {
  try {
    return await get.text(f.url, f.what)
  } catch {
    await new Promise((ok) => setTimeout(ok, retryWaitMs))
    return get.text(f.url, f.what)
  }
}

/**
 * NASA's three files, one after another, each judged on its own (a web page
 * in its place, no rows at all, mostly rows that can't be read: the run
 * fails and says which file), then the day file's data as of `now`.
 */
async function fetchFirms(get: GetJson, now: number, retryWaitMs: number): Promise<HeatFileJson> {
  const texts: string[] = []
  for (const f of FIRMS_CANADA_7D) {
    const text = await getOnce(get, f, retryWaitMs)
    const kind = inputKind(splitCsvLine(text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? ''))
    const wanted = f.sats.includes('Aqua') ? 'firms-modis' : 'firms-viirs'
    if (kind !== wanted) throw new Error(`${f.what} isn't one of NASA's hotspot files (a web page in its place?)`)
    texts.push(text)
  }
  const { data, perFile } = heatFeedData(texts, now)
  FIRMS_CANADA_7D.forEach((f, i) => {
    const why = firmsFileProblem(f, perFile[i])
    if (why) throw new Error(why)
  })
  return data
}

const asSet = (data: HeatFileJson) => decodeHeatFile(data, Infinity).set

/**
 * The feed, with the clock it dates a fetch by when the job doesn't hand it
 * the run's time, and the wait before asking NASA again (tests pass their own).
 */
export function heatFeedSource(clock: () => number = Date.now, retryWaitMs = RETRY_WAIT_MS): FeedSource<HeatFileJson, HeatFileJson> {
  return {
    id: HEAT_FEED_ID,
    name: 'heat detections',
    publisher: 'NASA FIRMS',
    credit: HEAT_FEED_CREDIT['nasa-firms'],
    creditOf: (data) => HEAT_FEED_CREDIT[data.source] ?? HEAT_FEED_CREDIT['nasa-firms'],
    // All three files or nothing, each judged on its own: a copy missing a satellite would look like less heat.
    fetchDirect: (get, _key, now) => fetchFirms(get, now ?? clock(), retryWaitMs),
    // Job only: NASA's server sends no CORS headers. With no bucket the layer isn't offered.
    phoneFetch: false,
    parse: parseHeatFeedData,
    implausible: (next, prev, now) => heatImplausible(asSet(next), prev && { data: asSet(prev.data), fetchedAt: prev.fetchedAt }, now),
    sameData: sameHeatData,
    // Earlier days keep every detection: the phone puts them together (src/lib/heat/feed.ts, heatOnPhone).
    history: (data) => data,
    parseHistory: parseHeatFeedData,
    // A day file: at most 100,000 detections, about 4.5 MB; refused past 16 MiB.
    maxBytes: HEAT_FEED_MAX_BYTES,
    // NASA's 7-day files on a bad week: tens of MB each.
    maxFetchBytes: FIRMS_FILE_MAX_BYTES,
    // NASA rewrites them hourly; between passes nothing changes, and the day file stays as it is (sameData).
    jobEveryMinutes: 60,
  }
}

export const heatSource = heatFeedSource()
