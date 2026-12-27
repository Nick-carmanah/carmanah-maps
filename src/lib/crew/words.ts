/**
 * What "Share with crew" says, in one place: plain words for crews, and the
 * one promise kept everywhere, "only what you choose to share". No live
 * position, nothing shared by itself.
 */
import type { CrewList, CrewListItem, CrewStatus } from './bridge'
import type { CrewTrackShape } from './item'

/** "14:02" today, "Tue 14:02" this week, "Dec 12, 14:02" before that. */
export function shortWhen(ms: number, now = Date.now()): string {
  const when = new Date(ms)
  const time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (when.toDateString() === new Date(now).toDateString()) return time
  if (Math.abs(now - ms) < 6 * 24 * 3600_000) return `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`
  return `${when.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

/** "3 min ago", "2 h ago", "3 d ago". */
export function ago(ms: number, now = Date.now()): string {
  const mins = Math.round((now - ms) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} d ago`
}

/** When the track was walked, else when it was shared: what its title says. */
export function trackTime(item: CrewListItem, track?: CrewTrackShape): number | null {
  return track?.startedAt ?? item.madeAt ?? item.sharedAt
}

/** "<who>'s track, <time>": the label of a crew-mate's track, in the list and on its sheet. */
export function crewTrackTitle(item: CrewListItem, track?: CrewTrackShape, now = Date.now()): string {
  const when = trackTime(item, track)
  return `${item.by.label}’s track${when ? `, ${shortWhen(when, now)}` : ''}`
}

/** Where the crew's list came from and how old it is: always shown with the layer. */
export function asOfLine(list: CrewList | null, status: CrewStatus | null, now = Date.now()): string {
  if (!list) return 'The crew app hasn’t said yet.'
  const asOf = list.asOf ?? status?.asOf ?? null
  const when = asOf ? `as of ${shortWhen(asOf, now)} (${ago(asOf, now)})` : 'time not known'
  return list.fromServer ? `From the crew app, ${when}.` : `The crew app’s copy on this phone, ${when}. Newer tracks come when it has signal.`
}

export const SHARE_PROMISE = 'Only what you choose to share. Nothing is shared by itself, and never where you are now.'

/** Who will see it, in the app's words if it gave them. */
export function audienceLine(status: CrewStatus | null): string {
  return status?.audience ? `Who will see it: ${status.audience}.` : 'Who will see it: the people on your crew in the crew app.'
}

export const WHAT_IS_SENT =
  'What is sent: the line, its start and end time and its length. Not its name, notes or photos.'

export const LONG_WAITS =
  'With no signal it waits in the crew app until it can be sent. That can be until you next open Home with signal.'
