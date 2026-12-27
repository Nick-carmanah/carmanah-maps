/**
 * What "Share with crew" says, in one place: plain words for crews, and the
 * one promise kept everywhere, "only what you choose to share". No live
 * position, nothing shared by itself.
 */
import type { CrewList, CrewListItem, CrewStatus } from './bridge'
import type { CrewTrackShape } from './item'
import type { ShareView } from './session'
import type { ShareState } from './shares'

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
  // A time ahead of this phone's clock (the phone's clock is behind): its time, and no "just now".
  const when = asOf ? `as of ${shortWhen(asOf, now)}${asOf > now + 60_000 ? '' : ` (${ago(asOf, now)})`}` : 'time not known'
  return list.fromServer ? `From the crew app, ${when}.` : `The crew app’s copy on this phone, ${when}. Newer tracks come when it has signal.`
}

export const SHARE_PROMISE = 'Only what you choose to share. Nothing is shared by itself, and never where you are now.'

/** Who will see it, in the app's words if it gave them. */
export function audienceLine(status: CrewStatus | null): string {
  return status?.audience ? `Who will see it: ${status.audience}.` : 'Who will see it: the people on your crew in the crew app.'
}

export const WHAT_IS_SENT =
  'What is sent: the line, its start and end time and its length. Not its name, notes or photos.'

/**
 * What deleting tracks from the person's map leaves with the crew, said only
 * as far as it is known, in under 20 words; null when none was shared.
 * The states are those of the deleted tracks' shares.
 */
export function deletedShareWords(states: readonly ShareState[]): string | null {
  if (!states.length) return null
  const sent = states.filter((s) => s === 'sent').length
  if (sent > 1) return `Deleted here, but the crew still has ${sent} of these tracks. Stop them: Layers → Crew tracks.`
  const where = 'Stop it: Layers → Crew tracks.'
  if (sent === 1) return `Deleted here, but the crew still has it. ${where}`
  if (states.some((s) => s === 'waiting' || s === 'sending')) return `Deleted here, but still set to go to the crew, or may have gone. ${where}`
  return `Deleted here. The crew may still have it. ${where}`
}

export const LONG_WAITS =
  'With no signal it waits in the crew app until it can be sent. That can be until you next open Home with signal.'

/** An empty Crew layer, said for what it is. */
export function emptyListLine(list: CrewList): string {
  if (!list.items.length && list.skipped > 0) return 'The crew’s list couldn’t be read. It’s asked for again when the crew app has it.'
  return list.fromServer ? 'No crew-mate has shared a track.' : 'No crew-mate’s track is on this phone yet.'
}

/** The one word over a share's state on its track's sheet. */
export function shareStateWord(view: Extract<ShareView, { kind: 'shared' }>): string {
  switch (view.state) {
    case 'sending':
      return view.busy ? 'Sending' : 'Not confirmed'
    case 'waiting':
      return 'Waiting for signal'
    case 'sent':
      return 'Shared'
    case 'removing':
      return 'Stopping'
    case 'stopping':
      return view.busy ? 'Stopping…' : 'Stopping not confirmed'
  }
}

/** What a share's state means, in a line. Who has it only when a fresh list from the server for this deployment says so. */
export function shareStateLine(view: Extract<ShareView, { kind: 'shared' }>, status: CrewStatus | null): string {
  switch (view.state) {
    case 'sending':
      if (view.busy) return 'Sending to the crew app…'
      return view.changed
        ? 'Not confirmed: the crew app hasn’t said it has this. Share this version, or stop sharing it.'
        : 'Not confirmed: the crew app hasn’t said it has this. Try again, or stop sharing it.'
    case 'waiting':
      return 'Waiting for signal. The crew app sends it when it has signal; that can be until you next open Home.'
    case 'sent':
      if (view.listed === true && status?.audience) return `Shared with the crew: ${status.audience}.`
      if (view.listed === false) return 'Shared, but it isn’t in the crew’s list now (another deployment, or taken off).'
      return 'Shared with the crew.'
    case 'removing':
      return 'Stopping sharing: waiting for signal. The crew app does it when it has signal.'
    case 'stopping':
      return view.busy
        ? 'Asking the crew app to stop sharing it…'
        : 'Stopping isn’t confirmed: the crew app hasn’t said it’s done, so the crew may still have it.'
  }
}

/** An earlier version of the same track, still with the crew or on its way off. */
export function olderLine(view: Extract<ShareView, { kind: 'shared' }>): string {
  const stillShared = view.older.some((r) => r.state !== 'removing')
  if (view.state !== 'sent') return 'The crew keeps the earlier version until this one is sent.'
  return stillShared
    ? 'The earlier version is still shared: taking it off isn’t confirmed.'
    : 'The earlier version is coming off when the crew app has signal.'
}

/** A row of "Shared by you": its state, and what a call on its way is doing. */
export function myShareWord(state: ShareState, busy = false): string {
  switch (state) {
    case 'sending':
      return busy ? 'Sending' : 'Not confirmed'
    case 'waiting':
      return 'Waiting for signal'
    case 'sent':
      return 'Shared'
    case 'removing':
      return 'Stopping: waiting for signal'
    case 'stopping':
      return busy ? 'Stopping…' : 'Stopping not confirmed'
  }
}
