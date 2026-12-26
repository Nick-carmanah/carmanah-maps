/**
 * The phone's keyboard covers the bottom of the page: neither Safari nor
 * Chrome makes the page shorter for it. The sheets sit at the bottom, so
 * their fields and Done buttons would be under it. While someone types, the
 * app is fitted to the part of the screen the keyboard leaves (phone-ui.css,
 * `html.keyboard-open`), and put back afterwards.
 *
 * An Android web view that already resizes for the keyboard isn't fitted
 * again: page and visible part are then the same height.
 */

/** Anything smaller is a browser toolbar, not a keyboard. */
const KEYBOARD_MIN_PX = 120

/** With less than this to type in, bars that can wait make room (`keyboard-short`), web view resized or not. */
const SHORT_PX = 360

export interface VisiblePart {
  height: number
  offsetTop: number
  scale: number
}

/** Where the app should be, or null for the whole page. */
export function keyboardFit(
  pageHeight: number,
  visible: VisiblePart,
  typing: boolean,
): { top: number; height: number } | null {
  if (!typing || visible.scale > 1.05) return null
  if (pageHeight - visible.height < KEYBOARD_MIN_PX) return null
  return { top: Math.max(0, Math.round(visible.offsetTop)), height: Math.round(visible.height) }
}

/**
 * A web view that makes the page itself shorter for the keyboard (the crew
 * app on Android): there is nothing to fit, and page and visible part agree.
 * What shows the keyboard there is the page being shorter than it has been at
 * this width, while a field has the typing.
 *
 * A field that only has the focus is not enough: the keyboard can be put away
 * with Back and leave the focus where it was, and a phone with a keyboard
 * attached never shows one.
 *
 * @param fullHeight the tallest the page has been at its present width
 */
export function pageShortened(fullHeight: number, pageHeight: number, typing: boolean): boolean {
  return typing && fullHeight - pageHeight >= KEYBOARD_MIN_PX
}

/** The focused element brings the keyboard up. */
export function takesTyping(el: Element | null): boolean {
  if (!el) return false
  if (el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable) return true
  return (
    el.tagName === 'INPUT' &&
    !['checkbox', 'radio', 'range', 'button', 'submit', 'file', 'color'].includes((el as HTMLInputElement).type)
  )
}

/** Keep the app fitted from now on. Returns how to stop. */
export function installKeyboardFit(win: Window = window): () => void {
  const vv = win.visualViewport
  if (!vv) return () => {}
  const root = win.document.documentElement
  // The page's full height at each width it has had (upright, on its side).
  const fullHeights = new Map<number, number>()
  const update = () => {
    const field = win.document.activeElement
    const typing = takesTyping(field)
    const fit = keyboardFit(root.clientHeight, vv, typing)
    const full = Math.max(fullHeights.get(root.clientWidth) ?? 0, root.clientHeight)
    fullHeights.set(root.clientWidth, full)
    root.classList.toggle('keyboard-open', !!fit)
    // The page was made shorter for the keyboard: a web view that does that
    // sets neither of the other two classes until little is left (the tool
    // bar goes by this one: toolbar.css).
    root.classList.toggle('keyboard-resized', pageShortened(full, root.clientHeight, typing))
    root.classList.toggle('keyboard-short', typing && vv.height * vv.scale < SHORT_PX)
    if (fit) {
      root.style.setProperty('--visible-top', `${fit.top}px`)
      root.style.setProperty('--visible-height', `${fit.height}px`)
      field?.scrollIntoView({ block: 'nearest' }) // its list just got shorter
    } else {
      root.style.removeProperty('--visible-top')
      root.style.removeProperty('--visible-height')
    }
  }
  vv.addEventListener('resize', update)
  vv.addEventListener('scroll', update)
  win.addEventListener('resize', update)
  win.document.addEventListener('focusin', update)
  win.document.addEventListener('focusout', update)
  update()
  return () => {
    vv.removeEventListener('resize', update)
    vv.removeEventListener('scroll', update)
    win.removeEventListener('resize', update)
    win.document.removeEventListener('focusin', update)
    win.document.removeEventListener('focusout', update)
    root.classList.remove('keyboard-open', 'keyboard-short', 'keyboard-resized')
  }
}
