import FeatureIcon from './FeatureIcon'
import type { UserFeature } from '../lib/features'

/** A pin that only exists to be drawn: `symbol` '' is a plain pin. */
function samplePin(symbol: string): UserFeature {
  return {
    id: '',
    kind: 'pin',
    name: '',
    notes: '',
    color: '#f97316',
    coordinates: [0, 0],
    layerId: '',
    ...(symbol ? { symbol } : {}),
    createdAt: 0,
    updatedAt: 0,
  }
}

/**
 * A pin symbol at button size. The picture itself is FeatureIcon's, the same
 * drawing the Layers list and the pin sheet use, so a symbol that is redrawn
 * there is redrawn here; this only makes it bigger (toolbar.css).
 */
export default function SymbolPicture({ symbol }: { symbol: string }) {
  return (
    <span className="symbol-picture" aria-hidden>
      <FeatureIcon feature={samplePin(symbol)} />
    </span>
  )
}
