import { cleanScale } from '../src/lib/text-scale'
import { describe, expect, it } from 'vitest'
import { BackStack, type HistoryHost } from '../src/lib/back-stack'
import { installKeyboardFit, keyboardFit, pageShortened } from '../src/lib/keyboard-fit'
import { gpsErrorMessage, locationSteps } from '../src/lib/location-help'
import { locateCanTurnOn, nextLocateState, type LocateEvent, type LocateState } from '../src/map/locate'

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

  it('a web view that makes the page shorter itself: known by the page being shorter while typing', () => {
    expect(pageShortened(640, 340, true)).toBe(true)
    expect(pageShortened(640, 340, false)).toBe(false) // shorter for another reason: nothing is being typed
    expect(pageShortened(640, 640, true)).toBe(false) // a field has the focus and no keyboard is up
    expect(pageShortened(640, 584, true)).toBe(false) // a browser toolbar came back
  })

  describe('as installed', () => {
    /** A page with a visible part, a size and something focused: what keyboard-fit reads. */
    const page = (width: number, height: number) => {
      const heard = new Map<string, Set<() => void>>()
      const target = () => ({
        addEventListener: (type: string, fn: () => void) => void (heard.get(type) ?? heard.set(type, new Set()).get(type)!).add(fn),
        removeEventListener: (type: string, fn: () => void) => void heard.get(type)?.delete(fn),
      })
      const classes = new Set<string>()
      const root = {
        clientWidth: width,
        clientHeight: height,
        classList: {
          toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)),
          remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
        },
        style: { setProperty() {}, removeProperty() {} },
      }
      const input = { tagName: 'INPUT', type: 'text', scrollIntoView() {} }
      const doc = { documentElement: root, activeElement: null as unknown, ...target() }
      const vv = { height, offsetTop: 0, scale: 1, ...target() }
      const win = { visualViewport: vv, document: doc, ...target() }
      const tell = (type: string) => heard.get(type)?.forEach((fn) => fn())
      return {
        win: win as unknown as Window,
        classes,
        listeners: () => [...heard.values()].reduce((n, set) => n + set.size, 0),
        focus: (on: boolean) => {
          doc.activeElement = on ? input : null
          tell(on ? 'focusin' : 'focusout')
        },
        /** The web view gives the page this much room (the keyboard coming up or going away, the phone turned). */
        resize: (w: number, h: number) => {
          root.clientWidth = w
          root.clientHeight = h
          vv.height = h
          tell('resize')
        },
        /** A field leaves the page while it has the focus: no event tells of it. */
        fieldGone: () => void (doc.activeElement = null),
      }
    }

    it('the page made shorter while a field has the typing sets keyboard-resized, and only then', () => {
      const p = page(360, 640)
      const stop = installKeyboardFit(p.win)
      expect([...p.classes]).toEqual([])
      p.focus(true) // the keyboard is not up yet
      expect(p.classes.has('keyboard-resized')).toBe(false)
      p.resize(360, 340)
      expect(p.classes.has('keyboard-resized')).toBe(true)
      expect(p.classes.has('keyboard-open')).toBe(false) // page and visible part agree: nothing to fit
      // Android Back puts the keyboard away and leaves the focus where it was.
      p.resize(360, 640)
      expect(p.classes.has('keyboard-resized')).toBe(false)
      // Up again, then the sheet closes with its field focused: no blur, only the page growing back.
      p.resize(360, 340)
      expect(p.classes.has('keyboard-resized')).toBe(true)
      p.fieldGone()
      p.resize(360, 640)
      expect([...p.classes]).toEqual([])
      stop()
      expect(p.listeners()).toBe(0)
    })

    it('a field with the focus and no keyboard (one is attached) hides nothing', () => {
      const p = page(360, 640)
      installKeyboardFit(p.win)
      p.focus(true)
      expect([...p.classes]).toEqual([])
      p.focus(false)
      expect([...p.classes]).toEqual([])
    })

    it('the phone turned on its side is another width: not shorter "for the keyboard"', () => {
      const p = page(360, 640)
      installKeyboardFit(p.win)
      p.focus(true)
      p.resize(640, 400) // never seen at this width before: nothing says it is shorter than it was
      expect(p.classes.has('keyboard-resized')).toBe(false)
      p.focus(false)
      p.resize(640, 360)
      p.focus(true)
      p.resize(640, 180)
      expect(p.classes.has('keyboard-resized')).toBe(true)
    })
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
  it('a show with no fix (stopFollowing) says so, and a fix then says showing, not following', () => {
    // Still finding you: still "Finding", and the first fix only shows the dot.
    expect(run(['start', 'shown'])).toBe('waiting-away')
    expect(run(['start', 'shown', 'fix'])).toBe('showing')
    expect(run(['start', 'shown', 'no-fix'])).toBe('lost-away')
    expect(run(['start', 'shown', 'refollow'])).toBe('waiting')
    expect(run(['start', 'fix', 'no-fix', 'shown'])).toBe('lost-away')
    expect(run(['start', 'fix', 'no-fix', 'shown', 'no-fix'])).toBe('lost-away')
    expect(run(['start', 'fix', 'no-fix', 'shown', 'fix'])).toBe('showing')
    expect(run(['shown'])).toBe('off')
    expect(run(['start', 'fix', 'end', 'moved-away', 'shown'])).toBe('showing')
  })
  it('following again with no fix (followAgain)', () => {
    expect(run(['start', 'fix', 'no-fix', 'shown', 'refollow'])).toBe('lost')
    expect(run(['start', 'fix', 'no-fix', 'shown', 'refollow', 'fix'])).toBe('following')
    expect(run(['start', 'shown', 'start'])).toBe('waiting')
    expect(run(['refollow'])).toBe('off')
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

describe('hearing what opens (a sheet that makes way for the next thing)', () => {
  it('told of each layer as it opens, with the kind it gave; not of what closes', () => {
    const browser = new FakeBrowser()
    const stack = new BackStack(browser)
    const heard: (string | undefined)[] = []
    const stop = stack.watch((kind) => heard.push(kind))
    const closeSearch = stack.open(() => {}, 'search')
    stack.open(() => {})
    browser.settle()
    expect(heard).toEqual(['search', undefined])
    closeSearch()
    browser.back()
    expect(heard).toEqual(['search', undefined])
    stop()
    stack.open(() => {}, 'later')
    expect(heard).toEqual(['search', undefined])
  })

  it('a watcher may close its own layer, or stop listening, while being told', () => {
    const browser = new FakeBrowser()
    const stack = new BackStack(browser)
    const closed: string[] = []
    const closeMark = stack.open(() => closed.push('mark'), 'mark')
    browser.settle()
    const stop = stack.watch((kind) => {
      if (kind === 'mark') return
      closeMark()
      stop()
    })
    stack.open(() => closed.push('search'), 'search')
    stack.open(() => closed.push('scanner'), 'scanner')
    browser.settle()
    // Back now closes the scanner, then the search: the Mark sheet's step is gone.
    browser.back()
    expect(closed).toEqual(['scanner'])
    browser.back()
    expect(closed).toEqual(['scanner', 'search'])
    browser.back()
    expect(closed).toEqual(['scanner', 'search'])
  })
})

describe('putting away what is open, but what is named (Mark, with a sheet already up)', () => {
  const setup = () => {
    const browser = new FakeBrowser()
    const stack = new BackStack(browser)
    const closed: string[] = []
    /** Opened as a sheet is: asked to close, it closes and takes its entry with it. */
    const open = (name: string, kind?: string) => {
      const done = stack.open(() => {
        closed.push(name)
        done()
      }, kind)
      browser.settle()
    }
    return { browser, stack, closed, open }
  }

  it('newest first, each asked by the kind it gave; the rest keep their place in Back', () => {
    const { browser, stack, closed, open } = setup()
    open('map', 'map')
    open('drawing', 'measure')
    open('search', 'search')
    open('gps info')
    expect(browser.at).toBe(4)
    stack.closeAll((kind) => kind === 'map' || kind === 'measure')
    browser.settle()
    expect(closed).toEqual(['gps info', 'search'])
    expect(browser.at).toBe(2)
    // What opens next is closed first by Back, then the two that stayed.
    open('mark', 'mark')
    browser.back()
    browser.back()
    browser.back()
    expect(closed).toEqual(['gps info', 'search', 'mark', 'drawing', 'map'])
    expect(browser.left).toBe(false)
  })

  it('nothing open, or nothing to close: nothing happens', () => {
    const { browser, stack, closed, open } = setup()
    stack.closeAll(() => false)
    open('map', 'map')
    stack.closeAll((kind) => kind === 'map')
    browser.settle()
    expect(closed).toEqual([])
    expect(browser.at).toBe(1)
  })

  it('a sheet that is asked and stays (it has something to ask first) keeps its step', () => {
    const browser = new FakeBrowser()
    const stack = new BackStack(browser)
    let asked = 0
    stack.open(() => void asked++)
    browser.settle()
    stack.closeAll(() => false)
    browser.settle()
    expect(asked).toBe(1)
    expect(browser.at).toBe(1)
    browser.back()
    expect(asked).toBe(2)
  })
})

describe('"Turn on location" can only turn it on', () => {
  it('asks Locate only while it is off, or refused (which shows how)', () => {
    const states: LocateState[] = ['off', 'waiting', 'following', 'showing', 'lost', 'lost-away', 'blocked']
    expect(states.filter(locateCanTurnOn)).toEqual(['off', 'blocked'])
  })

  it('in every other state a tap on Locate would turn it off or change what the map does', () => {
    // What the Locate button's own tap leads to, from each state that is on.
    for (const state of ['following', 'showing', 'lost', 'lost-away'] as LocateState[]) expect(locateCanTurnOn(state)).toBe(false)
  })
})
