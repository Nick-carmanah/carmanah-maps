import { EMBEDDED } from '../embedded'
import { GUEST_OWNER, pageOwnerId, readMapsContext } from '../storage/owner'

/**
 * Should this page load the crew app's `/crew-share.js` at all
 * (docs/crew-app-handoff.md §16)? Only in the crew app's build (and the dev
 * server), when the hand-off says `"crewShare": 1`, for someone signed in.
 * The website, an older crew app and a guest: never. Its own small file:
 * the page asks it before loading any of the sharing code.
 */
export function crewShareWanted(build: { embedded: boolean; dev: boolean } = { embedded: EMBEDDED, dev: import.meta.env.DEV }): boolean {
  if (!build.embedded && !build.dev) return false
  if (pageOwnerId() === GUEST_OWNER) return false
  return readMapsContext().crewShare === 1
}
