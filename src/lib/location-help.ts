/**
 * What to say when the phone won't give a position. Browsers only report
 * "User denied Geolocation", and once refused they never ask again, so the
 * app has to say where the switch is.
 */

/**
 * Location is already allowed, found out without asking: only the
 * Permissions API answering "granted" says so. Where it can't tell (no
 * Permissions API, as in Safari before 16, or a web view that doesn't
 * answer) the answer is no, so the page waits for a tap that needs location
 * rather than cause a prompt nobody asked for.
 */
export async function locationAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName })
    return status?.state === 'granted'
  } catch {
    return false
  }
}

/** GeolocationPositionError codes. */
const DENIED = 1

export function gpsErrorMessage(code: number): string {
  return code === DENIED
    ? 'location is turned off for this app. Tap Locate on the map to see how to turn it on.'
    : 'no fix yet. Step into the open, away from trees and walls.'
}

export interface LocationPlatform {
  userAgent: string
  /** Tells an iPad (which says it is a Mac) from a Mac. */
  maxTouchPoints?: number
  /** Inside the crew app, where the switch is the app's own. */
  embedded: boolean
}

/** The steps to turn location back on, for this phone. */
export function locationSteps({ userAgent, maxTouchPoints = 0, embedded }: LocationPlatform): string[] {
  const ios = /\b(iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)
  if (ios && embedded)
    return [
      'Open the iPhone’s Settings, then Privacy & Security, then Location Services. Turn it on.',
      'Tap Carmanah in the list. Choose While Using the App, and turn on Precise Location.',
      'Come back here and tap Try again.',
    ]
  if (ios)
    return [
      'Open the iPhone’s Settings, then Privacy & Security, then Location Services. Turn it on.',
      'Tap Safari Websites in the list. Choose While Using the App, and turn on Precise Location.',
      'Back here, tap the button beside the web address, then Website Settings, then Location: Allow.',
      'Tap Try again.',
    ]
  if (/\bAndroid\b/i.test(userAgent) && embedded)
    return [
      'Swipe down from the top of the screen and check Location is on.',
      'Open the phone’s Settings, then Apps, then Carmanah, then Permissions, then Location.',
      'Choose Allow only while using the app, and turn on Use precise location.',
      'Come back here and tap Try again.',
    ]
  if (/\bAndroid\b/i.test(userAgent))
    return [
      'Swipe down from the top of the screen and check Location is on.',
      'Tap the button to the left of the web address, then Permissions, then Location: Allow.',
      'Tap Try again.',
    ]
  return ['Click the button beside the web address and allow location for this site.', 'Click Try again.']
}
