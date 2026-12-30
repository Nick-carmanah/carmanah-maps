/**
 * Which of this person's own tracks and marks they shared with the crew, and
 * under which ids: all the map page keeps about sharing (docs/owner-data.md),
 * with the kinds they keep shared (kinds.ts, `crew-kinds`).
 *
 * One record per share, in the person's own database (`kv`, key
 * `crew-share/<share id>`), so it goes with them when the crew app removes
 * them from the phone (carmanahMapsRemovePerson). Nothing of anyone else's
 * is ever stored: crew-mates' tracks are drawn from the crew app's answers
 * and kept in the page's memory only.
 */
import { deleteCached, getKvGroup, setCached } from '../store'
import { isSymbolKeyShaped } from '../symbol-set'
import { cleanId, field, isRecord, opaqueKey } from './untrusted'

export const SHARES_KEY = 'crew-share'

/**
 * sending:  not confirmed. Asked, with no answer yet (or none in time), or the
 *           app let go of it unsent; Try again sends the same id.
 * waiting:  the crew app has it, and sends it when it has signal.
 * sent:     confirmed: share() answered sent, or a fresh list from the server
 *           has it as sent.
 * removing: Stop asked and the crew app has the removal, to send when it has signal.
 * stopping: Stop asked and not confirmed (no answer, or the app let go of it
 *           unsent). The crew may still have it; Stop again.
 * A note goes only when remove() answered, or a fresh list from the server
 * lacks the share.
 */
export type ShareState = 'sending' | 'waiting' | 'sent' | 'removing' | 'stopping'
const STATES: readonly ShareState[] = ['sending', 'waiting', 'sent', 'removing', 'stopping']

export interface ShareRecord {
  /** The id the track or mark was shared under (a UUID this page made). */
  id: string
  /** The track or mark in My Data; '' for one shared from elsewhere whose removal is waiting. */
  featureId: string
  /** 'mark' for a mark; a note without it is a track's (every note before marks could be shared). */
  kind?: 'mark'
  /** A mark's type when it was shared (a symbol key, '' for a plain pin): its name in "Shared by you" once it is gone. */
  symbol?: string
  /** The phone's clock when Share was tapped. */
  sharedAt: number
  state: ShareState
  /** The track's line, or the mark as the crew sees it, when it was shared (trackFingerprint, markFingerprint). */
  fingerprint: string
  /** "Share this version": the share this one replaces, taken off once this one is sent. */
  replaces?: string
  /** The crew app refused it after it took it (waiting()'s outcome): its code and words, until remove(id) has cleared it. */
  refused?: { code: string; message: string }
  /**
   * The crew app's crewKey when it took the share: which deployment it was
   * shared on. Compared only, never read into; it goes with the person. A
   * note being stopped is let go for being absent from a list only when that
   * list is for this key, and never when the note has none.
   */
  crewKey?: string
  /**
   * The person tapped Stop on this mark: nothing of it goes again by itself
   * (a change followed, its kind kept shared), whatever the stop came to,
   * across a reopen too.
   */
  stopAsked?: boolean
  /**
   * A mark's `madeAt` and place as first sent (rounded as sent): a Try again sends the same item under the same id (§16.9
   * item 3), whatever the pin is now. A note kept before these were noted has neither; a track's note never has them.
   */
  madeAt?: string
  point?: [number, number]
}

/** An ISO UTC time with milliseconds and `Z`, as items carry. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export const shareKey = (id: string) => `${SHARES_KEY}/${id}`

/** A stored record, or null if it isn't one (a damaged record is left out, never trusted). */
export function readShareRecord(raw: unknown): ShareRecord | null {
  if (!isRecord(raw)) return null
  const id = cleanId(field(raw, 'id'))
  const featureId = field(raw, 'featureId')
  const sharedAt = field(raw, 'sharedAt')
  const state = field(raw, 'state')
  const fingerprint = field(raw, 'fingerprint')
  if (!id || typeof featureId !== 'string' || typeof sharedAt !== 'number' || !Number.isFinite(sharedAt)) return null
  if (!STATES.includes(state as ShareState) || typeof fingerprint !== 'string') return null
  const replaces = cleanId(field(raw, 'replaces'))
  const crewKey = opaqueKey(field(raw, 'crewKey'))
  const kind = field(raw, 'kind')
  if (kind !== undefined && kind !== 'mark') return null
  const symbol = field(raw, 'symbol')
  const refused = field(raw, 'refused')
  const refusedCode = cleanId(field(refused, 'code'))
  const refusedWords = field(refused, 'message')
  const madeAt = field(raw, 'madeAt')
  const point = field(raw, 'point')
  const pointOk = Array.isArray(point) && point.length === 2 && point.every((n) => typeof n === 'number' && Number.isFinite(n))
  return {
    ...(refusedCode && typeof refusedWords === 'string' ? { refused: { code: refusedCode, message: refusedWords.slice(0, 240) } } : {}),
    id,
    featureId,
    ...(kind === 'mark' ? { kind, symbol: typeof symbol === 'string' && (symbol === '' || isSymbolKeyShaped(symbol)) ? symbol : '' } : {}),
    sharedAt,
    state: state as ShareState,
    fingerprint,
    ...(replaces ? { replaces } : {}),
    ...(crewKey ? { crewKey } : {}),
    ...(field(raw, 'stopAsked') === true ? { stopAsked: true } : {}),
    ...(kind === 'mark' && typeof madeAt === 'string' && ISO_UTC.test(madeAt) && Number.isFinite(Date.parse(madeAt)) ? { madeAt } : {}),
    ...(kind === 'mark' && pointOk ? { point: [point[0] as number, point[1] as number] as [number, number] } : {}),
  }
}

export interface ShareStore {
  list(): Promise<ShareRecord[]>
  put(record: ShareRecord): Promise<void>
  drop(id: string): Promise<void>
}

/** The page owner's own records (store.ts: their database). */
export const ownerShareStore: ShareStore = {
  async list() {
    const { items } = await getKvGroup(SHARES_KEY)
    return items.map(readShareRecord).filter((r): r is ShareRecord => r !== null)
  },
  put: (record) => setCached(shareKey(record.id), { ...record }),
  drop: (id) => deleteCached(shareKey(id)),
}

/** For tests and for a page whose database can't be opened: records in memory only. */
export function memoryShareStore(initial: ShareRecord[] = []): ShareStore & { records: Map<string, ShareRecord> } {
  const records = new Map(initial.map((r) => [r.id, { ...r }]))
  return {
    records,
    list: async () => [...records.values()].map((r) => ({ ...r })),
    put: async (r) => void records.set(r.id, { ...r }),
    drop: async (id) => void records.delete(id),
  }
}
