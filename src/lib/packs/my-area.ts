import { areaBbox, bboxRing, type LonLat, type PackArea } from './area'

/**
 * "Offline maps → My area": an offline map of one of the person's own areas.
 *
 * Offline maps are shared by everyone on the phone (`maps/_packs/`) and stay
 * when a person is removed, so what is saved there must hold nothing of the
 * person's: not the shape they drew, which can be a private boundary, and not
 * the name they gave it. The pack covers the box around the area instead,
 * plus the buffer, and is named by where it is, like "This view". The person
 * sees their own area's name only while choosing it.
 *
 * The box is a little more to download than the shape, which is the price of
 * keeping the shape off the shared list.
 */
export function myAreaRequest(ring: LonLat[], bufferM: number): { name: string; area: PackArea } {
  const box = areaBbox({ rings: [ring], bufferM: 0 })
  const mid = `${((box[1] + box[3]) / 2).toFixed(3)}, ${((box[0] + box[2]) / 2).toFixed(3)}`
  return { name: `Area ${mid}`, area: { rings: [bboxRing(box)], bufferM } }
}
