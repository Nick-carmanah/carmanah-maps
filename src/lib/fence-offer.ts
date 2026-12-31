/**
 * Geofences that come in with an import arrive with their alerts off
 * (src/lib/kml.ts): a file must not switch on location or notifications by
 * itself. A fence someone believes is on when it is off is a hazard, so the
 * note that confirms the import says so, and its one button turns on the
 * alerts the file had on. That tap is what asks for location and for
 * notifications.
 */

/** How long the note with the button stays (a plain note stays 3.5 s). */
export const FENCE_OFFER_MS = 12_000

/**
 * The note's sentence. `ofThisImport`: the fences are all this import's
 * ("Its …"); otherwise they came with the files just imported together.
 */
export function fencesOffText(count: number, ofThisImport: boolean): string {
  if (ofThisImport) return count === 1 ? 'Its geofence alert is off.' : `Its ${count} geofence alerts are off.`
  return count === 1
    ? 'A geofence alert in what was just imported is off.'
    : `${count} geofence alerts in what was just imported are off.`
}

/** The button's words. */
export function fencesOnLabel(count: number): string {
  return count === 1 ? 'Turn on alert' : 'Turn on alerts'
}
