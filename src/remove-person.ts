/**
 * `/maps/remove-person.js`: how the crew app removes one person's map data
 * from the phone, from its own page, without opening the map.
 *
 * Built by build/embedded.ts into its own small script (no imports, nothing
 * fetched), which defines one function:
 *
 *   await window.carmanahMapsRemovePerson('u123')
 *
 * It removes that person's files (`maps/<ownerId>/`), their database
 * (`carmanah-maps.<ownerId>`) and their settings (the localStorage keys
 * starting `carmanah-maps.<ownerId>.`, dot included, so `u1` never touches
 * `u12`). Nothing shared: the offline map packs (`maps/_packs/`) and the
 * live-fire cache stay. It is deleteOwnerData (src/lib/storage/delete-owner.ts),
 * the same code the map page has. docs/crew-app-handoff.md §5 says how to
 * call it.
 */
import { deleteOwnerData } from './lib/storage/delete-owner'

export interface RemovePerson {
  (ownerId: string): Promise<void>
  /** Goes up only for a change that breaks callers. */
  readonly version: 1
}

const removePerson: RemovePerson = Object.assign((ownerId: string) => deleteOwnerData(ownerId), { version: 1 as const })

;(globalThis as { carmanahMapsRemovePerson?: RemovePerson }).carmanahMapsRemovePerson = removePerson
