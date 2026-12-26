import { useEffect, useState } from 'react'
import { nwcgIconUrl } from '../lib/nwcg'
import { getIcon } from '../lib/store'
import { ICON_PREFIX, isFieldSymbol, isImportedIcon, nwcgSymbol } from '../lib/symbol-set'
import { symbolSvg } from '../lib/symbol-set/draw'
import SymbolBoundary from './SymbolBoundary'
import './symbols.css'

/** Object URL for a picture that came in an imported KMZ ('icon-<id>'), once it is read. */
export function useImportedIconUrl(symbol: string | undefined | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    setUrl(null)
    if (!isImportedIcon(symbol)) return
    let objectUrl: string | null = null
    let cancelled = false
    getIcon(symbol!.slice(ICON_PREFIX.length))
      .then((asset) => {
        if (!asset || cancelled) return
        objectUrl = URL.createObjectURL(asset.blob)
        setUrl(objectUrl)
      })
      .catch(() => {
        // Not readable: the plain pin stays.
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [symbol])
  return url
}

const PLAIN_PIN = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" aria-hidden="true">` +
  `<circle cx="20" cy="20" r="11.5" fill="#111111"/><circle cx="20" cy="20" r="10.6" fill="#ffffff"/>` +
  `<circle cx="20" cy="20" r="9" fill="${color}"/></svg>`

const HEX = /^#[0-9a-f]{3,8}$/i

interface SymbolIconProps {
  symbol?: string | null
  /** The pin's colour, for a plain pin. */
  color?: string
  title?: string
}

/** A plain pin in `color` (the default orange if that isn't a colour). */
function PlainPin({ color, title }: { color?: unknown; title?: string }) {
  const safe = typeof color === 'string' && HEX.test(color) ? color : '#f97316'
  return <span className="symbol-icon" title={title} dangerouslySetInnerHTML={{ __html: PLAIN_PIN(safe) }} />
}

function SymbolPicture({ symbol, color, title }: SymbolIconProps) {
  const iconUrl = useImportedIconUrl(symbol)
  if (isFieldSymbol(symbol)) {
    // Markup made only from the symbol set's own constants.
    return <span className="symbol-icon" title={title} dangerouslySetInnerHTML={{ __html: symbolSvg(symbol!) }} />
  }
  const nwcg = nwcgSymbol(symbol)
  if (nwcg) {
    return (
      <span className="symbol-icon" title={title}>
        <img src={nwcgIconUrl(nwcg.file)} alt="" loading="lazy" />
      </span>
    )
  }
  if (iconUrl) {
    return (
      <span className="symbol-icon" title={title}>
        <img src={iconUrl} alt="" />
      </span>
    )
  }
  return <PlainPin color={color} title={title} />
}

/**
 * A pin's symbol as a picture, the same drawing the map uses, filling the
 * box its parent gives it:
 *
 * - a field symbol: drawn here (symbol-set/draw.ts), no file and no font;
 * - an NWCG symbol: its app file;
 * - 'icon-<id>': the picture that came in an imported KMZ, from this phone's store;
 * - nothing, or a key this version of the app can't draw: a plain pin in `color`.
 *
 * Nothing is fetched from the network. If drawing fails for any reason, a
 * plain pin is shown instead (SymbolBoundary): a picture never breaks the
 * list or the sheet it is in.
 */
export default function SymbolIcon({ symbol, color = '#f97316', title }: SymbolIconProps) {
  return (
    <SymbolBoundary watch={symbol} fallback={<PlainPin color={color} />}>
      <SymbolPicture symbol={symbol} color={color} title={title} />
    </SymbolBoundary>
  )
}
