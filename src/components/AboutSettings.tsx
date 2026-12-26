import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBackLayer } from '../hooks/useBackLayer'
import './AboutSettings.css'

/** Written into every build by build/notices.ts, next to index.html. */
export const NOTICES_FILE = 'open-source-notices.txt'

export const noticesUrl = () => `${import.meta.env.BASE_URL}${NOTICES_FILE}`

type Load = { state: 'loading' } | { state: 'ok'; text: string } | { state: 'error'; message: string }

/**
 * The notices, full screen over Settings. The file ships with the app (the
 * crew app has it in its bundle, the website keeps it for offline use), so it
 * opens with no signal.
 */
export function NoticesSheet({ onClose }: { onClose: () => void }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  useEffect(() => {
    let live = true
    fetch(noticesUrl())
      .then(async (res) => {
        if (!res.ok) throw new Error(`the file isn't here (HTTP ${res.status})`)
        return res.text()
      })
      .then(
        (text) => live && setLoad({ state: 'ok', text }),
        (err: Error) => live && setLoad({ state: 'error', message: err.message }),
      )
    return () => {
      live = false
    }
  }, [])
  return createPortal(
    <div className="notices-sheet" role="dialog" aria-label="Open-source notices">
      <div className="notices-head">
        <h2>Open-source notices</h2>
        <button className="btn" onClick={onClose}>
          Done
        </button>
      </div>
      {load.state === 'loading' && <p className="notices-note">Opening…</p>}
      {load.state === 'error' && (
        <p className="notices-note">
          Couldn’t open the notices: {load.message}. They are part of every built copy of the app.
        </p>
      )}
      {load.state === 'ok' && <pre className="notices-text">{load.text}</pre>}
    </div>,
    document.body,
  )
}

/** Settings → About: the open-source notices. */
export default function AboutSettings() {
  const [open, setOpen] = useState(false)
  useBackLayer(open, () => setOpen(false))
  return (
    <div className="units-settings">
      <div className="settings-group-title">About</div>
      <button type="button" className="btn about-row" onClick={() => setOpen(true)}>
        Open-source notices
      </button>
      <div className="settings-hint">The software, fonts, map style and symbols this app is built with, and their licences.</div>
      {open && <NoticesSheet onClose={() => setOpen(false)} />}
    </div>
  )
}
