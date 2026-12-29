import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import type { CrewSession, DrawnMark, KindSummary } from '../lib/crew/session'
import { isMarkKind, kindLabel, kindWord, kindWords, sortKinds, TRACK_KIND } from '../lib/crew/kinds'
import {
  audienceLine,
  countOf,
  crewMarkTitle,
  keepWords,
  KINDS_PROMISE,
  LONG_WAITS_MANY,
  MARK_WHAT_IS_SENT,
  shortWhen,
  stoppedKindWords,
  TRACK_WHAT_IS_SENT,
} from '../lib/crew/words'
import { formatCoord } from '../lib/coords'
import { symbolLabel } from '../lib/symbol-set'
import { getUnitSettings } from '../lib/units'
import { useBackLayer } from '../hooks/useBackLayer'
import FeatureIcon from './FeatureIcon'
import SymbolIcon from './SymbolIcon'
import { CrewShareConfirm } from './CrewShare'
import './crew.css'

/**
 * "Share with crew" by kind (docs/crew-app-handoff.md §16.9): the one screen
 * where all of a kind is shared or stopped, reached from the Crew part of
 * Layers and from the Crew part of a track's or a mark's sheet. It lists only
 * the kinds the person has, with counts: tracks, then each mark type.
 *
 *  - Tracks: share the finished tracks the person has now that aren't
 *    shared, or stop them all. Never kept shared: a new track is shared only
 *    when the person shares it.
 *  - A kind of mark: kept shared (it and each new one, until switched off),
 *    or, when the owner has that rule off (kinds.ts), share what exists now.
 *    The plain words come before anything is sent, every time.
 *
 * Every share goes through the confirm sheet (who will see it, what is sent);
 * every stop takes two taps. What a row says is only what is known.
 */
export function CrewKindsSheet({ session, onClose }: { session: CrewSession; onClose: () => void }) {
  const [snap, setSnap] = useState(session.state)
  useEffect(() => {
    setSnap(session.state)
    return session.subscribe(() => setSnap(session.state))
  }, [session])
  const [status, setStatus] = useState<CrewStatus | null | 'asking'>('asking')
  const ask = () => {
    setStatus('asking')
    void session.status().then(setStatus)
  }
  useEffect(ask, [session])
  const [confirm, setConfirm] = useState<string | null>(null)
  const [armed, setArmed] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<Record<string, { text: string; error: boolean }>>({})
  useBackLayer(true, () => {
    if (!confirm) onClose()
  })
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(null), 4000)
    return () => clearTimeout(t)
  }, [armed])

  // snap is read so this redraws with the session.
  const here = snap && session.kindsHere()
  const kinds = sortKinds(here.keys())
  const unshareable = session.unshareable()
  const canShare = status !== 'asking' && status !== null && status.canShare
  const hasTracks = here.has(TRACK_KIND)
  const hasMarks = kinds.some(isMarkKind)

  const shareKind = async (kind: string) => {
    setBusy(kind)
    const out = await session.shareKind(kind)
    setBusy(null)
    setConfirm(null)
    const text = !out.ok
      ? (out.message ?? 'Not all could be shared.')
      : session.isKept(kind)
        ? `Kept shared: your ${kindWords(kind)} go to the crew, and each new one.`
        : `Shared what there was. New ${kindWords(kind)} aren’t shared by themselves.`
    setSaid((prev) => ({ ...prev, [kind]: { text, error: !out.ok } }))
  }
  const stopKind = async (kind: string) => {
    setArmed(null)
    setBusy(kind)
    const out = await session.stopKind(kind)
    setBusy(null)
    setSaid((prev) => ({ ...prev, [kind]: { text: stoppedKindWords(out), error: out.notConfirmed > 0 } }))
  }

  const sheet = (
    <div className="sheet-wrap over-sheets crew-confirm-wrap">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="tool-sheet crew-confirm crew-kinds" role="dialog" aria-label="Share with crew">
        <div className="crew-kinds-head">
          <h2 className="crew-confirm-title">Share with crew</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="crew-kinds-scroll">
          {status === 'asking' ? (
            <p>Asking the crew app…</p>
          ) : status === null ? (
            <p role="alert">
              The crew app isn’t answering right now, so nothing new can be shared.{' '}
              <button className="btn small" onClick={ask}>
                Try again
              </button>
            </p>
          ) : !status.canShare ? (
            <p role="alert">{status.why ?? 'The crew app can’t share right now.'}</p>
          ) : (
            <p className="crew-confirm-who">{audienceLine(status)}</p>
          )}
          <p className="crew-note">{KINDS_PROMISE}</p>
          {snap.recordsUnreadable && (
            <p role="alert">The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.</p>
          )}
          {snap.keptUnreadable && <p role="alert">The phone can’t read which kinds you keep shared just now, so none is shared by itself.</p>}
          {snap.keptHeld && <p role="alert">Nothing more is shared by itself for now: {snap.keptHeld}</p>}
          {kinds.length === 0 && <p>You have no tracks or marks to share yet.</p>}
          <ul className="crew-kinds-list">
            {kinds.map((kind) => (
              <KindRow
                key={kind}
                kind={kind}
                first={here.get(kind)![0]}
                summary={session.kindSummary(kind)}
                keepNew={isMarkKind(kind) && session.isKept(kind)}
                canKeep={isMarkKind(kind) && keepsNew(session)}
                canShare={canShare && !snap.recordsUnreadable}
                busy={busy === kind}
                armed={armed}
                said={said[kind]}
                onShare={() => setConfirm(kind)}
                onArm={setArmed}
                onStop={() => void stopKind(kind)}
              />
            ))}
          </ul>
          {unshareable.marksNotTaken > 0 && (
            <p className="crew-note">The crew app on this phone shares tracks only, so your marks can’t be shared from here yet.</p>
          )}
          {unshareable.pictures > 0 && (
            <p className="crew-note">
              {countOf(unshareable.pictures, 'pin has', 'pins have')} a picture that came in a file and is only on this phone, so{' '}
              {unshareable.pictures === 1 ? 'it isn’t' : 'they aren’t'} listed. Give {unshareable.pictures === 1 ? 'it' : 'them'} one of the
              app’s symbols to share {unshareable.pictures === 1 ? 'it' : 'them'}.
            </p>
          )}
          {unshareable.linesAndAreas > 0 && <p className="crew-note">Drawn lines and areas can’t be shared yet.</p>}
          {hasTracks && <p className="crew-note">{TRACK_WHAT_IS_SENT}</p>}
          {hasMarks && <p className="crew-note">{MARK_WHAT_IS_SENT}</p>}
          <p className="crew-note">{LONG_WAITS_MANY}</p>
        </div>
      </div>
      {confirm && (
        <CrewShareConfirm
          session={session}
          title={confirmTitle(confirm, session)}
          lines={confirmLines(confirm, session)}
          action={confirmAction(confirm, session)}
          onCancel={() => setConfirm(null)}
          onShare={() => shareKind(confirm)}
        />
      )}
    </div>
  )
  const page = typeof document === 'undefined' ? null : document.querySelector('.app')
  return page ? createPortal(sheet, page) : sheet
}

/** New marks of a kind switched on are shared too (kinds.ts, KEEP_SHARING_NEW_MARKS): the session knows. */
const keepsNew = (session: CrewSession) => session.keepsNewMarks

function confirmTitle(kind: string, session: CrewSession): string {
  const n = session.kindSummary(kind).unshared
  if (kind === TRACK_KIND) return `Share ${countOf(n, 'track', 'tracks')} with the crew?`
  return keepsNew(session) ? `Keep your ${kindWords(kind)} shared?` : `Share your ${kindWords(kind)} with the crew?`
}

function confirmLines(kind: string, session: CrewSession): string[] {
  const n = session.kindSummary(kind).unshared
  if (kind === TRACK_KIND)
    return [
      `This shares the ${countOf(n, 'finished track', 'finished tracks')} on your map that ${n === 1 ? 'isn’t' : 'aren’t'} shared yet. A track you’re recording isn’t, and a new track is shared only when you share it.`,
      TRACK_WHAT_IS_SENT,
      LONG_WAITS_MANY,
    ]
  return keepWords({ one: kindWord(kind), many: kindWords(kind), count: n, keepNew: keepsNew(session) })
}

function confirmAction(kind: string, session: CrewSession): string {
  if (kind === TRACK_KIND) return `Share ${countOf(session.kindSummary(kind).unshared, 'track', 'tracks')}`
  return keepsNew(session) ? `Keep ${kindWords(kind)} shared` : `Share ${kindWords(kind)}`
}

interface RowProps {
  kind: string
  first: Parameters<typeof FeatureIcon>[0]['feature']
  summary: KindSummary
  keepNew: boolean
  canKeep: boolean
  canShare: boolean
  busy: boolean
  armed: string | null
  said?: { text: string; error: boolean }
  onShare: () => void
  onArm: (id: string | null) => void
  onStop: () => void
}

/** "3 shared, 1 waiting for signal, 2 not shared": only what is known. */
function standing(s: KindSummary): string {
  const parts: string[] = []
  if (s.sent) parts.push(`${s.sent} shared`)
  if (s.waiting) parts.push(`${s.waiting} waiting for signal`)
  if (s.notConfirmed) parts.push(`${s.notConfirmed} not confirmed`)
  if (s.stopping) parts.push(`${s.stopping} stopping`)
  if (s.unshared) parts.push(`${s.unshared} not shared`)
  if (s.cant) parts.push(`${s.cant} can’t be shared`)
  if (s.notHere) parts.push(`${s.notHere} more shared that ${s.notHere === 1 ? 'isn’t' : 'aren’t'} on your map now`)
  return parts.join(', ') || 'None shared'
}

function KindRow({ kind, first, summary, keepNew, canKeep, canShare, busy, armed, said, onShare, onArm, onStop }: RowProps) {
  const label = kindLabel(kind)
  const live = summary.sent + summary.waiting + summary.notConfirmed + summary.notHere > 0
  const stopId = `stop:${kind}`
  return (
    <li className="crew-kind" data-crew-kind={kind}>
      <div className="crew-kind-top">
        <span className="crew-kind-icon" aria-hidden="true">
          <FeatureIcon feature={first} />
        </span>
        <span className="crew-kind-name">
          {label} · {summary.total}
        </span>
      </div>
      <div className="crew-note" role="status">
        {standing(summary)}
        {keepNew ? '. Kept shared: new ones go too.' : ''}
      </div>
      <div className="crew-actions">
        {!keepNew && summary.unshared > 0 && (
          <button className="btn primary" disabled={!canShare || busy} onClick={onShare}>
            {kind === TRACK_KIND
              ? `Share ${countOf(summary.unshared, 'track', 'tracks')}…`
              : canKeep
                ? `Keep ${kindWords(kind)} shared…`
                : `Share ${countOf(summary.unshared, kindWord(kind), kindWords(kind))}…`}
          </button>
        )}
        {!keepNew && summary.unshared === 0 && canKeep && (
          <button className="btn" disabled={!canShare || busy} onClick={onShare}>
            Keep {kindWords(kind)} shared…
          </button>
        )}
        {(live || keepNew) && (
          <button
            className="btn danger"
            disabled={busy}
            aria-label={armed === stopId ? `Tap again to stop sharing your ${kindWords(kind)}` : `Stop sharing your ${kindWords(kind)}`}
            onClick={() => (armed === stopId ? onStop() : onArm(stopId))}
          >
            {armed === stopId ? 'Tap again to stop' : keepNew ? 'Stop sharing these' : 'Stop all'}
          </button>
        )}
      </div>
      {busy && <div className="crew-note">Asking the crew app…</div>}
      {said && !busy && (
        <div className={said.error ? 'crew-message error' : 'crew-message'} role={said.error ? 'alert' : 'status'}>
          {said.text}
        </div>
      )}
    </li>
  )
}

/** A crew-mate's mark, from a tap on the map: whose, when, and their words as text. Read-only. */
export function CrewMarkSheet({ drawn, onClose }: { drawn: DrawnMark; onClose: () => void }) {
  const { item, mark, style } = drawn
  const label = mark.symbol ? symbolLabel(mark.symbol) : 'pin'
  const when = [mark.markedAt ? `Marked ${shortWhen(mark.markedAt)}` : null, item.sharedAt ? `shared ${shortWhen(item.sharedAt)}` : null]
    .filter(Boolean)
    .join(', ')
  return (
    <div className="feature-sheet feature-read crew-mark-sheet">
      <div className="sheet-header">
        <span className="crew-kind-icon crew-mark-ring" style={{ borderColor: style.color }} aria-hidden="true">
          <SymbolIcon symbol={mark.symbol || null} color={style.color} />
        </span>
        <h2 className="read-name">{crewMarkTitle(item.by.label, label)}</h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="sheet-scroll">
        {/* Their words, as text: never a link, never markup. */}
        {mark.name && <div className="crew-mark-name">{mark.name}</div>}
        <div className="sheet-stat">{formatCoord(mark.position, getUnitSettings().coords)}</div>
        {when && <div className="sheet-stat">{when.charAt(0).toUpperCase() + when.slice(1)}</div>}
        {mark.notes && <div className="crew-mark-notes">{mark.notes}</div>}
      </div>
      <div className="read-footer">Shared with the crew in the crew app. Read-only: it stays theirs.</div>
    </div>
  )
}
