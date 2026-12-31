/**
 * Sharing with the crew while the map page is open: what the crew app last
 * said, this person's shares, and the crew-mates' tracks being drawn.
 * No React and no map here, so every rule is tested on its own
 * (test/crew-share.test.ts, test/crew-share-states.test.ts,
 * test/crew-share-proof.test.ts); useCrew (src/hooks/useCrew.ts) shows it.
 *
 * The rules of the join (docs/crew-app-handoff.md §16):
 *  - Every call has our 10 s limit (bridge.ts); silence is "not available
 *    right now", and nothing waits on it.
 *  - Each call is asked at most once at a time and no more often than its
 *    pace: list() once a minute, status() and waiting() once every 5 s.
 *    A second ask inside the pace is answered when it is up. So a script
 *    that sends its change event from inside a call, or before every
 *    answer, can't make the page spin.
 *  - get() only for crew-mates' tracks about to be drawn, one at a time,
 *    newest first, no more than the map draws. One that can't be had is
 *    asked for again on a newer list and on the change event no sooner than
 *    30 s after (an ask inside that wait is kept for when it is up), and at
 *    once when the phone finds signal. One that never answers is passed over
 *    for the round, not waited on.
 *  - When crewKey changes (another deployment, another person) everything
 *    drawn is dropped and the list asked for again. A missing crewKey is
 *    not a change.
 *  - Asked again when the sheet or the layer opens, when the phone finds
 *    signal, when the page comes back into view, and on the app's change
 *    event. Nothing else polls.
 *  - Other people's tracks live in this object's memory only.
 *
 * What the screens say about a share is only what is known (shares.ts,
 * ShareState): "Shared" once share() answered sent or a fresh list from the
 * server has it as sent. Only one of the join's refusals means "not done";
 * silence, nonsense and faults leave it not confirmed. A note being stopped
 * goes when remove() answered removed or gone, or a list proves it gone:
 * from the server, whole, asked after the note last changed, for the
 * deployment it was shared on, with the app's queue known not to hold it.
 * After a confirmed Stop nothing says "Shared" until a list asked
 * afterwards does.
 */
import { isImported } from '../arrived'
import type { UserFeature } from '../features'
import {
  BATCH_MAX,
  CrewError,
  crewProblem,
  V1_KINDS,
  wasRefused,
  type CrewBridge,
  type CrewList,
  type CrewListItem,
  type CrewCondition,
  type CrewStatus,
  type ItemKind,
  type ListAsk,
  type ShareItem,
  type WaitingList,
  forDeployment,
} from './bridge'
import { buildTrackItem, trackFingerprint, trackShareProblem, type CrewTrackShape } from './item'
import { buildMarkItem, isMark, isStayingType, MARK_TYPES, markFingerprint, markShareProblem, markSymbol, type CrewMarkShape } from './mark-item'
import {
  isMarkKind,
  KEEP_SHARING_NEW_MARKS,
  keptShared,
  kindOf,
  kindSymbol,
  kindWords,
  markKind,
  memoryKindStore,
  sortKinds,
  TRACK_KIND,
  type KindSettings,
  type KindStore,
} from './kinds'
import { changeItem, hasCondition, memoryChangeStore, type ChangeNote, type ChangeStore, type Condition } from './condition'
import type { ShareRecord, ShareState, ShareStore } from './shares'
import { crewStyles, type CrewStyle } from './styles'
import { CHANGE_GONE, NOTHING_TO_REPLACE, treeKeptLine } from './words'
import { isImportedIcon, symbolLabel } from '../symbol-set'

/** list() at most this often. */
export const LIST_EVERY_MS = 60_000
/** status() and waiting() at most this often each. */
export const STATUS_EVERY_MS = 5_000
/** A crew-mate's track that couldn't be had is asked for again no sooner than this. */
export const RETRY_BODY_MS = 30_000
/** get()s that never answer in a row before the round stops: the app has gone quiet. */
export const SILENT_IN_A_ROW = 3
/** Crew-mates' tracks drawn at most, newest first. */
export const MAX_DRAWN = 100
/** Positions drawn at most, all crew tracks together. */
export const MAX_DRAWN_POSITIONS = 300_000
/** Crew-mates' marks drawn at most, newest first. */
export const MAX_DRAWN_MARKS = 500
/**
 * Entries read in one run of list() pages at most (§16.9 item 9): more than
 * a deployment holds, so a whole run always fits. Past it the run is cut,
 * and the page says the newest aren't shown (a run goes oldest first).
 */
export const LIST_RUN_MAX = 20_000
/** Pages read in one run at most: 20,000 entries at about 500 a page, with room. Past it the run is broken. */
export const LIST_PAGES_MAX = 60
/** A run of pages takes no longer than this; past it the run is broken. */
export const LIST_RUN_MS = 180_000
/** On opening, how long the first list waits for the first status() answer, so the danger trees' own run comes first. */
export const FIRST_STATUS_WAIT_MS = 3_000
/** After three asks in a row without a whole list the wait before the next grows, doubling, to this. */
export const LIST_RETRY_MAX_MS = 10 * 60_000

/** Said after the crew app's own words when it has no room for another share ("full"). */
export const FULL_WAY_OUT = 'To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you.'
/** The same for marks: no number of ours, only the app's words before it. */
export const FULL_WAY_OUT_MARKS = 'To make room, stop sharing some of your marks: Layers → Crew → Share with crew.'
const capitalFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const lowerFirstLetter = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
/** A kind switched on by the person: its deployment changed during the run, so the rest wasn't shared. */
const KEPT_MOVED = 'your deployment changed, so the rest weren’t shared: a kind kept shared holds on the deployment you switched it on for.'
/** The person's own Share stopped because the crew app names another deployment than their confirm showed. */
export const ANOTHER_DEPLOYMENT = 'the crew app now names another deployment than the one you were shown, so nothing more was sent. Open it again to see who would get them.'
/** A Stop of a mark's note older than a stored danger tree of the same pin: refused here, so the tree can't be taken off. */
const TREE_STAYS =
  'Not stopped: a newer danger tree of this mark is with the crew (or on its way there), and stopping this could take that tree off too. If you mean to take the tree off, use that tree’s own Stop first; then this can be stopped.'

/** A Stop of another type's version of a mark whose share holds a danger tree's version below it: that version was never asked. */
const TREE_KEPT = (withCrew: boolean) => `This isn’t shared any more. ${treeKeptLine(withCrew)}`

/** A danger tree's share whose every id answered gone: nothing is known taken off, and the list is read again. */
const TREE_GONE =
  'Nothing was taken off from here: this phone’s share of the tree is gone. The crew’s list is read again, so its row shows what the crew has.'

/** A Stop that got only `gone` where a take-off was on its way, or asked again of a row with no note: this call took nothing off. */
const TOOK_NOTHING = 'This Stop took nothing off. The crew’s list is read again, so its row shows what the crew has.'

/** A row with no note here whose Stop was answered gone: nothing was taken off, and the list is read again. */
const STALE_ROW = 'Nothing was taken off: this row is no longer what the crew has. The crew’s list is read again.'

/** What a newer danger tree of the same pin makes of a Stop of a note (treeHold). */
type TreeHold = 'free' | 'held' | 'not-there'

/** `remove()` answered gone before the crew app said which deployment is shown: that proves nothing, and the note stays. */
const GONE_UNKNOWN_DEPLOYMENT =
  'The crew app hasn’t said which deployment you’re on yet, so “not there” proves nothing: stopping isn’t confirmed. Stop again in a moment.'
/** A Stop asked of a mark shared on another deployment than the one shown. */
const STOP_ELSEWHERE =
  'It was shared on another deployment than the one the crew app shows now, so it can’t be stopped from here: go back to that deployment to stop it.'
/** No deployment named yet: a write always names one (§16.9 item 10), so nothing goes. */
export const NO_DEPLOYMENT_YET = 'The crew app hasn’t said which deployment you’re on yet, so nothing was sent. Try again in a moment.'
/** After a passing refusal (`unavailable`) of what goes by itself, the first wait before trying again, and the longest. */
export const HOLD_WAIT_MIN_MS = 30_000
export const HOLD_WAIT_MAX_MS = 15 * 60_000
/** Refusals that hold for every item, not only the one refused: nothing more is sent by itself after one. */
const FOR_ALL = ['full', 'not-on-a-crew', 'not-allowed', 'unavailable']

export interface DrawnTrack {
  item: CrewListItem
  track: CrewTrackShape
  style: CrewStyle
}

/** A crew-mate's mark on the map: its own symbol, in the person's colour ring. */
export interface DrawnMark {
  item: CrewListItem
  mark: CrewMarkShape
  style: CrewStyle
  /** What it is drawn as: its type, or `safe-tree` for a danger tree the crew's list says is safe. */
  shownAs: string
}

/** Live: the crew has it, or may, or is about to. */
const LIVE: readonly ShareState[] = ['sending', 'waiting', 'sent']
const isLive = (r: ShareRecord) => LIVE.includes(r.state) && !r.refused
/** A change on its way or stored and not yet in a list: this phone shows a change to danger ahead of the list. */
const isOpen = (n: ChangeNote) => n.state === 'sending' || n.state === 'waiting' || n.state === 'stored' || n.state === 'unsure'
/** A change said until the person dismisses it: refused, or stored and overruled by the list. */
const isSaid = (n: ChangeNote) => n.state === 'refused' || n.state === 'overruled'

/** A share note's item: a mark's, or a track's (every note from before marks could be shared). */
const recordIsMark = (r: ShareRecord) => r.kind === 'mark'
/** A shared mark of a type that stays (a danger tree) whose pin now has another type on this phone: the crew's stays as it was. */
const retypedStaying = (r: ShareRecord, f: UserFeature | undefined) =>
  recordIsMark(r) && isStayingType(r.symbol) && !!f && isMark(f) && markSymbol(f) !== r.symbol

/** A share this page stopped, confirmed: said in "Shared by you" for the rest of the page's life. */
export interface StoppedShare {
  id: string
  featureId: string
  sharedAt: number | null
}

export interface CrewSnapshot {
  /** The crew app's script is here and answering to the join: sharing exists on this page. */
  on: boolean
  status: CrewStatus | null
  /** The last status() came to nothing. The status above is the one before. */
  statusProblem: CrewError | null
  list: CrewList | null
  listProblem: CrewError | null
  /** When list() was last asked, ms; null: not yet. */
  listAskedAt: number | null
  waiting: WaitingList | null
  layerOn: boolean
  /** Crew-mates' tracks on the map, newest first. */
  drawn: DrawnTrack[]
  /** Crew-mates' tracks in the list that aren't drawn: not here yet (asked for again), or past the limits (never). */
  notDrawn: { notYet: number; overLimit: number }
  /** This person's shares on this phone. */
  records: ShareRecord[]
  /** The phone couldn't read them: nothing is said to be shared or not, and nothing new is offered. */
  recordsUnreadable: boolean
  /** Share ids with a call in flight. */
  busy: ReadonlySet<string>
  /** Shares this page stopped (remove() answered removed or gone). */
  stopped: StoppedShare[]
  /** The kinds the crew app's script takes ('track'; 'mark' too from one that says so). */
  kinds: ReadonlySet<ItemKind>
  /** Crew-mates' marks on the map, newest first. */
  drawnMarks: DrawnMark[]
  /** Crew-mates' marks of the kinds shown that aren't drawn: `notYet` whose body in the list couldn't be read, or past MAX_DRAWN_MARKS. */
  marksNotDrawn: { notYet: number; overLimit: number }
  /** The last run of list() pages broke half way (a page not answered, or another deployment): it proved and removed nothing; the list before it stands. */
  listBroken: boolean
  /** With listBroken: the latest ask's danger-tree run came whole, uncut and from the server, so danger trees are up to date and only the rest is from before. */
  dangerFresh: boolean
  /** With listBroken: the latest ask's danger-tree run came whole from the crew app's kept copy, as of this time. */
  dangerCopyAsOf: number | null
  /** With listBroken: the time of the latest ask's whole danger-tree run (said "as of" once it is older than the list's pace). */
  dangerAsOf: number | null
  /** When the list will be asked again by itself after an ask without a whole list; null when none is waiting. */
  listAgainAt: number | null
  /** A whole list of the other run (all but danger trees) is held for this deployment. */
  mainHeld: boolean
  /** The crew app's list gives crew-mates' marks without their bodies (the old way): none is drawn, and the page says so. */
  marksNotListed: boolean
  /** Crew-mates' mark types (symbols, '' a plain pin) this person switched off on their map. */
  marksOff: ReadonlySet<string>
  /** The kinds of mark this person keeps shared; null until read. */
  kept: KindSettings | null
  /** The phone couldn't read which kinds are kept shared: none is shared by itself, and none can be switched. */
  keptUnreadable: boolean
  /** The crew app refused a mark shared by itself in a way that holds for the rest (full, not on a crew): its words, until something changes. */
  keptHeld: string | null
  /** A switch-off (a kind stopped, a mark left out) the phone couldn't save: it holds while the page is open, and saving is tried again. */
  keptUnsaved: boolean
  /** Shares the crew app refused (at once, in a batch, or after it took them): by feature id, its words (said on the thing's sheet). */
  autoRefused: ReadonlyMap<string, string>
  /** A take-off the crew app refused when it was carried out, in its words, by pin (§16.9 item 6): said on its sheet. */
  stopRefused: ReadonlyMap<string, string>
  /** Changes of a tree's condition this person made that the crew app hasn't stored yet (condition.ts). */
  changes: ChangeNote[]
  /** Change notes with a call on their way. */
  changing: ReadonlySet<string>
  /** This person's own danger trees the crew's list says are safe: where to show it beside their pin (their pin itself is left as it is). */
  ownSafe: ReadonlyArray<{ id: string; position: [number, number] }>
}

/** What a track's or a mark's sheet says about sharing it. */
export type ShareView =
  /**
   * Not shared. `problem`: why it can't be, said instead of offering the
   * button. `kept`: its kind is kept shared, so it is shared once its sheet
   * closes ('pending'), or the person stopped this one ('stopped'), or the
   * rule is held by a refusal ('held', with `held` the app's words).
   */
  | {
      kind: 'none'
      item?: 'mark'
      problem?: string
      kept?: 'pending' | 'stopped' | 'held'
      held?: string
      /** The crew app refused its last share (said once, never sent again by itself). */
      refused?: string
      /** Refused `nothing-to-replace`: the mark isn't shared any more; "Share it as it is now" is the plain share. */
      replaceGone?: boolean
      /** Its kind is kept shared, but it came in from outside this phone's Mark and drawing tools (arrived.ts): it goes only when shared here. */
      imported?: true
      /** Its take-off was refused by the crew app when it was carried out, in its words (§16.9 item 6). */
      stopRefused?: string
    }
  /** The phone couldn't read this person's share notes: not known, and Share isn't offered. */
  | { kind: 'unknown' }
  | {
      kind: 'shared'
      /** 'mark' for a mark; a track's view has none (as before marks). */
      item?: 'mark'
      /** A mark whose kind is kept shared. */
      kept?: boolean
      /** A mark of a type that stays with the crew whatever its maker does (mark-item.ts STAYING_TYPES). */
      stays?: boolean
      /**
       * A tree's condition as the crew's list has it (condition.ts), only
       * when the list has the tree as sent, with the list's time; whether
       * this person may change it; and their change this phone keeps.
       */
      condition?: CrewCondition
      conditionAsOf?: number | null
      canChange?: boolean
      pendingChange?: ChangeNote
      /** A mark's change the crew app refused, in its words: the crew keeps the version before. */
      changeRefused?: string
      /** Its take-off was refused by the crew app when it was carried out, in its words (§16.9 item 6). */
      stopRefused?: string
      /** A shared danger tree whose pin now has another type here: the crew's is unchanged, and only the two buttons change it for them. */
      retyped?: boolean
      /** Shared on another deployment than the one shown: nothing about it is known here, and it can be shared here too. */
      elsewhere?: boolean
      record: ShareRecord
      state: ShareState
      /** The line has changed since it was shared. */
      changed: boolean
      /** In a fresh list from the server for this deployment, as sent (true), missing from it (false), or not known (null). */
      listed: boolean | null
      busy: boolean
      /** The same track's other shares still on this phone: an earlier version, still shared or being taken off. */
      older: ShareRecord[]
    }

/** One of this person's shares, for "Shared by you": from their notes, and from the crew's list. */
export interface MyShare {
  id: string
  /** A track, or a mark of type `symbol`. */
  item: 'track' | 'mark'
  /** A mark's type ('' a plain pin, and for a track). */
  symbol: string
  /** '' when the note doesn't say (shared from elsewhere). */
  featureId: string
  sharedAt: number | null
  state: ShareState
  busy: boolean
  /** In a whole, fresh list from the server for this deployment (true), missing from it (false), or not known (null). */
  listed: boolean | null
  /** Shared on another deployment than the one shown now. */
  elsewhere: boolean
  /** The crew app refused it after it took it: its words. */
  refused?: string
  /** Its take-off was refused by the crew app when it was carried out, in its words (§16.9 item 6): Stop again stays. */
  stopRefused?: string
}

export interface CrewSessionOptions {
  store: ShareStore
  /** Crew-mates' tracks on the map. */
  layerOn: boolean
  saveLayerOn?: (on: boolean) => void
  /** Crew-mates' mark types (symbols) switched off on the map, and where that choice is kept. */
  marksOff?: readonly string[]
  saveMarksOff?: (off: string[]) => void
  /** The kinds of mark this person keeps shared (kinds.ts). In memory when not given. */
  kindStore?: KindStore
  /** Does a kind of mark kept shared share new ones too (kinds.ts, KEEP_SHARING_NEW_MARKS)? */
  keepSharingNew?: boolean
  /** The person's changes of a tree's condition not yet stored (condition.ts). In memory when not given. */
  changeStore?: ChangeStore
  /** Entries read in one run of list() pages at most; LIST_RUN_MAX when not given (tests make it small). */
  listRunMax?: number
  /** Pages read in one run at most; LIST_PAGES_MAX when not given. */
  listPagesMax?: number
  /** Make a new share id (a UUID). */
  newId: () => string
  now?: () => number
  /** A steady count in ms that never goes back while the page is open (performance.now()). */
  mono?: () => number
}

/** How a kind stands (kindSummary). */
export interface KindSummary {
  /** Of the kind on the person's map. */
  total: number
  /** Can't be shared (and why is on its sheet). */
  cant: number
  /** Could be shared, and has no share note. */
  unshared: number
  sent: number
  waiting: number
  notConfirmed: number
  stopping: number
  /** Shared and no longer on this phone. */
  notHere: number
  /** A kind of mark kept shared on this deployment. */
  kept: boolean
  /** Kept shared on another deployment, so over now. */
  ended: boolean
  /** Refused by the crew app (at once, in a batch, or after it took them). */
  refused: number
  /** A type that stays with the crew whatever its maker does. */
  stays: boolean
  /** Kept shared, and open in a sheet now: they go when it closes. */
  pending: number
  /** Shared on another deployment, not this one: the person can share them here too. */
  elsewhere: number
  /** Shared as this type (a danger tree) and since given another type on this phone: the crew's stays as it was. */
  retyped: number
  /** Answered sent, but missing from a whole, fresh list from the server for this deployment. */
  notListed: number
  /** Of this type here, shared as a danger tree before they were given this type: the crew still has them as danger trees. */
  retypedHere: number
  /** Came in from outside this phone's Mark and drawing tools (arrived.ts), not shared here nor on another deployment: they go only when the person shares them. Not in `unshared`. */
  imported: number
  /** Of `elsewhere`, those brought in: not part of the kind's own Share. */
  importedElsewhere: number
}

/** What the import's own result asks (§16.9): the kinds of mark it brought that this crew app takes, with counts. */
export interface ImportAsk {
  /** By kind, in the share screen's order. */
  kinds: { kind: string; count: number }[]
  /** The marks asked about, by feature id. */
  ids: string[]
  /** The crew app's answer the ask was made with: who will see them. */
  status: CrewStatus
  /** Some are of a type that stays with the crew (danger trees). */
  stays: boolean
}

/** One item an "all of a kind" didn't share: which, and the crew app's words (or ours). */
export interface RefusedItem {
  featureId: string
  message: string
  code?: string
}

/** What sharing all of a kind came to, item by item: never all or nothing, never silent. */
export interface KindOutcome {
  ok: boolean
  /** The first refusal's words, when there was one. */
  message?: string
  /** Sent, as the app answered. */
  taken: number
  /** The app has them, to send when it has signal. */
  waiting: number
  /** No answer for them: not confirmed. */
  notConfirmed: number
  refused: RefusedItem[]
  /** Kept shared but open in a sheet now: they go when it closes. */
  pending?: number
  /** The run ended part way (a refusal for the rest, another deployment, the page closed): how many weren't tried, and why. */
  notTried?: number
  notTriedWhy?: string
}

/** What a change of a tree's condition came to: stored by the crew app (the list then says it), waiting for signal, or not. */
export type ChangeOutcome = { ok: true; stored: boolean } | { ok: false; message: string; code?: string }

export type ShareOutcome = { ok: true; state: 'waiting' | 'sent' | 'sending' } | { ok: false; message: string; code?: string }
export type StopOutcome = { ok: true; removed: boolean; gone?: boolean } | { ok: false; message: string; code?: string }
/** Inside: `gone` when confirmed because the crew app had nothing under that id here, not because it removed something. */
type StopOne = { ok: true; removed: boolean; gone?: boolean } | { ok: false; message: string; code?: string }

/**
 * One call, asked at most once at a time and no more often than `every`.
 * Marked as asked before the call is made, so a call that sets off another
 * ask from inside itself only queues one more, for when the pace allows.
 * A clock set back never makes it wait more than `every`.
 */
class Pacer {
  private last = -Infinity
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private again = false
  /** Asked again soon (soon()) while running: the gap to keep. */
  private againSoon: number | null = null
  private waiters: Array<() => void> = []
  private readonly every: number
  private readonly now: () => number
  private readonly run: () => Promise<unknown>
  private readonly alive: () => boolean

  constructor(every: number, now: () => number, run: () => Promise<unknown>, alive: () => boolean) {
    this.every = every
    this.now = now
    this.run = run
    this.alive = alive
  }

  /** Asked now, or as soon as the pace allows. */
  ask(): void {
    if (!this.alive()) return this.settle()
    if (this.running) {
      this.again = true
      return
    }
    if (this.timer) return
    const since = this.now() - this.last
    const wait = since < 0 ? this.every : this.every - since
    if (wait > 0) {
      // When the wait is up it is asked, whatever the clock says by then.
      this.timer = setTimeout(() => {
        this.timer = null
        this.go()
      }, Math.min(wait, this.every))
      return
    }
    this.go()
  }

  private go(): void {
    if (!this.alive()) return this.settle()
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    this.last = this.now()
    let asking: Promise<unknown>
    try {
      asking = this.run()
    } catch {
      asking = Promise.resolve()
    }
    void asking
      .catch(() => {})
      .finally(() => {
        this.running = false
        this.settle()
        if (this.again) {
          this.again = false
          const gap = this.againSoon
          this.againSoon = null
          if (gap !== null) this.soon(gap)
          else this.ask()
        }
      })
  }

  /**
   * Asked again sooner than the pace: no sooner than `gap` after the last
   * (for an answer the page waits on, like a list once something of the
   * person's has left the crew app's queue). Never more than one at a time.
   */
  soon(gap: number): void {
    if (!this.alive()) return this.settle()
    if (this.running) {
      this.again = true
      this.againSoon = Math.min(this.againSoon ?? gap, gap)
      return
    }
    const since = this.now() - this.last
    const wait = since < 0 ? gap : Math.max(0, gap - since)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.go()
      }, wait)
      return
    }
    this.go()
  }

  /** An ask is going, or one is due (waiting for the pace, or asked again while one is going). */
  busy(): boolean {
    return this.running || this.timer !== null || this.again
  }

  /** Resolves when the next answer (or the one on its way) is in. */
  next(): Promise<void> {
    return new Promise((done) => {
      this.waiters.push(done)
      if (!this.running) this.ask()
    })
  }

  private settle(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const done of waiters) done()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.settle()
  }
}

export class CrewSession {
  private readonly bridge: CrewBridge
  private readonly opts: CrewSessionOptions
  private snap: CrewSnapshot
  private readonly listeners = new Set<() => void>()
  /** The crewKey last seen; undefined until one is. */
  private key: string | undefined = undefined
  /** The crewKey the last status() named: a list for another one (a saved copy, a late answer) never stands for the deployment shown. */
  private statusKey: string | undefined = undefined
  /** Goes up each time a kind is stopped: a run sharing it that started before ends at its next batch. */
  private readonly kindGen = new Map<string, number>()
  /** The batch on its way now, if any: a stop waits for its answer, then stops what it took. */
  private batchInFlight: Promise<unknown> | null = null
  /** The refusal codes of shares refused by kind (by feature id): a passing one is tried again once the crew app can share. */
  private readonly refusedCode = new Map<string, string>()
  /** The code of the refusal that holds what is shared by itself (keptHeld). */
  private heldCode: string | null = null
  /** What goes by itself was held back for want of a status() answer: it runs again when one comes. */
  private autoNeedsStatus = false
  /** Passing refusals (`unavailable`) in a row of what goes by itself: each waits longer before the next try, up to HOLD_WAIT_MAX_MS. */
  private passingTries = 0
  /** Not before then is a passing hold lifted by itself; a timer asks status() again then. */
  private retryAt: number | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** The last list() run named kinds without marks: once status() says marks are taken, the list is asked again soon. */
  private askedWithoutMarks = false
  /** The retry timer fired and asked status(): its answer (or failure) decides whether, and when, to look again. */
  private retryAsked = false
  private readonly statusPacer: Pacer
  private readonly waitingPacer: Pacer
  private readonly listPacer: Pacer
  private statusAt: number | null = null
  private readonly bodies = new Map<string, CrewTrackShape>()
  /** Crew-mates' tracks that couldn't be had, and when. */
  private readonly unavailable = new Map<string, number>()
  /** Crew-mates' tracks that don't fit in what the map draws, with their size once known: asked for again only when they would fit. */
  private readonly tooBig = new Map<string, number | null>()
  private fetching = false
  private fetchAgain = false
  private fetchTriggered = false
  /** When get() went quiet (several in a row never answered); null: it hasn't. */
  private bodiesQuietSince: number | null = null
  /** An ask that came inside a wait, kept for when the wait is up. */
  private bodiesTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private panelOpen = false
  private offChange: (() => void) | null = null
  /** Goes up whenever a share record changes: a waiting() or list() asked before that is out of date for it. */
  private epoch = 0
  /** The epoch each share last changed at. */
  private readonly recEpoch = new Map<string, number>()
  /** The epoch when the list in hand was asked for. */
  private listEpoch = -1
  /** A mark note whose take-off left waiting() (§16.9 item 6): the epoch a list from the server must be asked at or after. */
  private readonly wentAt = new Map<string, number>()
  /** Notes whose take-off this page's waiting() read showed refused (never saved on the note): cleared by clearRefused. */
  private readonly removalRefused = new Set<string>()
  /** The waiting() read last asked when this page asked to clear an entry: only a read asked after it says it is still there. */
  private readonly clearAsked = new Map<string, number>()
  /** Stops asked so far (stopOne): a clearing compares it before and after its save. */
  private stopTaps = 0
  /** Notes kept as not confirmed off after a Stop that took nothing off (`gone` only): a whole list from the server lets them go. */
  private readonly tookNothing = new Set<string>()
  /** Earlier versions already asked to come off, this page. */
  private readonly replacing = new Set<string>()
  /** Shares whose share() is on its way. */
  private readonly sharing = new Set<string>()
  /** Shares whose remove() is on its way: a second Stop waits for the first. */
  private readonly stoppingNow = new Set<string>()
  /** Shares this page stopped, confirmed, and the epoch of it: not "Shared" until a list asked after says so. */
  private readonly removedAt = new Map<string, number>()
  /** Notes this page let go, with the epoch it did so at: a row drawn before then is stale (stopShare). */
  private readonly letGoAt = new Map<string, number>()
  private readonly kindStore: KindStore
  /** The person's own things (App), and which of them are open in a sheet now. */
  private features: readonly UserFeature[] = []
  private open: ReadonlySet<string> = new Set()
  /** Marks this page shared by itself (kept shared, or a change followed), by feature id: the version tried. */
  private readonly autoTried = new Map<string, string>()
  private autoRunning = false
  private autoAgain = false
  /** This person's share notes have been read on this page: before that, nothing is known to be shared, and nothing is shared by itself. */
  private recordsRead = false
  /** Lists and waiting()s asked for on this page, counted: an answer says something about a change only if it was asked after. */
  private listSeq = 0
  private waitingSeq = 0
  /** The waiting() count of the answer in hand. */
  private waitingAnswerSeq = 0
  /** This person's shares and changes the last waiting() held: one gone from it asks for a list soon. */
  private queuedBefore = new Set<string>()
  /** On this page: the list count when each change was stored (or became unsure), the waiting() count and list count when each was handed over. */
  private readonly storedSeq = new Map<string, number>()
  private readonly handedSeq = new Map<string, number>()
  private readonly handedListSeq = new Map<string, number>()
  /** This page, among others the person opens: a change made on it is timed by the page's own steady count. */
  private readonly pageId: string
  private readonly changeStore: ChangeStore
  /** Refused shares whose clearing (remove) was asked on this page: asked once. */
  private readonly clearing = new Set<string>()

  constructor(bridge: CrewBridge, opts: CrewSessionOptions) {
    this.bridge = bridge
    this.opts = opts
    const alive = () => !this.stopped
    this.statusPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runStatus(), alive)
    this.waitingPacer = new Pacer(STATUS_EVERY_MS, () => this.now(), () => this.runWaiting(), alive)
    this.listPacer = new Pacer(LIST_EVERY_MS, () => this.now(), () => this.runList(), alive)
    this.kindStore = opts.kindStore ?? memoryKindStore()
    this.snap = {
      on: true,
      status: null,
      statusProblem: null,
      list: null,
      listProblem: null,
      listAskedAt: null,
      waiting: null,
      layerOn: opts.layerOn,
      drawn: [],
      notDrawn: { notYet: 0, overLimit: 0 },
      records: [],
      recordsUnreadable: false,
      busy: new Set(),
      stopped: [],
      kinds: V1_KINDS,
      drawnMarks: [],
      marksNotDrawn: { notYet: 0, overLimit: 0 },
      listBroken: false,
      dangerFresh: false,
      dangerCopyAsOf: null,
      dangerAsOf: null,
      listAgainAt: null,
      mainHeld: false,
      marksNotListed: false,
      marksOff: new Set(opts.marksOff ?? []),
      kept: null,
      keptUnreadable: false,
      keptHeld: null,
      keptUnsaved: false,
      autoRefused: new Map(),
      stopRefused: new Map(),
      changes: [],
      changing: new Set(),
      ownSafe: [],
    }
    this.pageId = opts.newId()
    this.changeStore = opts.changeStore ?? memoryChangeStore()
  }

  /** The crew app's script takes marks: its last status() said so. */
  get takesMarks(): boolean {
    return this.snap.kinds.has('mark')
  }

  /**
   * Does the crew app's script take marks of this type? Only the types its
   * status() lists (`markTypes`): the type list binds both sides, and the
   * page offers, counts and sends no other. A script that takes marks and
   * lists none: none (anything else could be refused in bulk).
   */
  takesType(type: string): boolean {
    return this.takesMarks && !!this.snap.status?.markTypes.has(type)
  }

  /** A script that takes marks but hasn't said which types: none is shared, and the share screen says so. */
  get noTypeList(): boolean {
    return this.takesMarks && !!this.snap.status && this.snap.status.markTypes.size === 0
  }

  private get keepSharingNew(): boolean {
    return this.opts.keepSharingNew ?? KEEP_SHARING_NEW_MARKS
  }

  /** Does switching a kind of mark on keep sharing the new ones (kinds.ts, KEEP_SHARING_NEW_MARKS)? */
  get keepsNewMarks(): boolean {
    return this.takesMarks && this.keepSharingNew
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** At least `ms` since `since`, or the clock went back past it (then the wait is over, not stretched). */
  private waited(since: number, ms: number): boolean {
    const now = this.now()
    return now < since || now - since >= ms
  }

  get state(): CrewSnapshot {
    return this.snap
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<CrewSnapshot>): void {
    if (this.stopped) return
    this.snap = { ...this.snap, ...patch }
    for (const l of this.listeners) l()
  }

  /** Read this person's shares, then ask the app what it knows; listen for its change event. */
  async start(): Promise<void> {
    this.offChange ??= this.bridge.onChange(() => this.refresh('change'))
    this.started ??= Promise.all([this.readRecords(), this.readKept(), this.readChanges()]).then(() => {})
    await this.started
    this.refresh('start')
    this.runAuto()
  }

  /** The person's notes read (start()); null before start. */
  private started: Promise<void> | null = null

  private async readChanges(): Promise<void> {
    try {
      this.set({ changes: await this.changeStore.list() })
    } catch {
      // Not read: nothing of ours is shown ahead of the list, which is the safe side.
    }
  }

  private async readKept(): Promise<void> {
    try {
      const kept = await this.kindStore.read()
      this.set({ kept, keptUnreadable: false })
    } catch {
      // Not known which kinds are kept shared: none is shared by itself.
      this.set({ kept: null, keptUnreadable: true })
    }
  }

  private async readRecords(): Promise<void> {
    try {
      const records = await this.opts.store.list()
      this.recordsRead = true
      this.set({ records, recordsUnreadable: false })
    } catch {
      // Their database can't be read just now: nothing is said to be shared or not.
      this.set({ recordsUnreadable: true })
    }
  }

  stop(): void {
    this.stopped = true
    this.offChange?.()
    this.offChange = null
    this.statusPacer.stop()
    this.waitingPacer.stop()
    this.listPacer.stop()
    if (this.bodiesTimer) clearTimeout(this.bodiesTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.clearListRetry()
    this.clearDangerFresh()
    this.listeners.clear()
  }

  /**
   * Ask again, for one of the join's reasons: the sheet or the layer opened,
   * the phone found signal, the page came back into view, the app said
   * something changed, or the page started. Each call keeps its own pace.
   */
  refresh(reason: 'start' | 'sheet' | 'layer' | 'online' | 'visible' | 'change'): void {
    if (this.stopped) return
    // Told of a change: no status() answer asked before it is relied on again.
    if (reason === 'change') this.changeSeq++
    // A change, or signal back: a list that kept failing is asked at its pace again.
    if (reason === 'change' || reason === 'online') this.listBackToPace()
    if (this.snap.recordsUnreadable && reason !== 'start') void this.readRecords()
    if (this.snap.keptUnsaved && this.snap.kept) {
      const kept = this.snap.kept
      void this.kindStore.write(kept).then(
        () => this.snap.kept === kept && this.set({ keptUnsaved: false }),
        () => {},
      )
    } else if (this.snap.keptUnreadable && reason !== 'start') void this.readKept().then(() => this.runAuto())
    this.statusPacer.ask()
    // Whether this person's shares and changes have gone yet.
    if (this.snap.records.length || this.snap.changes.length) this.waitingPacer.ask()
    // While the list waits longer after asks in a row that failed (or such an ask is going), a sheet or the page coming
    // back doesn't ask it sooner; when its wait ended while it wasn't wanted, it is asked again.
    if (this.wantsList() && (this.listFails < 3 || this.listRetryUnwanted)) this.listPacer.ask()
    if (reason === 'online') {
      // Signal again: whatever couldn't be had may be had now.
      this.unavailable.clear()
      this.bodiesQuietSince = null
    }
    if (reason === 'online' || reason === 'change' || reason === 'layer') void this.fetchBodies(true)
  }

  /** The list is needed: the layer is on or open, there are shares to follow, or crew-mates' marks may be shown. */
  private wantsList(): boolean {
    return this.snap.layerOn || this.panelOpen || this.snap.records.length > 0 || this.takesMarks
  }

  setPanelOpen(open: boolean): void {
    this.panelOpen = open
    if (open) this.refresh('layer')
  }

  setLayerOn(on: boolean): void {
    if (on === this.snap.layerOn) return
    this.opts.saveLayerOn?.(on)
    this.set({ layerOn: on })
    this.redraw()
    if (on) {
      this.listPacer.ask()
      void this.fetchBodies(true)
    }
  }

  /** Crew-mates' marks of this type (a symbol, '' a plain pin) on the map or not: each type its own switch. */
  setMarksShown(symbol: string, on: boolean): void {
    if (on === !this.snap.marksOff.has(symbol)) return
    const off = new Set(this.snap.marksOff)
    if (on) off.delete(symbol)
    else off.add(symbol)
    this.opts.saveMarksOff?.([...off].sort())
    this.set({ marksOff: off })
    if (symbol === 'danger-tree' || symbol === 'safe-tree') {
      // Both off: crew-mates' trees aren't asked for, so they aren't counted or listed; on again, held back (said as asked
      // for) until a whole run naming them answers, the first danger trees' run after it ends without one, or that ask ends.
      if (this.bothTreesOff()) this.crewTreesShown = false
      this.set({ list: this.combined() })
    }
    this.redraw()
    // Switched on: the list names the types it wants, so this one is asked for soon (at most one sooner ask a minute); its row stays meanwhile.
    if (on) {
      this.rowTypes.add(symbol)
      this.listSooner()
    }
  }

  /** Ask for the list again, at the list's pace. */
  askList(): void {
    this.listBackToPace()
    this.listPacer.ask()
  }

  // ---- status ----

  private runStatus(): Promise<void> {
    const asked = this.changeSeq
    return this.bridge.status().then(
      (status) => {
        this.statusAt = this.now()
        // Asked with no change told of since: the newest there is, even when it names another deployment itself.
        const fresh = asked === this.changeSeq
        if (status.crewKey !== null) this.statusKey = status.crewKey
        const keyBefore = this.key
        this.noteKey(status.crewKey, 'status')
        // Another deployment named: what is kept shared there (and edits of what was shared there) go now, once.
        if (keyBefore !== undefined && this.key !== keyBefore) this.runAuto()
        this.statusSeq = fresh ? this.changeSeq : asked
        const could = this.snap.status?.canShare === true
        const marksBefore = this.takesMarks
        this.set({ status, statusProblem: null, kinds: status.kinds })
        // Held by something passing (no signal to the server, not able to share for a while): lifted once the crew app says it can share.
        // A passing one only once its wait is up (a timer asks again then), so a refusing server isn't asked again and again.
        const waitedOut = this.retryAt === null || this.now() >= this.retryAt
        if (this.snap.keptHeld && status.canShare && ((this.heldCode === 'unavailable' && waitedOut) || (this.heldCode !== 'unavailable' && !could))) this.liftHold()
        else if (this.autoNeedsStatus && status.canShare) {
          this.autoNeedsStatus = false
          this.runAuto()
        }
        this.armRetry()
        if ((status.canShare && !could) || (this.takesMarks && !marksBefore)) {
          // Crew-mates' marks are wanted now: the list, if it hasn't been asked for at all yet, or soon if it was asked without marks.
          if (this.takesMarks && !marksBefore && this.snap.listAskedAt === null) this.listPacer.ask()
          else if (this.takesMarks && !marksBefore) {
            // What the list held is drawn at once (danger trees first); a list that didn't carry marks is asked again soon.
            this.redraw()
            // (A list still on its way, the first one waiting for this answer, isn't asked twice.)
            if (this.askedWithoutMarks || (this.mainList && !askedFor(this.mainList.asked, '', true))) this.listSooner()
            // Its wait ended while it wasn't wanted (nothing held, say): wanted now, it is asked.
            else if (this.listRetryUnwanted) this.listPacer.ask()
          }
          this.runAuto()
        }
      },
      (err: unknown) => {
        this.set({ statusProblem: err instanceof CrewError ? err : new CrewError('broken') })
        this.armRetry()
      },
    )
  }

  /**
   * The timer's look at a passing hold is answered (or failed): if the hold
   * stays, the next look waits longer, up to the cap. Only the timer's own
   * ask sets the next timer, so no other status() answer, and no failure,
   * shortens the wait: the crew app is never asked again and again.
   */
  private armRetry(): void {
    if (!this.retryAsked) return
    this.retryAsked = false
    if (!this.snap.keptHeld || this.heldCode !== 'unavailable' || this.retryTimer || this.stopped) return
    this.passingTries++
    this.scheduleRetry()
  }

  /** The app's status for the confirm sheet (it says who will see a share): a recent one, or the next one. */
  async status(): Promise<CrewStatus | null> {
    const at = this.statusAt
    const recent = at !== null && this.now() >= at && this.now() - at < STATUS_EVERY_MS
    if (!recent || this.snap.statusProblem || !this.snap.status) await this.statusPacer.next()
    return this.snap.statusProblem ? null : this.snap.status
  }

  /**
   * For a tap that shares: a status() answer asked after the last change the
   * page has been told of (the change event, or an answer naming another
   * deployment). One from before is never relied on: the one under way is
   * waited out, and the next (at the pace) waited for; null if none comes.
   */
  async statusForTap(): Promise<CrewStatus | null> {
    const first = await this.status()
    if (this.statusSeq === this.changeSeq) return first
    if (!this.stopped) await this.statusPacer.next()
    if (this.statusSeq !== this.changeSeq && !this.stopped) await this.statusPacer.next()
    if (this.statusSeq !== this.changeSeq) return null
    return this.snap.statusProblem ? null : this.snap.status
  }

  /** Changes the page has been told of: the crew app's change event, or an answer naming another deployment. */
  private changeSeq = 0
  /** The changes told of when the status() answer in hand was asked. */
  private statusSeq = 0

  /** The deployment the page knows now (the crew app's crewKey), if it has been named. */
  get deployment(): string | undefined {
    return this.key
  }

  // ---- crewKey ----

  /** A crewKey seen in an answer. A new one drops everything drawn and asks again; a missing one is no change. */
  private noteKey(key: string | null, from: 'status' | 'list'): void {
    if (key === null) return
    if (this.key === undefined) {
      this.key = key
      return
    }
    if (key === this.key) return
    this.key = key
    // Every run and tree word held, and any run still going, were of the deployment before.
    this.keyGen++
    this.treeWords.clear()
    this.treesGone.clear()
    this.replacedGone.clear()
    this.crewTreesShown = false
    // What a broken run said, the types seen and the rows kept were of the deployment before; so was any wait after failures.
    this.listFails = 0
    this.clearListRetry()
    this.typesSeen.clear()
    this.rowTypes.clear()
    this.clearDangerFresh()
    if (this.snap.listBroken || this.snap.dangerFresh) this.set({ listBroken: false, dangerFresh: false, dangerCopyAsOf: null, dangerAsOf: null })
    // An answer named another deployment: what was asked before it is from before.
    this.changeSeq++
    this.bodies.clear()
    this.unavailable.clear()
    this.tooBig.clear()
    const none = { drawn: [], notDrawn: { notYet: 0, overLimit: 0 }, drawnMarks: [], marksNotDrawn: { notYet: 0, overLimit: 0 } }
    if (from === 'status') {
      // The list in hand is for the old key: not shown, and asked again.
      this.mainList = null
      this.dangerList = null
      this.dangerCame = null
      this.set({ list: null, dangerFresh: false, mainHeld: false, ...none })
      if (this.wantsList()) this.listPacer.ask()
    } else {
      // A run naming the new deployment is taken by the caller; the other run held is of before.
      this.mainList = null
      this.dangerList = null
      this.dangerCame = null
      this.set(none)
    }
  }

  /** Deployment changes seen: a run asked before the latest is of before it. */
  private keyGen = 0

  // ---- list ----

  /**
   * What the page asks of list() (§16.9 item 9): the kinds this script takes,
   * and of marks only the types switched on in the Crew layer (a danger tree
   * for either its danger or its safe switch). The person's own items come
   * whatever is named.
   */
  private listAsk(): ListAsk {
    // Before status() has said what this script takes, nothing is named: the whole list.
    if (!this.snap.status) return {}
    const kinds = [...this.snap.kinds]
    if (!this.takesMarks) return { kinds }
    const off = this.snap.marksOff
    // Nothing switched off: no types named, so every type comes, one this page doesn't know too.
    if (!off.size) return { kinds }
    // Some switched off: every type the script says it takes (this page's or not), the page's table and any type seen in the
    // crew's list, less those off; a danger tree for either its danger or its safe switch, a type the page doesn't know for
    // the plain pin's switch.
    const named = this.snap.status.markTypesNamed
    // The plain pin's switch on and the script naming none of its types: a newer one can't be named, so none is named (all come;
    // those switched off are only hidden on the map).
    if (!off.has('') && named === null) return { kinds }
    const known = new Set([...(named ?? []), ...MARK_TYPES, ...this.typesSeen])
    const markTypes = [...known]
      .filter((t) => {
        const shown = t === 'danger-tree' ? ['danger-tree', 'safe-tree'] : [MARK_TYPES.includes(t) ? t : '']
        return shown.some((k) => !off.has(k))
      })
      .sort()
    // The plain pin's switch on, but nothing to name for it (every known type off, no newer type named): all come, and those
    // switched off are hidden on the page, rather than none.
    if (!markTypes.length && !off.has('')) return { kinds }
    return { kinds, markTypes }
  }

  /** Crew-mates' mark types seen in the crew's list on this deployment, as the list named them (a type the page doesn't know too). */
  private readonly typesSeen = new Set<string>()
  /** Rows the Crew layer has had on this deployment: kept (with 0) while a type switched on is asked for. */
  private readonly rowTypes = new Set<string>()
  /** When a list was last asked sooner than its pace: at most one such a minute. */
  private soonerAt = -Infinity

  /** Ask for the list sooner than its pace (5 s after the last), at most once a minute; otherwise at its pace. */
  private listSooner(): void {
    if (this.now() - this.soonerAt >= LIST_EVERY_MS) {
      this.soonerAt = this.now()
      this.listPacer.soon(STATUS_EVERY_MS)
    } else this.listPacer.ask()
  }

  /**
   * One ask of the list (§16.9 item 9): danger trees as a run of their own
   * first (`markTypes: ["danger-tree"]`), drawn as soon as that run comes
   * whole, then the rest. Both runs count as one ask for the pace. Each run
   * proves something only about what it named: the danger-tree run settles
   * danger-tree changes and takes off only danger trees; the other run, when
   * it doesn't name danger trees, does neither for them.
   *
   * - First whole, second broken: danger trees as the first run says, the
   *   rest as before, and said; the list is asked again at its pace.
   * - First broken, second whole: the second stands for everything it named.
   * - Both broken: what was there before stands, said; asked again.
   */
  private async runList(): Promise<void> {
    // Asked with a danger-tree switch on: when this ask ends, whatever its outcome, crew-mates' trees held from before are
    // drawn by their newest word (a list that can't be had never keeps them off the map longer).
    const treesWanted = !this.bothTreesOff()
    try {
      await this.askListOnce()
    } finally {
      if (treesWanted && !this.stopped) this.treesAsked()
    }
  }

  /** An ask asked with a danger-tree switch on has ended: crew-mates' trees held are shown. */
  private treesAsked(): void {
    if (this.crewTreesShown || this.bothTreesOff()) return
    this.crewTreesShown = true
    this.set({ list: this.combined() })
    this.redraw()
  }

  private async askListOnce(): Promise<void> {
    this.clearListRetry()
    this.listRetryUnwanted = false
    // Asked now (the status() answer awaited below must not ask it again).
    this.set({ listAskedAt: this.now(), listAgainAt: null })
    // On opening, the first list waits for the first status() answer (a short while at most), so the danger trees' run comes first.
    if (!this.snap.status && !this.firstStatusWaited) {
      this.firstStatusWaited = true
      await Promise.race([this.statusPacer.next(), new Promise<void>((done) => setTimeout(done, FIRST_STATUS_WAIT_MS))])
      if (this.stopped) return
    }
    const ask = this.listAsk()
    this.askedWithoutMarks = !!ask.kinds && !ask.kinds.includes('mark')
    const dangerAsk = this.dangerAsk(ask)
    /** This ask's danger-tree run, when it came whole: taken (newer than the one held), and from where. */
    let danger: DangerAnswer | null = null
    if (dangerAsk) {
      const first = await this.oneRun(dangerAsk)
      if (this.stopped) return
      if (first.list) danger = { taken: this.takeDangerRun(first.list, first.seq), fromServer: first.list.fromServer }
      // Ended without a list: nothing more is coming for the trees in this ask, however long the rest's run pages.
      else this.treesAsked()
      if (!first.list && first.moved) {
        // Pages of a deployment the crew app no longer names: the second run would be too. status() is asked again.
        return this.listNotWhole(null, null)
      }
      // Said at once, not when the rest ends: from the crew app's kept copy, or not had, it is no longer up to date.
      if (this.snap.listBroken) this.describeDanger(danger)
    }
    const rest = await this.oneRun(ask)
    if (this.stopped) return
    if (rest.list) return this.takeMainRun(rest.list, rest.seq, rest.epoch)
    // Whatever kept it from coming whole (a first page not had, broken half way, another deployment): asked again by itself.
    this.listNotWhole(danger, rest.problem ?? null)
  }

  /**
   * An ask ended without a whole list of the rest: what is held stands, it
   * is said as it is, and the list is asked again by itself: at the pace,
   * then, after three asks in a row like this, waiting longer each time (to
   * LIST_RETRY_MAX_MS), until one comes whole, a change event, signal coming
   * back, or the person's ↻. Of danger trees, describeDanger().
   */
  private listNotWhole(danger: DangerAnswer | null, problem: CrewError | null): void {
    this.listFails++
    const wait = this.listFails >= 3 ? Math.min(LIST_EVERY_MS * 2 ** (this.listFails - 2), LIST_RETRY_MAX_MS) : LIST_EVERY_MS
    this.set({ listBroken: true, ...(problem ? { listProblem: problem } : {}) })
    this.describeDanger(danger)
    this.scheduleListRetry(wait)
  }

  /**
   * What is said of the danger trees shown while the rest isn't whole: only
   * when this ask's danger-tree run came whole, and then of the run held (the
   * newer one): up to date only when that run is this ask's, uncut, from the
   * server, and came within the list's pace; older, with its time (or as
   * from before, with none); from the crew app's kept copy, with its time.
   */
  private describeDanger(danger: DangerAnswer | null): void {
    const held = danger ? this.dangerList : null
    this.clearDangerFresh()
    if (!held || held.skipped > 0) return void this.set({ dangerFresh: false, dangerCopyAsOf: null, dangerAsOf: null })
    const freshFor = danger!.taken && held.fromServer && this.dangerCame !== null ? this.dangerCame + LIST_EVERY_MS - this.now() : 0
    this.set({ dangerFresh: freshFor > 0, dangerCopyAsOf: held.fromServer ? null : held.asOf, dangerAsOf: held.asOf })
    // Once that run is older than the pace, it is said with its time, not as up to date (and dangerUpToDate() goes by its age).
    if (freshFor > 0) this.dangerFreshTimer = setTimeout(() => ((this.dangerFreshTimer = null), this.set({ dangerFresh: false })), freshFor)
  }

  /** Danger trees may be said up to date now: by the held run's age when this is read, not only by the timer (a phone asleep). */
  dangerUpToDate(): boolean {
    return this.snap.dangerFresh && this.dangerCame !== null && this.now() - this.dangerCame < LIST_EVERY_MS
  }

  /** When the danger trees' run held came (the page's clock). */
  private dangerCame: number | null = null
  private dangerFreshTimer: ReturnType<typeof setTimeout> | null = null
  private clearDangerFresh(): void {
    if (this.dangerFreshTimer) clearTimeout(this.dangerFreshTimer)
    this.dangerFreshTimer = null
  }

  /** Asks in a row that ended without a whole list (the wait grows after three). */
  private listFails = 0
  /** The first list has waited (or needn't) for the first status() answer. */
  private firstStatusWaited = false
  private listRetryTimer: ReturnType<typeof setTimeout> | null = null
  /** The list's retry came while it wasn't wanted (no ask since). */
  private listRetryUnwanted = false

  /** The list asked again by itself after `wait` (from now), and said so. */
  private scheduleListRetry(wait: number): void {
    this.clearListRetry()
    if (this.stopped) return
    this.set({ listAgainAt: this.now() + wait })
    this.listRetryTimer = setTimeout(() => {
      this.listRetryTimer = null
      if (this.stopped || !this.wantsList()) {
        // Not wanted when its time came: asked again as soon as it is wanted (the panel, the layer, marks taken).
        this.listRetryUnwanted = true
        return void this.set({ listAgainAt: null })
      }
      this.listPacer.ask()
    }, wait)
  }

  private clearListRetry(): void {
    if (this.listRetryTimer) clearTimeout(this.listRetryTimer)
    this.listRetryTimer = null
  }

  /** Back to the list's own pace (a change event, signal back, the person's ↻): what was waiting longer is asked at the pace. */
  private listBackToPace(): void {
    this.listFails = 0
    if (this.listRetryTimer) {
      this.clearListRetry()
      // Still asked again: at the list's own pace now (cleared as that ask starts).
      this.set({ listAgainAt: this.now() })
      this.listPacer.ask()
    }
  }

  /** The danger-tree run asked before the rest, or null when it isn't (danger trees switched off, not taken, marks not taken, or not known yet). */
  private dangerAsk(ask: ListAsk): ListAsk | null {
    const status = this.snap.status
    if (!status || !this.takesMarks) return null
    if (ask.kinds && !ask.kinds.includes('mark')) return null
    if (this.snap.marksOff.has('danger-tree') && this.snap.marksOff.has('safe-tree')) return null
    // A script that names the types it takes and leaves danger trees out: none to ask for. One that names none may have them.
    if (status.markTypes.size && !status.markTypes.has('danger-tree')) return null
    return { kinds: ['mark'], markTypes: ['danger-tree'] }
  }

  /**
   * One run of list(): the first page, then each `next` handed back, one
   * page at a time, until there is no `next` or LIST_RUN_MAX entries are in
   * (then cut, and said: with the oldest first, the newest are what a cut
   * leaves out). The run stands as one list only when every page came, in
   * order, for one deployment and from one origin (all from the server or all
   * the app's kept copy); a run broken half way proves nothing and removes
   * nothing.
   */
  private async oneRun(ask: ListAsk): Promise<{
    list?: CrewList
    seq: number
    epoch: number
    broken?: true
    moved?: true
    elsewhere?: true
    problem?: CrewError
  }> {
    const epoch = this.epoch
    const seq = ++this.listSeq
    const keyGen = this.keyGen
    const startedAt = this.now()
    const max = this.opts.listRunMax ?? LIST_RUN_MAX
    const pagesMax = this.opts.listPagesMax ?? LIST_PAGES_MAX
    const pages: CrewList[] = []
    const nextSeen = new Set<string>()
    let next: string | undefined
    let count = 0
    let cut = false
    const broken = { seq, epoch, broken: true as const }
    try {
      do {
        if (pages.length) {
          // Between pages the page gets its turn (a script answering from memory can't hold it), and a run has an end.
          await new Promise<void>((done) => setTimeout(done, 0))
          if (this.stopped) return broken
          if (pages.length >= pagesMax || this.now() - startedAt > LIST_RUN_MS) return broken
        }
        // A run is continued with `next` alone (§16.9 item 9): what it asked for goes with its first page.
        const page = await this.bridge.list(next ? { next } : ask)
        if (this.stopped) return broken
        const first = pages[0]
        // Another deployment, or another origin, between pages, or pages of one the crew app no longer names: broken.
        if (
          (first && (page.crewKey !== first.crewKey || page.fromServer !== first.fromServer)) ||
          (this.statusKey !== undefined && page.crewKey !== null && page.crewKey !== this.statusKey)
        ) {
          // Told of a change: no tap relies on a status() answer from before it.
          if (page.crewKey !== null && page.crewKey !== this.statusKey) this.changeSeq++
          this.statusPacer.ask()
          return { ...broken, moved: true }
        }
        // A `next` the page can't read, an empty page that says there is more, or a `next` already handed back in this run: broken.
        if (page.nextUnreadable) return broken
        if (page.next !== undefined && (page.items.length + page.skipped === 0 || nextSeen.has(page.next))) return broken
        pages.push(page)
        count += page.items.length + page.skipped
        next = page.next
        if (next !== undefined) nextSeen.add(next)
        if (next && count >= max) {
          cut = true
          break
        }
      } while (next && !this.stopped)
    } catch (err) {
      if (!pages.length) return { seq, epoch, problem: err instanceof CrewError ? err : new CrewError('broken') }
      // Broken half way: the pages that came prove nothing and remove nothing.
      return broken
    }
    if (this.stopped) return broken
    // Asked before the deployment changed (a run naming none, say): of before the change, let go like any.
    if (keyGen !== this.keyGen) return { seq, epoch, elsewhere: true }
    const list = { ...joinPages(pages, cut, ask), runSeq: seq }
    // For another deployment than the one status() last named (a saved copy, a late answer): not shown, and status() asked again.
    // Told of a change all the same: no tap relies on a status() answer from before it.
    if (this.statusKey !== undefined && list.crewKey !== null && list.crewKey !== this.statusKey) {
      this.changeSeq++
      this.statusPacer.ask()
      return { seq, epoch, elsewhere: true }
    }
    return { list, seq, epoch }
  }

  /**
   * The danger-tree run came whole: when newer than the one held (for one
   * deployment), it settles danger-tree changes and its trees are drawn now,
   * without waiting for the rest. An older one changes nothing (false).
   */
  private takeDangerRun(list: CrewList, seq: number): boolean {
    if (this.refuses(this.dangerList, list)) {
      this.treesAnswered(list)
      return false
    }
    this.noteKey(list.crewKey, 'list')
    this.dangerList = list
    this.dangerCame = this.now()
    for (const i of list.items) this.runOf.set(i, list)
    this.takeWords(list)
    if (!this.bothTreesOff()) this.crewTreesShown = true
    const shown = this.combined()
    // A change is settled only when what is then shown is that change (the newer run's reading of each tree).
    this.settleStoredChanges(list, seq, shown)
    this.set({ list: shown })
    this.redraw()
    return true
  }

  /**
   * The other run came whole: when newer than the one held (for one
   * deployment), everything it named stands as it says (danger trees by the
   * newer of the two runs). An older one changes nothing that is shown,
   * removes nothing and settles nothing; the ask was answered all the same.
   */
  private takeMainRun(list: CrewList, seq: number, epoch: number): void {
    if (this.refuses(this.mainList, list)) {
      this.treesAnswered(list)
      this.listFails = 0
      this.clearListRetry()
      this.clearDangerFresh()
      this.set({ listProblem: null, listBroken: false, dangerFresh: false, dangerCopyAsOf: null, dangerAsOf: null, listAgainAt: null })
      return
    }
    this.noteKey(list.crewKey, 'list')
    this.listEpoch = epoch
    for (const i of list.items) this.runOf.set(i, list)
    this.takeWords(list)
    if (!this.bothTreesOff() && askedFor(list.asked, 'danger-tree')) this.crewTreesShown = true
    for (const i of list.items) if (i.kind === 'mark' && !i.by.me && i.type && this.typesSeen.size < 500) this.typesSeen.add(i.type)
    this.mainList = list
    this.settleStoredChanges(list, seq, this.combined())
    this.listFails = 0
    this.clearListRetry()
    this.clearDangerFresh()
    this.set({ list: this.combined(), listProblem: null, listBroken: false, dangerFresh: false, dangerCopyAsOf: null, dangerAsOf: null, listAgainAt: null, mainHeld: true })
    this.reconcile()
    this.redraw()
    void this.fetchBodies(true)
  }

  /** The other run's last whole list, and the danger-tree run's (§16.9 item 9): what is shown is the two together (combined()). */
  private mainList: CrewList | null = null
  private dangerList: CrewList | null = null
  /** The run each item shown came in (its time is that run's). */
  private readonly runOf = new WeakMap<CrewListItem, CrewList>()
  /**
   * Trees a run proved gone (came uncut without them, or named them in
   * `replaces`), and that run: an older run carrying one doesn't bring it
   * back. At most MAX_TREES_GONE, the oldest let go first.
   */
  private readonly treesGone = new Map<string, RunStamp>()
  /** Earlier versions named in `replaces` that the page didn't know as trees (MAX_TREES_GONE of them, apart from treesGone). */
  private readonly replacedGone = new Map<string, RunStamp>()
  /**
   * Crew-mates' trees are shown: since a danger-tree switch was last on, a whole run naming danger trees answered, the
   * first danger trees' run ended without one, or an ask asked with a switch on ended (treesAsked()).
   */
  private crewTreesShown = false

  /** Both danger-tree switches off: crew-mates' danger trees aren't asked for. */
  private bothTreesOff(): boolean {
    return this.snap.marksOff.has('danger-tree') && this.snap.marksOff.has('safe-tree')
  }

  /** A whole run answered (taken or not): one naming danger trees, with a switch on, lets crew-mates' trees be shown. */
  private treesAnswered(list: CrewList): void {
    if (this.crewTreesShown || this.bothTreesOff() || !askedFor(list.asked, 'danger-tree')) return
    this.crewTreesShown = true
    this.set({ list: this.combined() })
    this.redraw()
  }

  private treeGone(id: string, run: CrewList): void {
    const before = this.treesGone.get(id)
    if (before && !newerRun(run, before)) return
    // Only what newerRun() needs; a newer word of one already held keeps its place (the bound lets the oldest go first).
    this.treesGone.set(id, { runSeq: run.runSeq, fromServer: run.fromServer, asOf: run.asOf })
    while (this.treesGone.size > MAX_TREES_GONE) this.treesGone.delete(this.treesGone.keys().next().value!)
  }
  /**
   * Each danger tree's newest word the page was given, and the run it came
   * in: the person's own from any whole run (they come in every run),
   * crew-mates' from a whole run that named danger trees. Let go only for a
   * newer run: one that carries it (its word then), or one that came uncut
   * without it (gone), whichever run is otherwise shown.
   */
  private readonly treeWords = new Map<string, { item: CrewListItem; run: CrewList }>()

  /**
   * A whole run is refused only when it is a kept copy older than the run of
   * its kind held (for one deployment) and that run named everything it
   * names: a type the held run didn't name (switched on with no signal) is
   * drawn from the kept copy, though older. A run from the server, asked
   * later, always takes the place of the one held, whatever the times say.
   */
  private refuses(held: CrewList | null, list: CrewList): boolean {
    return !!held && sameDeployment(list, held) && !newerRun(list, held) && names(held.asked, list.asked)
  }

  /** A whole run's danger trees, into treeWords: each tree's word where this run is newer than the word held. */
  private takeWords(list: CrewList): void {
    const crewTrees = askedFor(list.asked, 'danger-tree')
    const carries = (i: CrewListItem) => i.by.me || crewTrees
    const here = new Set<string>()
    for (const i of list.items) {
      if (!isDangerTree(i) || !carries(i)) continue
      here.add(i.id)
      // Proved gone (or replaced) by a newer run than this one: not brought back.
      const gone = this.treesGone.get(i.id) ?? this.replacedGone.get(i.id)
      if (gone && !newerRun(list, gone)) continue
      if (gone) {
        this.treesGone.delete(i.id)
        this.replacedGone.delete(i.id)
      }
      const word = this.treeWords.get(i.id)
      if (!word || newerRun(list, word.run)) this.treeWords.set(i.id, { item: i, run: list })
    }
    for (const i of list.items) {
      // A newer version of a tree (moved, or retyped) takes the old one's place, from a cut run too. Only trees are
      // remembered as gone: one held as a tree, or one whose new version is a tree.
      if (!i.replaces) continue
      const old = this.treeWords.get(i.replaces)
      // Not known as a tree (a plain mark's earlier version, or a tree retyped that the page never held): remembered apart,
      // in a bound of its own, so an older run can't draw it as a tree again and plain marks never push trees gone out.
      if (!old && !isDangerTree(i)) {
        stampReplaced(this.replacedGone, i.replaces, list)
        continue
      }
      if (old && !newerRun(list, old.run)) continue
      this.treeWords.delete(i.replaces)
      this.treeGone(i.replaces, list)
    }
    // Gone only by a newer run that came uncut and would have carried it (with every run cut, it can't be told: it stays).
    if (list.skipped > 0) return
    for (const [id, word] of this.treeWords)
      if (!here.has(id) && carries(word.item) && newerRun(list, word.run)) {
        this.treeWords.delete(id)
        this.treeGone(id, list)
      }
  }

  /**
   * The two runs together. Everything but crew-mates' danger trees is the
   * other run's. Danger trees: when the other run didn't name them, the
   * danger-tree run's; when it did, the newer run's reading (the later
   * `asOf`, or with none to tell, the run asked later), a tree missing from
   * the newer run gone only if that run came uncut.
   */
  private combined(): CrewList | null {
    const main = this.mainList
    const danger = this.dangerList
    const base = main ?? danger
    if (!base) return null
    // In the rest's run's order (each tree by its newest word where it was), then trees only other runs carried. Crew-mates'
    // only while they are asked for, and once a run naming them has answered.
    const crewTrees = this.crewTreesShown && !this.bothTreesOff()
    const chosen = new Map([...this.treeWords].filter(([, w]) => w.item.by.me || crewTrees).map(([id, w]) => [id, w.item]))
    const items: CrewListItem[] = []
    for (const i of base.items) {
      if (!isDangerTree(i)) items.push(i)
      else if (chosen.has(i.id)) {
        items.push(chosen.get(i.id)!)
        chosen.delete(i.id)
      }
    }
    // What either run left out counts: a cut danger trees' run proves nothing gone either, while it is still asked for.
    const both = !!main && !!danger && !this.bothTreesOff()
    return { ...base, items: [...items, ...chosen.values()], skipped: base.skipped + (both ? danger.skipped : 0), cut: base.cut + (both ? danger.cut : 0) }
  }

  // ---- waiting ----

  private runWaiting(): Promise<void> {
    const epoch = this.epoch
    const seq = ++this.waitingSeq
    return this.bridge.waiting().then(
      (waiting) => {
        // A share changed while this was asked: this answer may not have it yet; asked again at the pace.
        if (epoch !== this.epoch) {
          this.waitingPacer.ask()
          return
        }
        this.waitingAnswerSeq = seq
        // Something of this person's left the queue (sent, or let go): the list says where it stands, asked soon, not at the minute's pace.
        const ours = new Set([...this.snap.records.map((r) => r.id), ...this.snap.changes.map((n) => n.id)])
        const now = new Set(waiting.entries.filter((e) => ours.has(e.id)).map((e) => e.id))
        const left = [...this.queuedBefore].some((id) => !now.has(id))
        this.queuedBefore = now
        if (left && waiting.complete && this.wantsList()) this.listSooner()
        this.set({ waiting })
        this.reconcile()
      },
      () => {
        // Not known right now: the shares keep their last state.
      },
    )
  }

  // ---- what is drawn ----

  /** Crew-mates' tracks to draw: tracks only, not this person's own, newest first, no more than the map draws. */
  private wanted(): CrewListItem[] {
    const items = this.snap.list?.items ?? []
    return items
      .filter((i) => i.kind === 'track' && !i.by.me)
      .sort((a, b) => (b.sharedAt ?? b.madeAt ?? 0) - (a.sharedAt ?? a.madeAt ?? 0))
  }

  /**
   * Crew-mates' marks to draw: of the types switched on, not this person's
   * own; danger trees not marked safe first (never pushed out of what the
   * map draws by newer marks), then newest first. None from a script that
   * doesn't take marks.
   */
  private wantedMarks(): CrewListItem[] {
    if (!this.takesMarks) return []
    // Worked out again only when what it depends on changed (a redraw after each track's get() doesn't re-sort every mark).
    const memo = this.marksMemo
    if (memo && memo.list === this.snap.list && memo.off === this.snap.marksOff && memo.changes === this.snap.changes) return memo.out
    const items = this.snap.list?.items ?? []
    const danger = (i: CrewListItem) => (hasCondition(i.symbol) && this.conditionShown(i) === 'danger' ? 0 : 1)
    const out = items
      .filter((i) => i.kind === 'mark' && !i.by.me && !this.snap.marksOff.has(this.shownAs(i)))
      .sort((a, b) => danger(a) - danger(b) || (b.sharedAt ?? b.madeAt ?? 0) - (a.sharedAt ?? a.madeAt ?? 0))
    this.marksMemo = { list: this.snap.list, off: this.snap.marksOff, changes: this.snap.changes, out }
    return out
  }

  private marksMemo: { list: CrewList | null; off: ReadonlySet<string>; changes: readonly ChangeNote[]; out: CrewListItem[] } | null = null

  /**
   * Was this type (a Crew layer switch: a symbol, '' for one this page
   * doesn't know) named by the run whose whole list is held? False while one
   * switched on is still being asked for.
   */
  /** An ask of the list is going or due (at the pace, sooner, or after a failure). */
  listDue(): boolean {
    return this.listPacer.busy() || this.snap.listAgainAt !== null
  }

  typeListed(symbol: string): boolean {
    const asked = this.mainList?.asked
    if (!this.mainList) return false
    // Crew-mates' trees held back after a switch-on (until an ask asked with it on ends): being asked for, not shown.
    if ((symbol === 'danger-tree' || symbol === 'safe-tree') && !this.crewTreesShown) return false
    if (!asked?.markTypes) return true
    if (symbol === 'safe-tree') return asked.markTypes.includes('danger-tree')
    if (symbol === '') return asked.markTypes.some((t) => !MARK_TYPES.includes(t))
    return asked.markTypes.includes(symbol)
  }

  /** Crew-mates' marks in the list, by type (symbol), whether shown or not: the Crew layer's switches, only for types there are. */
  crewMarkTypes(): Map<string, number> {
    const out = new Map<string, number>()
    if (!this.takesMarks || this.snap.marksNotListed) return out
    for (const i of this.snap.list?.items ?? [])
      if (i.kind === 'mark' && !i.by.me) out.set(this.shownAs(i), (out.get(this.shownAs(i)) ?? 0) + 1)
    // A type switched off isn't asked for (the list names the types wanted): its switch stays, so it can be switched on again;
    // and one switched on stays while it is asked for.
    for (const k of [...this.snap.marksOff, ...this.rowTypes]) if (!out.has(k)) out.set(k, 0)
    for (const k of out.keys()) this.rowTypes.add(k)
    return out
  }

  /**
   * A tree's condition as this phone shows it: what the crew's list says (the
   * newest stored change), and never safe ahead of it. The one thing shown
   * ahead of the list is this person's own change back to danger, not yet
   * stored: on this phone only, and the safe way to be wrong.
   */
  conditionShown(item: CrewListItem): Condition | null {
    if (!hasCondition(item.symbol)) return null
    if (this.ownDanger(item.id)) return 'danger'
    return item.condition?.state ?? 'danger'
  }

  /**
   * This person changed this tree to danger, and no list asked after the
   * crew app stored that has said what it is now: a danger tree on this
   * phone, whatever an older list says (and after a reopen too: the note is
   * kept in their database).
   */
  private ownDanger(itemId: string): boolean {
    return this.snap.changes.some((n) => n.item === itemId && n.to === 'danger' && isOpen(n))
  }

  /** What a crew mark is drawn as: its type, or a safe tree for a danger tree the list says is safe. */
  shownAs(item: CrewListItem): string {
    return item.symbol === 'danger-tree' && this.conditionShown(item) === 'safe' ? 'safe-tree' : (item.symbol ?? '')
  }

  /**
   * For this person's own shared tree: what the crew's list says of it (only
   * when the list has it as sent, with the list's time), whether they may
   * change it, and their change of it this phone still keeps.
   */
  private conditionOfOwn(id: string): { condition?: CrewCondition; conditionAsOf?: number | null; canChange?: boolean; pendingChange?: ChangeNote } {
    const list = this.snap.list
    const item = list?.items.find((i) => i.id === id && i.state === 'sent')
    const pending = this.pendingChange(id)
    return {
      ...(item?.condition ? { condition: item.condition, conditionAsOf: (this.runOf.get(item) ?? list!).asOf } : {}),
      ...(item?.canChange ? { canChange: true } : {}),
      ...(pending ? { pendingChange: pending } : {}),
    }
  }

  /** For the maker's own tree's sheet: what the crew's list says, with their own change back to danger shown ahead of it. */
  conditionShownFor(view: Extract<ShareView, { kind: 'shared' }>): Condition {
    if (view.pendingChange?.to === 'danger' && isOpen(view.pendingChange)) return 'danger'
    return view.condition?.state ?? 'danger'
  }

  /** This person's change of this tree this phone keeps (on its way, stored and not yet in a list, or refused and not yet read), if any. */
  pendingChange(itemId: string): ChangeNote | undefined {
    return this.snap.changes.find((n) => n.item === itemId)
  }

  /** Something of the crew's is to be fetched: their tracks (marks come whole in the list). */
  private anyShown(): boolean {
    return this.snap.layerOn
  }

  /**
   * Newest first, what fits: each track here and inside the positions the map
   * draws is drawn; one here that doesn't fit, or one known not to, is over the
   * limit; one not here, with room left, is not here yet.
   */
  private redraw(): void {
    const wanted = this.wanted()
    const ids = new Set(wanted.map((i) => i.id))
    // Stopped sharing, or gone from the list: no longer kept.
    for (const id of [...this.bodies.keys()]) if (!ids.has(id)) this.bodies.delete(id)
    for (const id of [...this.tooBig.keys()]) if (!ids.has(id)) this.tooBig.delete(id)
    // Crew-mates' marks come whole in the list; one listed the old way (no bodies) draws none of them.
    const crewMarks = (this.snap.list?.items ?? []).filter((i) => i.kind === 'mark' && !i.by.me)
    const marksNotListed = this.takesMarks && crewMarks.length > 0 && crewMarks.every((i) => i.bodyless)
    const marks = marksNotListed ? [] : this.wantedMarks()
    for (const id of [...this.unavailable.keys()]) if (!ids.has(id)) this.unavailable.delete(id)
    // One look per person, the same on their tracks and their marks.
    const styles = crewStyles([...wanted, ...marks].map((i) => i.by.key))
    const drawnMarks: DrawnMark[] = []
    let marksNotYet = 0
    for (const item of marks.slice(0, MAX_DRAWN_MARKS)) {
      if (item.mark) drawnMarks.push({ item, mark: item.mark, style: styles.get(item.by.key)!, shownAs: this.shownAs(item) })
      else marksNotYet++
    }
    const drawn: DrawnTrack[] = []
    let positions = 0
    let notYet = 0
    let overLimit = Math.max(0, wanted.length - MAX_DRAWN)
    for (const item of wanted.slice(0, MAX_DRAWN)) {
      const track = this.bodies.get(item.id)
      if (!track) {
        if (this.tooBig.has(item.id) || positions >= MAX_DRAWN_POSITIONS) overLimit++
        else notYet++
        continue
      }
      if (positions + track.positions > MAX_DRAWN_POSITIONS) {
        overLimit++
        continue
      }
      positions += track.positions
      drawn.push({ item, track, style: styles.get(item.by.key)! })
    }
    this.set({
      drawn: this.snap.layerOn ? drawn : [],
      notDrawn: { notYet, overLimit },
      drawnMarks,
      marksNotDrawn: { notYet: marksNotYet, overLimit: Math.max(0, marks.length - MAX_DRAWN_MARKS) },
      marksNotListed,
    })
    this.redrawOwn()
  }

  /**
   * get() each track about to be drawn and not here yet, one at a time; once
   * more if the list changed meanwhile. `triggered`: asked for by a newer
   * list, the change event, signal or the layer; one that falls inside a
   * wait is kept for when the wait is up.
   */
  private async fetchBodies(triggered = false): Promise<void> {
    if (!this.anyShown() || this.stopped) return
    if (triggered) this.fetchTriggered = true
    if (this.fetching) {
      this.fetchAgain = true
      return
    }
    this.fetching = true
    try {
      do {
        this.fetchAgain = false
        const kept = this.fetchTriggered
        this.fetchTriggered = false
        const waitLeft = await this.fetchRound()
        if (kept && waitLeft !== null) this.keepForLater(waitLeft)
      } while (this.fetchAgain && !this.stopped)
    } finally {
      this.fetching = false
    }
  }

  /** An ask that fell inside a wait: asked once more when the wait is up. */
  private keepForLater(ms: number): void {
    if (this.bodiesTimer || this.stopped) return
    this.bodiesTimer = setTimeout(() => {
      this.bodiesTimer = null
      void this.fetchBodies(false)
    }, Math.max(0, Math.min(ms, RETRY_BODY_MS)) + 10)
  }

  /** One round of get()s. Returns how long until something skipped for a wait could be asked again, or null. */
  private async fetchRound(): Promise<number | null> {
    const key = this.key
    let waitLeft: number | null = null
    const skip = (since: number) => {
      const left = Math.max(0, RETRY_BODY_MS - (this.now() - since))
      waitLeft = waitLeft === null ? left : Math.min(waitLeft, left)
    }
    if (this.bodiesQuietSince !== null) {
      if (!this.waited(this.bodiesQuietSince, RETRY_BODY_MS)) {
        skip(this.bodiesQuietSince)
        return waitLeft
      }
      this.bodiesQuietSince = null
    }
    let silentInARow = 0
    for (const item of this.snap.layerOn ? this.wanted().slice(0, MAX_DRAWN) : []) {
      if (this.stopped || !this.snap.layerOn || this.key !== key) return waitLeft
      if (!this.wanted().some((i) => i.id === item.id)) continue
      // Newest first, what fits: the positions of the newer tracks here decide whether this one can be drawn.
      let room = MAX_DRAWN_POSITIONS
      for (const newer of this.wanted().slice(0, MAX_DRAWN)) {
        if (newer.id === item.id) break
        const t = this.bodies.get(newer.id)
        if (t && t.positions <= room) room -= t.positions
      }
      const have = this.bodies.get(item.id)
      if (have) {
        // Held but now pushed out by newer ones: let it go, so memory holds no more than is drawn.
        if (have.positions > room) {
          this.bodies.delete(item.id)
          this.tooBig.set(item.id, have.positions)
        }
        continue
      }
      if (room <= 0) {
        if (!this.tooBig.has(item.id)) this.tooBig.set(item.id, null)
        continue
      }
      // Known not to fit: asked for again only once there is room for it.
      const size = this.tooBig.get(item.id)
      if (size !== undefined && size !== null && size > room) continue
      this.tooBig.delete(item.id)
      const failedAt = this.unavailable.get(item.id)
      if (failedAt !== undefined && !this.waited(failedAt, RETRY_BODY_MS)) {
        skip(failedAt)
        continue
      }
      try {
        const body = await this.bridge.get(item.id)
        if (this.key !== key) return waitLeft
        if (body.kind !== 'track') throw new CrewError('nonsense')
        silentInARow = 0
        this.unavailable.delete(item.id)
        if (body.track.positions > room) this.tooBig.set(item.id, body.track.positions)
        else this.bodies.set(item.id, body.track)
      } catch (err) {
        this.unavailable.set(item.id, this.now())
        if (crewProblem(err) === 'no-answer') {
          // Passed over for this round; several in a row: the app has gone quiet, and the round stops.
          if (++silentInARow >= SILENT_IN_A_ROW) {
            this.bodiesQuietSince = this.now()
            this.redraw()
            skip(this.bodiesQuietSince)
            return waitLeft
          }
        } else silentInARow = 0
      }
      this.redraw()
    }
    // Marks come whole in the list: never a get() for a mark (§16.9 item 9).
    this.redraw()
    return waitLeft
  }

  // ---- this person's shares ----

  /** The list in hand, if it came from the server and was asked for after this share last changed. */
  private freshServerList(id: string): CrewList | null {
    const list = this.snap.list
    return list?.fromServer && this.listEpoch >= (this.recEpoch.get(id) ?? 0) ? list : null
  }

  /**
   * The list proves this share is gone: from the server, asked after the note
   * last changed, whole, for the deployment it was shared on, without it; and
   * the app's queue, read whole, doesn't hold it.
   */
  private provenGone(rec: ShareRecord): boolean {
    const server = this.freshServerList(rec.id)
    const waiting = this.snap.waiting
    return (
      // A list from a script that doesn't take marks carries none: it says nothing of a mark.
      (!recordIsMark(rec) || this.takesMarks) &&
      !!server &&
      server.skipped === 0 &&
      !!rec.crewKey &&
      server.crewKey === rec.crewKey &&
      !server.items.some((i) => i.id === rec.id) &&
      !!waiting &&
      waiting.complete &&
      !waiting.entries.some((e) => e.id === rec.id)
    )
  }

  /** Bring the shares up to date with what the app says it holds and what the server's list has. */
  private reconcile(): void {
    const waiting = this.snap.waiting
    // A mark's remove held under the id asked stands for its whole share (§16.9 item 6: the outcome is told under that id):
    // the other versions' notes stay on their way off with it.
    // (A take-off refused when it was carried out stands here too until it is cleared: its share's notes stay on their way off,
    // never taken for a take-off that left; once cleared they stay as not confirmed off.)
    const heldRemove = new Set<string>()
    // The notes of a share whose take-off this read shows refused, and the ids those take-offs were asked under.
    const refusedShare = new Set<string>()
    const refusedAsked = new Set<string>()
    for (const e of waiting?.entries ?? []) {
      if (e.action !== 'remove') continue
      const asked = this.snap.records.find((r) => r.id === e.id)
      if (!asked || !recordIsMark(asked)) continue
      const pin = this.snap.records.filter((r) => r.featureId === asked.featureId && recordIsMark(r))
      for (const r of sharesOf(pin, pin).find((g) => g.some((x) => x.id === asked.id)) ?? []) {
        heldRemove.add(r.id)
        if (e.refused) refusedShare.add(r.id)
      }
      if (e.refused) refusedAsked.add(e.id)
    }
    const refusalWords = new Map<string, string>()
    const changed: ShareRecord[] = []
    const dropped: string[] = []
    const next: ShareRecord[] = []
    let askList = false
    for (const rec of this.snap.records) {
      if (this.snap.busy.has(rec.id)) {
        next.push(rec)
        continue
      }
      const queued = waiting?.entries.find((e) => e.id === rec.id)
      // A mark's take-off refused when it was carried out: known from this page's own waiting() read only, never saved on the
      // note (a saved refusal could lead to a remove(id) after the entry is gone: a Stop of a live version). Its words go on
      // the pin's sheet and row, and the entry is cleared with remove(id) (clearRefused).
      const takeOffRefused = !!queued?.refused && queued.action === 'remove' && recordIsMark(rec)
      if (takeOffRefused) {
        this.removalRefused.add(rec.id)
        if (rec.featureId) refusalWords.set(rec.featureId, queued.refused!.message)
      }
      // Refused after the app took it: said, and cleared with remove(id) (the app keeps it until then).
      if (queued?.refused && !rec.refused && !takeOffRefused) {
        const refusedRec: ShareRecord = { ...rec, refused: { code: queued.refused.code, message: queued.refused.message } }
        changed.push(refusedRec)
        next.push(refusedRec)
        continue
      }
      if (rec.refused) {
        next.push(rec)
        continue
      }
      // A share whose take-off this read shows refused: its notes on their way off (the one asked too) are saved as not
      // confirmed off now, before the entry is cleared (clearRefusedTakeOff), so a page closed at any moment after finds them
      // so; and none of its notes is let go as proven gone while the entry is shown refused.
      if (refusedShare.has(rec.id) && recordIsMark(rec)) {
        this.wentAt.delete(rec.id)
        if (rec.state === 'removing' || (refusedAsked.has(rec.id) && rec.state !== 'stopping')) {
          const kept: ShareRecord = { ...rec, state: 'stopping' }
          changed.push(kept)
          next.push(kept)
        } else next.push(rec)
        continue
      }
      /** The app's answer, read whole, says it doesn't hold this. */
      const notQueued = !!waiting && waiting.complete && !queued && !heldRemove.has(rec.id)
      const server = this.freshServerList(rec.id)
      const onServer = server?.items.find((i) => i.id === rec.id)
      let next_: ShareRecord = rec
      let drop = false
      // Held again (a new Stop, under its own id or another version's of its share): what left before says nothing of this.
      if (queued || heldRemove.has(rec.id)) this.wentAt.delete(rec.id)
      if (queued) {
        if (queued.action === 'share' && (rec.state === 'sending' || rec.state === 'waiting')) next_ = { ...rec, state: 'waiting' }
        if (queued.action === 'remove' && (rec.state === 'stopping' || rec.state === 'removing')) next_ = { ...rec, state: 'removing' }
      } else if (rec.state === 'sending' || rec.state === 'waiting') {
        if (onServer?.state === 'sent') {
          next_ = { ...rec, state: 'sent' }
          // Stored after all: the wait after passing refusals starts again from the shortest.
          this.passingTries = 0
        }
        // Left the app's queue unsent: not confirmed, with Try again.
        else if (rec.state === 'waiting' && notQueued) next_ = { ...rec, state: 'sending' }
      } else if (rec.state === 'removing' || rec.state === 'stopping') {
        // Never while a take-off of its share is held: a version let go then would cut the share apart.
        if (!heldRemove.has(rec.id) && this.provenGone(rec)) drop = true
        // Kept after a Stop that took nothing off (`gone`: nothing of it held): a whole list from the server for its
        // deployment, asked after, without it is enough.
        else if (rec.state === 'stopping' && this.tookNothing.has(rec.id) && server && server.skipped === 0 && server.cut === 0 && !!rec.crewKey && server.crewKey === rec.crewKey && !onServer)
          drop = true
        else if (rec.state === 'removing' && recordIsMark(rec) && (notQueued || (this.wentAt.has(rec.id) && !queued && !heldRemove.has(rec.id)))) {
          // A mark's take-off held under this share left waiting(): carried out (answered removed or gone), or refused. The
          // crew's list is the only word on what the crew has (§16.9 item 6): nothing new is said until a list from the
          // server asked after that comes; then the note goes, said as nothing, and the list's rows show what the crew holds
          // (nothing, or a newer version's own row). Never "taken off" for a Stop that went later.
          const went = this.wentAt.get(rec.id)
          const list = this.snap.list
          if (went === undefined) {
            this.epoch++
            this.wentAt.set(rec.id, this.epoch)
            askList = true
          } else if (list?.fromServer && list.skipped === 0 && this.listEpoch >= went && (!rec.crewKey || list.crewKey === rec.crewKey)) {
            // A whole list from the server, asked after it left (one cut short, or with rows it couldn't read, proves nothing:
            // the note waits for the next). A version that list still carries is with the crew: its note stays, as not
            // confirmed off (Stop again asks it through that id); any other goes.
            if (list.items.some((i) => i.id === rec.id)) {
              next_ = { ...rec, state: 'stopping' }
              this.wentAt.delete(rec.id)
            } else drop = true
          }
        }
        // The app doesn't hold the removal any more: stopping isn't confirmed until a list proves it.
        else if (rec.state === 'removing' && notQueued) next_ = { ...rec, state: 'stopping' }
      }
      // A note from before notes carried their deployment learns it from the server's list that has it.
      if (!drop && !next_.crewKey && onServer && server?.crewKey) next_ = { ...next_, crewKey: server.crewKey }
      if (drop) {
        dropped.push(rec.id)
        continue
      }
      if (next_ !== rec) changed.push(next_)
      next.push(next_)
    }
    if (askList && this.wantsList()) this.listSooner()
    for (const id of dropped) {
      this.wentAt.delete(id)
      this.tookNothing.delete(id)
    }
    // A refused take-off's words, as this page's waiting() read gives them.
    if (refusalWords.size && [...refusalWords].some(([f, w]) => this.snap.stopRefused.get(f) !== w))
      this.set({ stopRefused: new Map([...this.snap.stopRefused, ...refusalWords]) })
    // A refused take-off's words end once no note of that pin is left (a list proved its share gone).
    if (dropped.length && this.snap.stopRefused.size) {
      const left = new Set(next.map((r) => r.featureId))
      const said = new Map([...this.snap.stopRefused].filter(([featureId]) => left.has(featureId)))
      if (said.size !== this.snap.stopRefused.size) this.set({ stopRefused: said })
    }
    if (changed.length || dropped.length) {
      if (dropped.length) {
        this.epoch++
        for (const id of dropped) this.letGoAt.set(id, this.epoch)
      }
      this.set({ records: next })
      for (const r of changed) void this.opts.store.put(r).catch(() => {})
      for (const id of dropped) void this.opts.store.drop(id).catch(() => {})
    }
    this.reconcileChanges()
    this.clearRefused()
    this.takeOffReplaced()
  }

  /**
   * This person's changes of a tree's condition against the app's queue,
   * only from a waiting() asked after the change was handed over (or on a
   * later page): one held is waiting; one refused after it was held is kept
   * with the app's words until the person has read them (and taken off the
   * app's queue with remove(id)); one held and no longer held (read whole)
   * was let go to the server, so it is stored, until a list says what the
   * tree is now.
   */
  private reconcileChanges(): void {
    const waiting = this.snap.waiting
    if (!waiting) return
    let notes = this.snap.changes
    const put = (next: ChangeNote) => {
      notes = notes.map((n) => (n.id === next.id ? next : n))
      void this.changeStore.put(next).catch(() => {})
    }
    for (const note of this.snap.changes) {
      if (this.snap.changing.has(note.id) || note.state === 'stored' || note.state === 'overruled' || note.state === 'unsure') continue
      const handed = this.handedSeq.get(note.id)
      const after = handed === undefined ? note.page !== this.pageId : this.waitingAnswerSeq > handed
      if (!after) continue
      const queued = waiting.entries.find((e) => e.id === note.id)
      if (queued?.refused) {
        if (note.state !== 'refused')
          put(this.refusedNote(note, queued.refused.code, queued.refused.code === 'gone' ? CHANGE_GONE : queued.refused.message))
        void this.clearChange(note.id)
      } else if (note.state === 'refused') {
        continue
      } else if (queued && note.state === 'sending') {
        put({ ...note, state: 'waiting' })
      } else if (!queued && waiting.complete && note.state === 'waiting') {
        // Held, and held no more: it may have gone, or not. Never "stored" without the app's `sent`; the list will say.
        put(this.unsureNote(note))
        if (this.wantsList()) this.listPacer.ask()
      }
    }
    if (notes !== this.snap.changes) {
      this.set({ changes: notes })
      this.redraw()
    }
  }

  /**
   * A list asked after a change was stored (on this page, or any list on a
   * later page), from the server, says what the tree is now: the change's
   * note goes. So does one whose tree a whole server list for its deployment
   * no longer has (taken off).
   */
  private settleStoredChanges(list: CrewList, seq: number, shown?: CrewList | null): void {
    if (!list.fromServer) return
    /** What the page will show of a tree once this run is taken: a change stands as settled only when that is the change. */
    const shownAs = (item: string): Condition | null => {
      const it = shown?.items.find((i) => i.id === item)
      return it ? (it.condition?.state ?? 'danger') : null
    }
    const done = new Set<string>()
    const overruled: ChangeNote[] = []
    for (const n of this.snap.changes) {
      if (n.state === 'refused' || n.state === 'overruled' || this.snap.changing.has(n.id)) continue
      // Asked after the change was handed over (on a later page, any list): enough to say it stands.
      const handed = this.handedListSeq.get(n.id)
      const afterHand = handed === undefined ? n.page !== this.pageId : seq > handed
      // Asked after it was stored, or left the queue: enough to say it doesn't.
      const at = this.storedSeq.get(n.id)
      const afterStore = (n.state === 'stored' || n.state === 'unsure') && (at === undefined ? n.storedPage !== this.pageId : seq > at)
      const there = list.items.find((i) => i.id === n.item)
      if (there) {
        // `sent` means stored, never "this is the tree now": what the list says is what stands.
        const standing = there.condition?.state ?? 'danger'
        const view = shownAs(n.item)
        if (standing === n.to && (afterHand || afterStore) && (view === null || view === n.to)) done.add(n.id)
        else if (standing !== n.to && afterStore) overruled.push({ ...n, state: 'overruled', ...(n.state === 'unsure' ? { unconfirmed: true } : {}) })
      } else if (
        list.skipped === 0 &&
        askedFor(list.asked, 'danger-tree') &&
        // Gone only when the page then shows it gone too.
        shownAs(n.item) === null &&
        list.crewKey !== null &&
        !!n.crewKey &&
        list.crewKey === n.crewKey &&
        (afterHand || afterStore)
      )
        // Not in a whole list proves something only about what that run asked for.
        done.add(n.id)
    }
    if (!done.size && !overruled.length) return
    const next = new Map(overruled.map((n) => [n.id, n]))
    this.set({ changes: this.snap.changes.filter((n) => !done.has(n.id)).map((n) => next.get(n.id) ?? n) })
    for (const id of [...done, ...next.keys()]) this.storedSeq.delete(id)
    for (const id of done) void this.changeStore.drop(id).catch(() => {})
    for (const n of overruled) void this.changeStore.put(n).catch(() => {})
  }

  private storedNote(note: ChangeNote): ChangeNote {
    const { refused: _r, unanswered: _u, ...rest } = note
    void _r
    void _u
    this.storedSeq.set(note.id, this.listSeq)
    return { ...rest, state: 'stored', storedAt: this.now(), storedPage: this.pageId }
  }

  /** The crew app no longer holds it, and never said `sent`: it may have gone, or not. The list says; a change to danger shows as danger meanwhile. */
  private unsureNote(note: ChangeNote): ChangeNote {
    this.storedSeq.set(note.id, this.listSeq)
    // Not known to have gone either way: a refused Try again proves nothing.
    return { ...note, state: 'unsure', storedPage: this.pageId, unanswered: true }
  }

  private refusedNote(note: ChangeNote, code: string, message: string): ChangeNote {
    return { ...note, state: 'refused', refused: { code, message: message.slice(0, 240) } }
  }

  /** A change refused after it was held: off the app's queue with remove(id), once a page. Its note stays, with the words, until read. */
  private async clearChange(id: string): Promise<void> {
    if (this.clearing.has(id)) return
    this.clearing.add(id)
    try {
      await this.bridge.remove(id)
    } catch {
      // Not cleared off the app's queue: asked again on a later page. The note says what happened either way.
    }
  }

  private async dropChange(id: string): Promise<void> {
    this.set({ changes: this.snap.changes.filter((n) => n.id !== id) })
    this.redraw()
    await this.changeStore.drop(id).catch(() => {})
  }

  private async putChange(note: ChangeNote): Promise<void> {
    this.set({ changes: this.snap.changes.some((n) => n.id === note.id) ? this.snap.changes.map((n) => (n.id === note.id ? note : n)) : [...this.snap.changes, note] })
    this.redraw()
    await this.changeStore.put(note).catch(() => {})
  }

  private setChanging(id: string, on: boolean): void {
    const next = new Set(this.snap.changing)
    if (on) next.add(id)
    else next.delete(id)
    this.set({ changing: next })
  }

  /**
   * Change a shared tree's condition for the whole crew: only where the
   * crew app's list says this person may (`canChange`). Sent once, under an
   * id kept before the call; Try again sends the same id with how long it has
   * waited. "Stored" is the app's answer that the server has it; the tree
   * reads safe on any phone only when the crew's list says so.
   */
  async changeCondition(itemId: string, to: Condition): Promise<ChangeOutcome> {
    const item = this.snap.list?.items.find((i) => i.id === itemId)
    if (!item || !hasCondition(item.symbol) || !item.canChange)
      return { ok: false, code: 'not-allowed', message: 'The crew app doesn’t let you change this tree for the crew.' }
    const earlier = this.pendingChange(itemId)
    if (earlier && this.snap.changing.has(earlier.id)) return { ok: false, code: 'busy', message: 'A change of this tree is already on its way.' }
    // A refusal, or a stored change the list overruled, the person has seen: a new choice now.
    if (earlier && isSaid(earlier)) await this.dropChange(earlier.id)
    else if (earlier?.state === 'stored')
      return { ok: false, code: 'busy', message: 'Your last change of this tree is with the crew app. Once the crew’s list says what the tree is now, you can change it again.' }
    else if (earlier && earlier.to === to) return this.sendChange(earlier)
    else if (earlier) {
      // Another way than the one on its way: that one is taken back first (never sent twice, never both).
      const back = await this.cancelChange(earlier.id)
      if (!back.ok)
        return { ok: false, code: 'busy', message: 'Your earlier change of this tree couldn’t be taken back just now (it may still go), so nothing new was sent.' }
    }
    const note: ChangeNote = {
      id: this.opts.newId(),
      item: itemId,
      to,
      tappedAt: this.now(),
      mono: this.mono(),
      page: this.pageId,
      state: 'sending',
      ...((this.snap.list?.crewKey ?? this.key) ? { crewKey: (this.snap.list?.crewKey ?? this.key)! } : {}),
    }
    try {
      await this.changeStore.put(note)
    } catch {
      return { ok: false, message: 'The phone couldn’t keep a note of this change, so nothing was sent. It may be out of space.' }
    }
    this.set({ changes: [...this.snap.changes, note] })
    this.redraw()
    return this.sendChange(note)
  }

  /** Try again: the same change, the same id, with how long it has waited. */
  async retryChange(id: string): Promise<ChangeOutcome> {
    const note = this.snap.changes.find((n) => n.id === id)
    // Unsure too: the same id again is one change, and the app's answer then says whether it was stored.
    if (!note || !(note.state === 'sending' || note.state === 'waiting' || note.state === 'unsure'))
      return { ok: false, code: 'gone', message: 'That change isn’t waiting any more.' }
    return this.sendChange(note)
  }

  /**
   * Don't send it: a change not yet gone is taken back, and only when the
   * crew app answers that it was (removed). One the app no longer holds may
   * have gone already: then the crew's list says what the tree is now.
   */
  async cancelChange(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const note = this.snap.changes.find((n) => n.id === id)
    if (!note || !(note.state === 'sending' || note.state === 'waiting')) return { ok: false, message: 'That change isn’t waiting any more.' }
    if (this.snap.changing.has(id)) return { ok: false, message: 'That change is on its way just now.' }
    this.setChanging(id, true)
    try {
      const answer = await this.bridge.remove(id)
      if (answer.state === 'removed') {
        await this.dropChange(id)
        return { ok: true }
      }
      return { ok: false, message: 'The crew app hasn’t taken it back yet, so it may still go.' }
    } catch (err) {
      if (crewProblem(err) === 'gone') {
        // Not held any more: it may have gone, or not. Never "stored": the list asked from now on says (danger shown meanwhile, if that was the change).
        await this.putChange(this.unsureNote(note))
        if (this.wantsList()) this.listPacer.ask()
        return { ok: false, message: 'The crew app no longer holds it, so it may have gone already, or not. The crew’s list will say what the tree is now.' }
      }
      return { ok: false, message: 'The crew app didn’t answer, so it may still go. Try again in a moment.' }
    } finally {
      this.setChanging(id, false)
      this.waitingPacer.ask()
    }
  }

  /** A refused or overruled change, read: its note goes. */
  async dismissChange(id: string): Promise<void> {
    const note = this.snap.changes.find((n) => n.id === id)
    if (note && isSaid(note)) await this.dropChange(id)
  }

  private mono(): number {
    return this.opts.mono?.() ?? (typeof performance !== 'undefined' ? performance.now() : 0)
  }

  private async sendChange(note: ChangeNote): Promise<ChangeOutcome> {
    if (this.snap.changing.has(note.id)) return { ok: false, code: 'busy', message: 'A change of this tree is already on its way.' }
    // The deployment the tree was shown on (§16.9 item 10), else the one the crew app names; a write always names one.
    if (!note.crewKey && this.key === undefined) await this.status()
    const writeKey = note.crewKey ?? this.key
    if (!writeKey) return { ok: false, code: 'no-deployment', message: NO_DEPLOYMENT_YET }
    this.setChanging(note.id, true)
    this.handedSeq.set(note.id, this.waitingSeq)
    this.handedListSeq.set(note.id, this.listSeq)
    try {
      const answer = await this.bridge.share(forDeployment(changeItem(note, { page: this.pageId, mono: this.mono(), clock: this.now() }), writeKey))
      if (answer.state === 'sent') {
        // Stored: kept until a list asked from now on says what the tree is now.
        await this.putChange(this.storedNote(note))
        if (this.wantsList()) this.listPacer.ask()
        return { ok: true, stored: true }
      }
      await this.putChange({ ...note, state: 'waiting' })
      // Held by the app: when a waiting() answer no longer has it, the list is asked soon (even before a first waiting() poll saw it).
      this.queuedBefore.add(note.id)
      return { ok: true, stored: false }
    } catch (err) {
      const problem = crewProblem(err)
      const message = (err as Error).message
      // Another deployment now (§16.9 item 10): refused like any (said until read), and told of a change.
      if (problem === 'crew-changed') this.changeSeq++
      if (problem === 'gone') {
        // The tree is off the crew's list, or not on this deployment: nothing to change, whatever an earlier try did.
        await this.putChange(this.refusedNote(note, problem, CHANGE_GONE))
      } else if (wasRefused(problem) && !note.unanswered) {
        // Refused (a tree that has taken all the changes it can, `full`, in the app's words): nothing was changed. Kept until read.
        await this.putChange(this.refusedNote(note, problem, message))
      } else if (!wasRefused(problem)) {
        // Silence, nonsense or a fault: it may have gone. Not confirmed, kept for Try again under the same id; the next list will say.
        await this.putChange({ ...note, state: note.state === 'unsure' ? 'unsure' : note.state, unanswered: true })
        if (this.wantsList()) this.listPacer.ask()
      }
      // Refused on a Try again after no answer: the first try may have gone, so it stays not confirmed.
      return { ok: false, code: problem, message }
    } finally {
      this.setChanging(note.id, false)
      this.waitingPacer.ask()
      this.statusPacer.ask()
    }
  }

  /**
   * Entries the crew app refused (a share, or a mark's take-off), cleared off the phone with remove(id). THE PAGE CALLS
   * remove(id) ONLY on a tap that asks a Stop, or here: to clear an entry that this page's own current waiting() read shows as
   * refused under that id, a read asked after any clearing of it this page asked before. Never from a saved note alone: by
   * then the entry may be gone, and remove(id) a Stop of a live version (§16.9 item 6). A whole read without the entry: it
   * was cleared (a clearing that reached the crew app, its answer lost), and nothing is asked.
   */
  private clearRefused(): void {
    const waiting = this.snap.waiting
    if (!waiting) return
    for (const rec of this.snap.records) {
      const takeOff = this.removalRefused.has(rec.id)
      if (!(rec.refused || takeOff) || this.clearing.has(rec.id) || this.snap.busy.has(rec.id) || this.stoppingNow.has(rec.id)) continue
      if (this.waitingAnswerSeq <= (this.clearAsked.get(rec.id) ?? 0)) continue
      const entry = waiting.entries.find((e) => e.id === rec.id && !!e.refused && e.action === (takeOff ? 'remove' : 'share'))
      if (entry) {
        this.clearing.add(rec.id)
        this.clearAsked.set(rec.id, this.waitingSeq)
        void (takeOff ? this.clearRefusedTakeOff(rec) : this.clearOne(rec)).finally(() => this.clearing.delete(rec.id))
      } else if (waiting.complete) {
        if (takeOff) {
          this.removalRefused.delete(rec.id)
          void this.takeOffCleared(rec)
        } else void this.dropRefused(rec.id)
      }
    }
  }

  private async clearOne(rec: ShareRecord): Promise<void> {
    const nothingToReplace = rec.refused!.code === 'nothing-to-replace'
    if (rec.featureId) {
      const refused = new Map(this.snap.autoRefused)
      refused.set(rec.featureId, nothingToReplace ? NOTHING_TO_REPLACE : rec.refused!.message)
      this.set({ autoRefused: refused })
      // Shared by itself and refused: not sent again by itself in this version.
      const f = this.features.find((x) => x.id === rec.featureId)
      if (f) this.autoTried.set(f.id, this.fingerprintOf(f))
      if (rec.refused!.code) this.refusedCode.set(rec.featureId, rec.refused!.code)
      if (rec.refused!.code && FOR_ALL.includes(rec.refused!.code)) this.hold(rec.refused!.message, rec.refused!.code)
    }
    if (nothingToReplace && rec.featureId) await this.dropVersionsOf(rec.featureId, rec.id, rec.id)
    // Shown refused by waiting(): remove(id) on it only clears that entry (by what the id is at that moment, §16.9), never a live version.
    this.setBusy(rec.id, true)
    try {
      const answer = await this.bridge.remove(rec.id)
      if (answer.state === 'removed') await this.dropRefused(rec.id)
    } catch (err) {
      // Not there any more: nothing to clear.
      if (crewProblem(err) === 'gone') await this.dropRefused(rec.id)
    } finally {
      this.setBusy(rec.id, false)
    }
  }

  /**
   * A mark's take-off refused when it was carried out (§16.9 item 6): its words are said on the pin's sheet, and its entry is
   * cleared with remove(id), which asks nothing (answering gone). Its note goes; the share's other notes on their way off go
   * once a list from the server asked after comes (reconcile), and a new Stop is asked through the row that list shows.
   */
  private async clearRefusedTakeOff(rec: ShareRecord): Promise<void> {
    // The share's notes saved as not confirmed off first: the clearing is asked only once that is written.
    // A Stop asked while the save was written goes first: nothing more is asked (a later read clears it if it still shows).
    const taps = this.stopTaps
    if (!(await this.saveNotConfirmed(rec)) || this.stopped || this.stopTaps !== taps) return
    this.setBusy(rec.id, true)
    let cleared = false
    try {
      const answer = await this.bridge.remove(rec.id)
      cleared = answer.state === 'removed'
    } catch (err) {
      cleared = crewProblem(err) === 'gone'
    } finally {
      // No answer: a later read of this page, asked after this, says whether it is still there (clearRefused).
      if (cleared) this.removalRefused.delete(rec.id)
      this.setBusy(rec.id, false)
      if (this.wantsList()) this.listSooner()
    }
    // Cleared: nothing of the mark is held now, and a version of it is still with the crew. Every note of the share on its
    // way off (the asked one too) stays, as not confirmed: Stop again asks the version with the crew, here, from its kind or by
    // deleting the pin, across a reopen too.
    if (cleared) await this.takeOffCleared(rec)
  }

  /**
   * The share's notes on their way off (the asked one too, and those already saved so) written as not confirmed off, each
   * write awaited. False when the phone couldn't save them: then nothing is asked.
   */
  private async saveNotConfirmed(rec: ShareRecord): Promise<boolean> {
    const pin = this.snap.records.filter((r) => r.featureId === rec.featureId && recordIsMark(r))
    const share = (rec.featureId && sharesOf(pin, pin).find((g) => g.some((r) => r.id === rec.id))) || [rec]
    try {
      for (const r of share) {
        if (!(r.id === rec.id || r.state === 'removing' || r.state === 'stopping')) continue
        const { refused: _refused, ...rest } = r
        void _refused
        const kept: ShareRecord = { ...rest, state: 'stopping' }
        await this.opts.store.put(kept)
        if (r.state !== 'stopping') this.set({ records: this.snap.records.map((x) => (x.id === r.id ? kept : x)) })
      }
      return true
    } catch {
      return false
    }
  }

  /** A refused take-off cleared: the share's notes on their way off (the asked one too) stay, as not confirmed off. */
  private takeOffCleared(rec: ShareRecord): Promise<void> {
    return this.notConfirmedOff(rec.featureId, rec.id, (r) => r.id === rec.id || r.state === 'removing')
  }

  /** The notes of the share holding `id` that `which` names, kept as not confirmed off ('stopping', Stop again). */
  private async notConfirmedOff(featureId: string, id: string, which: (r: ShareRecord) => boolean): Promise<void> {
    const pin = this.snap.records.filter((r) => r.featureId === featureId && recordIsMark(r))
    const share = (featureId && sharesOf(pin, pin).find((g) => g.some((r) => r.id === id))) || this.snap.records.filter((r) => r.id === id)
    for (const r of share) {
      if (!which(r)) continue
      const { refused: _refused, ...rest } = r
      void _refused
      await this.putRecord({ ...rest, state: 'stopping' }).catch(() => {})
    }
  }

  /**
   * A refused version's note goes. A later version that named it now names what it named, so the versions on either side
   * stay one share (sharesOf): a refused version was never stored, so it is no part of the mark's versions (§16.9), and the
   * same id sent again is one item to the crew app, whatever it names.
   */
  private async dropRefused(id: string): Promise<void> {
    // As the notes are now (another clear may have re-pointed this one meanwhile), never as captured when this clear began.
    const rec = this.snap.records.find((x) => x.id === id)
    if (!rec) return
    for (const r of this.snap.records.filter((x) => x.replaces === rec.id && x.id !== rec.id)) {
      const { replaces: _named, ...rest } = r
      void _named
      await this.putRecord(rec.replaces ? { ...rest, replaces: rec.replaces } : rest).catch(() => {})
    }
    await this.dropRecord(rec.id)
  }

  /**
   * A new version is sent: the one it replaces comes off now, once per page,
   * and so does any version before that one still here (a version between
   * them that was never sent can't take its own earlier one off).
   */
  private takeOffReplaced(): void {
    // Nothing is let go before the crew app has said which deployment is shown (a waiting() answer can come first).
    if (this.key === undefined) return
    for (const rec of this.snap.records) {
      if (rec.state !== 'sent' || !rec.replaces) continue
      if (recordIsMark(rec)) {
        // A mark's new version is stored: the crew has exactly that one (§16.9). Every earlier version's note goes; nothing is asked.
        // A version of the same share (linked by `replaces`) goes now only when its note names the deployment. Any other
        // earlier note of the pin (a separate share, a danger tree's too; one left over where a link broke, as notes kept by an
        // older page can be; a version whose note names no deployment) goes only once the crew no longer has it: noted as
        // stored, and not carried at all by a fresh, whole list from the server for this deployment. Never another
        // deployment's (a version needs both notes naming the same one; "no longer carried" needs a list for this one, of the
        // note's). Until then, a Stop of it never reaches the crew's tree (newerTreeBeside).
        const pin = this.pinNotes(rec.featureId)
        const share = new Set((sharesOf(pin, pin).find((g) => g.some((r) => r.id === rec.id)) ?? [rec]).map((r) => r.id))
        // A note naming no deployment is judged by the stored version's only when it is a version of the same share.
        const gone = (old: ShareRecord) =>
          old.state === 'sent' && (!!old.crewKey || share.has(old.id)) && this.carriedNow(old.id, old.crewKey ?? rec.crewKey) === false
        for (const old of this.snap.records) {
          if (old.id === rec.id || old.featureId !== rec.featureId || !recordIsMark(old) || old.sharedAt >= rec.sharedAt) continue
          // (The share is of this deployment's notes, pinNotes, and a note of another deployment is passed over below.)
          const version = share.has(old.id) && !!old.crewKey
          if (!version && !gone(old)) continue
          if (!this.onThisDeployment(old) || this.replacing.has(old.id) || this.snap.busy.has(old.id)) continue
          this.replacing.add(old.id)
          this.removedAt.set(old.id, this.epoch + 1)
          void this.dropRecord(old.id)
        }
        continue
      }
      const seen = new Set<string>([rec.id])
      let old: string | undefined = rec.replaces
      while (old && !seen.has(old)) {
        seen.add(old)
        const earlier = this.snap.records.find((r) => r.id === old)
        if (!earlier) break
        if (!this.replacing.has(old) && earlier.state !== 'removing' && earlier.state !== 'stopping') {
          this.replacing.add(old)
          void this.stopSharing(old)
        }
        old = earlier.replaces
      }
    }
  }

  private setBusy(id: string, busy: boolean): void {
    const next = new Set(this.snap.busy)
    if (busy) next.add(id)
    else next.delete(id)
    this.set({ busy: next })
  }

  private async putRecord(rec: ShareRecord): Promise<void> {
    this.epoch++
    this.recEpoch.set(rec.id, this.epoch)
    const records = [...this.snap.records.filter((r) => r.id !== rec.id), rec]
    this.set({ records, waiting: null })
    await this.opts.store.put(rec)
  }

  /**
   * The note goes. `letGo` (the default): its share went or was replaced, and a row drawn from it is stale from now on
   * (stopShare); false for a note of something never shared (a first try refused or not sent) or made only for a call.
   */
  private async dropRecord(id: string, letGo = true): Promise<void> {
    this.wentAt.delete(id)
    this.epoch++
    if (letGo) this.letGoAt.set(id, this.epoch)
    this.set({ records: this.snap.records.filter((r) => r.id !== id), waiting: null })
    await this.opts.store.drop(id).catch(() => {})
  }

  /**
   * remove() answered removed, or gone where that proves it: the note goes,
   * and nothing says "Shared" until a list from the server asked after this
   * does. The mark is set first, so nothing says "Shared" in between, even
   * while the phone is slow to delete the note.
   */
  private async confirmedStopped(id: string, rec: ShareRecord | undefined): Promise<void> {
    const listItem = this.snap.list?.items.find((i) => i.id === id)
    // A refused take-off's words end once a Stop of that mark is confirmed.
    const ofPin = rec?.featureId ?? this.snap.records.find((r) => r.id === id)?.featureId
    if (ofPin && this.snap.stopRefused.has(ofPin)) {
      const said = new Map(this.snap.stopRefused)
      said.delete(ofPin)
      this.set({ stopRefused: said })
    }
    // The epoch the note's dropping is about to make: lists asked from then on are after the Stop.
    this.removedAt.set(id, this.epoch + 1)
    this.set({
      stopped: [
        ...this.snap.stopped.filter((s) => s.id !== id),
        { id, featureId: rec?.featureId ?? '', sharedAt: rec?.sharedAt ?? listItem?.sharedAt ?? listItem?.madeAt ?? null },
      ],
    })
    // A later version of the same mark that named this one now names what this one named, so the versions left stay one
    // share (as when a refused version is cleared, dropRefused): an older one still live isn't cut off from the newer.
    const now = this.snap.records.find((r) => r.id === id) ?? rec
    if (now && recordIsMark(now))
      for (const r of this.snap.records.filter((x) => x.replaces === id && x.id !== id)) {
        const { replaces: _named, ...rest } = r
        void _named
        await this.putRecord(now.replaces ? { ...rest, replaces: now.replaces } : rest).catch(() => {})
      }
    await this.dropRecord(id)
  }

  /** Why this track or mark can't be shared now, in plain words, or null. */
  problemOf(feature: UserFeature): string | null {
    if (isMark(feature)) {
      if (!this.takesMarks) return 'The crew app on this phone shares tracks only.'
      const problem = markShareProblem(feature, this.now())?.message
      if (problem) return problem
      if (this.noTypeList) return 'The crew app on this phone hasn’t said which kinds of mark it takes, so none is shared from here yet.'
      const type = markSymbol(feature)
      if (!this.takesType(type)) return `The crew app on this phone doesn’t take ${symbolLabel(type)} marks yet, so this one can’t be shared from here.`
      return null
    }
    return trackShareProblem(feature, this.now())?.message ?? null
  }

  /** The line or mark as the crew would see it now. */
  private fingerprintOf(feature: UserFeature): string {
    return isMark(feature) ? markFingerprint(feature) : trackFingerprint(feature)
  }

  /** The share of this track or mark to show on its sheet: the newest that isn't on its way out, else the newest. */
  view(feature: UserFeature): ShareView {
    if (this.snap.recordsUnreadable) return { kind: 'unknown' }
    const item = isMark(feature) ? 'mark' : 'track'
    const its = item === 'mark' ? { item: 'mark' as const } : {}
    const all = this.snap.records.filter((r) => r.featureId === feature.id).sort((a, b) => b.sharedAt - a.sharedAt)
    // A share the app refused is said as such, not as shared.
    const mine = all.filter((r) => !r.refused)
    // The deployment shown first: a note for another one only when there is none for this one.
    // Passed over: a note confirmed on its way off (`removing`), never one whose Stop wasn't confirmed (`stopping`): that
    // one is shown, with Stop again, rather than another share of the same pin.
    const rec =
      mine.find((r) => r.state !== 'removing' && this.onThisDeployment(r)) ??
      mine.find((r) => this.onThisDeployment(r)) ??
      mine.find((r) => r.state !== 'removing') ??
      mine[0]
    const kind = kindOf(feature)
    const kept = item === 'mark' && kind && this.isKept(kind) ? this.snap.kept?.kept[kind] : undefined
    if (!rec) {
      const stopRefused = item === 'mark' ? this.snap.stopRefused.get(feature.id) : undefined
      if (stopRefused) return { kind: 'none', ...its, stopRefused }
      const problem = this.problemOf(feature)
      if (problem) return { kind: 'none', ...its, problem }
      const refused = this.snap.autoRefused.get(feature.id) ?? all.find((r) => r.refused)?.refused?.message
      const replaceGone = this.refusedCode.get(feature.id) === 'nothing-to-replace'
      if (refused && !kept) return { kind: 'none', ...its, refused, ...(replaceGone ? { replaceGone: true } : {}) }
      // Came in from a file, a link, a photo or a built-in pin: never by itself, whatever kind is kept (arrived.ts).
      if (kept && isImported(feature)) return { kind: 'none', ...its, imported: true, ...(refused ? { refused } : {}), ...(replaceGone ? { replaceGone: true } : {}) }
      if (kept) {
        if (kept.except.includes(feature.id)) return { kind: 'none', ...its, kept: 'stopped' }
        const refused = this.snap.autoRefused.get(feature.id)
        if (refused) return { kind: 'none', ...its, kept: 'held', held: refused, ...(replaceGone ? { replaceGone: true } : {}) }
        if (this.snap.keptHeld) return { kind: 'none', ...its, kept: 'held', held: this.snap.keptHeld }
        return { kind: 'none', ...its, kept: 'pending' }
      }
      return { kind: 'none', ...its }
    }
    const server = this.freshServerList(rec.id)
    const listed =
      server && server.crewKey !== null && server.crewKey === this.key && (item !== 'mark' || this.takesMarks)
        ? server.items.some((i) => i.id === rec.id && i.state === 'sent')
        : null
    const refused = item === 'mark' ? this.snap.autoRefused.get(feature.id) : undefined
    const sameShare = new Set((sharesOf(mine, all).find((g) => g.some((r) => r.id === rec.id)) ?? [rec]).map((r) => r.id))
    return {
      kind: 'shared',
      ...its,
      ...(kept ? { kept: true } : {}),
      ...(item === 'mark' && (isStayingType(rec.symbol) || isStayingType(kindSymbol(kind ?? ''))) ? { stays: true, ...this.conditionOfOwn(rec.id) } : {}),
      ...(retypedStaying(rec, feature) ? { retyped: true } : {}),
      ...(!this.onThisDeployment(rec) ? { elsewhere: true } : {}),
      ...(refused ? { changeRefused: refused } : {}),
      ...(item === 'mark' && this.snap.stopRefused.has(feature.id) ? { stopRefused: this.snap.stopRefused.get(feature.id) } : {}),
      record: rec,
      state: rec.state,
      changed: rec.fingerprint !== this.fingerprintOf(feature),
      listed,
      busy: this.snap.busy.has(rec.id),
      // Earlier versions on the same deployment only (tracks and marks): a share on another deployment is never an earlier
      // version here, and stopping one here never reaches it.
      // (Only earlier ones: a newer one passed over because it is being stopped is no earlier version of this; and for a mark,
      // only of the same share, linked by `replaces`: a separate share of the same pin is no version of this one.)
      older: mine.filter(
        (r) =>
          r.id !== rec.id &&
          r.sharedAt < rec.sharedAt &&
          (!r.crewKey || !rec.crewKey || r.crewKey === rec.crewKey) &&
          (item !== 'mark' || sameShare.has(r.id)),
      ),
    }
  }

  /** The shares in the current deployment's whole, fresh server list: true/false for an id, or null when not known. */
  private listedNow(id: string, crewKey: string | undefined, mark = false): boolean | null {
    // A list from a script that doesn't take marks carries none: not known.
    if (mark && !this.takesMarks) return null
    const server = this.freshServerList(id)
    if (!server || server.skipped > 0 || server.crewKey === null || server.crewKey !== this.key) return null
    if (crewKey && crewKey !== server.crewKey) return null
    const item = server.items.find((i) => i.id === id)
    return item ? item.state === 'sent' : false
  }

  /**
   * Does a fresh, whole list from the server for the deployment shown carry this id at all (stored or waiting)? null when
   * that isn't known: no such list, the deployment not known, or a note of another deployment.
   */
  private carriedNow(id: string, crewKey: string | undefined): boolean | null {
    if (!this.takesMarks) return null
    const server = this.freshServerList(id)
    if (!server || server.skipped > 0 || server.crewKey === null || server.crewKey !== this.key) return null
    if (crewKey && crewKey !== server.crewKey) return null
    return server.items.some((i) => i.id === id)
  }

  /** Everything this person shared that this phone knows of, newest first: their notes, and the crew's list. */
  mine(): MyShare[] {
    const out = new Map<string, MyShare>()
    const list = this.snap.list
    for (const item of list?.items ?? []) {
      if (!item.by.me || !(item.kind === 'track' || (item.kind === 'mark' && this.takesMarks))) continue
      // Without a note of it, only the server's list says it's shared: the phone's copy may be from before a Stop.
      if (!list?.fromServer) continue
      // Stopped here, confirmed: only a list from the server asked after that can show it again.
      const removed = this.removedAt.get(item.id)
      if (removed !== undefined && this.listEpoch < removed) continue
      out.set(item.id, {
        id: item.id,
        item: item.kind === 'mark' ? 'mark' : 'track',
        symbol: item.symbol ?? '',
        featureId: '',
        sharedAt: item.sharedAt ?? item.madeAt,
        state: item.state === 'sent' ? 'sent' : 'waiting',
        busy: false,
        listed: list.crewKey === this.key ? item.state === 'sent' : null,
        elsewhere: false,
      })
    }
    // Each mark note's share (sharesOf): its row reads as that share, a danger tree's as the tree whatever the pin is now.
    const newestOfShare = new Map<string, ShareRecord>()
    const byFeature = new Map<string, ShareRecord[]>()
    for (const r of this.snap.records) if (recordIsMark(r) && r.featureId) byFeature.set(r.featureId, [...(byFeature.get(r.featureId) ?? []), r])
    for (const notes of byFeature.values())
      for (const g of sharesOf(
        notes.filter((r) => !r.refused),
        notes,
      ))
        for (const r of g) newestOfShare.set(r.id, g[0])
    for (const rec of this.snap.records) {
      const feature = rec.featureId ? this.features.find((f) => f.id === rec.featureId) : undefined
      const shareNewest = newestOfShare.get(rec.id) ?? rec
      out.set(rec.id, {
        id: rec.id,
        item: recordIsMark(rec) ? 'mark' : 'track',
        // The mark's type as it is now while it is on the phone, else as it was shared; a type that stays (the crew's tree) as
        // shared, whatever the pin is now.
        symbol: recordIsMark(rec)
          ? isStayingType(shareNewest.symbol)
            ? shareNewest.symbol!
            : feature && isMark(feature)
              ? markSymbol(feature)
              : (rec.symbol ?? '')
          : '',
        featureId: rec.featureId,
        sharedAt: rec.sharedAt,
        state: rec.state,
        busy: this.snap.busy.has(rec.id),
        listed: rec.refused ? null : this.listedNow(rec.id, rec.crewKey, recordIsMark(rec)),
        elsewhere: !!rec.crewKey && this.key !== undefined && rec.crewKey !== this.key,
        ...(rec.refused ? { refused: rec.refused.message } : {}),
        ...(recordIsMark(rec) && rec.featureId && this.snap.stopRefused.has(rec.featureId) && (rec.state === 'removing' || rec.state === 'stopping')
          ? { stopRefused: this.snap.stopRefused.get(rec.featureId) }
          : {}),
      })
    }
    return [...out.values()].sort((a, b) => (b.sharedAt ?? 0) - (a.sharedAt ?? 0))
  }

  /** The states of the shares of these tracks (for what deleting them leaves with the crew). Marks aren't: deleting one stops it (deleted). */
  sharesOf(featureIds: Iterable<string>): ShareState[] {
    const ids = new Set(featureIds)
    return this.snap.records.filter((r) => ids.has(r.featureId) && !recordIsMark(r)).map((r) => r.state)
  }

  /**
   * Share this saved track. The note is kept before the call, so an id is
   * never lost: a share that got no answer is sent again under the same id
   * (`again`), which the app counts as one item. Only one of the join's
   * refusals of a first try drops the note: silence, nonsense or a fault
   * leave it not confirmed, and a Try again that is refused keeps it, since
   * an earlier try may have gone through.
   */
  async share(feature: UserFeature, again?: ShareRecord, replaces?: string, pinned?: string | null, plain = false): Promise<ShareOutcome> {
    // A Try again of a share made for another deployment than the one this confirm showed: that one may have gone there
    // (it belongs there for good, under its id); what goes now is a new share, with a new id, to the deployment shown.
    if (again?.crewKey && typeof pinned === 'string' && again.crewKey !== pinned) again = undefined
    // A plain Share (opened where it read as shared elsewhere) of what is already shared on the deployment shown: never a
    // second copy there, but only where that share really stands. Live there, not asked to stop, and not known missing from
    // the crew's list: unchanged, as it stands (not confirmed: Try again under its id); changed, its new version, except a
    // danger tree given another type here (the crew's tree stays: a new share, as on every other path). Otherwise a new share.
    // (`plain`: a new share asked for by shareChanged itself, which has already looked at what stands here.)
    if (!plain && !again && !replaces && typeof pinned === 'string') {
      const here = this.snap.records
        .filter((r) => r.featureId === feature.id && !r.refused && r.crewKey === pinned && (r.state === 'sent' || r.state === 'waiting' || r.state === 'sending'))
        .sort((a, b) => b.sharedAt - a.sharedAt)[0]
      // Missing from the crew's list only for a `sent` note a fresh, whole list doesn't carry at all (a queued or unconfirmed
      // one may not be there yet: it stands, or is tried again under its id).
      const server = here ? this.freshServerList(here.id) : null
      const missing =
        !!here &&
        here.state === 'sent' &&
        !(recordIsMark(here) && !this.takesMarks) &&
        !!server &&
        server.skipped === 0 &&
        server.crewKey === here.crewKey &&
        !server.items.some((i) => i.id === here.id)
      const stands = !!here && !here.stopAsked && !missing
      if (here && stands) {
        if (here.fingerprint !== this.fingerprintOf(feature)) {
          // (Not for one not confirmed: what it would name may never have arrived. It goes as one new share, as before.)
          if (!retypedStaying(here, feature) && here.state !== 'sending') return this.shareChanged(feature, here, pinned)
        } else if (here.state === 'sending') again = here
        else return { ok: true, state: here.state as 'waiting' | 'sent' }
      }
    }
    if (this.snap.recordsUnreadable)
      return { ok: false, message: 'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.' }
    // Only to the deployment the person's confirm showed (`pinned`, when it named one).
    // Another deployment than the confirm showed: the same outcome as the crew app's `crew-changed` (§16.9 item 10).
    if (typeof pinned === 'string' && this.key !== pinned) return { ok: false, message: capitalFirst(ANOTHER_DEPLOYMENT), code: 'crew-changed' }
    const mark = isMark(feature)
    if (mark && !this.takesMarks) return { ok: false, message: 'The crew app on this phone shares tracks only.', code: 'not-valid' }
    // A Try again sends what its first try sent under that id (§16.9 item 3: the same id is the same item, and a different
    // Feature or madeAt under it is refused): the same `madeAt` and, for a mark, the same Feature, whatever the pin is now. A
    // change made meanwhile follows as a new version once the first is settled (followEdits). Only `replaces` may differ: it
    // names what the note names now (a refused version cleared re-points it). A note kept before these were noted: as before.
    // A track's note keeps only its id, which track, when and how it stands: a track's Try again is built as before.
    const asSent: UserFeature =
      mark && again?.point ? { ...feature, coordinates: again.point, symbol: again.symbol ?? '', iconHref: undefined } : feature
    const madeAt = mark && again?.madeAt ? new Date(again.madeAt) : new Date(this.now())
    // A type the crew app doesn't take is never sent.
    const notTaken = mark ? this.problemOf(asSent) : null
    if (notTaken && !markShareProblem(asSent, this.now())) return { ok: false, message: notTaken, code: 'not-valid' }
    const id = again?.id ?? this.opts.newId()
    const replacing = again?.replaces ?? replaces
    // A mark's new version names the one it replaces, and the crew app takes that one off with it (§16.9).
    const built = mark ? buildMarkItem(asSent, id, madeAt, replacing) : buildTrackItem(feature, id, madeAt)
    if (!built.ok) return { ok: false, message: built.message, code: built.problem }
    // The deployment this write is meant for (§16.9 item 10): a Try again its first try's; else the one the confirm showed;
    // else the one the crew app names (waited for, when it hasn't said yet). None: nothing goes.
    if (!again?.crewKey && typeof pinned !== 'string' && this.key === undefined) await this.status()
    const writeKey = again?.crewKey ?? (typeof pinned === 'string' ? pinned : this.key)
    if (!writeKey) return { ok: false, message: NO_DEPLOYMENT_YET }
    // Noted for the deployment it is written for, before and after the answer (one that moved meanwhile isn't it).
    const crewKey = writeKey
    // A later share of the same thing is always later, even in the same millisecond or after the clock went back: newest is newest.
    const before = this.snap.records.filter((r) => r.featureId === feature.id).reduce((m, r) => Math.max(m, r.sharedAt), -Infinity)
    const rec: ShareRecord = {
      id,
      featureId: feature.id,
      // The type it was sent as (a Try again sends its first try's, whatever the pin is now).
      ...(mark ? { kind: 'mark' as const, symbol: markSymbol(asSent) } : {}),
      sharedAt: again?.sharedAt ?? Math.max(this.now(), before + 1),
      state: 'sending',
      fingerprint: again?.fingerprint ?? this.fingerprintOf(feature),
      ...(replacing ? { replaces: replacing } : {}),
      ...(crewKey ? { crewKey } : {}),
      ...asNoted(built.item),
    }
    // Shared again by the person: a mark they had stopped on its own is no longer left out of its kind.
    if (mark && !again) await this.unexcept(feature)
    try {
      await this.putRecord(rec)
    } catch {
      if (!again) await this.dropRecord(id, false)
      return { ok: false, message: 'The phone couldn’t keep a note of this share, so nothing was sent. It may be out of space.' }
    }
    // Just before it goes, after its note is kept: still the deployment the confirm showed, or nothing goes and no note stays.
    if (typeof pinned === 'string' && this.key !== pinned) {
      if (!again) await this.dropRecord(id, false)
      return { ok: false, message: capitalFirst(ANOTHER_DEPLOYMENT), code: 'crew-changed' }
    }
    this.setBusy(id, true)
    this.sharing.add(id)
    try {
      const answer = await this.bridge.share(forDeployment(built.item, writeKey))
      // Taken on the deployment its write named, whatever the page knows by the time the answer comes; naming what the note
      // names now (a refused version cleared meanwhile has re-pointed it), never the copy from before the call.
      const now = this.snap.records.find((r) => r.id === id)
      const { replaces: _before, ...base } = rec
      void _before
      const named = now ? now.replaces : rec.replaces
      await this.putRecord({ ...base, ...(named ? { replaces: named } : {}), state: answer.state, crewKey: writeKey }).catch(() => {})
      if (answer.state === 'waiting') this.queuedBefore.add(id)
      // Taken: an earlier refusal of this one no longer stands.
      if (this.snap.autoRefused.has(feature.id) || this.refusedCode.has(feature.id)) {
        const refused = new Map(this.snap.autoRefused)
        refused.delete(feature.id)
        this.refusedCode.delete(feature.id)
        this.set({ autoRefused: refused })
      }
      if (this.snap.stopRefused.has(feature.id)) {
        const said = new Map(this.snap.stopRefused)
        said.delete(feature.id)
        this.set({ stopRefused: said })
      }
      // Stored: the wait after passing refusals starts again from the shortest.
      if (answer.state === 'sent') this.passingTries = 0
      return { ok: true, state: answer.state }
    } catch (err) {
      const problem = crewProblem(err)
      // Not refused: it may have gone. Not confirmed, with Try again under the same id.
      if (!wasRefused(problem)) return { ok: true, state: 'sending' }
      // Another deployment now (§16.9 item 10): told of a change, so no tap relies on a status() answer from before it.
      if (problem === 'crew-changed') this.changeSeq++
      // Refused. A first try: nothing was shared. Said once, in the app's words; never sent again by itself.
      if (!again) await this.dropRecord(id, false)
      if (problem === 'nothing-to-replace') {
        // What it named, and every version after it, is no longer shared: their notes go, and the plain share is offered.
        await this.dropVersionsOf(feature.id, undefined, replacing)
        return { ok: false, message: NOTHING_TO_REPLACE, code: problem }
      }
      const message = (err as Error).message
      return { ok: false, message: problem === 'full' ? `${message} ${FULL_WAY_OUT}` : message, code: problem }
    } finally {
      this.sharing.delete(id)
      this.setBusy(id, false)
      this.takeOffReplaced()
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }

  /**
   * "Share this version": the track as it is now under a new id. The old one
   * comes off only once the new one is sent (confirmed), here or later; until
   * then the crew keeps the old one.
   */
  async shareChanged(feature: UserFeature, old: ShareRecord, pinned?: string | null): Promise<ShareOutcome> {
    // Shared on another deployment than this confirm showed: a plain share to the one shown; nothing of the other copy is
    // named or taken off (the confirm said nothing of it).
    const shown = typeof pinned === 'string' ? pinned : this.key
    const elsewhere = !!old.crewKey && !!shown && old.crewKey !== shown
    if (!isMark(feature)) return this.share(feature, undefined, elsewhere ? undefined : old.id, pinned)
    // A mark names the newest version handed over on this deployment, sent or not (§16.9 `replaces`).
    const newest = this.snap.records
      .filter((r) => r.featureId === feature.id && recordIsMark(r) && !r.refused && this.onThisDeployment(r))
      .sort((a, b) => b.sharedAt - a.sharedAt)[0]
    if (!newest && elsewhere) return this.share(feature, undefined, undefined, pinned)
    const named = newest ?? old
    // Never a danger tree's note named by a version that isn't a danger tree (a tree given another type here), nor a tree
    // of a separate share (a newer tree beside the share being changed): the swap would take that tree off (§16.9 item 6).
    // The sheet doesn't offer either; this is the second lock. The changed share's own newest version is named instead; when
    // that is itself the tree the pin no longer is, or there is none here, it goes as a new share, as a plain Share does.
    if (isStayingType(named.symbol) && (!isStayingType(markSymbol(feature)) || !this.oneShare(old, named))) {
      const own = this.snap.records
        .filter((r) => r.featureId === feature.id && recordIsMark(r) && !r.refused && this.onThisDeployment(r) && this.oneShare(old, r))
        .sort((a, b) => b.sharedAt - a.sharedAt)[0]
      if (!own && isStayingType(markSymbol(feature))) return this.share(feature, undefined, named.id, pinned)
      if (!own || (isStayingType(own.symbol) && !isStayingType(markSymbol(feature)))) return this.share(feature, undefined, undefined, pinned, true)
      return this.share(feature, undefined, own.id, pinned)
    }
    return this.share(feature, undefined, named.id, pinned)
  }

  /** Are these two notes of one share (linked by `replaces`, directly or through others, among the pin's notes)? */
  private oneShare(a: ShareRecord, b: ShareRecord): boolean {
    if (a.id === b.id) return true
    const pin = this.snap.records.filter((r) => r.featureId === a.featureId && recordIsMark(r))
    return sharesOf(pin, pin).some((g) => g.some((r) => r.id === a.id) && g.some((r) => r.id === b.id))
  }

  /**
   * Stop sharing: the app removes it from the crew, now or when it has
   * signal. `byPerson`: tapped on its own (a sheet, a row), so a mark whose
   * kind is kept shared is left out of it from now on, not shared again.
   */
  async stopSharing(id: string, opts: { byPerson?: boolean } = {}): Promise<StopOutcome> {
    const out = await this.stopOne(id, opts)
    return out.ok ? { ok: true, removed: out.removed } : out
  }

  private async stopOne(id: string, opts: { byPerson?: boolean; hold?: TreeHold } = {}): Promise<StopOne> {
    // A second tap while the first is on its way sends nothing: one remove(), one answer.
    if (this.stoppingNow.has(id)) return { ok: false, code: 'busy', message: 'Stopping is already on its way.' }
    const found = this.snap.records.find((r) => r.id === id)
    // Never a remove() that could take off the crew's danger tree: a mark's note (a tree's too) older than a danger tree of the
    // same pin outside its own share may be a version of that tree on the crew app's side (§16.9 item 6: a remove on any
    // version takes off whichever is live), however the page's own links say. Only that tree's own Stop takes it off.
    // (stopMark decides this before anything of the share is noted: a note changed after the crew's list isn't one it shows.)
    const hold = opts.hold ?? (found && recordIsMark(found) ? this.treeHold(found) : 'free')
    if (hold === 'held') return { ok: false, code: 'tree-stays', message: TREE_STAYS }
    // The crew's list (fresh, whole, from the server) has nothing under this id: nothing is asked, and the note goes.
    if (hold === 'not-there' && found) {
      await this.confirmedStopped(id, found)
      return { ok: true, removed: true, gone: true }
    }
    if (opts.byPerson && found && recordIsMark(found) && found.featureId) await this.except(found.featureId)
    // A Stop asked: a clearing waiting on its save asks nothing after it (clearRefusedTakeOff).
    this.stopTaps++
    this.stoppingNow.add(id)
    this.setBusy(id, true)
    const rec = this.snap.records.find((r) => r.id === id)
    const marked: ShareRecord = rec
      ? { ...rec, state: 'stopping' }
      : { id, featureId: '', sharedAt: this.now(), state: 'stopping', fingerprint: '', ...(this.key ? { crewKey: this.key } : {}) }
    await this.putRecord(marked).catch(() => {})
    // The share's notes on their way off kept as not confirmed off before the call: if its answer is lost, none of them is
    // taken for a take-off that left.
    if (rec?.featureId && recordIsMark(rec)) await this.notConfirmedOff(rec.featureId, id, (r) => r.state === 'removing')
    // The note as it is now, in the state this call says: what it names may have changed while the call was out (a refused
    // version cleared re-points it), so never the copy from before the call.
    const asNow = (state: ShareState): ShareRecord => ({ ...(this.snap.records.find((r) => r.id === id) ?? marked), state })
    try {
      const answer = await this.bridge.remove(id)
      if (answer.state === 'removed') {
        await this.confirmedStopped(id, rec)
        return { ok: true, removed: true }
      }
      await this.putRecord(asNow('removing')).catch(() => {})
      return { ok: true, removed: false }
    } catch (err) {
      const problem = crewProblem(err)
      if (problem === 'gone') {
        // Its share is still on its way: "not there" proves nothing yet.
        if (this.sharing.has(id))
          return { ok: false, code: 'gone', message: 'The crew app hasn’t got it yet, so stopping isn’t confirmed. Stop again in a moment.' }
        // The deployment shown isn't known yet: "not there" proves nothing. The note stays as it was.
        if (rec && this.key === undefined) {
          await this.putRecord(asNow(rec.state)).catch(() => {})
          return { ok: false, code: 'gone', message: GONE_UNKNOWN_DEPLOYMENT }
        }
        // Shared on another deployment than the one shown: "not there" is about this one only. The note stays as it was.
        if (rec?.crewKey && rec.crewKey !== this.key) {
          await this.putRecord(asNow(rec.state)).catch(() => {})
          return {
            ok: false,
            code: 'gone',
            message:
              'The crew app can’t find it from this deployment. It may still be shared on the one it was made on: stop it from there.',
          }
        }
        // A row this page holds no note for (one of the list's): `gone` says only that this id isn't the live version of its
        // mark (one of a type that stays is live in its place, §16.9 item 6), or isn't shared at all. Nothing was taken off,
        // and it isn't said stopped: the note made for this call goes, and the list is asked again, so that the live
        // version's own row shows.
        if (!rec) {
          await this.dropRecord(id, false)
          if (this.wantsList()) this.listSooner()
          return { ok: false, code: 'gone', message: STALE_ROW }
        }
        // The note made for an earlier Stop of such a row that got no answer: this call took nothing off (that one may have,
        // or a newer version may be live in its place). Never said stopped; the note goes, and the list is asked again.
        if (!rec.featureId) {
          await this.dropRecord(id, false)
          if (this.wantsList()) this.listSooner()
          return { ok: false, code: 'gone', message: TOOK_NOTHING }
        }
        // Not there: nothing is shared under this id.
        await this.confirmedStopped(id, rec)
        return { ok: true, removed: true, gone: true }
      }
      // Refused outright: still shared as it was. Silence, nonsense or a fault: not confirmed, and the note stays (Stop again).
      if (wasRefused(problem)) {
        if (rec) await this.putRecord(asNow(rec.state)).catch(() => {})
        // The note made only for this call (a row with no note): it goes, and the row's Stop asks again next time.
        else await this.dropRecord(id, false)
      }
      return { ok: false, message: (err as Error).message, code: problem }
    } finally {
      this.stoppingNow.delete(id)
      this.setBusy(id, false)
      // Room may have been made: a kind held by "full" may go on.
      if (this.snap.keptHeld && this.heldCode === 'full') this.liftHold()
      this.statusPacer.ask()
      this.waitingPacer.ask()
      if (this.wantsList()) this.listPacer.ask()
    }
  }

  /**
   * Stop on a mark's sheet: every version of it this person shared on the
   * deployment shown. remove(id) on any version of a mark takes off
   * whichever version is live and cancels the queued ones after it (§16.9),
   * so one call on the newest does it: once it answers `removed` every
   * version is off, and on `waiting` every one is on its way off. A version
   * answering `gone` is done (only here, for a mark on the deployment shown);
   * then, or with no answer, the next older is asked. Each note keeps that
   * the person asked to stop it, so nothing of it goes again by itself,
   * across a reopen too. Stopped only when that is confirmed.
   */
  async stopMark(
    featureId: string,
    opts: { byPerson?: boolean; forId?: string } = { byPerson: true },
  ): Promise<{
    ok: boolean
    removed: number
    waiting: number
    notConfirmed: number
    message?: string
    code?: string
    /** Shares not stopped because a danger tree of the pin is with the crew (newerTreeBeside), and shares not stopped otherwise. */
    held?: number
    others?: number
    /**
     * Shares whose danger tree's version was left as it is, below a Stop of another type's version (never asked): its note
     * saying the crew has it (`kept`), or on its way there or not confirmed (`keptPending`). Only when there are any.
     */
    kept?: number
    keptPending?: number
    /**
     * Shares of a type that doesn't stay whose every version asked answered `gone`: off (§16.9 item 6), but a danger tree of
     * the mark stored since from another phone may be live in their place, so the list is read again. Only when there are any.
     */
    gone?: number
  }> {
    const listed = () =>
      this.snap.records
        .filter((r) => r.featureId === featureId && recordIsMark(r) && !r.refused && this.onThisDeployment(r))
        .sort((a, b) => b.sharedAt - a.sharedAt)
    // The share its button showed (`forId`, the note on the sheet or the row tapped), decided once: that note and every
    // version linked to it by `replaces` (sharesOf), all of it, never a separate share of the same pin (a danger tree given
    // another type here and shared again is two). No button (the pin deleted): each share whose newest version isn't a
    // type that stays, so the crew's tree stays.
    const first = listed()
    const shares = sharesOf(first, this.pinNotes(featureId))
    let chosen: Set<string>
    if (opts.forId) {
      const share = shares.find((g) => g.some((r) => r.id === opts.forId))
      // A note on another deployment than the one shown: stopped only there, said as such.
      if (!share && this.snap.records.some((r) => r.id === opts.forId && !r.refused && !this.onThisDeployment(r)))
        return { ok: false, removed: 0, waiting: 0, notConfirmed: 0, code: 'elsewhere', message: STOP_ELSEWHERE }
      // A stale sheet or row: what it showed isn't shared here any more. Nothing else is stopped in its place.
      if (!share) return { ok: false, removed: 0, waiting: 0, notConfirmed: 0, code: 'gone', message: 'It isn’t shared here any more.' }
      chosen = new Set(share.map((r) => r.id))
    } else {
      const moving = first.length && !isStayingType(first[0].symbol) ? shares.filter((g) => !isStayingType(g[0].symbol)) : shares
      chosen = new Set(moving.flat().map((r) => r.id))
    }
    const versions = () => listed().filter((r) => chosen.has(r.id))
    const all = versions()
    // The note its button showed: a danger tree's (that tree's own Stop), or not.
    const shown = opts.forId ? all.find((r) => r.id === opts.forId) : undefined
    if (!all.length) {
      // Nothing of it on the deployment shown: never "stopped".
      const elsewhere = this.snap.records.some((r) => r.featureId === featureId && recordIsMark(r) && !r.refused)
      return {
        ok: false,
        removed: 0,
        waiting: 0,
        notConfirmed: 0,
        code: elsewhere ? 'elsewhere' : 'gone',
        message: elsewhere ? STOP_ELSEWHERE : 'Nothing of it is shared on this deployment.',
      }
    }
    // The share a button showed, held back by the crew's tree beside it (newerTreeBeside, as in stopOne): said before anything
    // of it is noted, so a Stop that isn't done changes nothing.
    // What a newer danger tree beside each version makes of its Stop (treeHold), decided before anything of it is noted.
    const holds = new Map(all.map((r) => [r.id, this.treeHold(r)]))
    if (opts.forId && holds.get(all[0].id) === 'held')
      return { ok: false, removed: 0, waiting: 0, notConfirmed: all.length, code: 'tree-stays', message: TREE_STAYS, held: 1, others: 0 }
    if (opts.byPerson) for (const r of all) if (!r.stopAsked) await this.putRecord({ ...r, stopAsked: true }).catch(() => {})
    // A separate share of the pin not confirmed (it may or may not have reached the crew; never a danger tree's): nothing of
    // it goes again by itself either. Nothing is asked of it.
    // Only when the share stopped is the pin's newest, and only for a share older than it (never a newer one beside it).
    if (opts.byPerson && first.length && chosen.has(first[0].id))
      for (const r of first)
        if (!chosen.has(r.id) && r.sharedAt < first[0].sharedAt && r.state === 'sending' && !isStayingType(r.symbol) && !r.stopAsked)
          await this.putRecord({ ...r, stopAsked: true }).catch(() => {})
    const out = { ok: true, removed: 0, waiting: 0, notConfirmed: 0, held: 0, others: 0 } as Awaited<ReturnType<CrewSession['stopMark']>>
    // Left out of its kind only when what was stopped is the pin as it is now (its newest share, not one beside it).
    if (opts.byPerson && all[0] && chosen.has(first[0].id)) await this.except(featureId)
    let failed: StopOne | null = null
    // Share by share (with no button, the pin deleted, there can be more than one): a remove takes off the live version of
    // its own share only, so one share taken off never says anything of another.
    for (const share of sharesOf(all, this.pinNotes(featureId))) {
      if (this.stopped) break
      const ids = new Set(share.map((r) => r.id))
      const ofShare = () => versions().filter((r) => ids.has(r.id))
      let removed = 0
      let shareFailed: StopOne | null = null
      // Every version asked answered `gone` (none `removed`, none on its way off, none unanswered).
      let onlyGone = true
      // The share ended on a `removed`: only then are its versions said stopped ("Stopped sharing" rows).
      let endedRemoved = false
      // A take-off of the share was on its way before this Stop (its notes on their way off, or a Stop whose answer was lost).
      const wasOnItsWay = share.some((r) => r.state === 'removing' || r.state === 'stopping')
      // A danger tree with the crew comes off only by a Stop through a danger tree's version of its own (§16.9 item 6). A
      // Stop of another type's version (the share's newest isn't a tree's, and its button didn't show the tree) never asks a
      // tree's version below it, however the versions above it answered: asked, it would be the live one, asked through
      // itself, and the tree would come off by the Stop of something else. The tree's note (and anything older) is left as it
      // is, and the tree is said to stay.
      const ownTree = isStayingType(share[0].symbol) || (!!shown && isStayingType(shown.symbol) && share.some((r) => r.id === shown.id))
      const tree = ownTree ? undefined : share.find((r) => isStayingType(r.symbol))
      const aboveTree = (o: ShareRecord) => !tree || o.sharedAt > tree.sharedAt
      // A version above the tree's known stored (before this Stop) took its place, by the page's own notes: the tree isn't
      // said to be with the crew, nor counted as staying (it may be, if another phone stored one since: "may").
      const treeReplaced = !!tree && share.some((o) => aboveTree(o) && o.state === 'sent')
      const treeWithCrew = () => !treeReplaced && this.snap.records.find((x) => x.id === tree?.id)?.state === 'sent'
      const keep = () => {
        const now = tree && this.snap.records.find((x) => x.id === tree.id)
        if (!now || treeReplaced) return
        if (now.state === 'sent') out.kept = (out.kept ?? 0) + 1
        else if (isLive(now)) out.keptPending = (out.keptPending ?? 0) + 1
      }
      let treeReached = false
      for (const r of share) {
        if (this.stopped) break
        if (!this.snap.records.some((x) => x.id === r.id)) continue
        if (tree && !aboveTree(r)) {
          treeReached = true
          break
        }
        // Only "not there" is taken from before the Stop (a note changed after the crew's list isn't one it shows); whether
        // a tree holds it back is worked out as each version is reached, as before (a tree taken off meanwhile holds nothing).
        const one = await this.stopOne(r.id, holds.get(r.id) === 'not-there' ? { hold: 'not-there' } : {})
        if (one.ok && one.removed && one.gone) {
          // Not there (a refused entry cleared answers so too, §16.9 item 6): this one is done; the next older is asked,
          // as the version that may be with the crew.
          removed++
          continue
        }
        onlyGone = false
        if (one.ok && one.removed) {
          endedRemoved = true
          // `removed`: every version is off (§16.9 item 6), the live one taken off and the held ones cancelled.
          for (const other of ofShare()) if (other.id !== r.id) await this.confirmedStopped(other.id, other)
          removed = share.length
          shareFailed = null
          break
        }
        if (one.ok) {
          // On its way off with signal, and every version with it; never a danger tree's below a Stop of another type's version,
          // which that Stop doesn't take off (decided when it goes: `gone`, nothing off).
          for (const other of ofShare())
            if (other.id !== r.id && other.state !== 'removing' && aboveTree(other)) await this.putRecord({ ...other, state: 'removing' }).catch(() => {})
          out.waiting += tree ? share.filter(aboveTree).length : share.length
          if (tree) keep()
          shareFailed = null
          break
        }
        shareFailed ??= one
      }
      out.removed += removed
      if (shareFailed) {
        failed ??= shareFailed
        out.notConfirmed += (treeReached ? share.filter(aboveTree).length : share.length) - removed
        if (!shareFailed.ok && shareFailed.code === 'tree-stays') out.held! += 1
        else out.others! += 1
        if (treeReached) keep()
      } else if (treeReached) {
        // Every version above the tree's answered `gone`: none of them is shared. The tree's stays, said as its note says (the
        // crew's list is asked again after each call, stopOne, so the tree's own row shows).
        failed ??= { ok: false, code: 'tree-kept', message: TREE_KEPT(treeWithCrew()) }
        keep()
      } else if (onlyGone && removed && wasOnItsWay) {
        // A take-off was on its way, and this Stop got only `gone` (that take-off refused and cleared now, or carried out):
        // this call took nothing off (§16.9 item 6), and what the crew has is the list's word. A danger tree's too.
        failed ??= { ok: false, code: 'took-nothing', message: TOOK_NOTHING }
        // Its notes stay, as not confirmed off: a version of it may still be with the crew (a refused take-off this call only
        // cleared). Stop again asks it, here, from its kind or by deleting the pin; a whole list from the server for its
        // deployment without it lets them go (`gone` says nothing of it is held).
        for (const r of share) {
          if (!this.snap.records.some((x) => x.id === r.id)) await this.putRecord({ ...r, state: 'stopping' }).catch(() => {})
          this.tookNothing.add(r.id)
        }
        if (this.wantsList()) this.listSooner()
      } else if (ownTree && onlyGone && removed) {
        // A danger tree's share that got only `gone`: none of its ids is with the crew, but that proves nothing taken off (a
        // newer version of the tree may be live, stored from another phone). Never said taken off: the list is read again,
        // and the tree's row shows what the crew has.
        failed ??= { ok: false, code: 'tree-gone', message: TREE_GONE }
        if (this.wantsList()) this.listSooner()
      } else if (onlyGone && removed) {
        // Of a type that doesn't stay, only `gone`: off already, never said stopped by this Stop. A danger tree of the mark
        // may be live in its place (stored from another phone), which the page holds no note of: the list is read again, so
        // its row shows.
        out.gone = (out.gone ?? 0) + 1
        if (this.wantsList()) this.listSooner()
      }
      // Said stopped ("Stopped sharing" rows) only when the share ended on a `removed`: never beside a version still live,
      // on its way off, or not known.
      if (!endedRemoved) {
        const asked = new Set(share.map((r) => r.id))
        if (this.snap.stopped.some((x) => asked.has(x.id))) this.set({ stopped: this.snap.stopped.filter((x) => !asked.has(x.id)) })
      }
    }
    if (failed) {
      out.ok = false
      out.message = failed.ok ? undefined : failed.message
      if (!failed.ok && failed.code) out.code = failed.code
    }
    return out
  }

  /** Stop from a row in "Shared by you": a mark on this deployment as on its sheet (every version, kept from going again); else that one share. */
  async stopShare(id: string): Promise<StopOutcome> {
    const rec = this.snap.records.find((r) => r.id === id)
    // A row drawn from a note this page has since let go (replaced by a newer version, stopped, proven gone), tapped before
    // the row went: nothing is asked, since a bare remove(id) could take off the version that replaced it (§16.9 item 6). A
    // list asked after the note went that carries it shows its row again, and that row's Stop asks as before.
    const letGo = rec ? undefined : this.letGoAt.get(id)
    if (letGo !== undefined && this.listEpoch < letGo) return { ok: false, code: 'gone', message: 'It isn’t shared here any more.' }
    if (rec && recordIsMark(rec) && rec.featureId && this.onThisDeployment(rec)) {
      // What its row showed: the crew's tree for a tree's note, else the pin's share (stopMark, `forId`).
      const out = await this.stopMark(rec.featureId, { byPerson: true, forId: rec.id })
      if (!out.ok) return { ok: false, message: out.message ?? 'Stopping isn’t confirmed: the crew may still have it.', ...(out.code ? { code: out.code } : {}) }
      return { ok: true, removed: !out.waiting, ...(out.gone && !out.waiting ? { gone: true } : {}) }
    }
    return this.stopSharing(id, { byPerson: true })
  }

  // ---- by kind (kinds.ts) ----

  /** The person's own things, and which are open in a sheet (the Mark sheet, a pin's sheet): App tells, on every change. */
  setFeatures(features: readonly UserFeature[], open: Iterable<string>): void {
    this.features = features
    this.open = new Set(open)
    this.redrawOwn()
    this.runAuto()
  }

  /**
   * This person's own shared danger trees that the crew's list (for this
   * deployment) says are safe, where their pins are now: shown beside the
   * pin at a glance. Nothing is written into the pin. Not while their own
   * change back to danger is on its way or not yet in a list.
   */
  private redrawOwn(): void {
    const list = this.snap.list
    const out: Array<{ id: string; position: [number, number] }> = []
    if (list && this.takesMarks && (list.crewKey === null || list.crewKey === this.key)) {
      for (const rec of this.snap.records) {
        if (!recordIsMark(rec) || !isStayingType(rec.symbol) || !isLive(rec) || !this.onThisDeployment(rec)) continue
        const item = list.items.find((i) => i.id === rec.id && i.by.me && i.state === 'sent')
        if (!item || this.conditionShown(item) !== 'safe') continue
        const f = this.features.find((x) => x.id === rec.featureId)
        // Only while the pin is still the version shared (same place and type) and that is its newest note: a moved or retyped pin is another thing.
        if (!f || rec.fingerprint !== this.fingerprintOf(f)) continue
        if (this.snap.records.some((r) => r.featureId === rec.featureId && r.id !== rec.id && r.sharedAt > rec.sharedAt && !r.refused)) continue
        const p = f && isMark(f) ? (f.coordinates as number[]) : null
        if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) out.push({ id: rec.id, position: [p[0], p[1]] })
      }
    }
    const same = out.length === this.snap.ownSafe.length && out.every((o, i) => o.id === this.snap.ownSafe[i].id && o.position[0] === this.snap.ownSafe[i].position[0] && o.position[1] === this.snap.ownSafe[i].position[1])
    if (!same) this.set({ ownSafe: out })
  }

  /** The kinds this person has, by kind, with the things of each (lines and areas aren't a kind). */
  kindsHere(): Map<string, UserFeature[]> {
    const out = new Map<string, UserFeature[]>()
    for (const f of this.features) {
      const kind = kindOf(f)
      // A mark of a type the crew app doesn't take: not a kind here (the share screen says so).
      if (!kind || (isMarkKind(kind) && !this.takesType(kindSymbol(kind)))) continue
      const list = out.get(kind)
      if (list) list.push(f)
      else out.set(kind, [f])
    }
    return out
  }

  /** The live share notes of this kind: by what the thing is now while it is on the phone, else by the note. */
  private recordsOfKind(kind: string): ShareRecord[] {
    return this.snap.records.filter((r) => {
      const f = r.featureId ? this.features.find((x) => x.id === r.featureId) : undefined
      // A danger tree given another type here is still the crew's danger tree.
      if (retypedStaying(r, f)) return markKind(r.symbol ?? '') === kind
      if (f) return kindOf(f) === kind
      if (kind === TRACK_KIND) return !recordIsMark(r)
      return recordIsMark(r) && markKind(r.symbol ?? '') === kind
    })
  }

  /** Is this kind of mark kept shared, on the deployment shown now? */
  isKept(kind: string): boolean {
    const kept = this.snap.kept?.kept[kind]
    return this.keepSharingNew && !!kept && this.statusKey !== undefined && kept.crewKey === this.statusKey
  }

  /** Was this kind switched on for another deployment than the one shown: over, and nothing more of it is shared by itself? */
  keptEnded(kind: string): boolean {
    const kept = this.snap.kept?.kept[kind]
    return this.keepSharingNew && !!kept && this.statusKey !== undefined && kept.crewKey !== this.statusKey
  }

  /** The kinds kept shared on this deployment now: said plainly while they are on. */
  keptKinds(): string[] {
    return Object.keys(this.snap.kept?.kept ?? {}).filter((k) => this.isKept(k))
  }

  /** Is any kind of mark kept shared (then something may be shared by itself)? */
  anyKept(): boolean {
    return this.keptKinds().length > 0
  }

  /** "Don't share this one": a mark of a kind kept shared, left out of it before it goes. */
  async leaveOut(featureId: string): Promise<void> {
    await this.except(featureId)
  }

  /** Of a kind kept shared, the marks not shared yet because they are open in a sheet: they go when it closes. */
  private pendingOf(kind: string): number {
    if (!this.isKept(kind)) return 0
    const noted = new Set(this.snap.records.map((r) => r.featureId))
    const except = this.snap.kept?.kept[kind]?.except ?? []
    return (this.kindsHere().get(kind) ?? []).filter(
      (f) => this.open.has(f.id) && !noted.has(f.id) && !except.includes(f.id) && !isImported(f) && !this.problemOf(f),
    ).length
  }

  /**
   * How a kind stands, for the share screen: what the person has of it, and
   * how its shares stand on the deployment shown now. Shared on another one
   * is said as that, and counts as not shared here.
   */
  kindSummary(kind: string): KindSummary {
    const things = this.kindsHere().get(kind) ?? []
    const here = new Set(things.map((f) => f.id))
    const out: KindSummary = {
      total: things.length,
      cant: 0,
      unshared: 0,
      sent: 0,
      waiting: 0,
      notConfirmed: 0,
      stopping: 0,
      notHere: 0,
      kept: this.isKept(kind),
      ended: this.keptEnded(kind),
      refused: 0,
      stays: isStayingType(kindSymbol(kind)),
      pending: this.pendingOf(kind),
      elsewhere: 0,
      retyped: 0,
      retypedHere: 0,
      notListed: 0,
      imported: 0,
      importedElsewhere: 0,
    }
    const records = this.recordsOfKind(kind)
    const ours = records.filter((r) => this.onThisDeployment(r))
    for (const f of things) {
      // A danger tree given this type here is still the crew's danger tree: not shareable as this type, and said as such.
      if (this.snap.records.some((r) => r.featureId === f.id && isLive(r) && retypedStaying(r, f))) {
        out.retypedHere++
        continue
      }
      const mine = ours.filter((r) => r.featureId === f.id).sort((a, b) => b.sharedAt - a.sharedAt)
      const rec = mine.find((r) => isLive(r)) ?? mine.find((r) => !r.refused)
      if (!rec) {
        if (this.problemOf(f)) out.cant++
        else if (records.some((r) => r.featureId === f.id && isLive(r) && !this.onThisDeployment(r))) {
          // Said as shared on another deployment, as its sheet says; one brought in isn't part of the kind's own Share.
          out.elsewhere++
          if (isMark(f) && isImported(f)) out.importedElsewhere++
        }
        // Came in from outside and not shared here (refused before included): shared only on its own.
        // A track from a file is a track like any other: it never goes by itself, and the kind's own Share sends it.
        else if (isMark(f) && isImported(f)) out.imported++
        else if (this.snap.autoRefused.has(f.id) || mine.some((r) => r.refused)) out.refused++
        else out.unshared++
        continue
      }
      if (rec.state === 'sent' && this.listedNow(rec.id, rec.crewKey, recordIsMark(rec)) === false) out.notListed++
      else if (rec.state === 'sent') out.sent++
      else if (rec.state === 'waiting') out.waiting++
      else if (rec.state === 'sending') out.notConfirmed++
      else out.stopping++
    }
    // Shared here and no longer on this phone (a deleted track, say): still the person's to stop. A danger tree retyped here: said as such.
    // Per mark (a mark's versions are one thing to the person).
    const notHere = new Set<string>()
    const retyped = new Set<string>()
    for (const r of ours) {
      if (here.has(r.featureId) || r.state === 'removing' || r.refused) continue
      if (this.retypedNote(r)) retyped.add(r.featureId || r.id)
      else notHere.add(r.featureId || r.id)
    }
    out.notHere = notHere.size
    out.retyped = retyped.size
    return out
  }

  /** What can't be shared by kind at all, for the share screen: drawn lines and areas, and pins whose picture came in a file. */
  unshareable(): {
    linesAndAreas: number
    pictures: number
    plain: number
    otherSymbols: number
    marksNotTaken: number
    safeTrees: number
    /** Marks of the join's types that this crew app's script doesn't list as taken, by type. */
    typesNotTaken: Map<string, number>
  } {
    let safeTrees = 0
    const typesNotTaken = new Map<string, number>()
    let linesAndAreas = 0
    let pictures = 0
    let plain = 0
    let otherSymbols = 0
    let marksNotTaken = 0
    for (const f of this.features) {
      if (!isMark(f)) {
        if (!kindOf(f)) linesAndAreas++
        continue
      }
      if (!this.takesMarks) marksNotTaken++
      else if (isImportedIcon(f.symbol)) pictures++
      else if (!markSymbol(f)) plain++
      else if (markSymbol(f) === 'safe-tree') safeTrees++
      else if (!kindOf(f)) otherSymbols++
      else if (!this.takesType(markSymbol(f))) typesNotTaken.set(markSymbol(f), (typesNotTaken.get(markSymbol(f)) ?? 0) + 1)
    }
    return { linesAndAreas, pictures, plain, otherSymbols, marksNotTaken, safeTrees, typesNotTaken }
  }

  /**
   * Keep the kinds kept shared. A switch-on that can't be saved doesn't
   * happen. A switch-off (`off`) holds at once, saved or not: one that can't
   * be saved is said (keptUnsaved), holds while the page is open, and is
   * saved again at the next chance.
   */
  private async writeKept(next: KindSettings, off = false): Promise<boolean> {
    if (off) this.set({ kept: next })
    try {
      await this.kindStore.write(next)
    } catch {
      if (off) this.set({ keptUnsaved: true })
      return false
    }
    this.set({ kept: next, ...(off ? {} : { keptUnsaved: false }) })
    return true
  }

  /** Leave this mark out of its kind kept shared (the person stopped it on its own). */
  private async except(featureId: string): Promise<void> {
    const f = this.features.find((x) => x.id === featureId)
    const kind = f && kindOf(f)
    const kept = this.snap.kept
    if (!kind || !kept?.kept[kind] || kept.kept[kind].except.includes(featureId)) return
    await this.writeKept({ kept: { ...kept.kept, [kind]: { ...kept.kept[kind], except: [...kept.kept[kind].except, featureId] } } }, true)
  }

  private async unexcept(feature: UserFeature): Promise<void> {
    const kind = kindOf(feature)
    const kept = this.snap.kept
    if (!kind || !kept?.kept[kind]?.except.includes(feature.id)) return
    await this.writeKept({ kept: { ...kept.kept, [kind]: { ...kept.kept[kind], except: kept.kept[kind].except.filter((id) => id !== feature.id) } } })
  }

  /**
   * Share all of a kind: every one the person has now that has no share note,
   * one after another. For a kind of mark when new ones are kept shared, the
   * kind is switched on first (so a page closed half way goes on next time),
   * and the rule shares the rest and each new one. Tracks: the finished
   * tracks the person has now, and nothing later.
   */
  async shareKind(kind: string, crewKey?: string | null): Promise<KindOutcome> {
    const none = { taken: 0, waiting: 0, notConfirmed: 0, refused: [] as RefusedItem[] }
    if (this.snap.recordsUnreadable)
      return { ok: false, message: 'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.', ...none }
    // Only to the deployment the person's confirm showed (`crewKey`, when it named one).
    const pinned = typeof crewKey === 'string' ? crewKey : undefined
    if (pinned !== undefined && this.key !== pinned) return { ok: false, message: capitalFirst(ANOTHER_DEPLOYMENT), ...none }
    if (isMarkKind(kind) && !this.takesMarks) return { ok: false, message: 'The crew app on this phone shares tracks only.', ...none }
    if (isMarkKind(kind) && !this.takesType(kindSymbol(kind)))
      return { ok: false, message: `The crew app on this phone doesn’t take ${kindWords(kind)} yet.`, ...none }
    if (isMarkKind(kind) && this.keepSharingNew) {
      if (this.snap.keptUnreadable || !this.snap.kept)
        return { ok: false, message: 'The phone can’t read which kinds you keep shared just now. Try again in a moment.', ...none }
      // On the deployment shown, which only the crew app's status() says: the one the person's confirm showed.
      if (this.statusKey === undefined) return { ok: false, message: 'The crew app hasn’t said which deployment you’re on yet. Try again in a moment.', ...none }
      if (pinned !== undefined && this.statusKey !== pinned) return { ok: false, message: capitalFirst(ANOTHER_DEPLOYMENT), ...none }
      // A fresh choice, for this deployment: none of the kind left out.
      if (!(await this.writeKept({ ...this.snap.kept, kept: { ...this.snap.kept.kept, [kind]: { crewKey: this.statusKey, since: this.now(), except: [] } } })))
        return { ok: false, message: 'The phone couldn’t keep this setting, so nothing was shared. It may be out of space.', ...none }
      this.heldCode = null
      this.set({ keptHeld: null })
      this.autoTried.clear()
      const todo = this.keptTodo()
        .filter((f) => kindOf(f) === kind)
        .sort((a, b) => a.createdAt - b.createdAt)
      const out = await this.shareBatch(todo, { auto: true, kind, person: true })
      out.pending = this.pendingOf(kind)
      this.runAuto()
      return out
    }
    // What is shared on another deployment can be shared here too, by the person's choice; a danger tree given another type here stays as it is.
    const noted = new Set(this.snap.records.filter((r) => !r.refused && (this.onThisDeployment(r) || this.retypedNote(r))).map((r) => r.featureId))
    // Marks that came in from outside are shared only on their own (shareImported).
    const todo = (this.kindsHere().get(kind) ?? []).filter((f) => !noted.has(f.id) && !this.problemOf(f) && !(isMarkKind(kind) && isImported(f)))
    if (isMarkKind(kind)) return this.shareBatch(todo, { kind, person: true, ...(pinned !== undefined ? { crewKey: pinned } : {}) })
    // Tracks one at a time: each can be large. Stopping tracks meanwhile ends it.
    const gen = this.kindGen.get(kind) ?? 0
    const out: KindOutcome = { ok: true, ...none }
    /** Ended part way: those not tried are counted and said. */
    const stop = (i: number, why: string) => {
      out.ok = false
      out.notTried = todo.length - i
      out.notTriedWhy = why
      out.message ??= why
    }
    for (const [i, f] of todo.entries()) {
      if (this.stopped) {
        stop(i, 'the map page closed.')
        break
      }
      if ((this.kindGen.get(kind) ?? 0) !== gen) {
        stop(i, 'you stopped sharing them.')
        break
      }
      // Each track, one at a time, compared just before it goes with the deployment the page knows (share() does so again after its note).
      if (pinned !== undefined && this.key !== pinned) {
        stop(i, ANOTHER_DEPLOYMENT)
        break
      }
      if (!this.features.some((x) => x.id === f.id)) continue
      const one = await this.share(f, undefined, undefined, pinned)
      if (one.ok) {
        if (one.state === 'sent') out.taken++
        else if (one.state === 'waiting') out.waiting++
        else out.notConfirmed++
        continue
      }
      // Another deployment now (§16.9 item 10): this one and the rest aren't for the one shown; one outcome, not a refusal each.
      if (one.code === 'crew-changed') {
        stop(i, ANOTHER_DEPLOYMENT)
        break
      }
      out.ok = false
      out.refused.push({ featureId: f.id, message: one.message, ...(one.code ? { code: one.code } : {}) })
      out.message ??= one.message
      if (one.code && FOR_ALL.includes(one.code)) {
        if (i + 1 < todo.length) stop(i + 1, one.message)
        break
      }
    }
    return out
  }

  /**
   * Marks that came in from outside this phone's Mark and drawing tools
   * (arrived.ts) and aren't shared on the deployment shown (refused before,
   * and still shared on another deployment, included): of these ids, of
   * this kind, or all. Only kinds this crew app takes, and only ones that can be shared.
   */
  importedUnshared(which: { kind?: string; ids?: readonly string[] } = {}): UserFeature[] {
    const ids = which.ids ? new Set(which.ids) : null
    // Shared here: not among these. Still shared on another deployment: among these (shared here by the person's own tap).
    const noted = new Set(this.snap.records.filter((r) => !r.refused && (this.onThisDeployment(r) || this.retypedNote(r))).map((r) => r.featureId))
    return this.features.filter((f) => {
      if (!isMark(f) || !isImported(f) || (ids && !ids.has(f.id))) return false
      const kind = kindOf(f)
      if (!kind || !isMarkKind(kind) || (which.kind !== undefined && kind !== which.kind) || !this.takesType(kindSymbol(kind))) return false
      return !noted.has(f.id) && !this.problemOf(f)
    })
  }

  /**
   * What the import's own result asks, once (§16.9): the marks it brought,
   * by kind with counts, of the kinds this crew app takes, and only when
   * sharing is possible on the deployment shown (a status() answer taken now
   * says so). Null when nothing is asked: the crew app shares tracks only or
   * can't share now, no deployment is named, the share notes can't be read,
   * or nothing it brought could go. Nothing goes until the person answers.
   */
  async importAsk(features: readonly UserFeature[]): Promise<ImportAsk | null> {
    if (!this.started || this.stopped) return null
    const marks = features.filter((f) => isMark(f) && isImported(f))
    if (!marks.length) return null
    await this.started
    const status = await this.status()
    if (this.stopped || !status?.canShare || status.crewKey === null || !this.takesMarks) return null
    if (!this.recordsRead || this.snap.recordsUnreadable) return null
    const counts = new Map<string, number>()
    const ids: string[] = []
    for (const f of marks) {
      const kind = kindOf(f)
      if (!kind || !isMarkKind(kind) || !this.takesType(kindSymbol(kind)) || this.problemOf(f)) continue
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
      ids.push(f.id)
    }
    if (!ids.length) return null
    const kinds = sortKinds(counts.keys()).map((kind) => ({ kind, count: counts.get(kind)! }))
    return { kinds, ids, status, stays: kinds.some((k) => isStayingType(kindSymbol(k.kind))) }
  }

  /**
   * An ask that waited its turn, again as it comes to the front: only those
   * of it still on the phone and not shared here (shared or deleted
   * meanwhile, they go). Null when none is left, or nothing would be asked.
   */
  async importAskAgain(ask: ImportAsk): Promise<ImportAsk | null> {
    const left = this.importedUnshared({ ids: ask.ids })
    return left.length ? this.importAsk(left) : null
  }

  /**
   * Of these brought in, how many marks went unasked about because the crew
   * app didn't answer (no status() answer to tell whether sharing is
   * possible): 0 when it answered (then nothing asked means nothing to ask).
   */
  importAskMissed(features: readonly UserFeature[]): number {
    if (!this.started || this.stopped) return 0
    // An answer in hand (whatever it said): nothing was missed for want of one.
    if (this.snap.status && !this.snap.statusProblem) return 0
    // Only marks that could have been asked about: of a kind the crew app took when it last said, and nothing on their sheet against them.
    const known = !!this.snap.status
    return features.filter((f) => {
      const kind = isMark(f) && isImported(f) ? kindOf(f) : null
      if (!kind || !isMarkKind(kind)) return false
      // Before any answer the page takes the crew app as tracks-only, so only the mark's own problems count then.
      return known ? !this.problemOf(f) && this.takesType(kindSymbol(kind)) : !markShareProblem(f, this.now())
    }).length
  }

  /** An ask that waited its turn and came to the front with no answer from the crew app: how many of its marks went unasked about. */
  importAskMissedFor(ask: ImportAsk): number {
    const ids = new Set(ask.ids)
    const sharedHere = new Set(this.snap.records.filter((r) => !r.refused && this.onThisDeployment(r)).map((r) => r.featureId))
    return this.importAskMissed(this.features.filter((f) => ids.has(f.id) && !sharedHere.has(f.id)))
  }

  /**
   * The person shares marks that came in from outside (the import's ask, or
   * the share screen's "Share … imported"): as a batch does (queued with no
   * signal, refusals said item by item, `full` with its way out). From then
   * on they are ordinary shared marks (a change of one follows).
   */
  async shareImported(which: { kind?: string; ids?: readonly string[]; crewKey?: string | null }): Promise<KindOutcome> {
    const none = { taken: 0, waiting: 0, notConfirmed: 0, refused: [] as RefusedItem[] }
    if (this.snap.recordsUnreadable || !this.recordsRead)
      return { ok: false, message: 'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.', ...none }
    if (!this.takesMarks) return { ok: false, message: 'The crew app on this phone shares tracks only.', ...none }
    const todo = this.importedUnshared(which).sort((a, b) => a.createdAt - b.createdAt)
    // Asked about, still on the phone and not shared here, but not shareable now (a type the crew app no longer takes, a problem on its sheet): said, never "nothing new".
    const going = new Set(todo.map((f) => f.id))
    const sharedHere = new Set(this.snap.records.filter((r) => !r.refused && this.onThisDeployment(r)).map((r) => r.featureId))
    const left = which.ids
      ? which.ids.filter((id) => !going.has(id) && !sharedHere.has(id) && this.features.some((f) => f.id === id && isMark(f))).length
      : 0
    const notNow = 'they can’t be shared just now: each one’s sheet says why.'
    // Only to the deployment the person's confirm showed.
    const crewKey = typeof which.crewKey === 'string' ? which.crewKey : undefined
    if (crewKey !== undefined && this.key !== crewKey)
      return { ok: false, message: capitalFirst(ANOTHER_DEPLOYMENT), ...none, notTried: todo.length + left, notTriedWhy: ANOTHER_DEPLOYMENT }
    if (!todo.length) return left ? { ok: false, message: capitalFirst(notNow), ...none, notTried: left, notTriedWhy: notNow } : { ok: true, ...none }
    const out = await this.shareBatch(todo, { person: true, ...(crewKey !== undefined ? { crewKey } : {}) })
    if (left) {
      out.ok = false
      out.notTried = (out.notTried ?? 0) + left
      out.notTriedWhy ??= notNow
    }
    return out
  }

  /**
   * Share these marks in batches of BATCH_MAX through shareMany(), one batch
   * after another (one at a time through share() for a script without it).
   * Every note is kept before its batch goes. Each item has its own outcome:
   * taken (sent or waiting), refused (its note goes, the app's words are said
   * on it), or not known (not confirmed, Try again). A refusal that holds for
   * the rest stops what is left.
   *
   * Before each batch, and again just before it goes: the run hasn't ended
   * (the kind stopped, sharing held, the page gone), each mark is still on
   * the phone and not shared on this deployment, and for marks shared by
   * themselves (`auto`) a status() answer taken just then can share and names
   * the deployment each mark's kind was switched on for, which is still on.
   */
  private async shareBatch(
    features: readonly UserFeature[],
    run: { auto?: boolean; kind?: string; person?: boolean; crewKey?: string } = {},
  ): Promise<KindOutcome> {
    const out: KindOutcome = { ok: true, taken: 0, waiting: 0, notConfirmed: 0, refused: [] }
    const gen = run.kind === undefined ? undefined : (this.kindGen.get(run.kind) ?? 0)
    /** A refusal for the rest (`full`, `unavailable`, …) in this run: what is left of it isn't tried. */
    let stoppedBy: string | null = null
    /**
     * Why the run ends here, or null while it goes on. What goes by itself
     * waits out any hold; the person's own Share (not `auto`) is tried
     * whatever holds the rule, and stops only on a refusal for the rest in
     * its own run.
     */
    const ended = (): string | null => {
      if (this.stopped) return 'the map page closed.'
      if (this.snap.recordsUnreadable) return 'the phone can’t read what you’ve shared just now.'
      if (gen !== undefined && (this.kindGen.get(run.kind!) ?? 0) !== gen) return 'you stopped sharing them.'
      if (run.auto) return this.snap.keptHeld
      return stoppedBy
    }
    /** Not tried because the run ended part way: how many, and why. */
    let notTried = 0
    let why: string | null = null
    const refusedNow = (f: UserFeature, message: string, code?: string) => {
      out.ok = false
      out.refused.push({ featureId: f.id, message, ...(code ? { code } : {}) })
      out.message ??= message
      const refused = new Map(this.snap.autoRefused)
      refused.set(f.id, message)
      this.set({ autoRefused: refused })
      if (code) this.refusedCode.set(f.id, code)
      this.autoTried.set(f.id, this.fingerprintOf(f))
      if (code && FOR_ALL.includes(code)) {
        this.hold(message, code)
        stoppedBy ??= message
      }
    }
    /** The mark as it is on the phone now, if it still is. */
    const current = (f: UserFeature) => {
      const now = this.features.find((x) => x.id === f.id)
      return now && isMark(now) ? now : undefined
    }
    /** Still to go by itself: its kind kept, on the deployment named, and this mark not left out. */
    const keptStill = (f: UserFeature, crewKey: string | null | undefined) => {
      if (!run.auto) return true
      const kind = kindOf(f)
      const entry = kind ? this.snap.kept?.kept[kind] : undefined
      return !!kind && !!entry && this.isKept(kind) && !!crewKey && entry.crewKey === crewKey && !entry.except.includes(f.id)
    }
    const sharedHere = (f: UserFeature) => this.snap.records.some((r) => r.featureId === f.id && !r.refused && this.onThisDeployment(r))
    /**
     * The deployment this batch goes to, or null for none. For marks going by
     * themselves: a status() answer taken now (the person's own first batch
     * may use the one their confirm showed). For the person's own Share pinned
     * to the deployment their confirm showed (`crewKey`): that one only, and
     * before each later batch a status() answer taken then must still name it.
     */
    /** Why a pinned run stops before a batch, in plain words (to follow "N not tried: "). */
    let pinWhy: string | null = null
    const deployment = async (first: boolean): Promise<string | null | undefined> => {
      if (!run.auto) {
        if (run.crewKey === undefined) return this.key
        if (!first) {
          const st = await this.freshStatus()
          pinWhy = !st
            ? 'the crew app didn’t answer, so the rest weren’t sent.'
            : !st.canShare
              ? lowerFirstLetter(st.why ?? 'The crew app can’t share right now.')
              : st.crewKey !== run.crewKey
                ? ANOTHER_DEPLOYMENT
                : null
          if (pinWhy) return null
        }
        if (this.key !== run.crewKey) pinWhy = ANOTHER_DEPLOYMENT
        return this.key === run.crewKey ? run.crewKey : null
      }
      const st = first && run.person ? await this.status() : await this.freshStatus()
      return st && st.canShare && st.crewKey !== null && st.crewKey === this.statusKey ? st.crewKey : null
    }
    const batchSize = this.bridge.shareMany ? BATCH_MAX : 1
    /** The crew app answered `crew-changed`: the rest isn't for the deployment shown. */
    let movedAway = false
    let at = 0
    for (; at < features.length; at += batchSize) {
      why = ended()
      if (why) break
      let release!: () => void
      this.batchInFlight = new Promise<void>((done) => (release = done))
      try {
        const crewKey = await deployment(at === 0)
        // A kind kept shared, switched on by the person: its deployment changed after a batch, so the rest isn't for this one.
        const keptMoved =
          run.auto && run.person && run.kind !== undefined && !!crewKey && this.snap.kept?.kept[run.kind]?.crewKey !== crewKey ? KEPT_MOVED : null
        why =
          ended() ??
          (!run.auto && run.crewKey !== undefined && !crewKey
            ? (pinWhy ?? ANOTHER_DEPLOYMENT)
            : run.auto && run.person && !crewKey
              ? 'the crew app can’t share right now.'
              : keptMoved)
        if (why || (run.auto && !crewKey)) break
        // A write always names its deployment (§16.9 item 10): none named, nothing goes.
        if (!crewKey) {
          why = 'the crew app hasn’t said which deployment you’re on, so nothing was sent.'
          break
        }
        const chunk = features
          .slice(at, at + batchSize)
          .map(current)
          .filter((f): f is UserFeature => !!f && !sharedHere(f) && keptStill(f, crewKey) && this.takesType(markSymbol(f)))
        const now = new Date(this.now())
        const items: ShareItem[] = []
        const recs = new Map<string, { rec: ShareRecord; f: UserFeature }>()
        for (const f of chunk) {
          this.autoTried.set(f.id, this.fingerprintOf(f))
          const id = this.opts.newId()
          const built = buildMarkItem(f, id, now)
          if (!built.ok) {
            refusedNow(f, built.message)
            continue
          }
          const rec: ShareRecord = {
            id,
            featureId: f.id,
            kind: 'mark',
            symbol: markSymbol(f),
            sharedAt: this.now(),
            state: 'sending',
            fingerprint: this.fingerprintOf(f),
            crewKey,
            ...asNoted(built.item),
          }
          try {
            await this.putRecord(rec)
          } catch {
            refusedNow(f, 'The phone couldn’t keep a note of this share, so nothing was sent. It may be out of space.')
            continue
          }
          items.push(forDeployment(built.item, crewKey))
          recs.set(id, { rec, f })
        }
        // Just before it goes: anything deleted, stopped or switched off meanwhile is left out, and its note goes.
        // The pinned deployment against the one the page knows now, after the notes are kept: a mismatch sends nothing, and the notes go.
        const movedNow = !run.auto && run.crewKey !== undefined && this.key !== run.crewKey
        for (const [id, { f }] of [...recs]) {
          const endedNow = ended() ?? (movedNow ? ANOTHER_DEPLOYMENT : null)
          if (endedNow && current(f)) {
            notTried++
            why ??= endedNow
          }
          // The person's own switch-on, its deployment moved while the notes were kept: not sent, and said (one they left out isn't).
          const kind = kindOf(f)
          const entry = kind ? this.snap.kept?.kept[kind] : undefined
          if (!endedNow && run.person && current(f) && !keptStill(f, crewKey) && !entry?.except.includes(f.id)) {
            notTried++
            why ??= KEPT_MOVED
          }
          if (endedNow || !current(f) || !keptStill(f, crewKey)) {
            // Not sent: not counted as tried either, so it goes once the page is on its deployment again.
            this.autoTried.delete(f.id)
            recs.delete(id)
            items.splice(
              items.findIndex((i) => i.id === id),
              1,
            )
            await this.dropRecord(id, false)
          }
        }
        if (!items.length) continue
        for (const id of recs.keys()) {
          this.sharing.add(id)
          this.setBusy(id, true)
        }
        try {
          if (this.bridge.shareMany) {
            const answers = await this.bridge.shareMany(items)
            // Taken on the deployment the batch named, whatever the page knows by the time the answer comes.
            const key = crewKey
            for (const answer of answers) {
              const { rec, f } = recs.get(answer.id)!
              if ('state' in answer) {
                // Stored (not only queued): the wait after passing refusals starts again from the shortest.
                if (answer.state === 'sent') this.passingTries = 0
                else this.queuedBefore.add(answer.id)
                await this.putRecord({ ...rec, state: answer.state, ...(key ? { crewKey: key } : {}) }).catch(() => {})
                if (answer.state === 'sent') out.taken++
                else out.waiting++
              } else if ('refused' in answer) {
                await this.dropRecord(rec.id, false)
                // The crew app's own words (a refusal of the join's, cleaned in bridge.ts), and for "full" the way out.
                const appWords = answer.refused.message
                const words = answer.refused.code === 'full' ? `${appWords} ${FULL_WAY_OUT_MARKS}` : appWords
                refusedNow(f, words, answer.refused.code)
              } else out.notConfirmed++
            }
          } else {
            // A script without shareMany: the same item through share(), one at a time.
            const [{ rec, f }] = [...recs.values()]
            try {
              const answer = await this.bridge.share(items[0])
              if (answer.state === 'sent') this.passingTries = 0
              else this.queuedBefore.add(answer.id)
              const key = crewKey
              await this.putRecord({ ...rec, state: answer.state, ...(key ? { crewKey: key } : {}) }).catch(() => {})
              if (answer.state === 'sent') out.taken++
              else out.waiting++
            } catch (err) {
              const problem = crewProblem(err)
              if (!wasRefused(problem)) out.notConfirmed++
              else if (problem === 'crew-changed') {
                // As for a batch (below): nothing taken, nothing more sent, nothing tried again by itself.
                await this.dropRecord(rec.id, false)
                this.autoTried.delete(f.id)
                this.changeSeq++
                movedAway = true
                if (run.person || !run.auto) why ??= run.auto ? KEPT_MOVED : ANOTHER_DEPLOYMENT
              } else {
                await this.dropRecord(rec.id, false)
                const message = (err as Error).message
                refusedNow(f, problem === 'full' ? `${message} ${FULL_WAY_OUT_MARKS}` : message, problem)
              }
            }
          }
        } catch (err) {
          const problem = crewProblem(err)
          if (problem === 'crew-changed') {
            // Another deployment now (§16.9 item 10): none of it was taken, and nothing more goes to the one shown. Not a hold:
            // nothing is tried again by itself; a kind kept shared reads as ended for that deployment, as on any change, and
            // these go once the page is on it again (not counted as tried).
            for (const { rec, f } of recs.values()) {
              await this.dropRecord(rec.id, false)
              this.autoTried.delete(f.id)
            }
            this.changeSeq++
            movedAway = true
            if (run.person || !run.auto) why ??= run.auto ? KEPT_MOVED : ANOTHER_DEPLOYMENT
          } else if (wasRefused(problem)) {
            // The whole call refused: none of it was taken.
            for (const { rec, f } of recs.values()) {
              await this.dropRecord(rec.id, false)
              refusedNow(f, (err as Error).message, problem)
            }
          } else out.notConfirmed += recs.size
        } finally {
          for (const id of recs.keys()) {
            this.sharing.delete(id)
            this.setBusy(id, false)
          }
          this.takeOffReplaced()
          this.statusPacer.ask()
          this.waitingPacer.ask()
          if (this.wantsList()) this.listPacer.ask()
        }
      } finally {
        this.batchInFlight = null
        release()
      }
      if (movedAway) break
    }
    // Ended part way: those never tried are counted and said, never dropped without a word.
    notTried += Math.max(0, features.length - at)
    if (notTried && why) {
      out.ok = false
      out.notTried = notTried
      out.notTriedWhy = why
      out.message ??= why
    }
    return out
  }

  /** A status() answer asked for now (at its pace), for what goes by itself. None: it goes once one comes. */
  private async freshStatus(): Promise<CrewStatus | null> {
    await this.statusPacer.next()
    const st = this.snap.statusProblem ? null : this.snap.status
    if (!st) this.autoNeedsStatus = true
    return st
  }

  /** Nothing more goes by itself until this is lifted: the crew app's words, and its code (a passing one lifts by itself). */
  private hold(message: string, code: string): void {
    // One try is one hold, however many items of it were refused.
    const already = !!this.snap.keptHeld && this.heldCode === code
    this.heldCode = code
    this.set({ keptHeld: message })
    if (code === 'unavailable' && !already) {
      // Passing: tried again by itself after a wait that grows each time in a row (30 s, 1 min, 2 min, … up to 15 min).
      this.passingTries++
      this.scheduleRetry()
    }
  }

  /** The next look at a passing hold, after the wait for the tries so far (up to HOLD_WAIT_MAX_MS): one timer, asking status() once. */
  private scheduleRetry(): void {
    const wait = Math.min(HOLD_WAIT_MIN_MS * 2 ** (Math.max(1, this.passingTries) - 1), HOLD_WAIT_MAX_MS)
    this.retryAt = this.now() + wait
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.retryAsked = true
      this.statusPacer.ask()
    }, wait)
  }

  /**
   * What closing a changed mark's sheet will do with its new version: go
   * (`go`), wait until the crew app can share (`wait`, with why), or never go
   * by itself (`never`, with why: a type that can't be shared, a stop the
   * person asked for, another deployment). A retyped danger tree is `never`
   * with no words: its sheet says that itself.
   */
  editOutcome(feature: UserFeature, rec: ShareRecord): { will: 'go' } | { will: 'wait' | 'never'; why: string } {
    if (retypedStaying(rec, feature)) return { will: 'never', why: '' }
    if (rec.stopAsked) return { will: 'never', why: 'You asked to stop sharing it.' }
    if (!this.onThisDeployment(rec)) return { will: 'never', why: 'It was shared on another deployment.' }
    const problem = this.problemOf(feature)
    if (problem) return { will: 'never', why: problem }
    const pause = this.autoPause()
    if (pause) return { will: 'wait', why: pause }
    return { will: 'go' }
  }

  /** Lift a hold: shares refused for it are tried again; the rest stay said. */
  private liftHold(): void {
    const refused = new Map(this.snap.autoRefused)
    for (const [id, code] of [...this.refusedCode]) {
      if (code !== this.heldCode && code !== 'unavailable') continue
      refused.delete(id)
      this.autoTried.delete(id)
      this.refusedCode.delete(id)
    }
    this.heldCode = null
    this.retryAsked = false
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.set({ keptHeld: null, autoRefused: refused })
    this.runAuto()
  }

  /** "Try again" after a hold (room made, signal back): what is kept shared goes on now, and the wait starts again from the shortest. */
  resumeKept(): void {
    this.passingTries = 0
    this.retryAt = null
    if (this.snap.keptHeld) this.liftHold()
  }

  /**
   * Why nothing of a kind kept shared goes by itself just now, in plain
   * words (to follow "none goes now: "); null while it goes.
   */
  keptPause(): string | null {
    if (!this.anyKept()) return null
    return this.autoPause()
  }

  /** Why nothing of this kept kind goes by itself just now (its type not taken by the crew app, or keptPause()); null while it goes. */
  keptPauseFor(kind: string): string | null {
    if (isMarkKind(kind) && !this.takesType(kindSymbol(kind)))
      return this.noTypeList ? 'the crew app on this phone hasn’t said which kinds of mark it takes.' : `the crew app on this phone doesn’t take ${kindWords(kind)} now.`
    return this.keptPause()
  }

  /** Why nothing goes by itself just now (a kind kept, a change followed), in plain words; null while it may. */
  private autoPause(): string | null {
    if (this.snap.keptHeld) return this.snap.keptHeld
    if (this.snap.recordsUnreadable || !this.recordsRead) return 'the phone can’t read what you’ve shared just now.'
    const st = this.snap.status
    if (!st || this.snap.statusProblem) return 'the crew app isn’t answering just now.'
    if (!st.canShare) return st.why ?? 'the crew app can’t share right now.'
    return null
  }

  /**
   * Stop sharing all of a kind: switched off (none shared by itself any more),
   * and every share of it stopped. A kind that stays (danger trees) is only
   * switched off: those already shared stay with the crew, where anyone can
   * mark one safe and the maker can take one off (`stayed` says how many).
   */
  async stopKind(kind: string): Promise<{
    stopped: number
    waiting: number
    notConfirmed: number
    stayed: number
    stayedPending?: number
    heldByTree?: number
    /** Danger trees of these marks left with the crew below the version stopped (never asked), as their notes say. */
    treesKept?: number
    treesKeptPending?: number
    /** Marks whose every version asked answered `gone`: not shared any more, never said stopped by this. */
    gone?: number
    unsaved?: boolean
    elsewhere: number
  }> {
    // Any run sharing this kind ends before its next batch.
    this.kindGen.set(kind, (this.kindGen.get(kind) ?? 0) + 1)
    const kept = this.snap.kept
    let unsaved = false
    if (isMarkKind(kind) && kept?.kept[kind]) {
      const { [kind]: _gone, ...rest } = kept.kept
      void _gone
      unsaved = !(await this.writeKept({ ...kept, kept: rest }, true))
    }
    // A batch on its way: its answer first, so what it took is stopped too.
    while (this.batchInFlight) await this.batchInFlight.catch(() => {})
    let stopped = 0
    let waiting = 0
    let notConfirmed = 0
    const all = this.recordsOfKind(kind)
    // Counted per mark (or track), never per version.
    const elsewhere = new Set(all.filter((r) => !this.onThisDeployment(r) && isLive(r)).map((r) => r.featureId || r.id)).size
    const said = { ...(unsaved ? { unsaved: true } : {}), elsewhere }
    if (isMarkKind(kind)) {
      // Per mark, by its newest version handed over: a danger tree stays (switching its kind off stops new ones only); the rest stop, every version.
      const out: {
        stopped: number
        waiting: number
        notConfirmed: number
        stayed: number
        stayedPending: number
        heldByTree?: number
        treesKept?: number
        treesKeptPending?: number
        gone?: number
      } = {
        stopped: 0,
        waiting: 0,
        notConfirmed: 0,
        stayed: 0,
        stayedPending: 0,
      }
      for (const featureId of new Set(all.filter((r) => this.onThisDeployment(r) && !r.refused).map((r) => r.featureId))) {
        if (this.stopped) break
        if (this.markStays(featureId)) {
          this.countStays(featureId, out)
          continue
        }
        if (isStayingType(kindSymbol(kind))) continue
        const trees = await this.countStop(featureId, out)
        if (trees.kept) out.treesKept = (out.treesKept ?? 0) + trees.kept
        if (trees.pending) out.treesKeptPending = (out.treesKeptPending ?? 0) + trees.pending
      }
      return { ...out, ...said }
    }
    for (const rec of all.filter((r) => this.onThisDeployment(r))) {
      if (rec.refused) continue
      if (this.stopped) break
      if (rec.state === 'removing') {
        waiting++
        continue
      }
      const out = await this.stopSharing(rec.id)
      if (out.ok && out.removed) stopped++
      else if (out.ok) waiting++
      else notConfirmed++
    }
    return { stopped, waiting, notConfirmed, stayed: 0, ...said }
  }

  /**
   * Every version of this mark on the deployment shown is no longer shared
   * (`nothing-to-replace`, or a Stop confirmed): their notes go. `but` is
   * one whose note goes its own way.
   */
  private async dropVersionsOf(featureId: string, but?: string, of?: string): Promise<void> {
    // Of the share `of` names (a version and every version linked to it), when it names one; a separate share of the same
    // pin (the crew's tree beside it) keeps its note.
    const pin = this.pinNotes(featureId)
    const share = of ? new Set((sharesOf(pin, pin).find((g) => g.some((r) => r.id === of)) ?? []).map((r) => r.id)) : null
    for (const r of this.snap.records.filter(
      (x) => x.featureId === featureId && x.id !== but && recordIsMark(x) && this.onThisDeployment(x) && (!share || share.has(x.id)),
    )) {
      this.removedAt.set(r.id, this.epoch + 1)
      await this.dropRecord(r.id)
    }
  }

  /**
   * A danger tree of the same pin newer than this note and outside its own share (by `replaces`, both notes naming the same
   * deployment, or both none: a link to a note of another deployment, or one naming none, isn't taken as proof): in any state
   * but refused or already on its way off (stored, or on its way, or not confirmed: the crew app may have it), on the same
   * deployment or one not known to be another (either note naming none). Then a remove() of this note could take that tree off.
   */
  private newerTreeBeside(note: ShareRecord): boolean {
    const pin = this.snap.records.filter((r) => r.featureId === note.featureId && recordIsMark(r))
    const share = new Set((sharesOf(pin, pin).find((g) => g.some((r) => r.id === note.id)) ?? [note]).map((r) => r.id))
    return pin.some(
      (r) =>
        !(share.has(r.id) && r.crewKey === note.crewKey) &&
        isStayingType(r.symbol) &&
        !r.refused &&
        r.state !== 'removing' &&
        r.sharedAt > note.sharedAt &&
        (!r.crewKey || !note.crewKey || r.crewKey === note.crewKey),
    )
  }

  /**
   * What a newer danger tree beside this note (newerTreeBeside) makes of a Stop of it: nothing (`free`); the note held back
   * (`held`); or, when a fresh, whole list from the server for its deployment, asked after the note last changed, doesn't
   * carry the note at all, `not-there`: the crew has nothing under its id, so nothing is asked and the note goes.
   */
  private treeHold(note: ShareRecord): TreeHold {
    if (!this.newerTreeBeside(note)) return 'free'
    if (note.crewKey && note.state === 'sent' && this.carriedNow(note.id, note.crewKey) === false) return 'not-there'
    return 'held'
  }

  /** Is anything of this pin other than the share of `id` still shared on the deployment shown (live, or not confirmed)? */
  sharedBeside(featureId: string, id: string): boolean {
    const pin = this.pinNotes(featureId)
    const share = new Set((sharesOf(pin, pin).find((g) => g.some((r) => r.id === id)) ?? []).map((r) => r.id))
    return pin.some((r) => !share.has(r.id) && !r.refused && (r.state === 'sent' || r.state === 'waiting' || r.state === 'sending' || r.state === 'stopping'))
  }

  /** Every mark note of this pin on the deployment shown, refused ones included (they link versions into one share). */
  private pinNotes(featureId: string): ShareRecord[] {
    return this.snap.records.filter((r) => r.featureId === featureId && recordIsMark(r) && this.onThisDeployment(r))
  }

  /** A shared danger tree whose pin now has another type here. */
  private retypedNote(r: ShareRecord): boolean {
    return retypedStaying(r, r.featureId ? this.features.find((x) => x.id === r.featureId) : undefined)
  }

  /** Shared on the deployment shown now (or one not known: a note from before notes said, or no deployment named yet). */
  private onThisDeployment(r: ShareRecord): boolean {
    return !r.crewKey || this.key === undefined || r.crewKey === this.key
  }

  /**
   * These marks were deleted from the person's map: their shares stop too (a
   * mark says something is there; deleted, it no longer does), but for a
   * type that stays (danger trees), which stays with the crew (anyone on it
   * can mark it safe; its maker can take it off on purpose): `stayed`.
   * Tracks aren't touched: the crew keeps a deleted track until it is
   * stopped. What each came to, for the words (words.ts, deletedMarkWords).
   */
  async deleted(
    featureIds: Iterable<string>,
  ): Promise<{ stopped: number; waiting: number; notConfirmed: number; stayed: number; stayedPending: number; heldByTree?: number; gone?: number }> {
    const ids = new Set(featureIds)
    // heldByTree only when some share was held back, gone only when some answered only `gone` (countStop).
    const out: { stopped: number; waiting: number; notConfirmed: number; stayed: number; stayedPending: number; heldByTree?: number; gone?: number } = {
      stopped: 0,
      waiting: 0,
      notConfirmed: 0,
      stayed: 0,
      stayedPending: 0,
    }
    const mine = this.snap.records.filter((r) => recordIsMark(r) && ids.has(r.featureId) && !r.refused)
    // Per mark, decided by its newest version handed over (sent or not): a danger tree stays; anything else stops, every version (one call).
    for (const featureId of new Set(mine.filter((r) => this.onThisDeployment(r)).map((r) => r.featureId))) {
      if (this.stopped) break
      if (this.markStays(featureId)) {
        this.countStays(featureId, out)
        continue
      }
      // Its danger tree below the version stopped (older notes) stays with the crew too, and is said so.
      const trees = await this.countStop(featureId, out)
      out.stayed += trees.kept
      out.stayedPending += trees.pending
      // A danger tree's share beside the one stopped stays with the crew, and is said so.
      const here = mine.filter((r) => r.featureId === featureId && this.onThisDeployment(r))
      for (const g of sharesOf(here, this.pinNotes(featureId)))
        if (isStayingType(g[0].symbol)) {
          if (g[0].state === 'sent') out.stayed++
          else if (isLive(g[0])) out.stayedPending++
        }
    }
    // Shared on another deployment: per mark there too, by its newest version there; one by one (gone proves nothing there).
    const elsewhere = new Map<string, ShareRecord[]>()
    for (const r of mine.filter((x) => !this.onThisDeployment(x))) elsewhere.set(`${r.featureId} ${r.crewKey}`, [...(elsewhere.get(`${r.featureId} ${r.crewKey}`) ?? []), r])
    for (const versions of elsewhere.values()) {
      if (this.stopped) break
      const newest = [...versions].sort((a, b) => b.sharedAt - a.sharedAt)[0]
      if (isStayingType(newest.symbol)) {
        // Each danger tree's share that stays, counted (a pin can hold two).
        const links = this.snap.records.filter((r) => r.featureId === newest.featureId && recordIsMark(r) && r.crewKey === newest.crewKey)
        for (const g of sharesOf(versions, links))
          if (isStayingType(g[0].symbol)) {
            if (g[0].state === 'sent') out.stayed++
            else if (isLive(g[0])) out.stayedPending++
          }
        continue
      }
      let one: StopOutcome = { ok: true, removed: true }
      // As here (stopMark): the newest isn't a type that stays, so a share of it whose newest version is (the crew's tree)
      // stays with the crew, and is said so.
      const shares = sharesOf(
        versions,
        this.snap.records.filter((r) => r.featureId === versions[0].featureId && recordIsMark(r) && r.crewKey === versions[0].crewKey),
      )
      for (const g of shares.filter((x) => isStayingType(x[0].symbol))) {
        if (g[0].state === 'sent') out.stayed++
        else if (isLive(g[0])) out.stayedPending++
      }
      // Each share apart; one held back by a newer danger tree (newerTreeBeside) is said as such, not as "stop it again".
      let held = 0
      let asked = 0
      for (const g of shares.filter((x) => !isStayingType(x[0].symbol))) {
        let heldHere = false
        for (const r of g) {
          // Never a danger tree's version below it (older notes), as here (stopMark): it stays, and is said so, unless a
          // version above it known stored took its place.
          if (isStayingType(r.symbol)) {
            if (!g.some((o) => o.sharedAt > r.sharedAt && o.state === 'sent')) {
              if (r.state === 'sent') out.stayed++
              else if (isLive(r)) out.stayedPending++
            }
            break
          }
          const each = await this.stopSharing(r.id)
          if (!each.ok && each.code === 'tree-stays') heldHere = true
          else if (!each.ok) one = each
          else if (!each.removed && one.ok) one = each
        }
        if (heldHere) held++
        else asked++
      }
      if (held) out.heldByTree = (out.heldByTree ?? 0) + held
      if (!asked) continue
      if (one.ok && one.removed) out.stopped++
      else if (one.ok) out.waiting++
      else out.notConfirmed++
    }
    return out
  }

  /** The newest version of this mark handed over on the deployment shown, sent or not (not one refused). */
  private newestVersion(featureId: string): ShareRecord | undefined {
    return this.snap.records
      .filter((r) => r.featureId === featureId && recordIsMark(r) && !r.refused && this.onThisDeployment(r))
      .sort((a, b) => b.sharedAt - a.sharedAt)[0]
  }

  /** A mark stays with the crew when its newest version handed over is of a type that stays (a danger tree): per mark, never per note. */
  private markStays(featureId: string): boolean {
    const newest = this.newestVersion(featureId)
    return !!newest && isStayingType(newest.symbol)
  }

  /** A mark that stays: with the crew only if the crew app said it stored it; on its way otherwise. */
  private countStays(featureId: string, out: { stayed: number; stayedPending: number }): void {
    // Each share that stays, counted (a pin can hold two danger trees' shares).
    const here = this.pinNotes(featureId).filter((r) => !r.refused)
    for (const g of sharesOf(here, this.pinNotes(featureId)))
      if (isStayingType(g[0].symbol)) {
        if (g[0].state === 'sent') out.stayed++
        else if (isLive(g[0])) out.stayedPending++
      }
  }

  /**
   * Stop every version of this mark here (one call), counted once for the mark. What it gives back: its danger tree left with
   * the crew below the version stopped (stopMark: never asked), as its note says (`kept`), or perhaps on its way (`pending`).
   */
  private async countStop(
    featureId: string,
    out: { stopped: number; waiting: number; notConfirmed: number; heldByTree?: number; gone?: number },
  ): Promise<{ kept: number; pending: number }> {
    const versions = this.snap.records.filter((r) => r.featureId === featureId && recordIsMark(r) && !r.refused && this.onThisDeployment(r))
    if (versions.length && versions.every((r) => r.state === 'removing')) {
      out.waiting++
      return { kept: 0, pending: 0 }
    }
    const one = await this.stopMark(featureId, { byPerson: false })
    // A share held back because the pin's danger tree is with the crew (only the tree's own Stop takes it off): said apart.
    if (one.held) out.heldByTree = (out.heldByTree ?? 0) + one.held
    if (!one.ok && ((one.others ?? 1) > 0 || one.code === 'took-nothing')) out.notConfirmed++
    else if (one.waiting) out.waiting++
    // Only `gone`: it wasn't shared any more, never said stopped by this (§16.9 item 6).
    else if (one.ok && one.gone) out.gone = (out.gone ?? 0) + 1
    else if (one.ok || one.removed) out.stopped++
    return { kept: one.kept ?? 0, pending: one.keptPending ?? 0 }
  }


  /** Has this thing a share note (shared, or being stopped)? Then its sheet shows how it stands, whatever the script takes now. */
  hasShareOf(featureId: string): boolean {
    return this.snap.records.some((r) => r.featureId === featureId)
  }

  /** Are any of these the person's shared marks (for the words before a delete)? */
  marksSharedOf(featureIds: Iterable<string>): number {
    const ids = new Set(featureIds)
    return this.snap.records.filter((r) => recordIsMark(r) && ids.has(r.featureId) && r.state !== 'removing' && !r.refused).length
  }

  /** Run the rules that share by themselves, one at a time: once more if asked meanwhile. */
  private runAuto(): void {
    if (this.stopped) return
    if (this.autoRunning) {
      this.autoAgain = true
      return
    }
    void this.autoRound()
  }

  private async autoRound(): Promise<void> {
    if (this.autoRunning) {
      this.autoAgain = true
      return
    }
    this.autoRunning = true
    try {
      do {
        this.autoAgain = false
        await this.followEdits()
        await this.keepShared()
      } while (this.autoAgain && !this.stopped)
    } finally {
      this.autoRunning = false
    }
  }

  /** Shared by the page itself: allowed only when everything it needs to know is known. */
  private autoAllowed(): boolean {
    return (
      !this.stopped &&
      this.takesMarks &&
      this.recordsRead &&
      !this.snap.recordsUnreadable &&
      !this.snap.keptUnreadable &&
      this.snap.status?.canShare === true &&
      !this.snap.keptHeld
    )
  }

  /** A share the page made by itself that the crew app refused: said on the mark, never sent again in this version. */
  private autoRefusedNow(f: UserFeature, out: Extract<ShareOutcome, { ok: false }>): void {
    const refused = new Map(this.snap.autoRefused)
    refused.set(f.id, out.message)
    this.set({ autoRefused: refused })
    if (out.code) this.refusedCode.set(f.id, out.code)
    // Refused for all, not for this one: nothing more is shared by itself until something changes.
    if (out.code && FOR_ALL.includes(out.code)) this.hold(out.message, out.code)
  }

  /** The marks the rule would share now (kinds.ts, keptShared). */
  private keptTodo(): UserFeature[] {
    if (!this.snap.kept) return []
    return keptShared({
      keepSharingNew: this.keepSharingNew,
      crewKey: this.statusKey,
      settings: this.snap.kept,
      features: this.features,
      // Shared on another deployment isn't shared on this one; a danger tree given another type here stays as it is.
      records: this.snap.records.filter((r) => this.onThisDeployment(r) || this.retypedNote(r)),
      open: this.open,
      problem: (f) => this.problemOf(f),
      tried: this.autoTried,
      fingerprint: (f) => this.fingerprintOf(f),
    })
  }

  /** The rule: each mark of a kind kept shared on this deployment that isn't shared yet, in the order made, in batches. */
  private async keepShared(): Promise<void> {
    if (!this.autoAllowed()) return
    const todo = this.keptTodo().sort((a, b) => a.createdAt - b.createdAt)
    if (todo.length) await this.shareBatch(todo, { auto: true })
  }

  /**
   * A shared mark changed: once its sheet is closed, the crew gets it as it
   * is now, as a new version naming the newest version handed over, sent or
   * not (`replaces`); the crew app swaps out whichever version is live as it
   * stores it. Never a take-back: the crew has exactly one version, never
   * two, never none (§16.9).
   */
  private async followEdits(): Promise<void> {
    if (!this.autoAllowed()) return
    // The newest version of each mark handed to the crew app on this deployment, sent or not (read once: this runs on every change, a letter typed included).
    const newestOf = new Map<string, ShareRecord>()
    for (const r of this.snap.records) {
      if (!r.featureId || r.refused || !recordIsMark(r) || !this.onThisDeployment(r)) continue
      const had = newestOf.get(r.featureId)
      if (!had || r.sharedAt > had.sharedAt) newestOf.set(r.featureId, r)
    }
    if (!newestOf.size) return
    let asked: CrewStatus | null | undefined
    for (const f of this.features) {
      if (!newestOf.has(f.id) || !isMark(f) || this.open.has(f.id)) continue
      const newest = this.snap.records.find((r) => r.id === newestOf.get(f.id)!.id)
      // Being stopped (or gone): nothing of it goes by itself.
      if (!newest || !isLive(newest) || this.snap.busy.has(newest.id) || this.sharing.has(newest.id)) continue
      const now = this.fingerprintOf(f)
      if (newest.fingerprint === now || this.autoTried.get(f.id) === now || this.problemOf(f)) continue
      // A shared danger tree given another type here: the crew's tree is left as it is (marked safe or taken off for the crew, on purpose).
      if (retypedStaying(newest, f)) continue
      // The person asked to stop it: nothing of it goes again by itself.
      if (newest.stopAsked) continue
      // Shared on another deployment than the one shown: nothing goes by itself.
      if (!newest.crewKey || newest.crewKey !== this.statusKey) continue
      if (!this.autoAllowed()) return
      // A status() answer asked for in this round, before the first edit goes; each edit then on the deployment last named.
      asked ??= await this.freshStatus()
      if (!asked?.canShare || this.statusKey !== newest.crewKey || !this.autoAllowed()) continue
      if (!this.features.some((x) => x.id === f.id) || this.open.has(f.id)) continue
      this.autoTried.set(f.id, now)
      // No take-back: the new version names the newest one handed over, sent or not, and the crew app swaps out
      // whichever version is live as it stores it. The crew has exactly one version, never two, never none (§16.9).
      const out = await this.share(f, undefined, newest.id)
      // Another deployment now (§16.9 item 10): not said refused; it follows once the page is on its deployment again.
      if (!out.ok && out.code === 'crew-changed') {
        this.autoTried.delete(f.id)
        break
      }
      if (!out.ok) {
        this.autoRefusedNow(f, out)
        continue
      }
      if (this.snap.autoRefused.has(f.id)) {
        const refused = new Map(this.snap.autoRefused)
        refused.delete(f.id)
        this.set({ autoRefused: refused })
      }
    }
  }

}

/**
 * The pages of one unbroken run as one list: the items of every page in
 * order (an id twice counts as unreadable), from the oldest page's time; cut
 * when the run stopped at LIST_RUN_MAX with more to come. Whole (nothing
 * skipped, nothing cut) only when every page was.
 */
function joinPages(pages: readonly CrewList[], cut: boolean, asked: ListAsk): CrewList {
  const items: CrewListItem[] = []
  const at = new Map<string, number>()
  let skipped = cut ? 1 : 0
  let cutCount = cut ? 1 : 0
  for (const page of pages) {
    skipped += page.skipped
    cutCount += page.cut
    for (const item of page.items) {
      const was = at.get(item.id)
      if (was !== undefined) {
        // The same id twice in one run (it changed between pages): a danger tree reads danger over safe; otherwise the first stands.
        if (items[was].condition?.state === 'safe' && item.condition?.state === 'danger') items[was] = item
        continue
      }
      at.set(item.id, items.length)
      items.push(item)
    }
  }
  // A mark moved during the run can come twice: the old version, and later its new one naming it in `replaces`. The newer is kept.
  const replaced = new Set(items.map((i) => i.replaces).filter((r): r is string => !!r))
  if (replaced.size) for (let i = items.length - 1; i >= 0; i--) if (replaced.has(items[i].id)) items.splice(i, 1)
  const times = pages.map((p) => p.asOf).filter((t): t is number => t !== null)
  return {
    asOf: times.length === pages.length ? Math.min(...times) : null,
    fromServer: pages.every((p) => p.fromServer),
    crewKey: pages[0].crewKey,
    items,
    skipped,
    cut: cutCount,
    asked,
  }
}

/**
 * Is run `a` newer than run `b`? Of the two, the one asked later is, when it
 * is from the server (whatever the times say); when it is a kept copy, only
 * with a later `asOf` than the other's, or, with no times to tell, when the
 * other is a kept copy too.
 */
/** What newerRun() needs of a run. */
type RunStamp = Pick<CrewList, 'runSeq' | 'fromServer' | 'asOf'>

function newerRun(a: RunStamp, b: RunStamp): boolean {
  const aLater = (a.runSeq ?? 0) > (b.runSeq ?? 0)
  const [later, earlier] = aLater ? [a, b] : [b, a]
  const laterWins = later.fromServer
    ? true
    : later.asOf !== null && earlier.asOf !== null && later.asOf !== earlier.asOf
      ? later.asOf > earlier.asOf
      : // A kept copy with no time never beats a run with one, nor one from the server.
        !earlier.fromServer && !(later.asOf === null && earlier.asOf !== null)
  return laterWins === aLater
}

/**
 * A pin's notes as shares, each newest first: one share is a note and every version linked to it by `replaces`, directly
 * or through others (§16.9: the crew app keeps such versions as one mark, its newest live); notes not linked are
 * separate shares (a danger tree given another type here and shared again is two).
 */
/** What a mark's note keeps of the item first sent under its id, so a Try again sends the same (ShareRecord's madeAt, point). */
function asNoted(item: { kind: string; madeAt: string; geojson?: unknown }): Pick<ShareRecord, 'madeAt' | 'point'> {
  if (item.kind !== 'mark') return {}
  const at = (item.geojson as { geometry?: { type?: string; coordinates?: unknown } } | undefined)?.geometry
  const point =
    item.kind === 'mark' && at?.type === 'Point' && Array.isArray(at.coordinates) && at.coordinates.length >= 2
      ? ([Number(at.coordinates[0]), Number(at.coordinates[1])] as [number, number])
      : undefined
  return { madeAt: item.madeAt, ...(point && point.every(Number.isFinite) ? { point } : {}) }
}

function sharesOf(notes: readonly ShareRecord[], links: readonly ShareRecord[] = notes): ShareRecord[][] {
  // Linked through every note given in `links` (a refused version in the middle still joins the ones on either side).
  const all = [...notes, ...links]
  const held = new Set(all.map((r) => r.id))
  const parent = new Map(all.map((r) => [r.id, r.id]))
  const root = (id: string): string => {
    let at = id
    while (parent.get(at) !== at) at = parent.get(at)!
    return at
  }
  for (const r of all) if (r.replaces && held.has(r.replaces)) parent.set(root(r.id), root(r.replaces))
  const groups = new Map<string, ShareRecord[]>()
  for (const r of new Map(notes.map((n) => [n.id, n])).values()) groups.set(root(r.id), [...(groups.get(root(r.id)) ?? []), r])
  return [...groups.values()].map((g) => g.sort((a, b) => b.sharedAt - a.sharedAt))
}

/** Trees remembered as gone, at most (the oldest let go first); as many replaced versions not known as trees, apart. */
const MAX_TREES_GONE = 2_000

/** An earlier version named in `replaces`, remembered with the run that named it (a newer one keeps its place). */
function stampReplaced(gone: Map<string, RunStamp>, id: string, run: CrewList): void {
  const before = gone.get(id)
  if (before && !newerRun(run, before)) return
  gone.set(id, { runSeq: run.runSeq, fromServer: run.fromServer, asOf: run.asOf })
  while (gone.size > MAX_TREES_GONE) gone.delete(gone.keys().next().value!)
}

/** Did a run that asked `held` name everything one that asked `run` named? Naming nothing is naming all. */
function names(held: ListAsk | undefined, run: ListAsk | undefined): boolean {
  if (!held || (!held.kinds && !held.markTypes)) return true
  if (!run) return false
  const takes = (a: ListAsk, kind: string) => !a.kinds || a.kinds.includes(kind)
  if (held.kinds && (!run.kinds || run.kinds.some((k) => !held.kinds!.includes(k)))) return false
  if (!takes(run, 'mark')) return true
  if (!takes(held, 'mark')) return false
  if (!held.markTypes) return true
  return !!run.markTypes && run.markTypes.every((t) => held.markTypes!.includes(t))
}

const isDangerTree = (i: CrewListItem) => i.kind === 'mark' && i.symbol === 'danger-tree'

/** Runs of one deployment, as far as they tell: one that names none is taken as the same. */
function sameDeployment(a: CrewList, b: CrewList): boolean {
  return a.crewKey === null || b.crewKey === null || a.crewKey === b.crewKey
}

/** A danger trees' run that came whole in an ask: whether it took the place of the one held, and whether from the server. */
type DangerAnswer = { taken: boolean; fromServer: boolean }

/** Did a run that named `asked` ask for this mark type (any mark type, with `anyType`)? Naming nothing is asking for all. */
function askedFor(asked: ListAsk | undefined, type: string, anyType = false): boolean {
  if (!asked) return true
  if (asked.kinds && !asked.kinds.includes('mark')) return false
  return !asked.markTypes || (anyType ? asked.markTypes.length > 0 : asked.markTypes.includes(type))
}
