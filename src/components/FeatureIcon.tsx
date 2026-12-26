import { displaySymbol } from '../lib/avenza-icons'
import { KIND_ICONS, type UserFeature } from '../lib/features'
import { symbolLabel } from '../lib/symbol-set'
import SymbolIcon from './SymbolIcon'

/**
 * The small icon in front of a feature's name (Layers list, pin sheet). A
 * pin shows what the map draws for it: its symbol (also the one standing in
 * for one of Avenza's built-in icons, src/lib/avenza-icons.ts), or a plain
 * pin in its colour. A line or an area shows its kind's mark in its colour.
 * Nothing here is fetched from the network.
 */
export default function FeatureIcon({ feature }: { feature: UserFeature }) {
  if (feature.kind === 'pin') {
    const symbol = displaySymbol(feature)
    return (
      <span className="kind-icon symbol-kind">
        <SymbolIcon symbol={symbol} color={feature.color} title={symbol ? symbolLabel(symbol) : undefined} />
      </span>
    )
  }
  return (
    <span className="kind-icon" style={{ color: feature.color }}>
      {KIND_ICONS[feature.kind]}
    </span>
  )
}
