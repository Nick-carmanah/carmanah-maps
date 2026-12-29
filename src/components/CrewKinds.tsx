import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import type { CrewSession, DrawnMark, KindSummary } from '../lib/crew/session'
import { isMarkKind, kindLabel, kindSymbol, kindWord, kindWords, sortKinds, TRACK_KIND } from '../lib/crew/kinds'
import { isStayingType } from '../lib/crew/mark-item'
import {
  audienceLine,
  countOf,
  crewMarkTitle,
  DANGER_TREE_NOTE,
  keepWords,
  kindOutcomeWords,
  KINDS_PROMISE,
  LONG_WAITS_MANY,
  MARK_WHAT_IS_SENT,
  shortWhen,
  staysWords,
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
 *  - A kind of mark: kept shared on this deployment (it and each new one,
 *    until switched off or the deployment changes). The plain words come
 *    before anything is sent, every time: a mark's type, place and time go,
 *    its name and notes stay on the phone.
 *  - A kind that stays (danger trees): switching it off stops new ones only;
 *    those shared stay with the crew until someone takes them off.
 *
 * Every share goes through the confirm sheet (who will see it, what is sent);
 * every stop takes two taps. What a row says is only what is known, item by
 * item: never all or nothing, never silent.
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
    const outcome = kindOutcomeWords(out)
    const text =
      out.ok && session.isKept(kind)
        ? `${outcome} Kept shared on this deployment: new ${kindWords(kind)} go too.`
        : out.ok && isMarkKind(kind)
          ? `${outcome} New ${kindWords(kind)} aren’t shared by themselves.`
          : outcome
    setSaid((prev) => ({ ...prev, [kind]: { text, error: !out.ok } }))
  }
  const stopKind = async (kind: string) => {
    setArmed(null)
    setBusy(kind)
    const out = await session.stopKind(kind)
    setBusy(null)
    setSaid((prev) => ({ ...prev, [kind]: { text: stoppedKindWords(out, kindWords(kind)), error: out.notConfirmed > 0 } }))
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
          {unshareable.plain > 0 && (
            <p className="crew-note">
              {countOf(unshareable.plain, 'plain pin isn’t', 'plain pins aren’t')} listed: with its name and notes staying on this phone, the crew
              would see only a dot. Give it a type to share it.
            </p>
          )}
          {unshareable.otherSymbols > 0 && (
            <p className="crew-note">
              {countOf(unshareable.otherSymbols, 'pin has a symbol', 'pins have symbols')} the crew app doesn’t take yet (an NWCG one, say), so{' '}
              {unshareable.otherSymbols === 1 ? 'it isn’t' : 'they aren’t'} listed.
            </p>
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
  const summary = session.kindSummary(kind)
  const n = summary.unshared + summary.refused
  if (kind === TRACK_KIND)
    return [
      `This shares the ${countOf(n, 'finished track', 'finished tracks')} on your map that ${n === 1 ? 'isn’t' : 'aren’t'} shared yet. A track you’re recording isn’t, and a new track is shared only when you share it.`,
      TRACK_WHAT_IS_SENT,
      LONG_WAITS_MANY,
    ]
  const type = kindSymbol(kind)
  return keepWords({ one: kindWord(kind), many: kindWords(kind), count: n, keepNew: keepsNew(session), stays: isStayingType(type), dangerTree: type === 'danger-tree' })
}

function confirmAction(kind: string, session: CrewSession): string {
  if (kind === TRACK_KIND) return `Share ${countOf(session.kindSummary(kind).unshared, 'track', 'tracks')}`
  return keepsNew(session) ? `Keep ${kindWords(kind)} shared` : `Share ${kindWords(kind)}`
}

interface RowProps {
  kind: string
  first: Parameters<typeof FeatureIcon>[0]['feature']
  summary: KindSummary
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
  if (s.refused) parts.push(`${s.refused} refused by the crew app (why is on each one’s sheet)`)
  if (s.pending) parts.push(`${s.pending} ${s.pending === 1 ? 'goes' : 'go'} when you close ${s.pending === 1 ? 'its sheet' : 'their sheets'}`)
  if (s.unshared - s.pending > 0) parts.push(`${s.unshared - s.pending} not shared`)
  if (s.cant) parts.push(`${s.cant} can’t be shared`)
  if (s.notHere) parts.push(`${s.notHere} more shared that ${s.notHere === 1 ? 'isn’t' : 'aren’t'} on your map now`)
  return parts.join(', ') || 'None shared'
}

function KindRow({ kind, first, summary, canKeep, canShare, busy, armed, said, onShare, onArm, onStop }: RowProps) {
  const label = kindLabel(kind)
  const keepNew = summary.kept
  const live = summary.sent + summary.waiting + summary.notConfirmed + summary.notHere > 0
  const stopId = `stop:${kind}`
  const many = kindWords(kind)
  const stopLabel = summary.stays ? 'Stop sharing new ones' : keepNew ? 'Stop sharing these' : 'Stop all'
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
        {keepNew ? '. Kept shared on this deployment: new ones go too.' : ''}
        {summary.ended ? '. Kept shared on another deployment, so that ended: new ones aren’t shared now.' : ''}
      </div>
      {summary.stays && live && <div className="crew-note">{staysWords(many)}</div>}
      <div className="crew-actions">
        {!keepNew && (summary.unshared > 0 || summary.refused > 0 || canKeep) && (
          <button className={summary.unshared > 0 ? 'btn primary' : 'btn'} disabled={!canShare || busy} onClick={onShare}>
            {kind === TRACK_KIND
              ? `Share ${countOf(summary.unshared + summary.refused, 'track', 'tracks')}…`
              : canKeep
                ? `Keep ${many} shared…`
                : `Share ${countOf(summary.unshared + summary.refused, kindWord(kind), many)}…`}
          </button>
        )}
        {(live || keepNew) && (!summary.stays || keepNew) && (
          <button
            className="btn danger"
            disabled={busy}
            aria-label={armed === stopId ? `Tap again to stop sharing your ${many}` : `Stop sharing your ${many}`}
            onClick={() => (armed === stopId ? onStop() : onArm(stopId))}
          >
            {armed === stopId ? 'Tap again to stop' : stopLabel}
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

/**
 * A crew-mate's mark, from a tap on the map: its type, who shared it and
 * when. Nothing anyone typed comes with it. Read-only, but for a kind that
 * stays (danger trees) the crew app may let this person take it off for the
 * whole crew: offered only when its list says so, asked once, and said only
 * as far as it is known. Taking it off is not hiding it on this phone.
 */
export function CrewMarkSheet({
  drawn,
  session,
  onClose,
  onSaid,
}: {
  drawn: DrawnMark
  session?: CrewSession
  onClose: () => void
  /** What a take-off came to, said where it is still seen once the sheet has closed (the mark leaves the map). */
  onSaid?: (text: string, error: boolean) => void
}) {
  const { item, mark, style } = drawn
  const label = mark.type ? symbolLabel(mark.type) : 'Mark'
  const [snap, setSnap] = useState(session?.state)
  useEffect(() => {
    if (!session) return
    setSnap(session.state)
    return session.subscribe(() => setSnap(session.state))
  }, [session])
  const [asking, setAsking] = useState(false)
  const [said, setSaid] = useState<{ text: string; error: boolean } | null>(null)
  const removing = snap?.crewRemoving.get(item.id)
  const queued = !!session && !!snap && session.crewRemovalWaiting(item.id)
  const when = [mark.markedAt ? `Marked ${shortWhen(mark.markedAt)}` : null, item.sharedAt ? `shared ${shortWhen(item.sharedAt)}` : null]
    .filter(Boolean)
    .join(', ')
  const takeOff = async () => {
    if (!session) return
    setAsking(false)
    const out = await session.removeForCrew(item.id)
    if (out.ok && out.removed) {
      setSaid({ text: 'Taken off for the crew.', error: false })
      onSaid?.(`Taken off for the crew: ${label.toLowerCase()} from ${item.by.left ? 'someone no longer on the crew' : item.by.label}.`, false)
    }
    else if (out.ok) setSaid({ text: 'Taking it off for the crew: the crew app does it when it has signal. Until then the crew still has it.', error: false })
    else
      setSaid({
        text:
          out.code === 'no-answer' || out.code === 'nonsense' || out.code === 'broken'
            ? 'Not confirmed: the crew app didn’t answer, so the crew may still have it.'
            : out.message,
        error: true,
      })
  }
  return (
    <div className="feature-sheet feature-read crew-mark-sheet">
      <div className="sheet-header">
        <span className="crew-kind-icon crew-mark-ring" style={{ borderColor: style.color }} aria-hidden="true">
          <SymbolIcon symbol={mark.type || null} color={style.color} />
        </span>
        <h2 className="read-name">{crewMarkTitle(item.by, label)}</h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="sheet-scroll">
        <div className="sheet-stat">{formatCoord(mark.position, getUnitSettings().coords)}</div>
        {when && <div className="sheet-stat">{when.charAt(0).toUpperCase() + when.slice(1)}</div>}
        <div className="crew-note">Only its type, place and time are shared: what its maker wrote stays on their phone.</div>
        {mark.type === 'danger-tree' && <div className="crew-note">{DANGER_TREE_NOTE}</div>}
        {isStayingType(mark.type) && <div className="crew-note">It stays with the crew until someone takes it off.</div>}
        {(removing === 'waiting' || queued) && (
          <div className="crew-note" role="status">
            Taking it off for the crew: waiting for signal. Until the crew app sends it, the crew still has it.
          </div>
        )}
        {item.canRemove && session && !queued && removing !== 'waiting' && (
          <div className="crew-section">
            {!asking ? (
              <button className="btn danger" disabled={removing === 'removing'} onClick={() => setAsking(true)}>
                {removing === 'removing' ? 'Taking it off…' : 'Take it off for the whole crew…'}
              </button>
            ) : (
              <div className="crew-confirm-inline" role="group" aria-label="Take it off for the whole crew">
                <p>
                  Take this {label.toLowerCase()} off for everyone on the crew? It goes from every crew-mate’s map, not only yours. To hide crew{' '}
                  {label.toLowerCase()} marks on your map only, switch them off under Layers → Crew.
                </p>
                <div className="crew-actions">
                  <button className="btn danger" onClick={() => void takeOff()}>
                    Take it off for everyone
                  </button>
                  <button className="btn" onClick={() => setAsking(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {said && (
          <div className={said.error ? 'crew-message error' : 'crew-message'} role={said.error ? 'alert' : 'status'}>
            {said.text}
          </div>
        )}
      </div>
      <div className="read-footer">
        {item.canRemove
          ? 'Shared with the crew in the crew app. It can’t be changed here, only taken off for the crew.'
          : 'Shared with the crew in the crew app. Read-only: it stays theirs.'}
      </div>
    </div>
  )
}
