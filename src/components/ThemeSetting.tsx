import { useSyncExternalStore } from 'react'
import {
  getThemeChoice,
  setThemeChoice,
  subscribeThemeChoice,
  THEME_CHOICES,
  type ThemeChoice,
} from '../lib/theme'
import './ThemeSetting.css'

const LABEL: Record<ThemeChoice, string> = {
  dark: 'Dark',
  sunlight: '☀ Sunlight',
  system: 'Match phone',
}

const TITLE: Record<ThemeChoice, string> = {
  dark: 'Dark: light text on a dark screen',
  sunlight: 'Sunlight: black on white with thick lines, for reading the screen in direct sun',
  system: 'Match the phone: Sunlight while the phone is in light mode, Dark while it is in dark mode',
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribeThemeChoice, getThemeChoice)
}

/** Dark | Sunlight | Match phone. They wrap on a narrow phone or with large text. */
export function ThemeChoiceButtons() {
  const choice = useThemeChoice()
  return (
    <div className="theme-choice" role="group" aria-label="Screen look">
      {THEME_CHOICES.map((c) => (
        <button
          key={c}
          type="button"
          className={`btn${choice === c ? ' active' : ''}`}
          aria-pressed={choice === c}
          title={TITLE[c]}
          onClick={() => setThemeChoice(c)}
        >
          {LABEL[c]}
        </button>
      ))}
    </div>
  )
}

/**
 * One row, where it is a tap or two from the map: in the Layers sheet and at
 * the foot of My Maps. Someone walking out into the sun shouldn't have to
 * find Settings first.
 */
export function ThemeRow() {
  return (
    <div className="theme-row">
      <span className="theme-row-label">Screen</span>
      <ThemeChoiceButtons />
    </div>
  )
}

/** Settings → Display. */
export default function DisplaySettings() {
  return (
    <div className="units-settings">
      <div className="settings-group-title">Display</div>
      <div className="theme-setting">
        <span className="units-label">Screen</span>
        <ThemeChoiceButtons />
      </div>
      <div className="settings-hint">
        Sunlight is black on white with thick lines, for reading the screen in direct sun. Match phone follows the
        phone’s own light or dark mode. Also under Layers on the map.
      </div>
    </div>
  )
}
