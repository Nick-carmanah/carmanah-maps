import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import type { CrewSession, DrawnTrack, ShareOutcome, ShareView } from '../lib/crew/session'
import { CREW_PATTERNS, type CrewStyle } from '../lib/crew/styles'
import {
  asOfLine,
  audienceLine,
  crewTrackTitle,
  LONG_WAITS,
  SHARE_PROMISE,
  shortWhen,
  WHAT_IS_SENT,
} from '../lib/crew/words'
import type { UserFeature } from '../lib/features'
import { formatDistance } from '../lib/units'
import { useBackLayer } from '../hooks/useBackLayer'
import './crew.css'

/**
 * "Share with crew" on the screen (docs/crew-app-handoff.md §16):
 *  - CrewShareSection, in a saved track's sheet;
 *  - CrewShareConfirm, the sheet that says who will see it and what is sent;
 *  - CrewLayerSection, the Crew layer under Layers;
 *  - CrewTrackSheet, a crew-mate's track, read-only;
 *  - HomeLink, ‹ Home with the count of things the crew app hasn't sent yet.
 * Every word from the crew app is shown as text (React escapes it), already
 * cleaned and cut short (src/lib/crew/untrusted.ts).
 */

/** Two taps, like Delete: a stray tap never takes a track away from the crew. */
function useArmed(): [boolean, () => void, () => void] {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])
  return [armed, () => setArmed(true), () => setArmed(false)]
}

interface SectionProps {
  feature: UserFeature
  view: ShareView
  session: CrewSession
  status: CrewStatus | null
}

/** In a saved track's sheet: Share with crew, or how its share stands, with Stop sharing. */
export function CrewShareSection({ feature, view, session, status }: SectionProps) {
  const [confirm, setConfirm] = useState<null | 'new' | 'changed' | 'again'>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [armed, arm, disarm] = useArmed()
  // The sheet opening is one of the times to ask the crew app again.
  useEffect(() => session.refresh('sheet'), [session])

  const said = (out: ShareOutcome, done: string) => {
    if (!out.ok) setMessage({ text: out.message, error: true })
    else setMessage({ text: done, error: false })
  }
  const stop = async (id: string) => {
    disarm()
    const out = await session.stopSharing(id)
    said(out, out.ok && out.removed ? 'Stopped sharing. The crew no longer gets this track.' : 'Stopping: the crew app does it when it has signal.')
  }

  let body
  if (view.kind === 'none') {
    body = (
      <>
        <button className="btn primary crew-share-btn" onClick={() => setConfirm('new')}>
          Share with crew
        </button>
        <div className="crew-note">{SHARE_PROMISE}</div>
      </>
    )
  } else {
    const { record, state, changed, listed, busy } = view
    const line =
      state === 'sending'
        ? 'Not confirmed: the crew app didn’t answer when you shared this.'
        : state === 'waiting'
          ? 'Waiting for signal. The crew app sends it when it has signal; that can be until you next open Home.'
          : state === 'removing'
            ? 'Stopping sharing: waiting for signal. The crew app does it when it has signal.'
            : listed === false
              ? 'Shared, but it isn’t in the crew’s list now (another deployment, or taken off).'
              : `Shared with the crew${status?.audience ? `: ${status.audience}` : ''}.`
    body = (
      <>
        <div className={`crew-state crew-state-${state}`} role="status">
          <span className="crew-state-word">
            {state === 'sent' ? 'Shared' : state === 'waiting' ? 'Waiting for signal' : state === 'removing' ? 'Stopping' : 'Not confirmed'}
          </span>
          <span>{line}</span>
          <span className="crew-note">Shared {shortWhen(record.sharedAt)}.</span>
        </div>
        {changed && (
          <div className="crew-note">Changed since you shared it: the crew has it as it was then.</div>
        )}
        <div className="crew-actions">
          {state === 'sending' && (
            <button className="btn" disabled={busy} onClick={() => setConfirm('again')}>
              Try again
            </button>
          )}
          {changed && state !== 'removing' && (
            <button className="btn primary" disabled={busy} onClick={() => setConfirm('changed')}>
              Share this version
            </button>
          )}
          {state !== 'removing' && (
            <button className="btn danger" disabled={busy} onClick={() => (armed ? void stop(record.id) : arm())}>
              {armed ? 'Tap again to stop sharing' : 'Stop sharing'}
            </button>
          )}
        </div>
      </>
    )
  }

  return (
    <div className="crew-section" data-crew-share>
      <div className="attr-title">Crew</div>
      {body}
      {message && (
        <div className={message.error ? 'crew-message error' : 'crew-message'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}
      {confirm && (
        <CrewShareConfirm
          session={session}
          title={confirm === 'changed' ? 'Share this version with the crew?' : 'Share this track with the crew?'}
          onCancel={() => setConfirm(null)}
          onShare={async () => {
            const old = view.kind === 'shared' ? view.record : undefined
            const out =
              confirm === 'changed' && old
                ? await session.shareChanged(feature, old)
                : confirm === 'again' && old
                  ? await session.share(feature, old)
                  : await session.share(feature)
            setConfirm(null)
            said(
              out,
              out.ok && out.state === 'sent'
                ? 'Shared. Your crew gets it next time their crew app has signal.'
                : out.ok && out.state === 'waiting'
                  ? 'Waiting for signal: the crew app sends it when it can.'
                  : 'Not confirmed: the crew app didn’t answer. Try again in a moment.',
            )
          }}
        />
      )}
    </div>
  )
}

interface ConfirmProps {
  session: CrewSession
  title: string
  onShare: () => Promise<void>
  onCancel: () => void
}

/** Who will see it and what is sent, before anything is. */
export function CrewShareConfirm({ session, title, onShare, onCancel }: ConfirmProps) {
  const [status, setStatus] = useState<CrewStatus | null | 'asking'>('asking')
  const [sending, setSending] = useState(false)
  useBackLayer(true, onCancel)
  const ask = () => {
    setStatus('asking')
    void session.status().then(setStatus)
  }
  useEffect(ask, [session])

  const canShare = status !== 'asking' && status !== null && status.canShare
  const sheet = (
    <div className="sheet-wrap over-sheets crew-confirm-wrap">
      <div className="sheet-backdrop" onClick={onCancel} />
      <div className="tool-sheet crew-confirm" role="dialog" aria-label={title}>
        <h2 className="crew-confirm-title">{title}</h2>
        {status === 'asking' ? (
          <p>Asking the crew app…</p>
        ) : status === null ? (
          <p role="alert">The crew app isn’t answering right now. Try again in a moment.</p>
        ) : !status.canShare ? (
          <p role="alert">{status.why ?? 'The crew app can’t share right now.'}</p>
        ) : (
          <>
            <p className="crew-confirm-who">{audienceLine(status)}</p>
            <p>{WHAT_IS_SENT}</p>
            <p>{LONG_WAITS}</p>
            <p className="crew-note">{SHARE_PROMISE} You can stop sharing it at any time.</p>
          </>
        )}
        <div className="crew-actions">
          {canShare ? (
            <button
              className="btn primary"
              disabled={sending}
              onClick={async () => {
                setSending(true)
                await onShare()
              }}
            >
              {sending ? 'Sharing…' : 'Share with crew'}
            </button>
          ) : (
            status === null && (
              <button className="btn" onClick={ask}>
                Try again
              </button>
            )
          )}
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
  // Over the whole page, like the app's other sheets, not just over the track's sheet.
  const page = typeof document === 'undefined' ? null : document.querySelector('.app')
  return page ? createPortal(sheet, page) : sheet
}

/** A little picture of the person's line: their colour and pattern, on a dark casing. */
function CrewSwatch({ style }: { style: CrewStyle }) {
  const dash = CREW_PATTERNS[style.pattern]
  return (
    <svg className="crew-swatch" width="34" height="14" viewBox="0 0 34 14" aria-hidden="true">
      <line className="crew-swatch-casing" x1="3" y1="7" x2="31" y2="7" strokeWidth="7" strokeLinecap="round" />
      <line
        x1="3"
        y1="7"
        x2="31"
        y2="7"
        stroke={style.color}
        strokeWidth="3.5"
        strokeLinecap={style.pattern === 2 ? 'round' : 'butt'}
        strokeDasharray={dash ? dash.map((d) => d * 3.5).join(' ') : undefined}
      />
    </svg>
  )
}

interface LayerProps {
  session: CrewSession
  onOpenTrack: (shareId: string) => void
}

/** The Crew layer under Layers: crew-mates' tracks, how old the list is, and what this person shared. */
export function CrewLayerSection({ session, onOpenTrack }: LayerProps) {
  const [snap, setSnap] = useState(session.state)
  useEffect(() => {
    setSnap(session.state)
    const off = session.subscribe(() => setSnap(session.state))
    session.setPanelOpen(true)
    return () => {
      off()
      session.setPanelOpen(false)
    }
  }, [session])
  const { list, status, drawn, notDrawn, layerOn, listProblem } = snap
  const mine = (list?.items ?? []).filter((i) => i.by.me && i.kind === 'track')
  const [armedId, setArmedId] = useState<string | null>(null)
  useEffect(() => {
    if (!armedId) return
    const t = setTimeout(() => setArmedId(null), 4000)
    return () => clearTimeout(t)
  }, [armedId])

  return (
    <div className="crew-layer" data-crew-layer>
      <div className="section-header">
        <span>Crew</span>
      </div>
      <div className="layer-row">
        <input
          type="checkbox"
          checked={layerOn}
          onChange={() => session.setLayerOn(!layerOn)}
          title="Show/hide crew tracks"
          aria-label="Crew tracks on the map"
        />
        <span className="name">
          Crew tracks
          <div className="meta crew-asof">
            {asOfLine(list, status)}
            {status?.syncNote && <span className="crew-sync-note"> {status.syncNote}</span>}
          </div>
          {listProblem && <div className="meta">{listProblem.message}</div>}
        </span>
        <button onClick={() => session.refresh('layer')} aria-label="Ask the crew app again">
          ↻
        </button>
      </div>
      {layerOn &&
        drawn.map((d: DrawnTrack) => (
          <button key={d.item.id} className="layer-row crew-track-row" onClick={() => onOpenTrack(d.item.id)}>
            <CrewSwatch style={d.style} />
            <span className="name">{crewTrackTitle(d.item, d.track)}</span>
          </button>
        ))}
      {layerOn && notDrawn > 0 && (
        <div className="meta crew-more">
          {notDrawn === 1 ? '1 crew track' : `${notDrawn} crew tracks`} can’t be shown right now. They come when the crew
          app has them.
        </div>
      )}
      {layerOn && list && drawn.length === 0 && notDrawn === 0 && <div className="meta crew-more">No crew-mate has shared a track.</div>}
      {mine.length > 0 && (
        <div className="crew-mine">
          <div className="meta">Shared by you:</div>
          {mine.map((item) => (
            <div className="layer-row" key={item.id}>
              <span className="name">
                Your track{item.madeAt ? `, ${shortWhen(item.madeAt)}` : ''}
                {item.state === 'waiting' && <div className="meta">Waiting for signal</div>}
              </span>
              <button
                className="btn small"
                onClick={() => {
                  if (armedId !== item.id) return setArmedId(item.id)
                  setArmedId(null)
                  void session.stopSharing(item.id)
                }}
              >
                {armedId === item.id ? 'Tap again' : 'Stop sharing'}
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="meta crew-more">{SHARE_PROMISE} Read-only here.</div>
    </div>
  )
}

/** A crew-mate's track, from a tap on the map: read-only. */
export function CrewTrackSheet({ drawn, onClose }: { drawn: DrawnTrack; onClose: () => void }) {
  const { item, track, style } = drawn
  const parts = [
    track.lengthM !== null ? formatDistance(track.lengthM) : null,
    track.startedAt && track.endedAt ? `${shortWhen(track.startedAt)} to ${shortWhen(track.endedAt)}` : null,
  ].filter(Boolean)
  return (
    <div className="feature-sheet feature-read crew-track-sheet">
      <div className="sheet-header">
        <CrewSwatch style={style} />
        <h2 className="read-name">{crewTrackTitle(item, track)}</h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="sheet-scroll">
        {parts.length > 0 && <div className="sheet-stat">{parts.join(' · ')}</div>}
        {item.sharedAt && <div className="sheet-stat">Shared {shortWhen(item.sharedAt)}</div>}
      </div>
      <div className="read-footer">Shared with the crew in the crew app. Read-only: it stays theirs.</div>
    </div>
  )
}

/** ‹ Home, with how many things saved in the crew app aren't sent yet (a medical report must not sit unseen). */
export function HomeLink({ waiting }: { waiting: number }) {
  const label =
    waiting > 0
      ? `Back to the crew app. ${waiting} ${waiting === 1 ? 'thing' : 'things'} saved there not sent yet.`
      : 'Back to the crew app'
  return (
    <a className="btn home-link" href="/" aria-label={label}>
      ‹ Home
      {waiting > 0 && (
        <span className="home-count" aria-hidden="true">
          {waiting > 99 ? '99+' : waiting}
        </span>
      )}
    </a>
  )
}
