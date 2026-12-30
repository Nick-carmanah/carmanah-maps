/**
 * The `accept` attribute for the import file picker, which has to differ by
 * platform (findings in docs/avenza-layers.md, "File pickers on phones"):
 *
 * - iPhone and iPad: WebKit drops the extensions it has no type for (.kml,
 *   .kmz, .gpx), so those files, and files with no extension, are greyed out
 *   in the Files picker. Adding `application/octet-stream` makes every file
 *   selectable. Verified in iOS Safari.
 * - Android, in a browser: broad types that are not pictures, sound or
 *   video, then the extensions. With no `accept` at all, Chrome asks for the
 *   camera before its picker (it offers a photo as a file), and once that is
 *   refused twice Android stops asking, so Scan QR can only say the camera is
 *   off. Chrome asks only when `accept` is empty or names pictures or video.
 *   Chrome turns an extension Android has no type for (.gpx, .geojson) into
 *   octet-stream and then greys out nothing; the broad types keep every map
 *   file pickable should it ever filter. Verified on an Android 16 emulator
 *   in Chrome 133: no camera question, and every map file pickable, typed as
 *   KML, octet-stream, text/xml or text/plain. (Chrome 87 may still list the
 *   camera among the sources when it already has the camera permission; it
 *   asks nothing.)
 * - Android, in the crew app: no `accept`, as before. Its web view asks for
 *   the camera only for an input with `capture` (this one has none), and it
 *   filters strictly by type: a file whose provider reports a type outside
 *   any list (binary/octet-stream, or none, from some chat and drive apps)
 *   would be greyed out. No `accept` lets every file through.
 * - Anywhere else the extension list works and keeps the picker tidy.
 *
 * Because any file can be picked on a phone, the import path decides what a
 * file is by its content (src/lib/importers.ts).
 */

/** What the app imports, by extension. */
export const IMPORT_EXTENSIONS = '.kml,.kmz,.gpx,.zip,.shp,.csv,.geojson,.json,.pdf'

/**
 * Android browsers: every type a map file's provider may report (KML, KMZ,
 * zip, PDF, JSON, octet-stream for no extension; text/xml, text/plain, CSV),
 * and no picture, sound or video type, so no camera.
 */
export const ANDROID_TYPES = 'application/*,text/*'

export interface PickerPlatform {
  userAgent: string
  /** `navigator.maxTouchPoints`: tells an iPad (which says it is a Mac) from a Mac. */
  maxTouchPoints?: number
}

/** Where the import picker opens: the crew app's web view or a browser. */
export interface ImportPlatform extends PickerPlatform {
  /** In the crew app (src/lib/embedded.ts), not a browser. Required: the crew app on Android must not get a type filter. */
  embedded: boolean
}

/** Which phone or tablet this is, or null for a computer. */
export function phoneKind({ userAgent, maxTouchPoints = 0 }: PickerPlatform): 'ios' | 'android' | null {
  if (/\bAndroid\b/i.test(userAgent)) return 'android'
  const ios =
    /\b(iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)
  return ios ? 'ios' : null
}

/** `accept` for the import `<input type="file">`; undefined = leave the attribute off. */
export function importAccept(platform: ImportPlatform): string | undefined {
  const phone = phoneKind(platform)
  if (phone === 'android') return platform.embedded ? undefined : `${ANDROID_TYPES},${IMPORT_EXTENSIONS}`
  return phone === 'ios' ? `${IMPORT_EXTENSIONS},application/octet-stream` : IMPORT_EXTENSIONS
}
