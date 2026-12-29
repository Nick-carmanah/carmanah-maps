/**
 * A shared danger tree's condition (docs/crew-app-handoff.md §16.9): anyone
 * on the crew the crew app allows can change it from a danger tree to a safe
 * tree, and back (Nick, 2026-12-29: "Instead of removing danger trees,
 * anybody can change it from a danger tree to a safe tree").
 *
 * The tree's item never changes. A change is an item of its own kind,
 * `"change"`, sent once under an id this page makes (a resend changes
 * nothing), naming the tree, the new state, and how long it waited on this
 * phone before going (`waitedMs`), so the crew app can tell which of two
 * changes made with no signal was made later. When that can't be told it
 * sends null, and then danger stands.
 *
 * What the crew sees is only what the crew app's list says, never this
 * page's own idea: a tree reads as safe only once the list says so. The one
 * thing this page shows ahead of the list is a change of its own back to
 * danger, on this phone only: wrong that way is the safe way to be wrong.
 *
 * Pure but for the person's own stored notes (ownerChangeStore).
 */
import { deleteCached, getKvGroup, setCached } from '../store'
import { cleanId, field, isRecord } from './untrusted'
import { isStayingType } from './mark-item'

export const CONDITIONS = ['danger', 'safe'] as const
export type Condition = (typeof CONDITIONS)[number]

/** Types whose shared marks have a condition the crew can change: those that stay. */
export const hasCondition = (type: string | undefined | null) => isStayingType(type)

/** One `share(item)` of kind "change". */
export interface CrewChangeItem {
  id: string
  kind: 'change'
  /** The tree's item id. */
  item: string
  state: Condition
  /** How long it waited on this phone before going, ms; null when that can't be known (then danger stands). */
  waitedMs: number | null
}

/**
 * A change this person made, kept in their own database (crew-change/<id>):
 * while it is on its way, once it is stored until a list from the crew app
 * made after that says what the tree is now, and once refused until the
 * person has read why (Dismiss).
 */
export interface ChangeNote {
  id: string
  /** The tree's item id. */
  item: string
  to: Condition
  /** The phone's clock at the tap. */
  tappedAt: number
  /** The page's own steady count at the tap (performance.now()), good only within the page it was made on. */
  mono: number
  /** Which page made it (a new one each time the page opens). */
  page: string
  /**
   * sending: handed over, not confirmed (no answer, or none yet): it may or
   *          may not have gone.
   * waiting: the crew app holds it, to send when it has signal.
   * stored:  the crew app says the server has it; kept until a list made
   *          after that, so a change back to danger never reads safe again
   *          from an older list.
   * refused: not made; the crew app's words, kept until the person dismisses them.
   * unsure:  the crew app held it and holds it no more, or a take-back was
   *          answered `gone`, without ever answering `sent`: it may have
   *          gone, or not; the list asked after says.
   * overruled: stored (or unsure), but a list asked after says the tree is
   *          otherwise (`sent` means stored, never "this is the tree now"):
   *          said plainly until the person dismisses it.
   */
  state: 'sending' | 'waiting' | 'stored' | 'refused' | 'overruled' | 'unsure'
  /** Overruled while never confirmed stored (it was unsure): the words say it may not have reached the crew app. */
  unconfirmed?: boolean
  /** The crew app's code and words, for a refused one. */
  refused?: { code: string; message: string }
  /** When it was stored (the phone's clock), and on which page. */
  storedAt?: number
  storedPage?: string
  /** The deployment the tree was shown on when the change was made (the list's crewKey). */
  crewKey?: string
  /** A try got no answer: it may have gone, so a later refusal of a Try again doesn't prove it didn't. */
  unanswered?: boolean
}

/** Most a change may say it waited: a week. Past that the page can't stand behind the number. */
export const WAITED_MAX_MS = 7 * 24 * 3600_000
/** How far the page's steady count and the phone's clock may disagree before the number isn't trusted: flat, whatever the time waited. */
export const WAITED_TOLERANCE_MS = 2_000

/**
 * How long this change waited on the phone before the page handed it to the
 * crew app's script, only when the page can stand behind the number: on the
 * page it was made on, with the page's own steady count and the phone's clock
 * agreeing within a flat WAITED_TOLERANCE_MS (a steady count can stop while
 * a phone sleeps, a clock can be set), never negative, at most a week; and
 * then the larger of the two, so a change never claims to be newer than it
 * is. Otherwise null, after a reopen too: not known. The time it then spends
 * in the script's own queue is the script's to add.
 */
export function waitedFor(note: Pick<ChangeNote, 'tappedAt' | 'mono' | 'page'>, now: { page: string; mono: number; clock: number }): number | null {
  if (note.page !== now.page) return null
  const bySteady = now.mono - note.mono
  const byClock = now.clock - note.tappedAt
  if (!Number.isFinite(bySteady) || !Number.isFinite(byClock) || bySteady < 0 || byClock < 0) return null
  if (Math.abs(bySteady - byClock) > WAITED_TOLERANCE_MS) return null
  const waited = Math.max(bySteady, byClock)
  if (waited > WAITED_MAX_MS) return null
  return Math.round(waited)
}

/** The item to send for this change, now. */
export function changeItem(note: ChangeNote, now: { page: string; mono: number; clock: number }): CrewChangeItem {
  return { id: note.id, kind: 'change', item: note.item, state: note.to, waitedMs: waitedFor(note, now) }
}

export const CHANGES_KEY = 'crew-change'
const changeKey = (id: string) => `${CHANGES_KEY}/${id}`

/** A stored note, or null if it isn't one (a damaged one is never trusted). */
export function readChangeNote(raw: unknown): ChangeNote | null {
  if (!isRecord(raw)) return null
  const id = cleanId(field(raw, 'id'))
  const item = cleanId(field(raw, 'item'))
  const to = field(raw, 'to')
  const tappedAt = field(raw, 'tappedAt')
  const mono = field(raw, 'mono')
  const page = field(raw, 'page')
  const state = field(raw, 'state')
  if (!id || !item || !CONDITIONS.includes(to as Condition)) return null
  if (typeof tappedAt !== 'number' || !Number.isFinite(tappedAt) || typeof mono !== 'number' || !Number.isFinite(mono)) return null
  if (typeof page !== 'string' || !(state === 'sending' || state === 'waiting' || state === 'stored' || state === 'refused' || state === 'overruled' || state === 'unsure')) return null
  const refused = field(raw, 'refused')
  const code = cleanId(field(refused, 'code'))
  const message = field(refused, 'message')
  if (state === 'refused' && !(code && typeof message === 'string')) return null
  const storedAt = field(raw, 'storedAt')
  const storedPage = field(raw, 'storedPage')
  const crewKey = field(raw, 'crewKey')
  return {
    id,
    item,
    to: to as Condition,
    tappedAt,
    mono,
    page,
    state,
    ...(code && typeof message === 'string' ? { refused: { code, message: message.slice(0, 240) } } : {}),
    ...(typeof storedAt === 'number' && Number.isFinite(storedAt) ? { storedAt } : {}),
    ...(typeof storedPage === 'string' ? { storedPage } : {}),
    ...(typeof crewKey === 'string' && crewKey ? { crewKey: crewKey.slice(0, 200) } : {}),
    ...(field(raw, 'unanswered') === true ? { unanswered: true } : {}),
    ...(field(raw, 'unconfirmed') === true ? { unconfirmed: true } : {}),
  }
}

export interface ChangeStore {
  list(): Promise<ChangeNote[]>
  put(note: ChangeNote): Promise<void>
  drop(id: string): Promise<void>
}

/** The page owner's own (store.ts: their database, so they go with them). */
export const ownerChangeStore: ChangeStore = {
  async list() {
    const { items } = await getKvGroup(CHANGES_KEY)
    return items.map(readChangeNote).filter((n): n is ChangeNote => n !== null)
  },
  put: (note) => setCached(changeKey(note.id), { ...note }),
  drop: (id) => deleteCached(changeKey(id)),
}

export function memoryChangeStore(initial: ChangeNote[] = []): ChangeStore & { notes: Map<string, ChangeNote> } {
  const notes = new Map(initial.map((n) => [n.id, { ...n }]))
  return {
    notes,
    list: async () => [...notes.values()].map((n) => ({ ...n })),
    put: async (n) => void notes.set(n.id, { ...n }),
    drop: async (id) => void notes.delete(id),
  }
}
