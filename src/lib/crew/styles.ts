/**
 * How each crew-mate's tracks look on the Crew layer: one colour and one
 * line pattern per person (`by.key`), never colour alone. Every track is
 * also labelled with the person's name where it starts, and the Layers list
 * names them, so nobody has to tell two people apart by colour.
 *
 * The colours are the map's, like pin and track colours: the same in Dark
 * and Sunlight, chosen to stand out over satellite, streets, forest and a
 * white map, each on a dark casing. None is the person's own track blue
 * (#38bdf8) or a live-fire red.
 */

export const CREW_COLORS = [
  '#ffd400', // yellow
  '#e040fb', // magenta
  '#00e5ff', // cyan
  '#a3e635', // lime
  '#ff8a3d', // orange
  '#ffffff', // white
  '#b388ff', // lavender
  '#ff6fa5', // pink
] as const

/** Solid, dashed, dotted: line-dasharray in line widths (MapLibre), and in px for the list's picture. */
export const CREW_PATTERNS = [null, [2.4, 1.4], [0.4, 1.6]] as const
export type CrewPattern = 0 | 1 | 2

export interface CrewStyle {
  color: string
  pattern: CrewPattern
}

const SLOTS = CREW_COLORS.length * CREW_PATTERNS.length

function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * A look for each person: from their key alone where it can be, so it stays
 * the same as people come and go; the next free one when two would clash.
 * Up to 24 people never share a look.
 */
export function crewStyles(keys: Iterable<string>): Map<string, CrewStyle> {
  const unique = [...new Set(keys)].sort((a, b) => hash(a) - hash(b) || (a < b ? -1 : a > b ? 1 : 0))
  const taken = new Set<number>()
  const out = new Map<string, CrewStyle>()
  for (const key of unique) {
    let slot = hash(key) % SLOTS
    if (taken.size < SLOTS) while (taken.has(slot)) slot = (slot + 1) % SLOTS
    taken.add(slot)
    out.set(key, { color: CREW_COLORS[slot % CREW_COLORS.length], pattern: Math.floor(slot / CREW_COLORS.length) as CrewPattern })
  }
  return out
}
