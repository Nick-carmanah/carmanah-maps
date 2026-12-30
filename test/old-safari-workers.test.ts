// @vitest-environment jsdom
/**
 * MapLibre's map workers on iOS 15.0 to 15.3 (src/lib/old-safari.ts): they
 * load the page's own old-safari-workers.js, the only way in the page's
 * Content-Security-Policy allows, and if that fails the person is told
 * instead of being left with a map that never draws.
 */
import { describe, expect, it, vi } from 'vitest'
import { fillInMapWorkers, MAP_WORKERS_FILL_FAILED } from '../src/lib/old-safari'

/** As on an iPhone on iOS 15.0 to 15.3, which lacks Object.hasOwn. */
const OLD_IPHONE = true

describe("the map workers' fill-in on an old iPhone", () => {
  it("is the page's own file, never a script made in memory", () => {
    const asked: string[] = []
    const made = vi.spyOn(URL, 'createObjectURL')
    fillInMapWorkers({ importScriptInWorkers: async (url) => void asked.push(url) }, undefined, OLD_IPHONE)
    expect(asked).toEqual([new URL('/old-safari-workers.js', location.href).href])
    expect(made).not.toHaveBeenCalled()
  })

  it("tells the person when it can't be loaded", async () => {
    const told = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fillInMapWorkers({ importScriptInWorkers: () => Promise.reject(new Error('not found')) }, told, OLD_IPHONE)
    await new Promise((r) => setTimeout(r, 0))
    expect(told).toHaveBeenCalledWith(MAP_WORKERS_FILL_FAILED)
  })

  it('asks nothing of a phone that has what the map needs', () => {
    const ask = vi.fn(async () => {})
    fillInMapWorkers({ importScriptInWorkers: ask })
    expect(ask).not.toHaveBeenCalled()
  })
})
