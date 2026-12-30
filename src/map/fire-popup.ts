/**
 * What a live fire's popup shows, as elements whose text is set as text:
 * BC Wildfire Service's words never reach the page as markup, and the popup
 * carries no `style="…"` (the page's Content-Security-Policy refuses inline
 * styles; its look is `.fire-popup` in phone-ui.css).
 */

import { formatArea, getUnitSettings } from '../lib/units'

/** What the popup says of a live fire, from BC Wildfire Service's fields (as kept by src/lib/feeds/fires.ts). */
export function liveFirePopupContent(props: Record<string, unknown>): {
  name: string
  description: string
} {
  const sizeHa = props.CURRENT_SIZE ?? props.FIRE_SIZE_HECTARES
  const parts = [
    props.FIRE_STATUS && `Status: ${props.FIRE_STATUS}`,
    sizeHa != null &&
      `Size: ${getUnitSettings().area === 'ha' ? `${sizeHa} ha` : formatArea(Number(sizeHa) * 10_000)}`,
    props.FIRE_CAUSE && `Cause: ${props.FIRE_CAUSE}`,
    props.GEOGRAPHIC_DESCRIPTION,
  ].filter(Boolean)
  return {
    name: String(props.INCIDENT_NAME ?? props.FIRE_NUMBER ?? 'Fire'),
    description: parts.join(' · '),
  }
}

/** The longest description shown, in characters. */
export const FIRE_POPUP_MAX = 500

export function firePopupNode(content: { name: string; description: string }, doc: Document = document): HTMLElement {
  const box = doc.createElement('div')
  box.className = 'fire-popup'
  if (content.name) {
    const name = doc.createElement('strong')
    name.textContent = content.name
    box.append(name)
  }
  if (content.description) {
    const description = doc.createElement('div')
    description.className = 'fire-popup-text'
    description.textContent = Array.from(content.description).slice(0, FIRE_POPUP_MAX).join('')
    box.append(description)
  }
  return box
}
