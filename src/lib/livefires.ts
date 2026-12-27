import type { FeatureCollection } from 'geojson'
import { netFailure, fetchWithin, serverError } from './net'

// BC Wildfire Service public feature services (CORS-enabled, no key needed).
const BASE = 'https://services6.arcgis.com/ubm4tcTYICKBpist/ArcGIS/rest/services'

/**
 * The credit in the map's corner while fires are shown. Both layers ("Fire
 * Locations - Current" and "Fire Perimeters - Current" in the BC Data
 * Catalogue) are under the Open Government Licence – British Columbia, which
 * asks for this statement and, where possible, a link to the licence. The
 * licence also forbids suggesting the Province endorses the app, so the
 * credit names the source and nothing more.
 */
export const LIVE_FIRES_CREDIT =
  'Fires: BC Wildfire Service. Contains information licensed under the ' +
  '<a href="https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc" target="_blank">Open Government Licence – British Columbia</a>'

export interface LiveFires {
  fetchedAt: number
  points: FeatureCollection
  perimeters: FeatureCollection
}

async function queryLayer(service: string): Promise<FeatureCollection> {
  const params = new URLSearchParams({
    where: "FIRE_STATUS <> 'Out'",
    outFields: '*',
    outSR: '4326',
    geometryPrecision: '5',
    f: 'geojson',
  })
  // Within the app's time limit (src/lib/net.ts): a weak bar that never
  // answers is told apart from no signal, and both end in about 8 s.
  const res = await fetchWithin(`${BASE}/${service}/FeatureServer/0/query?${params}`)
  if (!res.ok) throw serverError(res, 'BC Wildfire Service')
  return res.json()
}

export async function fetchLiveFires(): Promise<LiveFires> {
  const [points, perimeters] = await Promise.all([
    queryLayer('BCWS_ActiveFires_PublicView'),
    queryLayer('BCWS_FirePerimeters_PublicView'),
  ])
  return { fetchedAt: Date.now(), points, perimeters }
}

/**
 * What to say when live fires couldn't be updated: why, and whether fires
 * saved earlier are still on the map (`savedAt`, when they were fetched) or
 * there are none to show.
 */
export function liveFiresProblem(err: unknown, savedAt: number | null): string {
  const failure = netFailure(err)
  const why =
    failure === 'no-answer'
      ? "the signal is too weak: BC Wildfire Service didn't answer"
      : failure === 'server'
        ? "BC Wildfire Service isn't working right now"
        : 'there is no signal'
  return savedAt != null
    ? `Couldn't update live fires: ${why}. Showing the fires saved ${formatAge(savedAt)}.`
    : `Couldn't load live fires: ${why}. None are saved on this phone yet. Tap ↻ in Layers to try again when you have signal.`
}

/** "Out of Control" → red, etc. Mirrors BCWS map conventions. */
export const STATUS_COLORS: Record<string, string> = {
  'Out of Control': '#ef4444',
  'Being Held': '#f97316',
  'Under Control': '#22c55e',
  New: '#a855f7',
}

export const STATUS_FALLBACK_COLOR = '#eab308'

export function formatAge(fetchedAt: number): string {
  const mins = Math.round((Date.now() - fetchedAt) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} d ago`
}
