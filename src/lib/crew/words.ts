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
      // A mark's change goes by itself, as a new version, once its sheet closes.
      if (view.changed && view.item === 'mark')
        return 'Not confirmed: the crew app hasn’t said it has this. It goes again, as it is now, when you close this sheet.'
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

// ---- Marks, and sharing by kind (kinds.ts) ----

/** On a mark's sheet and over the Crew layer: true whether or not a kind is kept shared. */
export const CREW_PROMISE = 'Only what you choose to share, and never where you are now.'

/** On the share screen: what is chosen, said for both kinds. */
export const KINDS_PROMISE = 'Only what you choose to share. Tracks are never shared by themselves, and where you are now never is.'

export const MARK_WHAT_IS_SENT =
  'What is sent for a mark: where it is, its symbol, its name and notes, and when it was made. Not its photos.'

export const TRACK_WHAT_IS_SENT = 'What is sent for a track: the line, its start and end time and its length. Not its name, notes or photos.'

/** What changing and deleting a shared mark does: said wherever a mark is shared. */
export const MARK_EDITS = 'A change you make to a shared mark goes to the crew when you close its sheet. Deleting it stops sharing it.'

/** A mark made at the phone's position says where the person was then: said before any mark is shared. */
export const MARK_WHERE =
  'A mark made where you stand shows the crew where you were when you made it. Nothing else of where you are is shared.'

/** "1 Hotspot mark", "3 Hotspot marks", "2 plain pins", "4 tracks". */
export function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * The plain words before a kind of mark is switched on (kept shared): every
 * time, before anything is sent. `count` is how many of the kind the person
 * has; `keepNew` whether new ones go too (kinds.ts, KEEP_SHARING_NEW_MARKS).
 */
export function keepWords(input: { one: string; many: string; count: number; keepNew: boolean }): string[] {
  const { one, many, count, keepNew } = input
  const have = count ? `the ${countOf(count, one, many)} on your map now` : `your ${many}`
  return keepNew
    ? [
        `This shares ${have}, and each new ${one}, whether you make it here or bring it in from a file, until you switch this off.`,
        MARK_WHAT_IS_SENT,
        MARK_EDITS,
        MARK_WHERE,
        LONG_WAITS_MANY,
      ]
    : [`This shares ${have}. New ones aren’t shared by themselves.`, MARK_WHAT_IS_SENT, MARK_EDITS, MARK_WHERE, LONG_WAITS_MANY]
}

/** LONG_WAITS for more than one. */
export const LONG_WAITS_MANY =
  'With no signal they wait in the crew app until they can be sent. That can be until you next open Home with signal.'

/** What deleting shared marks came to, said only as far as it is known; null when none was shared. */
export function deletedMarkWords(out: { stopped: number; waiting: number; notConfirmed: number }): string | null {
  const all = out.stopped + out.waiting + out.notConfirmed
  if (!all) return null
  const it = all === 1 ? 'it' : 'them'
  if (out.notConfirmed)
    return `Deleted here. Stopping sharing ${it} isn’t confirmed, so the crew may still have ${it}. Stop ${it} again: Layers → Crew → Shared by you.`
  if (out.waiting) return `Deleted. Stopping sharing ${it}: the crew app does it when it has signal.`
  return `Deleted, and stopped sharing ${it} with the crew.`
}

/** Before a shared mark is deleted: the words beside Delete. */
export const DELETE_STOPS_MARK = 'Deleting it stops sharing it with the crew too.'

/** What stopping a kind came to. */
export function stoppedKindWords(out: { stopped: number; waiting: number; notConfirmed: number }): string {
  const all = out.stopped + out.waiting + out.notConfirmed
  if (!all) return 'Stopped: none was shared.'
  if (out.notConfirmed)
    return `Stopping ${out.notConfirmed === all ? 'isn’t' : `${out.notConfirmed} of them isn’t`} confirmed: the crew may still have ${out.notConfirmed === 1 ? 'it' : 'them'}. Stop again.`
  if (out.waiting) return 'Stopping: the crew app does it when it has signal.'
  return 'Stopped. The crew no longer gets these.'
}

/** A crew-mate's mark: "<who>'s Hotspot", "<who>'s pin". */
export function crewMarkTitle(by: string, label: string): string {
  return `${by}’s ${label}`
}
