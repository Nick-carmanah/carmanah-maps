// @vitest-environment jsdom
/** src/lib/position.ts: the shared GPS watch when location is refused, then allowed. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

let fail: PositionErrorCallback
let fixed: PositionCallback
let watching = 0

beforeEach(() => {
  vi.resetModules()
  watching = 0
  let id = 0
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition: (onFix: PositionCallback, onError: PositionErrorCallback) => {
        fixed = onFix
        fail = onError
        watching++
        return ++id
      },
      clearWatch: () => watching--,
    },
  })
})

const error = (code: number) => fail({ code } as GeolocationPositionError)

describe('location refused, then allowed', () => {
  it('"no signal" on the new watch is not "refused"', async () => {
    const { positionDenied, positionError, subscribeFix } = await import('../src/lib/position')
    const heard: boolean[] = []
    // What the track recorder does: a refusal ends the recording, no signal doesn't.
    const record = () => subscribeFix(() => {}, () => heard.push(positionDenied()))
    const stop = record()
    error(1)
    expect(heard).toEqual([true])
    expect(watching).toBe(0)
    stop()
    record() // location was allowed in Settings meanwhile
    expect(positionDenied()).toBe(false)
    expect(positionError()).toBeNull()
    error(2)
    expect(heard).toEqual([true, false])
    expect(positionError()).toMatch(/no fix yet/)
    expect(watching).toBe(1)
  })

  it('retryPosition listens again for whoever is still waiting', async () => {
    const { positionDenied, retryPosition, subscribeFix } = await import('../src/lib/position')
    subscribeFix(() => {}, () => {})
    error(1)
    expect(positionDenied()).toBe(true)
    retryPosition()
    expect(watching).toBe(1)
    expect(positionDenied()).toBe(false)
    retryPosition()
    expect(watching).toBe(1) // one watch, not two
  })
})

const position = (timestamp: number) =>
  ({ coords: { longitude: -123.4, latitude: 48.4, accuracy: 5 }, timestamp }) as GeolocationPosition
const aFix = (time: number) => ({
  lng: -123.4, lat: 48.4, accuracy: 5, altitude: null, altitudeAccuracy: null, speed: null, heading: null, time,
})

describe('"refused" is forgotten as soon as a position comes in', () => {
  it("a fix from the map's own Locate clears it: refused for a track, then allowed from Locate", async () => {
    const { noteFix, positionDenied, subscribeFix } = await import('../src/lib/position')
    subscribeFix(() => {}, () => {})
    error(1)
    expect(positionDenied()).toBe(true)
    noteFix(aFix(Date.now()))
    expect(positionDenied()).toBe(false)
  })

  it('so does a fix on the shared watch', async () => {
    const { positionDenied, retryPosition, subscribeFix } = await import('../src/lib/position')
    subscribeFix(() => {}, () => {})
    error(1)
    retryPosition()
    error(1)
    expect(positionDenied()).toBe(true)
    retryPosition()
    fixed(position(Date.now()))
    expect(positionDenied()).toBe(false)
  })
})

describe('how old the latest fix is', () => {
  const HOUR = 3_600_000

  it('nothing yet: no age', async () => {
    const { fixAgeMs } = await import('../src/lib/position')
    expect(fixAgeMs()).toBeNull()
  })

  it("counted from when the app received it, not from the fix's own time stamp", async () => {
    const { clocksNow, fixAgeMs, noteFix, subscribeFix } = await import('../src/lib/position')
    // The GPS's clock an hour behind the phone's, then an hour ahead: a fix
    // that has just arrived is new either way.
    noteFix(aFix(Date.now() - HOUR))
    expect(fixAgeMs()).toBeLessThan(1000)
    subscribeFix(() => {})
    fixed(position(Date.now() + HOUR))
    expect(fixAgeMs()).toBeLessThan(1000)
    const seen = clocksNow()
    expect(fixAgeMs({ mono: seen.mono + 20_000, wall: seen.wall + 20_000 })).toBeGreaterThanOrEqual(20_000)
    expect(fixAgeMs({ mono: seen.mono + 20_000, wall: seen.wall + 20_000 })).toBeLessThan(21_000)
  })

  it("the phone's clock set back, or the phone asleep: the larger of the two clocks' answers", async () => {
    const { clocksNow, fixAgeMs, noteFix } = await import('../src/lib/position')
    noteFix(aFix(Date.now()))
    const seen = clocksNow()
    // The clock on the wall was set back an hour: 20 s have still passed.
    const setBack = fixAgeMs({ mono: seen.mono + 20_000, wall: seen.wall - HOUR })!
    expect(setBack).toBeGreaterThanOrEqual(20_000)
    expect(setBack).toBeLessThan(21_000)
    // The phone slept: the steady clock stood still, the wall clock did not.
    expect(fixAgeMs({ mono: seen.mono + 5, wall: seen.wall + HOUR })).toBeGreaterThanOrEqual(HOUR)
    // Both behind (can't happen, but): never a negative age.
    expect(fixAgeMs({ mono: seen.mono - 50, wall: seen.wall - 50 })).toBe(0)
  })

  it('the latest is the one that arrived last, whatever its time stamp says', async () => {
    const { clocksNow, fixAgeMs, lastFix, noteFix } = await import('../src/lib/position')
    // A network fix stamped by the phone's clock, then a GPS fix stamped by
    // the GPS's, 20 s "earlier": it is the newer one all the same.
    noteFix(aFix(50_000))
    noteFix({ ...aFix(30_000), lng: -123.41 })
    expect(lastFix()).toMatchObject({ lng: -123.41, time: 30_000 })
    const seen = clocksNow()
    expect(fixAgeMs({ mono: seen.mono + 400, wall: seen.wall + 400 })).toBeLessThan(1400)
  })
})

describe('a position that was already old when it arrived', () => {
  const HOUR = 3_600_000
  const at = (ms: number) => ({ mono: ms, wall: 1_700_000_000_000 + ms })
  /** The fix the app has: stamped `time`, arrived at `seenMs`. */
  const held = (time: number, seenMs: number, lateMs = 0) => ({ fix: aFix(time), seen: at(seenMs), lateMs })

  it('the first of a session and every fix in a running stream are taken as new', async () => {
    const { lateOnArrival } = await import('../src/lib/position')
    expect(lateOnArrival(null, aFix(50_000), at(0))).toBe(0)
    expect(lateOnArrival(held(50_000, 0), aFix(51_000), at(1000))).toBe(0)
    // A GPS fix a second after a network fix, stamped "40 s earlier" by the GPS's clock.
    expect(lateOnArrival(held(50_000, 0), aFix(10_000), at(1000))).toBe(0)
    // The same place again with a new stamp: a new reading.
    expect(lateOnArrival(held(50_000, 0), aFix(50_500), at(500))).toBe(0)
  })

  it('the same reading again is as old as it was, plus the time since', async () => {
    const { lateOnArrival } = await import('../src/lib/position')
    // Locked for five minutes, and the phone hands over where it was locked.
    expect(lateOnArrival(held(50_000, 0), aFix(50_000), at(300_000))).toBe(300_000)
    // And again a moment later, from the map's own watch.
    expect(lateOnArrival(held(50_000, 300_000, 300_000), aFix(50_000), at(300_010))).toBe(300_010)
    // The same stamp at another place is another reading.
    expect(lateOnArrival(held(50_000, 0), { ...aFix(50_000), lat: 48.41 }, at(10))).toBe(0)
  })

  it('the first after a break, stamped less later than the break was long, is old by the difference', async () => {
    const { FIX_BREAK_MS, lateOnArrival } = await import('../src/lib/position')
    // Five minutes locked; what comes first was taken 20 s after the last one.
    expect(lateOnArrival(held(50_000, 0), aFix(70_000), at(300_000))).toBe(280_000)
    // Stamped before the last one.
    expect(lateOnArrival(held(50_000, 0), aFix(40_000), at(300_000))).toBe(310_000)
    // A new one after the break is new.
    expect(lateOnArrival(held(50_000, 0), aFix(350_000), at(300_000))).toBe(0)
    expect(lateOnArrival(held(50_000, 0), aFix(900_000), at(300_000))).toBe(0)
    // What counts as a break.
    expect(lateOnArrival(held(50_000, 0), aFix(40_000), at(FIX_BREAK_MS - 1))).toBe(0)
    expect(lateOnArrival(held(50_000, 0), aFix(50_000 + FIX_BREAK_MS), at(FIX_BREAK_MS))).toBe(0)
  })

  it("a GPS clock an hour out changes none of it: stamps are only compared with each other", async () => {
    const { lateOnArrival } = await import('../src/lib/position')
    for (const out of [-HOUR, HOUR]) {
      expect(lateOnArrival(held(50_000 + out, 0), aFix(51_000 + out), at(1000))).toBe(0)
      expect(lateOnArrival(held(50_000 + out, 0), aFix(350_000 + out), at(300_000))).toBe(0)
      expect(lateOnArrival(held(50_000 + out, 0), aFix(70_000 + out), at(300_000))).toBe(280_000)
      expect(lateOnArrival(held(50_000 + out, 0), aFix(50_000 + out), at(300_000))).toBe(300_000)
    }
  })

  it('the phone asleep (its steady clock stood still): the break is the larger of the two clocks’ answers', async () => {
    const { lateOnArrival } = await import('../src/lib/position')
    const before = held(50_000, 0)
    const woke = { mono: 5, wall: before.seen.wall + 300_000 }
    expect(lateOnArrival(before, aFix(50_000), woke)).toBe(300_000)
    expect(lateOnArrival(before, aFix(70_000), woke)).toBe(280_000)
    // The clock on the wall set back an hour: the steady one still counted.
    expect(lateOnArrival(before, aFix(50_000), { mono: 300_000, wall: before.seen.wall - HOUR })).toBe(300_000)
  })

  it('it counts in the age of the latest fix, from either watch, until a new one comes', async () => {
    const { fixAgeMs, noteFix, subscribeFix } = await import('../src/lib/position')
    const realNow = Date.now.bind(Date)
    let passed = 0
    const now = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + passed)
    try {
      const stamp = Date.now() - HOUR // this phone's GPS clock is an hour behind
      subscribeFix(() => {})
      fixed(position(stamp))
      expect(fixAgeMs()).toBeLessThan(1000)
      passed = 300_000 // locked, a walk, unlocked
      fixed(position(stamp)) // the shared watch is handed where the phone was locked
      expect(fixAgeMs()).toBeGreaterThanOrEqual(300_000)
      noteFix(aFix(stamp)) // and so is the map's own
      expect(fixAgeMs()).toBeGreaterThanOrEqual(300_000)
      expect(fixAgeMs()).toBeLessThan(301_000)
      noteFix(aFix(stamp + 301_000)) // the first real one
      expect(fixAgeMs()).toBeLessThan(1000)
    } finally {
      now.mockRestore()
    }
  })
})
