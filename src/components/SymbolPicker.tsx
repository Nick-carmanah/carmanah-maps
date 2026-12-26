import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBackLayer } from '../hooks/useBackLayer'
import { NWCG_GROUP_LABEL, searchSymbols, symbolChoice, symbolChoiceGroups, type SymbolChoice } from '../lib/symbol-set'
import { readRecentSymbols, rememberSymbol } from '../lib/symbol-set/recent'
import SymbolIcon from './SymbolIcon'
import './symbols.css'

interface SymbolPickerProps {
  /** The symbol showing now; empty for a plain pin. It is marked in the grid. */
  value?: string
  /** Colour of the plain pin's tile (the pin's own colour). */
  color?: string
  /** A symbol key was chosen, or '' for a plain pin. The picker has noted it as recently used. */
  onPick: (key: string) => void
  /** Close, Back or Escape. */
  onClose: () => void
}

/**
 * Every pin symbol, over the whole screen: a search box that also finds the
 * everyday words ("bees", "tower", "hydro"), the ones used last, then the
 * field symbols group by group and the NWCG set. One tap picks.
 *
 * Drawn in the page's body (a sheet would hold it to the sheet's own size).
 * Use it from anywhere a symbol is chosen; `readRecentSymbols` (symbol-set/
 * recent.ts) gives the same recently used list for a shorter row of choices.
 */
export default function SymbolPicker({ value, color, onPick, onClose }: SymbolPickerProps) {
  useBackLayer(true, onClose)
  const [query, setQuery] = useState('')
  // As they were when the picker opened: the grid doesn't shuffle under a thumb.
  const [recent] = useState(() => readRecentSymbols())
  const groups = useMemo(() => symbolChoiceGroups(), [])
  const hits = useMemo(() => searchSymbols(query), [query])
  const searching = query.trim() !== ''

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pick = (key: string) => {
    if (key) rememberSymbol(key)
    onPick(key)
  }

  const tile = (s: SymbolChoice, note?: string) => (
    <button
      key={s.key}
      type="button"
      className={`symbol-tile${value === s.key ? ' selected' : ''}`}
      aria-pressed={value === s.key}
      onClick={() => pick(s.key)}
    >
      <SymbolIcon symbol={s.key} />
      <span className="symbol-tile-label">{s.label}</span>
      {note && <span className="symbol-tile-note">{note}</span>}
    </button>
  )

  const plainPin = (
    <button
      type="button"
      className={`symbol-tile${!value ? ' selected' : ''}`}
      aria-pressed={!value}
      onClick={() => pick('')}
    >
      <SymbolIcon color={color} />
      <span className="symbol-tile-label">Plain pin</span>
    </button>
  )

  const recentChoices = recent.map((key) => symbolChoice(key)).filter((s): s is SymbolChoice => !!s)

  return createPortal(
    <div className="symbol-picker" role="dialog" aria-modal="true" aria-label="Choose a symbol">
      <div className="symbol-picker-top">
        <div className="symbol-picker-title">
          <h2>Symbol</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        <input
          type="search"
          className="symbol-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search: bees, tower, gate…"
          aria-label="Search symbols"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />
      </div>
      <div className="symbol-picker-body">
        {searching ? (
          hits.length ? (
            <div className="symbol-grid">
              {hits.map((s) => tile(s, s.group === NWCG_GROUP_LABEL ? 'NWCG' : undefined))}
            </div>
          ) : (
            <p className="symbol-none">
              No symbol for “{query.trim()}”. Try another word, or use a plain pin and say what it is in its name.
            </p>
          )
        ) : (
          <>
            <section>
              <h3>{recentChoices.length ? 'Plain pin and recently used' : 'Plain pin'}</h3>
              <div className="symbol-grid">
                {plainPin}
                {recentChoices.map((s) => tile(s))}
              </div>
            </section>
            {groups.map((g) => (
              <section key={g.id}>
                <h3>{g.label}</h3>
                <div className="symbol-grid">{g.symbols.map((s) => tile(s))}</div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
