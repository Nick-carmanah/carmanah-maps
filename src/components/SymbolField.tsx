import { useState } from 'react'
import { displaySymbol } from '../lib/avenza-icons'
import type { UserFeature } from '../lib/features'
import { isImportedIcon, isUnknownSymbol, symbolChoice, symbolLabel, type SymbolChoice } from '../lib/symbol-set'
import { readRecentSymbols, rememberSymbol } from '../lib/symbol-set/recent'
import SymbolBoundary from './SymbolBoundary'
import SymbolIcon from './SymbolIcon'
import SymbolPicker from './SymbolPicker'
import './symbols.css'

/** Offered before a person has used any: the ones crews mark most. */
const STARTERS = ['hotspot', 'hazard', 'danger-tree', 'water', 'structure', 'wasp-nest']
const QUICK = 6

/**
 * The "Symbol" part of the pin form: what the pin shows now, a row of the
 * symbols used last (one tap), and "All symbols" for the full picker.
 *
 * `onPick` gets the key chosen, or '' for a plain pin.
 */
export default function SymbolField(props: { feature: UserFeature; onPick: (key: string) => void }) {
  return (
    <SymbolBoundary
      watch={props.feature}
      fallback={<p className="symbol-note">This pin’s symbol can’t be shown. The pin itself is unharmed.</p>}
    >
      <SymbolChoices {...props} />
    </SymbolBoundary>
  )
}

function SymbolChoices({ feature, onPick }: { feature: UserFeature; onPick: (key: string) => void }) {
  const [open, setOpen] = useState(false)
  // As they were when the form opened: the row doesn't reorder under a thumb.
  const [recent] = useState(() => readRecentSymbols())
  const shown = displaySymbol(feature)
  const unknown = isUnknownSymbol(feature.symbol) ? feature.symbol : undefined

  const quick = [...recent, ...STARTERS]
    .filter((key, i, all) => all.indexOf(key) === i)
    .map((key) => symbolChoice(key))
    .filter((s): s is SymbolChoice => !!s)
    .slice(0, QUICK)

  const pick = (key: string) => {
    if (key) rememberSymbol(key)
    onPick(key)
  }

  const name = unknown
    ? `“${unknown}”`
    : shown
      ? isImportedIcon(shown)
        ? 'Icon from the imported file'
        : symbolLabel(shown)
      : 'Plain pin'

  return (
    <div className="symbol-field">
      <div className="symbol-current">
        <span className="symbol-current-picture">
          <SymbolIcon symbol={shown} color={feature.color} />
        </span>
        <span className="symbol-current-text">
          <span className="symbol-current-label">Symbol</span>
          <span className="symbol-current-name">{name}</span>
        </span>
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          All symbols
        </button>
      </div>
      <div className="symbol-quick" role="group" aria-label="Plain pin and recently used symbols">
        <button
          type="button"
          className={`symbol-quick-btn${!feature.symbol && !shown ? ' selected' : ''}`}
          aria-pressed={!feature.symbol && !shown}
          aria-label="Plain pin"
          title="Plain pin"
          onClick={() => pick('')}
        >
          <SymbolIcon color={feature.color} />
        </button>
        {quick.map((s) => (
          <button
            key={s.key}
            type="button"
            className={`symbol-quick-btn${shown === s.key ? ' selected' : ''}`}
            aria-pressed={shown === s.key}
            aria-label={s.label}
            title={s.label}
            onClick={() => pick(s.key)}
          >
            <SymbolIcon symbol={s.key} />
          </button>
        ))}
      </div>
      {unknown ? (
        <p className="symbol-note">
          This version of the app has no picture for “{unknown}”
          {shown ? ', so the pin shows the picture that came with it' : ', so the pin shows as a plain pin'}. The pin
          keeps the symbol’s name: if a newer version of the app has it, it shows after an update, and the name goes
          with the pin when you share it.
        </p>
      ) : (
        shown && <p className="symbol-note">A symbol has its own colours. Choose the plain pin to give this pin a colour.</p>
      )}
      {open && (
        <SymbolPicker
          value={shown}
          color={feature.color}
          onPick={(key) => {
            setOpen(false)
            pick(key)
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}
