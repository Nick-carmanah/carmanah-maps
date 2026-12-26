import SymbolIcon from './SymbolIcon'

/**
 * A pin symbol at button size: `symbol` '' is a plain pin. The picture is
 * SymbolIcon's, the same drawing the map, the Layers list and the symbol
 * picker use, so a symbol that is redrawn there is redrawn here; this only
 * gives it a box to fill (toolbar.css).
 */
export default function SymbolPicture({ symbol }: { symbol: string }) {
  return (
    <span className="symbol-picture" aria-hidden>
      <SymbolIcon symbol={symbol || undefined} />
    </span>
  )
}
