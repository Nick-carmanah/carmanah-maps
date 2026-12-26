/**
 * Mark's "last type used" belongs to the person who used it
 * (`carmanah-maps.<ownerId>.mark-last`, src/lib/mark.ts): the next person on
 * the phone doesn't start with it, and removing a person removes it. Two
 * page loads as two people, through the crew app's hand-off.
 */
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryStorage } from './helpers/mock-capacitor'

const storage = memoryStorage()
const NOW = Date.parse('2026-07-15T18:00:00Z')

/** One page load as whoever the hand-off names. */
async function pageAs(ownerId: string) {
  vi.resetModules()
  vi.stubGlobal('localStorage', storage)
  storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId }))
  return {
    mark: await import('../src/lib/mark'),
    deleteOwnerData: (await import('../src/lib/storage/delete-owner')).deleteOwnerData,
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('the last Mark type, on a phone two people share', () => {
  it('is kept for the person who chose it, and nobody else', async () => {
    const first = await pageAs('u1')
    first.mark.writeLastType('hazard', NOW)
    expect(first.mark.readLastType(NOW + 1000)).toBe('hazard')
    // Not in the phone-wide key an older version used.
    expect(storage.getItem('carmanah-mark-last')).toBeNull()
    expect(JSON.parse(storage.getItem('carmanah-maps.u1.mark-last')!)).toEqual({ key: 'hazard', at: NOW })

    const second = await pageAs('u12')
    expect(second.mark.readLastType(NOW + 2000)).toBe('')
    second.mark.writeLastType('pump', NOW + 3000)

    const firstAgain = await pageAs('u1')
    expect(firstAgain.mark.readLastType(NOW + 4000)).toBe('hazard')
  })

  it('goes when the person is removed', async () => {
    const page = await pageAs('u12')
    await page.deleteOwnerData('u1')
    expect(storage.getItem('carmanah-maps.u1.mark-last')).toBeNull()
    expect(storage.getItem('carmanah-maps.u12.mark-last')).not.toBeNull()
  })
})
