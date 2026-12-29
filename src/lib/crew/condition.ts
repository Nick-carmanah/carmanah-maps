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

/** A change this person made, kept until the crew app has it stored, refused, or it is taken back. */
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
  /** sending: not confirmed (no answer yet); waiting: the crew app holds it to send. */
  state: 'sending' | 'waiting'
  /** Refused by the crew app after it held it: its words, until it is cleared. */
  refused?: { code: string; message: string }
}

/**
 * How long this change has waited on the phone, as well as the phone can
 * tell. On the page it was made on, the page's own steady count (no clock
 * involved). After the app was closed and opened again, the phone's clock
 * from the tap to now, when it hasn't gone back. Otherwise null: not known,
 * and the crew app lets danger stand.
 */
export function waitedFor(note: Pick<ChangeNote, 'tappedAt' | 'mono' | 'page'>, now: { page: string; mono: number; clock: number }): number | null {
  if (note.page === now.page) return Math.max(0, Math.round(now.mono - note.mono))
  const byClock = now.clock - note.tappedAt
  return Number.isFinite(byClock) && byClock >= 0 ? Math.round(byClock) : null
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
  if (typeof page !== 'string' || (state !== 'sending' && state !== 'waiting')) return null
  const refused = field(raw, 'refused')
  const code = cleanId(field(refused, 'code'))
  const message = field(refused, 'message')
  return {
    id,
    item,
    to: to as Condition,
    tappedAt,
    mono,
    page,
    state,
    ...(code && typeof message === 'string' ? { refused: { code, message: message.slice(0, 240) } } : {}),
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
