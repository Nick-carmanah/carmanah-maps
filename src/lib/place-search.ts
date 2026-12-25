import type { Position } from 'geojson'
import type { UserFeature } from './features'
import type { LiveFires } from './livefires'

export interface PlaceHit {
  name: string
  detail: string
  position: Position
}

/** My Data features on the map, then live fires, whose name contains the text. */
export function searchPlaces(
  text: string,
  features: UserFeature[],
  hiddenLayerIds: Set<string>,
  liveFires: LiveFires | null,
  limit = 8,
): PlaceHit[] {
  const q = text.trim().toLowerCase()
  const hits: PlaceHit[] = []
  if (q.length < 2) return hits
  for (const f of features) {
    if (hits.length >= limit) return hits
    if (hiddenLayerIds.has(f.layerId) || !f.name.toLowerCase().includes(q)) continue
    hits.push({
      name: f.name,
      detail: `My Data · ${f.kind}`,
      position: f.kind === 'pin' ? (f.coordinates as Position) : (f.coordinates as Position[])[0],
    })
  }
  for (const fire of liveFires?.points.features ?? []) {
    if (hits.length >= limit) return hits
    const p = fire.properties ?? {}
    const label = [p.INCIDENT_NAME, p.FIRE_NUMBER, p.GEOGRAPHIC_DESCRIPTION].filter(Boolean).join(' ')
    if (fire.geometry.type !== 'Point' || !label.toLowerCase().includes(q)) continue
    hits.push({
      name: String(p.INCIDENT_NAME ?? p.FIRE_NUMBER),
      detail: `Live fire · ${p.FIRE_STATUS}`,
      position: fire.geometry.coordinates,
    })
  }
  return hits
}
