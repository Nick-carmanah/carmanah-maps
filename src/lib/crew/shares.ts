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
import { cleanId, field, isRecord } from './untrusted'

export const SHARES_KEY = 'crew-share'

/**
 * sending: asked, no answer yet (or none in time); the same id is sent again on Try again.
 * waiting: the crew app has it, and sends it when it has signal.
 * sent:    the crew app sent it.
 * removing: asked to stop; the crew app sends that when it has signal.
 */
export type ShareState = 'sending' | 'waiting' | 'sent' | 'removing'
const STATES: readonly ShareState[] = ['sending', 'waiting', 'sent', 'removing']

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
  return { id, featureId, sharedAt, state: state as ShareState, fingerprint }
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
