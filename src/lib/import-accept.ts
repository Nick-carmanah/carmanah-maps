/**
 * The `accept` attribute for the import file picker, which has to differ by
 * platform (findings in docs/avenza-layers.md, "File pickers on phones"):
 *
 * - iPhone and iPad: WebKit drops the extensions it has no type for (.kml,
 *   .kmz, .gpx), so those files, and files with no extension, are greyed out
 *   in the Files picker. Adding `application/octet-stream` makes every file
 *   selectable. Verified in iOS Safari.
 * - Android: Chrome and the Capacitor web view turn the extensions into a
 *   strict MIME filter, and a KML whose provider reports another type
 *   (octet-stream, text/xml) is greyed out. No `accept` at all lets every
 *   file through. Reasoned from their source; needs a real-phone test.
 * - Anywhere else the extension list works and keeps the picker tidy.
 *
 * Because any file can be picked on a phone, the import path decides what a
 * file is by its content (src/lib/importers.ts).
 */

/** What the app imports, by extension. */
export const IMPORT_EXTENSIONS = '.kml,.kmz,.gpx,.zip,.shp,.csv,.geojson,.json,.pdf'

export interface PickerPlatform {
  userAgent: string
  /** `navigator.maxTouchPoints`: tells an iPad (which says it is a Mac) from a Mac. */
  maxTouchPoints?: number
}

/** Which phone or tablet this is, or null for a computer. */
export function phoneKind({ userAgent, maxTouchPoints = 0 }: PickerPlatform): 'ios' | 'android' | null {
  if (/\bAndroid\b/i.test(userAgent)) return 'android'
  const ios =
    /\b(iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)
  return ios ? 'ios' : null
}

/** `accept` for the import `<input type="file">`; undefined = leave the attribute off. */
export function importAccept(platform: PickerPlatform): string | undefined {
  const phone = phoneKind(platform)
  if (phone === 'android') return undefined
  return phone === 'ios' ? `${IMPORT_EXTENSIONS},application/octet-stream` : IMPORT_EXTENSIONS
}
