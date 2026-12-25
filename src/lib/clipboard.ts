/**
 * Copy text to the clipboard. Resolves true when it worked.
 *
 * Works offline and in the crew app's WebView with no plugin: the Clipboard
 * API where the page may use it, else the older copy command through a
 * hidden text box (older WebViews, and pages not on https). Safari only
 * allows either from inside a tap or key handler, so call this straight from
 * one.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Not allowed here (no https, no permission, not in a tap): try the old way.
  }
  return copyWithCommand(text)
}

function copyWithCommand(text: string): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement as HTMLElement | null
  const box = document.createElement('textarea')
  box.value = text
  // Read-only keeps the phone's keyboard down; 16px keeps iOS from zooming in.
  box.setAttribute('readonly', '')
  box.setAttribute('aria-hidden', 'true')
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px'
  document.body.appendChild(box)
  try {
    box.select()
    box.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    box.remove()
    active?.focus?.({ preventScroll: true })
  }
}
