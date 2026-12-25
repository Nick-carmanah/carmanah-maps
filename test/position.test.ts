// @vitest-environment jsdom
/** src/lib/position.ts: the shared GPS watch when location is refused, then allowed. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

let fail: PositionErrorCallback
let watching = 0

beforeEach(() => {
  vi.resetModules()
  watching = 0
  let id = 0
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition: (_: PositionCallback, onError: PositionErrorCallback) => {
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
