import { fetchWithin, serverError } from '../net'
import { decodeHeatFile, HeatFileError, MAX_FILE_BYTES, type HeatSet } from './format'

/**
 * Where the phone gets heat detections, until the daily job's store takes
 * over (docs/heat-detections.md, "What is not built here"): one file at a
 * plain address, set when the app is built. Not a secret: the file is public
 * data. Unset, the layer isn't offered at all.
 */
export const HEAT_URL: string = (import.meta.env.VITE_HEAT_DETECTIONS_URL ?? '').trim()

/** What is kept on the phone: the file as it came, and when it came. */
export interface SavedHeat {
  text: string
  savedAt: number
}

/** The key the saved copy is kept under (a shared cache: src/lib/storage/shared-db.ts). */
export const HEAT_CACHE_KEY = 'heatdetections'

/**
 * Download and read the file. Within the app's time limit (src/lib/net.ts),
 * so a weak bar never hangs it; capped in size; checked by decodeHeatFile.
 */
export async function fetchHeat(url: string, fetchFn?: typeof fetch): Promise<{ text: string; set: HeatSet }> {
  const res = await fetchWithin(url, { cache: 'no-cache' }, fetchFn ? { fetch: fetchFn } : {})
  if (!res.ok) throw serverError(res, 'The heat detections server')
  const length = Number(res.headers.get('content-length'))
  if (length > MAX_FILE_BYTES) {
    void res.body?.cancel().catch(() => {})
    throw new HeatFileError('The heat detections file is too big to read.')
  }
  const text = await res.text()
  return { text, set: decodeHeatFile(text).set }
}

/**
 * A saved copy read back, or null if it can't be read any more (a newer app
 * wrote it, say). Its date is checked against when it was saved, not against
 * the phone's clock now: heat already on the phone stays if the clock has
 * since been set back.
 */
export function readSaved(saved: SavedHeat | undefined | null): HeatSet | null {
  if (!saved || typeof saved.text !== 'string') return null
  const savedAt = Number.isFinite(saved.savedAt) ? saved.savedAt : Date.now()
  try {
    return decodeHeatFile(saved.text, savedAt).set
  } catch {
    return null
  }
}
