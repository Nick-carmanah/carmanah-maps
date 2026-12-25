import { cleanScale } from '../src/lib/text-scale'
import { describe, expect, it } from 'vitest'
import { BackStack, type HistoryHost } from '../src/lib/back-stack'
import { keyboardFit } from '../src/lib/keyboard-fit'
import { gpsErrorMessage, locationSteps } from '../src/lib/location-help'
import { nextLocateState, type LocateEvent, type LocateState } from '../src/map/locate'

/** A browser's history: entries, and popstate some time after a move. */
class FakeBrowser implements HistoryHost {
  entries: unknown[] = [null]
  at = 0
  left = false
  timers: { fn: () => void; ms: number }[] = []
  private pop: (e: { state: unknown }) => void = () => {}
  history: HistoryHost['history']
  constructor() {
    const self = this
    this.history = {
      get state() {
        return self.entries[self.at]
      },
      pushState(state: unknown) {
        self.entries = [...self.entries.slice(0, self.at + 1), state]
        self.at++
      },
      replaceState(state: unknown) {
        self.entries[self.at] = state
      },
      go: (n = 0) => void this.setTimeout(() => this.move(n), 1),
    }
  }
  addEventListener(_: 'popstate', listener: (e: { state: unknown }) => void) {
    this.pop = listener
  }
  setTimeout(fn: () => void, ms: number) {
    const t = { fn, ms }
    this.timers.push(t)
    return t
  }
  clearTimeout(id: unknown) {
    this.timers = this.timers.filter((t) => t !== id)
  }
  private move(n: number) {
    if (this.at + n < 0) {
      this.left = true
      return
    }
    this.at = Math.min(this.entries.length - 1, this.at + n)
    this.pop({ state: this.entries[this.at] })
  }
  /** Let everything that is due happen, soonest first. */
  settle() {
    for (let i = 0; i < 50 && this.timers.length; i++) {
      this.timers.sort((a, b) => a.ms - b.ms)
      this.timers.shift()!.fn()
    }
  }
  back() {
    this.move(-1)
    this.settle()
  }
  forward() {
    this.move(1)
    this.settle()
  }
}

describe('Android back', () => {
  const setup = () => {
    const browser = new FakeBrowser()
    const stack = new BackStack(browser)
    const closed: string[] = []
    const open = (name: string) => {
      const done = stack.open(() => closed.push(name))
      browser.settle()
      return done
    }
    return { browser, stack, closed, open }
  }

  it('closes what is open, newest first, then leaves the page', () => {
    const { browser, closed, open } = setup()
    open('map')
    open('layers')
    browser.back()
    expect(closed).toEqual(['layers'])
    browser.back()
    expect(closed).toEqual(['layers', 'map'])
    expect(browser.left).toBe(false)
    browser.back()
    expect(browser.left).toBe(true)
  })

  it('a sheet closed by its own button takes its history entry with it', () => {
    const { browser, closed, open } = setup()
    open('map')
    const done = open('tools')
    done()
    browser.settle()
    expect(browser.at).toBe(1)
    browser.back()
    expect(closed).toEqual(['map'])
  })

  it('one sheet replacing another adds nothing', () => {
    const { browser, stack, closed, open } = setup()
    const done = open('tools')
    done()
    stack.open(() => closed.push('measure'))
    browser.settle()
    expect(browser.at).toBe(1)
    expect(browser.entries).toHaveLength(2)
    browser.back()
    expect(closed).toEqual(['measure'])
  })

  it('a sheet opened while an entry is still being removed stays open', () => {
    const { browser, stack, closed, open } = setup()
    const done = open('tools')
    done()
    browser.timers.sort((a, b) => a.ms - b.ms)
    browser.timers.shift()!.fn() // history.go(-1) is on its way
    stack.open(() => closed.push('layers'))
    browser.settle()
    expect(closed).toEqual([])
    expect(browser.at).toBe(1)
  })

  it('Forward has nothing to reopen', () => {
    const { browser, closed, open } = setup()
    open('layers')
    browser.back()
    browser.forward()
    expect(browser.at).toBe(0)
    expect(closed).toEqual(['layers'])
  })

  it('a reload with entries left over starts clean', () => {
    const browser = new FakeBrowser()
    browser.entries = [null, { carmanahOpen: 1 }, { carmanahOpen: 2 }]
    browser.at = 2
    const stack = new BackStack(browser)
    const closed: string[] = []
    stack.open(() => closed.push('map'))
    browser.settle()
    expect(browser.at).toBe(1)
    browser.back()
    expect(closed).toEqual(['map'])
  })

  it('keeps its place when other code changes the address and passes the state on', () => {
    const { browser, closed, open } = setup()
    open('map')
    browser.history.replaceState(browser.history.state, '') // App: ?kml= taken off the address
    open('layers')
    browser.back()
    expect(closed).toEqual(['layers'])
    browser.back()
    expect(closed).toEqual(['layers', 'map'])
    expect(browser.left).toBe(false)
    browser.back()
    expect(browser.left).toBe(true)
  })

  it('and still closes one thing at a time when that code drops the state', () => {
    const { browser, closed, open } = setup()
    open('map')
    browser.history.replaceState(null, '')
    const closeLayers = open('layers')
    browser.back()
    expect(closed).toEqual(['layers'])
    closeLayers()
    open('tools')
    browser.back()
    expect(closed).toEqual(['layers', 'tools'])
    browser.back()
    expect(closed).toEqual(['layers', 'tools', 'map'])
    browser.back()
    expect(browser.left).toBe(true)
  })

  it('keeps what other code had in the state', () => {
    const { browser, open } = setup()
    browser.history.replaceState({ ...(browser.history.state as object), other: 1 }, '')
    open('map')
    expect(browser.entries[0]).toMatchObject({ other: 1 })
  })

  it('survives a browser that refuses more entries', () => {
    const { browser, closed, open } = setup()
    open('map')
    browser.history.pushState = () => {
      throw new Error('SecurityError')
    }
    open('layers')
    browser.back()
    expect(closed).toEqual(['layers', 'map'])
  })
})

describe('keyboard', () => {
  it('fits the app above the keyboard while typing', () => {
    expect(keyboardFit(852, { height: 516, offsetTop: 120.4, scale: 1 }, true)).toEqual({ top: 120, height: 516 })
  })
  it('leaves it alone otherwise', () => {
    expect(keyboardFit(852, { height: 516, offsetTop: 0, scale: 1 }, false)).toBeNull() // nothing focused
    expect(keyboardFit(852, { height: 790, offsetTop: 0, scale: 1 }, true)).toBeNull() // a toolbar
    expect(keyboardFit(516, { height: 516, offsetTop: 0, scale: 1 }, true)).toBeNull() // the web view resized itself
    expect(keyboardFit(852, { height: 426, offsetTop: 0, scale: 2 }, true)).toBeNull() // zoomed in
  })
})

describe('location refused', () => {
  it('gives this phone’s own steps', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari'
    const android = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/150'
    expect(locationSteps({ userAgent: iphone, embedded: false }).join()).toContain('Safari Websites')
    expect(locationSteps({ userAgent: iphone, embedded: true }).join()).toContain('Carmanah')
    expect(locationSteps({ userAgent: 'Macintosh', maxTouchPoints: 5, embedded: false }).join()).toContain('Safari Websites')
    expect(locationSteps({ userAgent: android, embedded: false }).join()).toContain('web address')
    expect(locationSteps({ userAgent: android, embedded: true }).join()).toContain('Permissions')
    expect(locationSteps({ userAgent: 'Macintosh', embedded: false })).toHaveLength(2)
  })
  it('tells refused from no signal', () => {
    expect(gpsErrorMessage(1)).toContain('turned off')
    expect(gpsErrorMessage(3)).toContain('no fix')
  })
})

describe('Locate button', () => {
  const run = (events: LocateEvent[], from: LocateState = 'off') => events.reduce(nextLocateState, from)
  it('follows MapLibre’s events', () => {
    expect(run(['start'])).toBe('waiting')
    expect(run(['start', 'fix'])).toBe('following')
    expect(run(['start', 'fix', 'end', 'moved-away'])).toBe('showing')
    expect(run(['start', 'fix', 'end', 'moved-away', 'fix'])).toBe('showing')
    expect(run(['start', 'fix', 'end', 'moved-away', 'start', 'focus'])).toBe('following')
    expect(run(['start', 'fix', 'end'])).toBe('off')
  })
  it('refused and lost are different, and a fix ends lost', () => {
    expect(run(['start', 'denied'])).toBe('blocked')
    expect(run(['start', 'no-fix'])).toBe('lost')
    expect(run(['start', 'no-fix', 'fix'])).toBe('following')
    expect(run(['denied', 'no-fix'])).toBe('blocked')
  })
})

describe('text scale', () => {
  it('ignores rounding, keeps real settings, survives nonsense', () => {
    expect(cleanScale(1.01)).toBe(1)
    expect(cleanScale(1.3)).toBe(1.3)
    expect(cleanScale(2)).toBe(2)
    expect(cleanScale(NaN)).toBe(1)
    expect(cleanScale(0)).toBe(0.5)
  })
})
