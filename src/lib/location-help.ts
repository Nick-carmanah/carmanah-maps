/**
 * What to say when the phone won't give a position. Browsers only report
 * "User denied Geolocation", and once refused they never ask again, so the
 * app has to say where the switch is.
 */

/** How long the Permissions API may take to say whether location is allowed before the page takes it as "can't tell". */
export const PERMISSION_ANSWER_LIMIT_MS = 1000

/**
 * Whether location is allowed, found out without asking: the page's one way
 * of asking the Permissions API about it, so no answer can stop the page.
 * 'unknown' where the page can't tell: no Permissions API (Safari before
 * 16), a query that throws (at once or later), or one with no answer within
 * PERMISSION_ANSWER_LIMIT_MS (it answers in milliseconds where it answers at
 * all). A later answer is not waited for.
 */
export function locationPermission(): Promise<PermissionState | 'unknown'> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => resolve('unknown'), PERMISSION_ANSWER_LIMIT_MS)
    const done = (state: PermissionState | 'unknown') => {
      clearTimeout(limit)
      resolve(state)
    }
    try {
      const query = navigator.permissions?.query({ name: 'geolocation' as PermissionName })
      if (!query) return done('unknown')
      query.then(
        (status) => done(status?.state ?? 'unknown'),
        () => done('unknown'),
      )
    } catch {
      done('unknown')
    }
  })
}

/**
 * Location is already allowed, found out without asking: only the
 * Permissions API answering "granted" within PERMISSION_ANSWER_LIMIT_MS says
 * so. Where it can't tell (no Permissions API, a query that throws or fails,
 * or one still unanswered at the limit), the answer is no, so the page waits
 * for a tap that needs location rather than cause a prompt nobody asked for.
 */
export async function locationAllowed(): Promise<boolean> {
  return (await locationPermission()) === 'granted'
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
