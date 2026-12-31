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

/** Over the Crew layer, for tracks and marks both: what goes by itself, and what never does. */
export const LAYER_PROMISE =
  'Only what you choose to share: tracks never go by themselves; a kind of mark you keep shared sends each new one you make here; marks you bring in go only when you share them. Never where you are now.'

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
      // A changed mark: what closing its sheet does is said on its own line (it may not go at all).
      if (view.changed && view.item === 'mark') return 'Not confirmed: the crew app hasn’t said it has this.'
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
export function olderLine(view: Extract<ShareView, { kind: 'shared' }>): string | null {
  // On its way: the crew keeps the earlier version only when one was sent; never said in a stopping state.
  if (view.state === 'sending' || view.state === 'waiting')
    return view.older.some((r) => r.state === 'sent') ? 'The crew keeps the earlier version until this one is sent.' : null
  if (view.state !== 'sent') return null
  const stillShared = view.older.some((r) => r.state !== 'removing')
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

/** What a mark sends, said before the first share of one, on the share screen and on its sheet. */
export const MARK_WHAT_IS_SENT =
  'What the crew gets of a mark: its type, where it is and when it was made. Its name and notes stay on this phone, and so do its photos.'

export const TRACK_WHAT_IS_SENT = 'What is sent for a track: the line, its start and end time and its length. Not its name, notes or photos.'

/** What changing a shared mark does. */
export const MARK_EDITS =
  'Move it or change its type, and the crew gets it as it is now when you close its sheet (while the crew app can share and takes that type). A new name or note stays on this phone.'

/** The same for a type that stays (a danger tree): a changed type is exactly what doesn't go. */
export const MARK_EDITS_STAYING =
  'Move it, and the crew gets it at the new place as a new danger tree when you close its sheet. Change its type here, and nothing changes for the crew: mark it safe for the crew, or take it off for the crew, instead. A new name or note stays on this phone.'

/** What editing a shared mark of this type does. */
export const markEditsWords = (staying: boolean) => (staying ? MARK_EDITS_STAYING : MARK_EDITS)

/** What deleting a shared mark does, for a type that doesn't stay. */
export const MARK_DELETES = 'Deleting it here stops sharing it.'

/**
 * A shared mark that stays, after its maker's account is deleted: what the
 * join promises (§16.9 items 5 and 6: it stays whatever its maker does, and
 * comes as `by: { left: true }`, with no name). Said wherever staying is.
 */
export const STAYS_AFTER_ACCOUNT = 'even after your account is deleted, then without your name'

/** What happens to a shared mark of a type that stays (mark-item.ts STAYING_TYPES). */
export function staysWords(many: string): string {
  // Said before the crew app has one too: conditional, never "stays with the crew" (which only a stored share proves).
  return `Once the crew app has them, ${many} aren’t taken off when you delete yours here or leave the crew, nor when your account is deleted: then they’re shown without your name. Anyone on the crew can mark one safe; only its maker takes one off.`
}

/** A danger-tree mark is a note, never an assessment: said wherever one is shared or read. */
export const DANGER_TREE_NOTE =
  'A danger-tree mark shows the crew where a danger tree is. It isn’t a danger tree assessment: use the crew app’s assessment form for that.'

/** A mark made at the phone's position says where the person was then: said before any mark is shared. */
export const MARK_WHERE =
  'A mark made where you stand shows the crew where you were when you made it. Nothing else of where you are is shared.'

/**
 * Said over the Crew layer when the latest ask of the crew's list didn't come
 * whole: what is shown, as it is (danger trees up to date only when that
 * ask's own run of them came whole from the server; from the kept copy with
 * its time), and "asked for again" only while an ask is waiting to go
 * (`againInMinutes`: null for none, 0 for at the list's pace).
 */
export function listBrokenLine(s: {
  listHeld: boolean
  mainHeld: boolean
  dangerFresh: boolean
  dangerCopyAsOf: number | null
  /** The time of that danger-tree run: said once it is older than the list's pace (`dangerFresh` then false); none, it is from before. */
  dangerAsOf?: number | null
  againInMinutes: number | null
}): string {
  const danger = s.dangerFresh
    ? 'danger trees are up to date'
    : s.dangerCopyAsOf !== null
      ? `danger trees are as of ${shortWhen(s.dangerCopyAsOf)} (the crew app’s saved copy)`
      : s.dangerAsOf != null
        ? `danger trees are as of ${shortWhen(s.dangerAsOf)}`
        : null
  const what = danger
    ? `: ${danger}, ${s.mainHeld ? 'the rest is from before' : 'the rest of the crew’s isn’t shown yet'}.`
    : s.listHeld
      ? ', so what is shown is from before.'
      : ', so nothing of the crew’s is shown yet.'
  const again =
    s.againInMinutes === null ? '' : s.againInMinutes > 1 ? ` It’s asked for again in about ${s.againInMinutes} minutes.` : ' It’s asked for again.'
  return `The crew’s list couldn’t be read whole just now${what}${again}`
}

/** A crew-mate's mark of a type this version of the map doesn't know: drawn as a plain pin, never passed off as one. */
export const NEWER_TYPE_LABEL = 'Newer kind of mark'
export const NEWER_TYPE_LINE =
  'This is a kind of mark this version of the map doesn’t know yet, so it shows as a plain pin. It may be a hazard: update the app to see what it is.'

/** "1 Hotspot mark", "3 Hotspot marks", "4 tracks". */
export function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * The plain words before a kind of mark is switched on (kept shared): every
 * time, before anything is sent. `count` is how many of the kind the person
 * has; `keepNew` whether new ones go too (kinds.ts, KEEP_SHARING_NEW_MARKS);
 * `stays` a type that stays with the crew; `dangerTree` the note that it is
 * not an assessment.
 */
export function keepWords(input: {
  one: string
  many: string
  count: number
  keepNew: boolean
  stays?: boolean
  dangerTree?: boolean
  /** Of the kind brought in (arrived.ts) and not shared: never part of this. */
  imported?: number
}): string[] {
  const { one, many, count, keepNew } = input
  const have = count ? `the ${countOf(count, one, many)} on your map now` : `your ${many}`
  const first = keepNew
    ? `This shares ${have}, and each new ${one} you make here, on this deployment, until you switch it off. It ends by itself when your deployment changes.`
    : `This shares ${have}. New ones aren’t shared by themselves.`
  return [
    first,
    importedLeftOut(input.imported ?? 0, many),
    MARK_WHAT_IS_SENT,
    markEditsWords(!!input.stays),
    input.stays ? staysWords(many) : MARK_DELETES,
    ...(input.dangerTree ? [DANGER_TREE_NOTE] : []),
    MARK_WHERE,
    LONG_WAITS_MANY,
  ]
}

// ---- Marks brought in (arrived.ts): asked at the import, never by themselves ----

/** Where a mark brought in comes from, inside a sentence. */
export const BROUGHT_IN_FROM = 'a file, a link or QR code, a photo, or a built-in pin'

/** Before a kind is switched on: those brought in aren't part of it, now or later. Only an import asks (plotted photos and a built-in pin's copy don't). */
export function importedLeftOut(imported: number, many: string): string {
  const now = imported
    ? `The ${imported === 1 ? 'one' : imported} you brought in (from ${BROUGHT_IN_FROM}) ${imported === 1 ? 'isn’t' : 'aren’t'} part of this. `
    : ''
  return `${now}${capital(many)} you bring in never go by themselves: a file or link that brings some asks you then, and any can be shared later from its own sheet or from here.`
}

/** The one plain line about a file a crew-mate made. */
export const IMPORT_DOUBLES = 'If a crew-mate made this file, the crew may already have these marks: sharing them again shows them twice.'

/** After "Not now", or with nothing asked: where they can still be shared. */
export const IMPORT_LATER = 'They aren’t shared by themselves. To share them later: each one’s sheet, or Layers → Crew → Share with crew.'

/** "12 Hotspot marks, 3 Danger tree marks". */
export function importKindsLine(kinds: readonly { one: string; many: string; count: number }[]): string {
  return kinds.map((k) => countOf(k.count, k.one, k.many)).join(', ')
}

/** What the import's ask says, after who will see them (the confirm's own line): what goes, what stays, the double. */
export function importAskLines(input: { stays: boolean; manyStaying?: string }): string[] {
  return [
    MARK_WHAT_IS_SENT,
    ...(input.stays ? [staysWords(input.manyStaying ?? 'danger-tree marks'), DANGER_TREE_NOTE] : []),
    IMPORT_DOUBLES,
    IMPORT_LATER,
    LONG_WAITS_MANY,
  ]
}

/** Said when an import's marks went unasked about because the crew app didn't answer. */
export function unaskedWords(n: number): string {
  const them = n === 1 ? 'the mark you brought in' : `the ${n} marks you brought in`
  return `The crew app didn’t answer, so you weren’t asked about sharing ${them}. ${n === 1 ? 'It isn’t' : 'None of them is'} shared; to share ${n === 1 ? 'it' : 'them'}: Layers → Crew → Share with crew.`
}

/** On a mark's sheet: brought in, so not shared by itself though its kind is kept. */
export function importedSheetLine(many: string): string {
  return `This one came onto this phone from ${BROUGHT_IN_FROM}, so it isn’t shared by itself, though your ${many} are kept shared. Share it here if the crew should have it.`
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** LONG_WAITS for more than one. */
export const LONG_WAITS_MANY =
  'With no signal they wait in the crew app until they can be sent. That can be until you next open Home with signal.'

/**
 * An older share not stopped because its mark's danger tree is with the crew (or on its way there): stopping it could take
 * the tree off too, so only the tree's own Stop comes first. `where` says where to find them.
 */
export function heldByTreeWords(held: number, where: string): string {
  if (!held) return ''
  const it = held === 1 ? 'it' : 'them'
  return ` ${held === 1 ? 'An older share isn’t' : `${held} older shares aren’t`} stopped: ${held === 1 ? 'a newer danger tree of its mark is' : 'newer danger trees of their marks are'} with the crew (or on the way there), and stopping ${it} could take the tree off too. To stop ${it}, take the tree off first with its own Stop, then stop ${it}: ${where}.`
}

/**
 * A danger tree of a mark left with the crew by a Stop of another type's version of that mark (§16.9 item 6: a tree comes
 * off only by a Stop through its own version): as far as its note says, with the crew, or perhaps on its way there.
 */
export function treeKeptLine(withCrew: boolean): string {
  return `A danger tree of this mark ${withCrew ? 'is still with the crew' : 'may still be with the crew, or on its way there'}: only that tree’s own Stop takes it off.`
}

/** The same for a kind's Stop: how many of those marks keep a danger tree with the crew (or perhaps on its way there). */
export function treesKeptWords(kept: number, pending: number, where: string): string {
  let words = ''
  if (kept) words += ` ${kept === 1 ? 'A danger tree of one of them is' : `Danger trees of ${kept} of them are`} still with the crew.`
  if (pending) words += ` ${pending === 1 ? 'A danger tree of one of them may still be' : `Danger trees of ${pending} of them may still be`} with the crew, or on ${pending === 1 ? 'its' : 'their'} way there.`
  return words ? `${words} Only a tree’s own Stop takes it off: ${where}.` : ''
}

/**
 * Marks whose every version asked answered `gone` (§16.9 item 6): not shared any more, never said stopped by this. `rest`:
 * how many others the same words speak of (then "one more"); `it`: a single mark spoken of alone.
 */
function goneWords(gone: number, rest: number, it: boolean): string {
  if (!gone) return ''
  const who = rest
    ? gone === 1
      ? 'One more wasn’t'
      : `${gone} more weren’t`
    : it && gone === 1
      ? 'It isn’t'
      : gone === 1
        ? 'One isn’t'
        : `${gone} aren’t`
  return ` ${who} shared any more: what the crew has shows in Layers → Crew → Shared by you.`
}

/** What deleting shared marks came to, said only as far as it is known; null when none was shared. */
export function deletedMarkWords(out: {
  stopped: number
  waiting: number
  notConfirmed: number
  stayed?: number
  stayedPending?: number
  heldByTree?: number
  gone?: number
}): string | null {
  const stopping = out.stopped + out.waiting + out.notConfirmed
  const stayed = out.stayed ?? 0
  const pending = out.stayedPending ?? 0
  const held = out.heldByTree ?? 0
  const gone = out.gone ?? 0
  if (!stopping && !stayed && !pending && !held && !gone) return null
  const it = stopping === 1 ? 'it' : 'them'
  let words: string
  if (!stopping) words = 'Deleted here.'
  else if (out.notConfirmed)
    words = `Deleted here. Stopping sharing ${it} isn’t confirmed, so the crew may still have ${it}. Stop ${it} again: Layers → Crew → Shared by you.`
  else if (out.waiting) words = `Deleted. Stopping sharing ${it}: the crew app does it when it has signal.`
  else words = `Deleted, and stopped sharing ${it} with the crew.`
  words += goneWords(gone, stopping, true)
  if (stayed)
    words += ` ${stayed === 1 ? 'Its danger-tree mark stays' : `${stayed} danger-tree marks stay`} with the crew, ${STAYS_AFTER_ACCOUNT}. To take ${stayed === 1 ? 'it' : 'them'} off: Layers → Crew → Shared by you.`
  // On its way and never confirmed stored: not taken back, and not said to be with the crew.
  if (pending)
    words += ` ${pending === 1 ? 'Its danger-tree mark is' : `${pending} danger-tree marks are`} still on ${pending === 1 ? 'its' : 'their'} way to the crew app and ${pending === 1 ? 'isn’t' : 'aren’t'} taken back: once there, danger trees stay, ${STAYS_AFTER_ACCOUNT}. To take ${pending === 1 ? 'it' : 'them'} off: Layers → Crew → Shared by you.`
  return words + heldByTreeWords(held, 'Layers → Crew → Shared by you')
}

/** Before a shared mark is deleted: the words beside Delete. */
export const DELETE_STOPS_MARK = 'Deleting it stops sharing it with the crew too.'

/** What stopping a kind came to. */
export function stoppedKindWords(
  out: {
    stopped: number
    waiting: number
    notConfirmed: number
    stayed?: number
    stayedPending?: number
    heldByTree?: number
    treesKept?: number
    treesKeptPending?: number
    gone?: number
  },
  many = 'these',
): string {
  const held =
    goneWords(out.gone ?? 0, out.stopped + out.waiting + out.notConfirmed, false) +
    heldByTreeWords(out.heldByTree ?? 0, 'Layers → Crew → Shared by you') +
    treesKeptWords(out.treesKept ?? 0, out.treesKeptPending ?? 0, 'Layers → Crew → Shared by you')
  if (!held) return stoppedKindWordsOf(out, many)
  // Nothing else to say: the held shares alone.
  if (!(out.stopped + out.waiting + out.notConfirmed + (out.stayed ?? 0) + (out.stayedPending ?? 0))) return `New ${many} won’t be shared.${held}`
  return stoppedKindWordsOf(out, many) + held
}

function stoppedKindWordsOf(out: { stopped: number; waiting: number; notConfirmed: number; stayed?: number; stayedPending?: number }, many: string): string {
  // "Stay with the crew" only for those the crew app said it stored; those on their way are said as that.
  const pending = out.stayedPending ?? 0
  if (out.stayed || pending) {
    const kept = out.stayed
      ? ` The ${out.stayed} shared stay with the crew, ${STAYS_AFTER_ACCOUNT}: anyone on it can mark one safe, and you can take yours off from its sheet.`
      : ''
    const going = pending
      ? ` ${pending === 1 ? 'One is' : `${pending} are`} still on ${pending === 1 ? 'its' : 'their'} way to the crew app and ${pending === 1 ? 'isn’t' : 'aren’t'} taken back: once there, danger trees stay, ${STAYS_AFTER_ACCOUNT}.`
      : ''
    // What happened to the rest (pins of this kind now whose newest version doesn't stay), said too.
    const rest = out.stopped + out.waiting + out.notConfirmed
    const others = !rest
      ? ''
      : out.notConfirmed
        ? ` Stopping ${out.notConfirmed === rest ? (rest === 1 ? 'the other one' : `the other ${rest}`) : `${out.notConfirmed} of the other ${rest}`} isn’t confirmed: the crew may still have ${out.notConfirmed === 1 ? 'it' : 'them'}. Stop again.`
        : out.waiting
          ? ` Stopping the other ${rest === 1 ? 'one' : rest}: the crew app does it when it has signal.`
          : ` The other ${rest === 1 ? 'one was' : `${rest} were`} stopped: the crew no longer gets ${rest === 1 ? 'it' : 'them'}.`
    return `New ${many} won’t be shared.${kept}${going}${others}`
  }
  const all = out.stopped + out.waiting + out.notConfirmed
  if (!all) return 'Stopped: none was shared.'
  if (out.notConfirmed)
    return `Stopping ${out.notConfirmed === all ? 'isn’t' : `${out.notConfirmed} of them isn’t`} confirmed: the crew may still have ${out.notConfirmed === 1 ? 'it' : 'them'}. Stop again.`
  if (out.waiting) return 'Stopping: the crew app does it when it has signal.'
  return 'Stopped. The crew no longer gets these.'
}

/** What sharing all of a kind came to, item by item: which went, and why the rest didn't, in the app's words; those never tried, and why. */
export function kindOutcomeWords(out: {
  /** Why nothing (more) went, when something stopped it: said when nothing else is. */
  message?: string
  taken: number
  waiting: number
  notConfirmed: number
  refused: { message: string }[]
  pending?: number
  notTried?: number
  notTriedWhy?: string
}): string {
  const parts: string[] = []
  if (out.taken) parts.push(`${out.taken} shared`)
  if (out.waiting) parts.push(`${out.waiting} waiting for signal`)
  if (out.notConfirmed) parts.push(`${out.notConfirmed} not confirmed`)
  if (out.pending) parts.push(`${out.pending} ${out.pending === 1 ? 'goes' : 'go'} when you close ${out.pending === 1 ? 'its sheet' : 'their sheets'}`)
  let words = parts.length ? `${parts.join(', ')}.` : ''
  if (out.refused.length) {
    const why = out.refused[0].message
    words += `${words ? ' ' : ''}${out.refused.length} not shared: ${why}`
  }
  // Never "nothing new" while something asked about wasn't tried, or when nothing was sent for a reason: the reason.
  if (out.notTried) words += `${words ? ' ' : ''}${out.notTried} not tried: ${out.notTriedWhy ?? 'the crew app stopped taking them.'}`
  if (!words && out.message) return out.message
  return words || 'Nothing new to share.'
}

/**
 * A kind kept shared, said while it is on: going, or not going now and why
 * (`pause`, from session.keptPause()).
 */
export function keptLine(many: string, pause: string | null): string {
  return pause
    ? `Your ${many} are kept shared on this deployment, but none goes now: ${pause}`
    : `Sharing new ${many} as you make them, on this deployment.`
}

/** A crew-mate's mark: "<who>'s Hotspot"; one that came with no name: "Danger tree, shared by a crew-mate (no name given)". */
export function crewMarkTitle(by: { label: string; noName?: boolean }, label: string): string {
  return by.noName ? `${label}, shared by a crew-mate (no name given)` : `${by.label}’s ${label}`
}

// ---- A shared tree's condition: danger or safe (condition.ts) ----

/** Never "assessed": marking a tree safe on the map is not the crew app's assessment, done by a qualified person. */
export const SAFE_NOT_ASSESSMENT = 'Marked safe on the map isn’t a danger tree assessment.'

/**
 * Who made the tree what it is now, and when: "Marked safe by <name>, <time>."
 * A change that came with no name (none given, or one the crew app says is
 * no longer available) is said only as that: never "no longer on the crew",
 * since someone who has only come off the crew keeps their name. Null when
 * no change was ever made.
 */
export function conditionLine(c: { state: 'danger' | 'safe'; by?: string; byLeft?: boolean; madeAt: number | null; storedAt: number | null } | undefined, now = Date.now()): string | null {
  if (!c || (c.madeAt === null && c.storedAt === null && !c.by && !c.byLeft)) return null
  const who = c.by ?? 'a crew-mate (no name given)'
  const when = c.madeAt ?? c.storedAt
  const at = when ? `, ${shortWhen(when, now)}` : ''
  return c.state === 'safe' ? `Marked safe by ${who}${at}.` : `Marked a danger tree again by ${who}${at}.`
}

/**
 * A change the crew app answered `gone`: our words. The tree it named is no
 * longer the one the crew has: moved or replaced (a change never follows to
 * the new one), taken off, or not on this deployment.
 */
export const CHANGE_GONE =
  'That tree was moved, replaced or taken off (or isn’t on this deployment), so the change wasn’t applied. A tree moved is a danger tree at its new place until someone marks it.'

/** A new version of a mark refused `nothing-to-replace`: our words, and the plain share offered instead. */
export const NOTHING_TO_REPLACE =
  'The crew app has nothing of this mark to replace (it was stopped, cleared, shared on another deployment, or never reached the crew), so this change wasn’t sent. Share it as it is now if the crew should have it.'

/** The question before a change, which goes to the whole crew. */
export function changeConfirmWords(to: 'danger' | 'safe'): string {
  return to === 'safe'
    ? `Mark this danger tree safe for everyone on the crew? Every crew-mate’s map will show it as a safe tree, marked safe by you, with the time. ${SAFE_NOT_ASSESSMENT}`
    : 'Mark this tree a danger tree again for everyone on the crew? Every crew-mate’s map will show it as a danger tree, with your name and the time.'
}

/**
 * A change of this person's that this phone keeps, said only as far as it is
 * known: a tree reads safe to no one before it is stored. "It is a danger
 * tree to everyone" only for a change known to be waiting: one with no
 * answer may have been stored.
 */
export function pendingChangeWords(
  to: 'danger' | 'safe',
  state: 'sending' | 'waiting' | 'stored' | 'refused' | 'overruled' | 'unsure',
  busy: boolean,
  unconfirmed = false,
): string {
  if (busy) return to === 'safe' ? 'Asking the crew app to mark it safe…' : 'Asking the crew app to mark it a danger tree again…'
  if (state === 'unsure')
    return to === 'safe'
      ? 'The crew app no longer holds it and never confirmed it, so it may have gone, or not. The crew’s list will say; until it does, this phone shows a danger tree.'
      : 'The crew app no longer holds it and never confirmed it, so it may have gone, or not. This phone shows a danger tree until the crew’s list says otherwise.'
  // Not known to have gone, and a list asked after doesn't have it.
  if (state === 'overruled' && unconfirmed)
    return to === 'safe'
      ? 'Your “safe” isn’t on the crew’s list: it may not have reached the crew app, or a change back to danger stands. The list has this tree as a danger tree.'
      : 'Your “danger tree again” isn’t on the crew’s list: it may not have reached the crew app, or a later change stands. The list has this tree as a safe tree.'
  // Stored, but the crew's list, asked after, says otherwise: said plainly, never "waiting".
  if (state === 'overruled')
    return to === 'safe'
      ? 'Your “safe” was stored, but it doesn’t stand: the crew’s list has this tree as a danger tree (a change back to danger stands, or which came later couldn’t be told).'
      : 'Your “danger tree again” was stored, but a change made later stands: the crew’s list has this tree as a safe tree.'
  if (state === 'stored')
    return to === 'safe'
      ? 'Marked safe for the crew. Maps show it as a safe tree once the crew’s list comes in.'
      : 'Marked a danger tree again for the crew. This phone shows it as one; other maps do once the crew’s list comes in.'
  if (state === 'refused') return to === 'safe' ? 'Not marked safe: the crew app refused it.' : 'Not marked a danger tree again: the crew app refused it.'
  if (state === 'waiting')
    return to === 'safe'
      ? 'Waiting for signal. Until it goes, it is a danger tree to everyone, here too.'
      : 'Waiting for signal. This phone shows it as a danger tree now; until it goes, the crew may still see it as safe.'
  return to === 'safe'
    ? 'Not confirmed: the crew app didn’t answer, so it may or may not have gone. The crew’s list will say; until it does, this phone shows a danger tree.'
    : 'Not confirmed: the crew app didn’t answer, so it may or may not have gone. This phone shows it as a danger tree until the crew’s list says otherwise.'
}

/** What a change came to. */
export function changeOutcomeWords(to: 'danger' | 'safe', out: { ok: true; stored: boolean } | { ok: false; message: string; code?: string }): { text: string; error: boolean } {
  if (out.ok && out.stored) return { text: pendingChangeWords(to, 'stored', false), error: false }
  if (out.ok) return { text: pendingChangeWords(to, 'waiting', false), error: false }
  if (out.code === 'no-answer' || out.code === 'nonsense' || out.code === 'broken') return { text: pendingChangeWords(to, 'sending', false), error: true }
  return { text: out.message, error: true }
}
