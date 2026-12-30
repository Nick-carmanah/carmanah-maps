/**
 * The tool bar under the map (components/ToolBar.tsx): what is on it, what
 * its sheets list, and where everything from the old Tools menu went. Nothing
 * is drawn here, so the tests can check that no tool was lost and that each
 * is still within two taps.
 */

export type BarButtonId = 'mark' | 'measure' | 'track' | 'goto' | 'more'

export const BAR_BUTTONS: { id: BarButtonId; label: string }[] = [
  { id: 'mark', label: 'Mark' },
  { id: 'measure', label: 'Measure' },
  { id: 'track', label: 'Track' },
  { id: 'goto', label: 'Go to' },
  { id: 'more', label: 'More' },
]

/** One row of a sheet the bar opens. */
export interface BarRow {
  key: string
  icon: string
  label: string
  /** A second, smaller line. */
  note?: string
  disabled?: boolean
  /** The sheet stays open after a tap (the first tap of two). */
  stayOpen?: boolean
  action: () => void
}

/** A tool another part of the app lists itself (hooks/useGpsTools.tsx). */
export interface ListedTool {
  icon: string
  label: string
  action: () => void
}

// ---- More ----

export const MORE_LABELS = {
  pin: 'Pin at a place on the map',
  offline: 'Offline maps',
  import: 'Import KML/KMZ, GPX, CSV, shapefile or GeoPDF',
  sendArea: 'Send this area as a map',
  settings: 'Profile and settings',
} as const

export type OwnMoreRow = keyof typeof MORE_LABELS

/**
 * The tag on More while an offline map is being saved. It sits on a corner of
 * a button as narrow as 60 px, so it is a percentage or one short word: the
 * Offline maps row in More says the rest (downloadNote).
 *
 * @param status "45%", "Waiting" (for signal), "Saving" (nothing counted yet), or ''
 */
export function downloadBadge(status: string): string {
  if (!status) return ''
  if (/^\d+%$/.test(status)) return status
  return status === 'Waiting' ? 'Wait' : '0%'
}

/** What the mark on More means, said to a screen reader and under Offline maps (the map's own note, ../components/MapNotice.tsx). */
export const UNSAVED_WORDS = "This view isn't saved for offline use"

/** The same in words, under Offline maps in More. */
export function downloadNote(status: string): string | undefined {
  if (!status) return undefined
  if (status === 'Waiting') return 'Saving a map: waiting for signal'
  return /^\d+%$/.test(status) ? `Saving a map now: ${status}` : 'Saving a map now'
}

/**
 * More: everything that isn't on the bar itself. The GPS tools list
 * themselves and are shown as they come, so one added there appears here.
 *
 * @param download short progress of an offline download ("45%", "Waiting"), or ''
 * @param unsaved the view isn't saved and its note has no room on the map: Offline maps says so
 */
export function moreRows(input: {
  actions: Record<OwnMoreRow, () => void>
  gpsTools: ListedTool[]
  download: string
  unsaved: boolean
}): BarRow[] {
  const { actions, gpsTools, download, unsaved } = input
  const own = (key: OwnMoreRow, icon: string, note?: string): BarRow => ({
    key,
    icon,
    label: MORE_LABELS[key],
    note,
    action: actions[key],
  })
  return [
    own('pin', '📍'),
    // One line each, so the whole list fits a small phone; the second line is only for news.
    own('offline', '📥', downloadNote(download) ?? (unsaved ? UNSAVED_WORDS : undefined)),
    ...gpsTools.map((t) => ({ key: `gps:${t.label}`, icon: t.icon, label: t.label, action: t.action })),
    own('import', '📂'),
    own('sendArea', '🗺'),
    own('settings', '⚙️'),
  ]
}

// ---- Track ----

export type TrackPhase = 'idle' | 'recording' | 'paused' | 'review'

export const TRACK_LABELS = {
  start: 'Record a track',
  pause: 'Pause',
  resume: 'Resume',
  stop: 'Stop',
  saveLine: 'Save track',
  saveArea: 'Save as area',
  discard: 'Discard',
} as const

export type TrackAction = keyof typeof TRACK_LABELS

/** Labels that change with the track's state. */
export const TRACK_STATE_LABELS = {
  /** Resume, for a track brought back after Maps closed. */
  carryOn: 'Carry on recording',
  /** Discard after its first tap. */
  discardArmed: 'Tap again to discard',
  saving: 'Saving…',
} as const

export interface TrackRowState {
  /** Discard has had its first tap. */
  discardArmed?: boolean
  /** Brought back after Maps closed, and not carried on yet. */
  recovered?: boolean
  /** A save is under way. */
  saving?: boolean
}

/**
 * What the Track button does. Not recording: one tap starts. While a track
 * is running a tap never pauses or stops it by itself (a stray thumb on the
 * bar would lose part of the track): it opens these rows.
 */
export function trackRows(
  phase: TrackPhase,
  actions: Record<TrackAction, () => void>,
  pointCount: number,
  state: TrackRowState = {},
): BarRow[] {
  const row = (key: TrackAction, icon: string, extra: Partial<BarRow> = {}): BarRow => ({
    key,
    icon,
    label: TRACK_LABELS[key],
    action: actions[key],
    ...extra,
  })
  const saving = state.saving ? { disabled: true, note: TRACK_STATE_LABELS.saving } : {}
  // Discard takes two taps, like deleting a layer: the first one only asks.
  const discard = row(
    'discard',
    '🗑',
    state.discardArmed
      ? { label: TRACK_STATE_LABELS.discardArmed, disabled: state.saving }
      : { stayOpen: true, disabled: state.saving, note: 'Asks again before it throws the track away' },
  )
  if (phase === 'paused' && state.recovered) {
    return [row('resume', '▶', { label: TRACK_STATE_LABELS.carryOn }), row('saveLine', '💾', saving), discard]
  }
  switch (phase) {
    case 'idle':
      return [row('start', '⏺')]
    case 'recording':
      return [row('pause', '⏸'), row('stop', '⏹', { note: 'Then save it as a track or an area, or discard it' })]
    case 'paused':
      return [row('resume', '▶'), row('stop', '⏹', { note: 'Then save it as a track or an area, or discard it' })]
    case 'review':
      return [
        row('saveLine', '💾', saving),
        row('saveArea', '⬠', pointCount < 3 ? { disabled: true, note: 'Needs at least 3 points' } : saving),
        discard,
      ]
  }
}

/**
 * Two things Android's Back closes that a tap on the bar leaves as they are,
 * by the name each gives the back stack (hooks/useBackLayer.ts): the map
 * screen itself, and a drawing being measured.
 */
export const MAP_SCREEN_LAYER = 'map'
export const MEASURE_LAYER = 'measure'

/**
 * The sheet of the bar's that is on screen. The Track sheet has nothing to
 * show without a track: if the track is gone (location refused before its
 * first point), so is the sheet, and so must its place in Android's Back be.
 */
export function barSheetShown(sheet: 'more' | 'track' | null, track: TrackPhase): 'more' | 'track' | null {
  return sheet === 'track' && track === 'idle' ? null : sheet
}

/**
 * What a tap on Measure does. It starts measuring, and stops it again while
 * nothing is drawn. A drawing with points is kept: a stray thumb or a double
 * tap on the bar must not throw away a perimeter. Its own bar ends it (Save
 * line, Save area, Done).
 */
export function measureTap(measuring: boolean, points: number): 'start' | 'stop' | 'keep' {
  if (!measuring) return 'start'
  return points > 0 ? 'keep' : 'stop'
}

/** What the Track button shows: a running track is seen without opening anything. */
export function trackButton(phase: TrackPhase, elapsed: string): { label: string; title: string; state?: string } {
  switch (phase) {
    case 'idle':
      return { label: 'Track', title: 'Track: record where you walk' }
    case 'recording':
      return { label: elapsed, title: `Recording a track: ${elapsed}. Tap to pause or stop`, state: 'recording' }
    case 'paused':
      return { label: 'Paused', title: 'The track is paused. Tap to resume or stop', state: 'paused' }
    case 'review':
      return { label: 'Save?', title: 'The track is stopped. Tap to save or discard it', state: 'review' }
  }
}

// ---- Go to ----

/** Rows of the Go to sheet (components/NavSheet.tsx draws them). */
export const GOTO_LABELS = {
  crosshair: 'Go to the crosshair',
  find: 'Find by coordinates or name',
  feature: 'Go to a placemark or feature',
  route: 'Plan a route',
  project: 'Project a point',
  end: 'End navigation',
} as const

// ---- Where the Tools menu went ----

export interface ToolHome {
  /** What it was called in the Tools menu (or which map button it was). */
  was: string
  button: BarButtonId
  /** The row to tap in the sheet that button opens; none when the button does it. */
  row?: string
}

export const TOOL_HOMES: ToolHome[] = [
  // Mark pins where you are or at the crosshair in one tap; choosing the place is in More.
  { was: 'Drop a pin', button: 'more', row: MORE_LABELS.pin },
  { was: 'Draw and measure', button: 'measure' },
  { was: 'Record GPS track', button: 'track' },
  { was: 'Stop GPS track', button: 'track', row: TRACK_LABELS.stop },
  // Also one tap on the coordinate bar at the top of the map, as before.
  { was: 'Find by coordinates or name', button: 'goto', row: GOTO_LABELS.find },
  { was: 'Plot GPS average', button: 'more', row: 'Plot GPS average' },
  { was: 'GPS info', button: 'more', row: 'GPS info' },
  { was: 'View crosshair in Google Maps', button: 'more', row: 'View crosshair in Google Maps' },
  { was: 'Plot photos', button: 'more', row: 'Plot photos' },
  { was: 'Navigate: go to, routes, project a point', button: 'goto' },
  { was: 'Import KML/KMZ, GPX, CSV, shapefile or GeoPDF', button: 'more', row: MORE_LABELS.import },
  { was: 'Send this area as a map', button: 'more', row: MORE_LABELS.sendArea },
  { was: 'Profile and settings', button: 'more', row: MORE_LABELS.settings },
  { was: 'Offline (map button)', button: 'more', row: MORE_LABELS.offline },
]

/** Taps from the map to the tool. */
export function tapsTo(home: ToolHome): number {
  return home.row ? 2 : 1
}
