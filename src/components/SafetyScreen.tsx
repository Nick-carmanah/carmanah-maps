import { Component, type ErrorInfo, type ReactNode } from 'react'
import { EMBEDDED } from '../lib/embedded'
import { versionLine } from '../lib/build-info'

/**
 * Around the whole app (src/main.tsx): if drawing the app fails, a plain
 * screen with Reload, never a blank page. In the crew app it keeps the way
 * back to Home. It uses nothing from the app itself, only the look's colours
 * (theme.css), so it shows in Dark and Sunlight alike.
 *
 * What is saved on the phone (pins, tracks, layers, maps) is in storage, not
 * on the screen, so a drawing error doesn't touch it; Reload opens the app
 * again from what is saved.
 */
export default class SafetyScreen extends Component<
  {
    children: ReactNode
    /** The crew app's build: keep the way back to Home. */
    embedded?: boolean
    /** Reload the page (tests pass their own). */
    reload?: () => void
  },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // For whoever looks at the phone's console; the screen says it plainly.
    console.error('[safety screen]', error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    const embedded = this.props.embedded ?? EMBEDDED
    const reload = this.props.reload ?? (() => location.reload())
    return (
      <div className="safety-screen" role="alert">
        <div className="safety-card">
          <h1>The map stopped working</h1>
          <p>Something went wrong while drawing the screen. What is saved on this phone is kept.</p>
          <p>Reload to open the map again. If this keeps happening, tell Carmanah what you were doing.</p>
          <div className="safety-actions">
            <button className="btn primary" onClick={reload}>
              Reload
            </button>
            {embedded && (
              <a className="btn" href="/">
                ‹ Home
              </a>
            )}
          </div>
          <p className="safety-version">{versionLine(undefined, embedded)}</p>
        </div>
      </div>
    )
  }
}
