/**
 * Which of this person's own tracks they shared with the crew, and under
 * which ids: all the map page keeps about sharing (docs/owner-data.md).
 *
 * One record per share, in the person's own database (`kv`, key
 * `crew-share/<share id>`), so it goes with them when the crew app removes
 * them from the phone (carmanahMapsRemovePerson). Nothing of anyone else's
 * is ever stored: crew-mates' tracks are drawn from the crew app's answers
 * and kept in the page's memory only.
 */
import { deleteCached, getKvGroup, setCached } from '../store'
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
  /** The id the track was shared under (a UUID this page made). */
  id: string
  /** The track in My Data; '' for one shared from elsewhere whose removal is waiting. */
  featureId: string
  /** The phone's clock when Share was tapped. */
  sharedAt: number
  state: ShareState
  /** The track's line when it was shared (item.ts trackFingerprint). */
  fingerprint: string
  /** "Share this version": the share this one replaces, taken off once this one is sent. */
  replaces?: string
  /**
   * The crew app's crewKey when it took the share: which deployment it was
   * shared on. Compared only, never read into; it goes with the person. A
   * note being stopped is let go for being absent from a list only when that
   * list is for this key, and never when the note has none.
   */
  crewKey?: string
}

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
  return {
    id,
    featureId,
    sharedAt,
    state: state as ShareState,
    fingerprint,
    ...(replaces ? { replaces } : {}),
    ...(crewKey ? { crewKey } : {}),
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
