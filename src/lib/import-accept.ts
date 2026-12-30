/**
 * The `accept` attribute for the import file picker, which has to differ by
 * platform (findings in docs/avenza-layers.md, "File pickers on phones"):
 *
 * - iPhone and iPad: WebKit drops the extensions it has no type for (.kml,
 *   .kmz, .gpx), so those files, and files with no extension, are greyed out
 *   in the Files picker. Adding `application/octet-stream` makes every file
 *   selectable. Verified in iOS Safari.
 * - Android: broad types that are not pictures, sound or video, then the
 *   extensions. With no `accept` at all, Chrome asks for the camera before
 *   its picker (it offers a photo as a file), and once that is refused twice
 *   Android stops asking, so Scan QR can only say the camera is off. Chrome
 *   asks only when `accept` is empty or names pictures or video. The broad
 *   types are for a picker that filters by type, as the crew app's web view
 *   does: a KML whose provider calls it application/octet-stream or text/xml
 *   stays pickable. (Chrome itself turns an extension Android has no type for,
 *   .gpx or .geojson, into octet-stream and then greys out nothing.) Verified
 *   on an Android 16 emulator in Chrome 133: no camera question, and every
 *   map file pickable, typed as KML, octet-stream, text/xml or text/plain.
 * - Anywhere else the extension list works and keeps the picker tidy.
 *
 * Because any file can be picked on a phone, the import path decides what a
 * file is by its content (src/lib/importers.ts).
 */

/** What the app imports, by extension. */
export const IMPORT_EXTENSIONS = '.kml,.kmz,.gpx,.zip,.shp,.csv,.geojson,.json,.pdf'

/**
 * Android: every type a map file's provider may report (KML, KMZ, zip, PDF,
 * JSON, octet-stream for no extension; text/xml, text/plain, CSV), and no
 * picture, sound or video type, so no camera.
 */
export const ANDROID_TYPES = 'application/*,text/*'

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

/** `accept` for the import `<input type="file">`. */
export function importAccept(platform: PickerPlatform): string {
  const phone = phoneKind(platform)
  if (phone === 'android') return `${ANDROID_TYPES},${IMPORT_EXTENSIONS}`
  return phone === 'ios' ? `${IMPORT_EXTENSIONS},application/octet-stream` : IMPORT_EXTENSIONS
}
