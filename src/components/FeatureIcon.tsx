import { displaySymbol } from '../lib/avenza-icons'
import { FIRE_SYMBOLS, KIND_ICONS, type UserFeature } from '../lib/features'
import { NWCG_SYMBOLS, nwcgIconUrl } from '../lib/nwcg'

/**
 * The small icon in front of a feature's name (Layers list, pin sheet): a
 * pin's symbol as the map draws it, including the symbol standing in for one
 * of Avenza's built-in icons (src/lib/avenza-icons.ts); otherwise the kind's
 * icon in the feature's colour. Nothing here is fetched from the network:
 * built-in symbols are drawn, NWCG symbols are app files.
 */
export default function FeatureIcon({ feature }: { feature: UserFeature }) {
  const symbol = displaySymbol(feature)
  const spec = symbol ? FIRE_SYMBOLS[symbol] : undefined
  if (spec) {
    return (
      <span className="kind-icon">
        <span
          className="symbol-badge"
          style={{
            background: spec.color,
            borderRadius: spec.shape === 'triangle' ? '3px' : spec.shape === 'square' ? '4px' : '50%',
          }}
          title={spec.label}
        >
          {spec.text}
        </span>
      </span>
    )
  }
  const nwcg = symbol ? NWCG_SYMBOLS.find((s) => s.key === symbol) : undefined
  if (nwcg) {
    return (
      <span className="kind-icon">
        <img className="symbol-badge" src={nwcgIconUrl(nwcg.file)} alt="" title={nwcg.label} loading="lazy" />
      </span>
    )
  }
  return (
    <span className="kind-icon" style={{ color: feature.color }}>
      {KIND_ICONS[feature.kind]}
    </span>
  )
}
