/**
 * Android's "Font size" setting makes every text in a web view bigger, up to
 * 2×, whatever its style says. Most of the app grows with it. The few texts
 * in a space that can't grow (labels on the map's buttons, the coordinate
 * bar, the digit boxes) are capped in the styles with `--text-scale`:
 * font-size: calc(min(<size> * var(--text-scale), <most>) / var(--text-scale)).
 */

/** How much bigger than asked the phone draws text (1 = as asked). */
export function measureTextScale(doc: Document = document): number {
  const probe = doc.createElement('div')
  probe.textContent = 'M'
  probe.style.cssText = 'position:absolute;visibility:hidden;font-size:100px;line-height:1;padding:0;border:0'
  doc.body.append(probe)
  const height = probe.getBoundingClientRect().height
  probe.remove()
  return cleanScale(height / 100)
}

/** Within what phones offer; a hair off 1 is 1. */
export function cleanScale(scale: number): number {
  if (!Number.isFinite(scale) || Math.abs(scale - 1) < 0.02) return 1
  return Math.min(4, Math.max(0.5, Math.round(scale * 100) / 100))
}

/** Keep `--text-scale` right, also after the setting was changed while away. Returns how to stop. */
export function installTextScale(win: Window = window): () => void {
  const doc = win.document
  const update = () => {
    if (doc.visibilityState === 'visible')
      doc.documentElement.style.setProperty('--text-scale', String(measureTextScale(doc)))
  }
  update()
  doc.addEventListener('visibilitychange', update)
  return () => doc.removeEventListener('visibilitychange', update)
}
