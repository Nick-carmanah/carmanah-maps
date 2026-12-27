import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import type { CrewSession, DrawnTrack, ShareView } from '../lib/crew/session'
import { CREW_PATTERNS, type CrewStyle } from '../lib/crew/styles'
import {
  asOfLine,
  audienceLine,
  crewTrackTitle,
  emptyListLine,
  LONG_WAITS,
  myShareWord,
  olderLine,
  SHARE_PROMISE,
  shareStateLine,
  shareStateWord,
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
 *  - CrewTrackSheet, a crew-mate's track, read-only.
 * (‹ Home's count is HomeLink.tsx, which the page has without this file.)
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

/** A result to say under the share, for as long as the share stays as it was when it was said. */
interface Said {
  text: string
  error: boolean
  /** The share and its state it was said for. */
  about: string
}

const aboutOf = (view: ShareView) => (view.kind === 'shared' ? `${view.record.id}:${view.state}:${view.busy}` : view.kind)

/** In a saved track's sheet: Share with crew, or how its share stands, with what can be done about it. */
export function CrewShareSection({ feature, view, session, status }: SectionProps) {
  const [confirm, setConfirm] = useState<null | 'new' | 'changed' | 'again'>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [armed, arm, disarm] = useArmed()
  // The sheet opening is one of the times to ask the crew app again.
  useEffect(() => session.refresh('sheet'), [session])

  /** Say the result against the share as it is once the call is done. */
  const say = (text: string, error: boolean) => setSaid({ text, error, about: aboutOf(session.view(feature)) })
  const stop = async (id: string) => {
    disarm()
    const out = await session.stopSharing(id)
    if (!out.ok) say(out.code === 'no-answer' ? 'The crew app didn’t answer, so stopping isn’t confirmed.' : out.message, true)
    else say(out.removed ? 'Stopped sharing. The crew no longer gets this track.' : 'Stopping: the crew app does it when it has signal.', false)
  }

  let body
  if (view.kind === 'unknown') {
    body = (
      <div className="crew-note crew-cannot">
        The phone can’t read which of your tracks are shared just now, so nothing new is shared. Try again in a moment.
      </div>
    )
  } else if (view.kind === 'none' && view.problem) {
    // The crew app would refuse it: say why, and offer nothing to tap.
    body = <div className="crew-note crew-cannot">{view.problem}</div>
  } else if (view.kind === 'none') {
    body = (
      <>
        <button className="btn primary crew-share-btn" onClick={() => setConfirm('new')}>
          Share with crew
        </button>
        <div className="crew-note">{SHARE_PROMISE}</div>
      </>
    )
  } else {
    const { record, state, changed, busy, older } = view
    const sent = state === 'sent'
    const live = state === 'sending' || state === 'waiting' || state === 'sent'
    body = (
      <>
        <div className={`crew-state crew-state-${state}`} role="status">
          <span className="crew-state-word">{shareStateWord(view)}</span>
          <span>{shareStateLine(view, status)}</span>
          <span className="crew-note">
            {sent ? `Shared ${shortWhen(record.sharedAt)}.` : `You tapped Share at ${shortWhen(record.sharedAt)}.`}
          </span>
        </div>
        {changed && live && (
          <div className="crew-note">
            {sent ? 'Changed since you shared it: the crew has it as it was then.' : 'Changed since you tapped Share.'}
          </div>
        )}
        {older.length > 0 && <div className="crew-note crew-older">{olderLine(view)}</div>}
        {live && <div className="crew-note">If you delete this track, the crew keeps it until you stop sharing it.</div>}
        <div className="crew-actions">
          {state === 'sending' && !busy && !changed && (
            <button className="btn" onClick={() => setConfirm('again')}>
              Try again
            </button>
          )}
          {changed && live && !busy && (
            <button className="btn primary" onClick={() => setConfirm('changed')}>
              Share this version
            </button>
          )}
          {live && (
            <button className="btn danger" disabled={busy} onClick={() => (armed ? void stop(record.id) : arm())}>
              {armed ? 'Tap again to stop sharing' : 'Stop sharing'}
            </button>
          )}
          {(state === 'removing' || state === 'stopping') && (
            <button className="btn" disabled={busy} onClick={() => void stop(record.id)}>
              Stop again
            </button>
          )}
          {sent &&
            older
              .filter((r) => r.state !== 'removing')
              .map((r) => (
                <button key={r.id} className="btn" disabled={session.state.busy.has(r.id)} onClick={() => void stop(r.id)}>
                  Stop the earlier version
                </button>
              ))}
        </div>
      </>
    )
  }

  return (
    <div className="crew-section" data-crew-share>
      <div className="attr-title">Crew</div>
      {body}
      {said && said.about === aboutOf(view) && (
        <div className={said.error ? 'crew-message error' : 'crew-message'} role={said.error ? 'alert' : 'status'}>
          {said.text}
        </div>
      )}
      {confirm && (
        <CrewShareConfirm
          session={session}
          title={confirm === 'changed' ? 'Share this version with the crew?' : 'Share this track with the crew?'}
          onCancel={() => setConfirm(null)}
          onShare={async () => {
            const current = view.kind === 'shared' ? view.record : undefined
            const out =
              confirm === 'changed' && current
                ? await session.shareChanged(feature, current)
                : confirm === 'again' && current
                  ? await session.share(feature, current)
                  : await session.share(feature)
            setConfirm(null)
            // Said only where it adds to the state shown ("Waiting for signal" says it all).
            if (!out.ok) say(out.message, true)
            else if (out.state === 'sent') say('Shared. Your crew gets it next time their crew app has signal.', false)
            else if (out.state === 'sending') say('The crew app didn’t answer. Try again in a moment.', false)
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
  const sendingRef = useRef(false)
  sendingRef.current = sending
  useBackLayer(true, () => {
    if (!sendingRef.current) onCancel()
  })
  const ask = () => {
    setStatus('asking')
    void session.status().then(setStatus)
  }
  useEffect(ask, [session])

  const canShare = status !== 'asking' && status !== null && status.canShare
  const sheet = (
    <div className="sheet-wrap over-sheets crew-confirm-wrap">
      <div className="sheet-backdrop" onClick={() => !sending && onCancel()} />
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
          {/* Once sent, there is nothing to cancel: the answer comes within 10 s. */}
          <button className="btn" disabled={sending} onClick={onCancel}>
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
  /** The person's own track's name while it is on the phone, for "Shared by you". */
  trackName?: (featureId: string) => string | undefined
}

/** A row's name inside a sentence: "your track, 14:02" (a track's own name as it is). */
const spoken = (name: string) => name.replace(/^Your track/, 'your track')

/** "Your track, 14:02" or the track's name: each row told apart, to the eye and to a screen reader. */
function rowNames(shares: readonly { id: string; featureId: string; sharedAt: number | null }[], trackName?: (featureId: string) => string | undefined): Map<string, string> {
  const base = shares.map((s) => {
    const name = (s.featureId && trackName?.(s.featureId)?.trim()) || 'Your track'
    return `${name}${s.sharedAt ? `, ${shortWhen(s.sharedAt)}` : ''}`
  })
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  shares.forEach((s, i) => {
    const n = (seen.get(base[i]) ?? 0) + 1
    seen.set(base[i], n)
    out.set(s.id, n > 1 ? `${base[i]} (${n})` : base[i])
  })
  return out
}

/** The Crew layer under Layers: crew-mates' tracks, how old the list is, and what this person shared. */
export function CrewLayerSection({ session, onOpenTrack, trackName }: LayerProps) {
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
  const { list, status, drawn, notDrawn, layerOn, listProblem, stopped } = snap
  // snap is read so this redraws with the session; mine() reads the same state.
  const mine = snap && session.mine()
  const names = rowNames([...mine, ...stopped.filter((g) => !mine.some((m) => m.id === g.id))], trackName)
  const [armedId, setArmedId] = useState<string | null>(null)
  /** What the last Stop on each row came to, said on the row until its state moves on. */
  const [stopSaid, setStopSaid] = useState<Record<string, { text: string; state: string }>>({})
  useEffect(() => {
    if (!armedId) return
    const t = setTimeout(() => setArmedId(null), 4000)
    return () => clearTimeout(t)
  }, [armedId])
  const stop = async (id: string) => {
    setArmedId(null)
    const out = await session.stopSharing(id)
    const text = !out.ok
      ? out.code === 'no-answer' || out.code === 'nonsense' || out.code === 'broken'
        ? 'Stopping is not confirmed: the crew app didn’t answer.'
        : out.message
      : out.removed
        ? 'Stopped.'
        : 'Stopping: the crew app does it when it has signal.'
    const now = session.mine().find((m) => m.id === id)
    setStopSaid((prev) => ({ ...prev, [id]: { text, state: now?.state ?? 'gone' } }))
  }
  const stoppedHere = stopped.filter((g) => !mine.some((m) => m.id === g.id))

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
      {layerOn && notDrawn.notYet > 0 && (
        <div className="meta crew-more">
          {notDrawn.notYet === 1 ? '1 crew track' : `${notDrawn.notYet} crew tracks`} can’t be shown right now. They’re asked
          for again when the crew app has them.
        </div>
      )}
      {layerOn && notDrawn.overLimit > 0 && (
        <div className="meta crew-more">
          {notDrawn.overLimit === 1 ? '1 older crew track isn’t' : `${notDrawn.overLimit} older crew tracks aren’t`} drawn: the
          map shows the newest ones only.
        </div>
      )}
      {layerOn && list && drawn.length === 0 && notDrawn.notYet === 0 && notDrawn.overLimit === 0 && (
        <div className="meta crew-more">{emptyListLine(list)}</div>
      )}
      {(mine.length > 0 || stoppedHere.length > 0) && (
        <div className="crew-mine">
          <div className="meta">Shared by you:</div>
          {stoppedHere.map((g) => (
            <div className="meta crew-stopped" key={g.id}>
              Stopped sharing {spoken(names.get(g.id) ?? 'your track')}.
            </div>
          ))}
          {mine.map((share) => {
            const name = names.get(share.id) ?? 'Your track'
            const result = stopSaid[share.id]
            const stopping = share.state === 'removing' || share.state === 'stopping'
            const where = share.elsewhere
              ? 'Shared on another deployment than the one shown now.'
              : share.listed === false && (share.state === 'sent' || stopping)
                ? 'Not in the crew’s list now.'
                : null
            return (
              <div className="layer-row" key={share.id}>
                <span className="name">
                  {name}
                  <div className="meta">{myShareWord(share.state, share.busy)}</div>
                  {where && <div className="meta">{where}</div>}
                  <div className="meta crew-stop-said" role="status">
                    {result && result.state === share.state ? result.text : ''}
                  </div>
                </span>
                <button
                  className="btn small"
                  disabled={share.busy}
                  aria-label={
                    armedId === share.id
                      ? `Tap again to stop sharing ${spoken(name)}`
                      : stopping
                        ? `Stop sharing ${spoken(name)}, again`
                        : `Stop sharing ${spoken(name)}`
                  }
                  onClick={() => (stopping ? void stop(share.id) : armedId === share.id ? void stop(share.id) : setArmedId(share.id))}
                >
                  {armedId === share.id ? 'Tap again' : stopping ? 'Stop again' : 'Stop sharing'}
                </button>
              </div>
            )
          })}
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
