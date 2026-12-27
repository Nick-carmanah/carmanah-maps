/**
 * The id a tap or the Crew list hands over for a crew-mate's track:
 * `crew:<share id>`. Nothing in My Data starts so. Its own small file, so the
 * page can route a tap without loading the sharing code (src/hooks/useCrew.ts).
 */
export const CREW_PREFIX = 'crew:'

export const isCrewId = (id: string | null | undefined): id is string => typeof id === 'string' && id.startsWith(CREW_PREFIX)

export const crewShareId = (id: string) => id.slice(CREW_PREFIX.length)
