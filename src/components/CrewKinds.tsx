import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import type { CrewSession, DrawnMark, ImportAsk, KindSummary } from '../lib/crew/session'
import { isMarkKind, kindLabel, kindSymbol, kindWord, kindWords, sortKinds, TRACK_KIND } from '../lib/crew/kinds'
import { isStayingType } from '../lib/crew/mark-item'
import {
  audienceLine,
  changeConfirmWords,
  changeOutcomeWords,
  conditionLine,
  countOf,
  crewMarkTitle,
  pendingChangeWords,
  SAFE_NOT_ASSESSMENT,
  DANGER_TREE_NOTE,
  importAskLines,
  importKindsLine,
  IMPORT_LATER,
  keepWords,
  keptLine,
  kindOutcomeWords,
  KINDS_PROMISE,
  LONG_WAITS_MANY,
  NEWER_TYPE_LABEL,
  NEWER_TYPE_LINE,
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
 *    those shared stay with the crew; anyone on it can mark one safe.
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
  // Every kind kept shared has its row and its off switch, whatever is on the map now or the crew app takes.
  const kinds = sortKinds(new Set([...here.keys(), ...session.keptKinds()]))
  const unshareable = session.unshareable()
  const canShare = status !== 'asking' && status !== null && status.canShare
  const hasTracks = here.has(TRACK_KIND)
  const hasMarks = kinds.some(isMarkKind)

  /** Share tapped on a confirm: `crewKey` is the deployment it showed, the only one this goes to. */
  const shareKind = async (which: string, crewKey: string | null) => {
    // "imported:<kind>": those of the kind brought in (arrived.ts), shared only by this.
    const imported = which.startsWith(IMPORTED)
    const kind = imported ? which.slice(IMPORTED.length) : which
    setBusy(kind)
    if (imported) {
      const out = await session.shareImported({ kind, crewKey })
      setBusy(null)
      setConfirm(null)
      setSaid((prev) => ({ ...prev, [kind]: { text: kindOutcomeWords(out), error: !out.ok } }))
      return
    }
    const out = await session.shareKind(kind, crewKey)
    setBusy(null)
    setConfirm(null)
    const nothing = out.taken + out.waiting + out.notConfirmed + out.refused.length + (out.notTried ?? 0) + (out.pending ?? 0) === 0
    // Switched on with none to send now: said as that (the row says new ones go), never "Nothing new to share" after the switch took.
    const outcome = out.ok && nothing && isMarkKind(kind) && session.isKept(kind) ? 'None to send now.' : kindOutcomeWords(out)
    // The row says whether new ones go: not said twice.
    const text = out.ok && isMarkKind(kind) && !session.isKept(kind) ? `${outcome} New ${kindWords(kind)} aren’t shared by themselves.` : outcome
    setSaid((prev) => ({ ...prev, [kind]: { text, error: !out.ok } }))
  }
  const stopKind = async (kind: string) => {
    setArmed(null)
    setBusy(kind)
    const out = await session.stopKind(kind)
    setBusy(null)
    const words = [
      stoppedKindWords(out, kindWords(kind)),
      out.elsewhere ? `${countOf(out.elsewhere, 'more is', 'more are')} shared on another deployment: stop ${out.elsewhere === 1 ? 'it' : 'them'} from there.` : '',
      out.unsaved
        ? 'The phone couldn’t save that it’s switched off (it may be out of space): it holds while the map is open, and is saved when it can be.'
        : '',
    ]
      .filter(Boolean)
      .join(' ')
    setSaid((prev) => ({ ...prev, [kind]: { text: words, error: out.notConfirmed > 0 || !!out.unsaved } }))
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
          {snap.keptHeld && (
            <p role="alert">
              Nothing more is shared by itself for now: {snap.keptHeld}{' '}
              <button className="btn small" onClick={() => session.resumeKept()}>
                Try again
              </button>
            </p>
          )}
          {snap.keptUnsaved && (
            <p role="alert">
              The phone couldn’t save a switch-off (it may be out of space). It holds while the map is open, and is saved when it can be.
            </p>
          )}
          {kinds.length === 0 && <p>You have no tracks or marks to share yet.</p>}
          <ul className="crew-kinds-list">
            {kinds.map((kind) => (
              <KindRow
                key={kind}
                kind={kind}
                first={here.get(kind)?.[0]}
                summary={session.kindSummary(kind)}
                canKeep={isMarkKind(kind) && keepsNew(session) && session.takesType(kindSymbol(kind))}
                pause={session.keptPauseFor(kind)}
                heldAbove={snap.keptHeld}
                canShare={canShare && !snap.recordsUnreadable}
                busy={busy === kind}
                armed={armed}
                said={said[kind]}
                onShare={() => setConfirm(kind)}
                onShareImported={() => setConfirm(`${IMPORTED}${kind}`)}
                onArm={setArmed}
                onStop={() => void stopKind(kind)}
              />
            ))}
          </ul>
          {session.noTypeList && (
            <p className="crew-note">
              The crew app on this phone takes marks but hasn’t said which kinds, so none is shared from here yet: a kind it doesn’t take would
              be refused.
            </p>
          )}
          {!session.noTypeList &&
            [...unshareable.typesNotTaken].map(([type, count]) => (
              <p className="crew-note" key={`not-taken-${type}`}>
                {countOf(count, `${symbolLabel(type)} mark`, `${symbolLabel(type)} marks`)}: not shareable with this crew app yet, so{' '}
                {count === 1 ? 'it isn’t' : 'they aren’t'} listed.
              </p>
            ))}
          {snap.marksNotListed && (
            <p className="crew-note">
              This crew app can’t list crew-mates’ marks yet, so none of theirs is shown on your map. Sharing yours works as below.
            </p>
          )}
          {unshareable.marksNotTaken > 0 && (
            <p className="crew-note">The crew app on this phone shares tracks only, so your marks can’t be shared from here yet.</p>
          )}
          {unshareable.plain > 0 && (
            <p className="crew-note">
              {countOf(unshareable.plain, 'plain pin isn’t', 'plain pins aren’t')} listed: with its name and notes staying on this phone, the crew
              would see only a dot. Give it a type to share it.
            </p>
          )}
          {unshareable.safeTrees > 0 && (
            <p className="crew-note">
              {countOf(unshareable.safeTrees, 'Safe tree pin isn’t', 'Safe tree pins aren’t')} listed: the crew sees a safe tree when someone marks a
              shared danger tree safe for the crew, with who and when.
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
          onShare={(crewKey) => shareKind(confirm, crewKey)}
        />
      )}
    </div>
  )
  const page = typeof document === 'undefined' ? null : document.querySelector('.app')
  return page ? createPortal(sheet, page) : sheet
}

/**
 * The import's own result asks once (§16.9): the marks it brought, by kind
 * with counts, only of kinds this crew app takes and only when sharing is
 * possible on the deployment shown (session.importAsk; App shows this only
 * for an ask it answered). Who will see them, what goes, that danger trees
 * stay, and the plain line about a file a crew-mate made. Two answers:
 * Share, or Not now; closing it any other way is Not now. Nothing goes
 * before Share, and nothing of it ever goes by itself.
 */
export function CrewImportAskSheet({
  session,
  ask,
  onDone,
}: {
  session: CrewSession
  ask: ImportAsk
  /** Closed: with what sharing came to, when it was shared. */
  onDone: (said?: { text: string; error: boolean }) => void
}) {
  const total = ask.kinds.reduce((n, k) => n + k.count, 0)
  const staying = ask.kinds.find((k) => isStayingType(kindSymbol(k.kind)))
  const kinds = importKindsLine(ask.kinds.map((k) => ({ one: kindWord(k.kind), many: kindWords(k.kind), count: k.count })))
  return (
    <CrewShareConfirm
      session={session}
      title={total === 1 ? 'Share the mark you brought in with your crew?' : `Share the ${total} marks you brought in with your crew?`}
      lines={[`From what you brought in: ${kinds}.`, ...importAskLines({ stays: !!staying, manyStaying: staying ? kindWords(staying.kind) : undefined })]}
      action={total === 1 ? 'Share it' : `Share ${total}`}
      cancel="Not now"
      onCancel={() => onDone()}
      onShare={async (crewKey) => {
        const out = await session.shareImported({ ids: ask.ids, crewKey })
        onDone({ text: kindOutcomeWords(out), error: !out.ok })
      }}
    />
  )
}

/** New marks of a kind switched on are shared too (kinds.ts, KEEP_SHARING_NEW_MARKS): the session knows. */
const keepsNew = (session: CrewSession) => session.keepsNewMarks

/** A confirm for those of a kind brought in (arrived.ts): "imported:<kind>". */
const IMPORTED = 'imported:'

/** What the kind's own Share sends: not shared on this deployment (never shared, refused before, or shared on another deployment), never one brought in. */
const toShare = (s: KindSummary) => s.unshared + s.refused + s.elsewhere - s.importedElsewhere

/** What "Share the N brought in…" sends: brought in and not shared on this deployment, whether or not still shared on another. */
const broughtIn = (s: KindSummary) => s.imported + s.importedElsewhere

function confirmTitle(which: string, session: CrewSession): string {
  if (which.startsWith(IMPORTED)) {
    const kind = which.slice(IMPORTED.length)
    return `Share ${countOf(broughtIn(session.kindSummary(kind)), `${kindWord(kind)} you brought in`, `${kindWords(kind)} you brought in`)}?`
  }
  const kind = which
  const n = toShare(session.kindSummary(kind))
  if (kind === TRACK_KIND) return `Share ${countOf(n, 'track', 'tracks')} with the crew?`
  return keepsNew(session) ? `Keep your ${kindWords(kind)} shared?` : `Share your ${kindWords(kind)} with the crew?`
}

function confirmLines(which: string, session: CrewSession): string[] {
  if (which.startsWith(IMPORTED)) {
    const kind = which.slice(IMPORTED.length)
    const summary = session.kindSummary(kind)
    const elsewhere = summary.importedElsewhere
    const all = broughtIn(summary)
    return [
      ...(elsewhere
        ? [
            all === 1
              ? 'It is still shared on another deployment; this shares it with this crew too.'
              : `${elsewhere === 1 ? 'One of them is' : `${elsewhere} of them are`} still shared on another deployment; this shares ${elsewhere === 1 ? 'it' : 'them'} with this crew too.`,
          ]
        : []),
      ...importAskLines({ stays: isStayingType(kindSymbol(kind)), manyStaying: kindWords(kind) }).filter((line) => line !== IMPORT_LATER),
    ]
  }
  const kind = which
  const summary = session.kindSummary(kind)
  const n = toShare(summary)
  if (kind === TRACK_KIND)
    return [
      `This shares the ${countOf(n, 'finished track', 'finished tracks')} on your map that ${n === 1 ? 'isn’t' : 'aren’t'} shared yet. A track you’re recording isn’t, and a new track is shared only when you share it.`,
      TRACK_WHAT_IS_SENT,
      LONG_WAITS_MANY,
    ]
  const type = kindSymbol(kind)
  return keepWords({
    one: kindWord(kind),
    many: kindWords(kind),
    count: n,
    keepNew: keepsNew(session),
    stays: isStayingType(type),
    dangerTree: type === 'danger-tree',
    imported: broughtIn(summary),
  })
}

function confirmAction(which: string, session: CrewSession): string {
  if (which.startsWith(IMPORTED)) {
    const kind = which.slice(IMPORTED.length)
    return `Share ${countOf(broughtIn(session.kindSummary(kind)), kindWord(kind), kindWords(kind))}`
  }
  const kind = which
  if (kind === TRACK_KIND) return `Share ${countOf(toShare(session.kindSummary(kind)), 'track', 'tracks')}`
  return keepsNew(session) ? `Keep ${kindWords(kind)} shared` : `Share ${kindWords(kind)}`
}

interface RowProps {
  kind: string
  /** One of the kind on the map, for its icon; none when none is (a kind kept shared all the same). */
  first?: Parameters<typeof FeatureIcon>[0]['feature']
  /** The hold already said at the top of the screen: not said again in the row. */
  heldAbove: string | null
  summary: KindSummary
  canKeep: boolean
  /** Why nothing kept shared goes by itself now (session.keptPause()), or null. */
  pause: string | null
  canShare: boolean
  busy: boolean
  armed: string | null
  said?: { text: string; error: boolean }
  onShare: () => void
  /** Share those of the kind brought in (arrived.ts): never by themselves. */
  onShareImported: () => void
  onArm: (id: string | null) => void
  onStop: () => void
}

/** "3 shared, 1 waiting for signal, 2 not shared": only what is known. */
function standing(s: KindSummary): string {
  const parts: string[] = []
  if (s.sent) parts.push(`${s.sent} shared`)
  if (s.notListed) parts.push(`${s.notListed} shared but not in the crew’s list now`)
  if (s.waiting) parts.push(`${s.waiting} waiting for signal`)
  if (s.notConfirmed) parts.push(`${s.notConfirmed} not confirmed`)
  if (s.stopping) parts.push(`${s.stopping} stopping`)
  if (s.refused) parts.push(`${s.refused} refused by the crew app (why is on each one’s sheet)`)
  if (s.pending) parts.push(`${s.pending} ${s.pending === 1 ? 'goes' : 'go'} when you close ${s.pending === 1 ? 'its sheet' : 'their sheets'}`)
  if (s.unshared - s.pending > 0) parts.push(`${s.unshared - s.pending} not shared`)
  if (s.imported) parts.push(`${s.imported} imported, not shared`)
  if (s.elsewhere) parts.push(`${s.elsewhere} shared on another deployment, not this one`)
  if (s.cant) parts.push(`${s.cant} can’t be shared`)
  if (s.notHere) parts.push(`${s.notHere} more shared that ${s.notHere === 1 ? 'isn’t' : 'aren’t'} on your map now`)
  if (s.retyped) parts.push(`${s.retyped} more shared as this type that you’ve since given another type here`)
  // What the crew has of those is on each one's sheet (from the crew's list), never claimed here.
  if (s.retypedHere)
    parts.push(`${s.retypedHere} shared as ${s.retypedHere === 1 ? 'a danger tree before you gave it' : 'danger trees before you gave them'} this type: see ${s.retypedHere === 1 ? 'its sheet' : 'their sheets'}`)
  if (!s.total && !parts.length) return 'None on your map now'
  return parts.join(', ') || 'None shared'
}

function KindRow({ kind, first, heldAbove, summary, canKeep, pause, canShare, busy, armed, said, onShare, onShareImported, onArm, onStop }: RowProps) {
  const label = kindLabel(kind)
  const keepNew = summary.kept
  const live = summary.sent + summary.notListed + summary.waiting + summary.notConfirmed + summary.notHere + summary.retyped > 0
  const shareable = toShare(summary)
  const stopId = `stop:${kind}`
  const many = kindWords(kind)
  const stopLabel = summary.stays ? 'Stop sharing new ones' : keepNew ? 'Stop sharing these' : 'Stop all'
  return (
    <li className="crew-kind" data-crew-kind={kind}>
      <div className="crew-kind-top">
        <span className="crew-kind-icon" aria-hidden="true">
          {first ? <FeatureIcon feature={first} /> : <SymbolIcon symbol={kind === TRACK_KIND ? null : kindSymbol(kind)} />}
        </span>
        <span className="crew-kind-name">
          {label} · {summary.total}
        </span>
      </div>
      <div className="crew-note" role="status">
        {standing(summary)}.
        {keepNew
          ? pause && pause === heldAbove
            ? ` Your ${many} are kept shared on this deployment, but none goes now (see above).`
            : ` ${keptLine(many, pause)}`
          : ''}
        {summary.ended ? ' Kept shared on another deployment, so that ended: new ones aren’t shared now.' : ''}
      </div>
      {summary.stays && live && <div className="crew-note">{staysWords(many)}</div>}
      <div className="crew-actions">
        {!keepNew && (shareable > 0 || canKeep) && (
          <button className={shareable > 0 ? 'btn primary' : 'btn'} disabled={!canShare || busy} onClick={onShare}>
            {kind === TRACK_KIND
              ? `Share ${countOf(shareable, 'track', 'tracks')}…`
              : canKeep
                ? `Keep ${many} shared…`
                : `Share ${countOf(shareable, kindWord(kind), many)}…`}
          </button>
        )}
        {broughtIn(summary) > 0 && (
          <button className="btn" disabled={!canShare || busy} onClick={onShareImported}>
            {broughtIn(summary) === 1 ? 'Share the one brought in…' : `Share the ${broughtIn(summary)} brought in…`}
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

/** A refusal's words as the crew app gave them (one of the join's, already cleaned and cut). */
const refusedWords = (refused: { message: string }) => refused.message

/**
 * Changing a shared tree's condition for the whole crew (condition.ts): from
 * a danger tree to a safe tree and back, offered only where the crew app's
 * list says this person may. Asked once (it changes it for everyone), then
 * said only as far as it is known: no phone shows it safe before the crew's
 * list does. A change not yet gone can be taken back with one tap; one the
 * crew app refused stays said, in its words, until the person dismisses it.
 */
export function TreeConditionControls({
  session,
  itemId,
  shown,
  canChange,
}: {
  session: CrewSession
  itemId: string
  /** What this phone shows it as now. */
  shown: 'danger' | 'safe'
  canChange: boolean
}) {
  const [snap, setSnap] = useState(session.state)
  useEffect(() => {
    setSnap(session.state)
    return session.subscribe(() => setSnap(session.state))
  }, [session])
  const [asking, setAsking] = useState(false)
  const [said, setSaid] = useState<{ text: string; error: boolean } | null>(null)
  const note = snap && session.pendingChange(itemId)
  const busy = !!note && snap.changing.has(note.id)
  // On its way, stored and not yet in a list, or refused and not yet read: said by the note, and nothing new to tap until it goes.
  const open = !!note
  const to: 'danger' | 'safe' = shown === 'safe' ? 'danger' : 'safe'
  // What was said was about the tree as it was: once it shows otherwise, it goes.
  useEffect(() => setSaid(null), [shown])
  const change = async (target: 'danger' | 'safe', again?: string) => {
    setAsking(false)
    const out = again ? await session.retryChange(again) : await session.changeCondition(itemId, target)
    const words = changeOutcomeWords(target, out)
    // A note says it from now on; only what no note says is said here, and a refusal (of a Try again too) always.
    const refusal = !out.ok && !!out.code && !['no-answer', 'nonsense', 'broken'].includes(out.code)
    setSaid(session.pendingChange(itemId) && !refusal ? null : words)
  }
  const takeBack = async (id: string) => {
    const out = await session.cancelChange(id)
    setSaid(out.ok ? { text: 'Taken back: nothing was changed for the crew.', error: false } : { text: out.message, error: true })
  }
  return (
    <div className="crew-section crew-condition" data-crew-condition>
      {note && (
        <div className="crew-note" role="status">
          {pendingChangeWords(note.to, note.state, busy, !!note.unconfirmed)}
          {/* The crew app's own words for a refusal of the join's, cleaned in bridge.ts. */}
          {note.refused ? <span> {refusedWords(note.refused)}</span> : null}
        </div>
      )}
      {note && !busy && (note.state === 'sending' || note.state === 'waiting' || note.state === 'unsure') && (
        <div className="crew-actions">
          {(note.state === 'sending' || note.state === 'unsure') && (
            <button className="btn" onClick={() => void change(note.to, note.id)}>
              Try again
            </button>
          )}
          {note.state !== 'unsure' && (
            <button className="btn" onClick={() => void takeBack(note.id)}>
              Don’t send this change
            </button>
          )}
        </div>
      )}
      {note && (note.state === 'refused' || note.state === 'overruled') && (
        <div className="crew-actions">
          <button className="btn" onClick={() => void session.dismissChange(note.id)}>
            Dismiss
          </button>
        </div>
      )}
      {canChange && !busy && (!open || note.state === 'refused' || note.state === 'overruled') && (
        <>
          {!asking ? (
            <div className="crew-actions">
              <button className={to === 'safe' ? 'btn primary' : 'btn danger'} onClick={() => setAsking(true)}>
                {to === 'safe' ? 'Mark it safe for the crew…' : 'Mark it a danger tree again…'}
              </button>
            </div>
          ) : (
            <div className="crew-confirm-inline" role="group" aria-label={to === 'safe' ? 'Mark it safe for the crew' : 'Mark it a danger tree again'}>
              <p>{changeConfirmWords(to)}</p>
              <div className="crew-actions">
                <button className={to === 'safe' ? 'btn primary' : 'btn danger'} onClick={() => void change(to)}>
                  {to === 'safe' ? 'Mark safe for everyone' : 'Danger tree again for everyone'}
                </button>
                <button className="btn" onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {said && !busy && (
        <div className={said.error ? 'crew-message error' : 'crew-message'} role={said.error ? 'alert' : 'status'}>
          {said.text}
        </div>
      )}
    </div>
  )
}

/**
 * A crew-mate's mark, from a tap on the map: its type, who shared it and
 * when. Nothing anyone typed comes with it. Read-only, but a danger tree's
 * condition can be changed for the whole crew, where the crew app allows.
 */
export function CrewMarkSheet({
  drawn,
  session,
  onClose,
}: {
  drawn: DrawnMark
  session?: CrewSession
  onClose: () => void
}) {
  const { item, mark, style } = drawn
  const tree = mark.type === 'danger-tree'
  const shown = session?.conditionShown(item) ?? (tree ? 'danger' : null)
  // A type this version doesn't know (the list named one, the page has none): said as such, never as a plain pin.
  const newer = !mark.type && !!item.type
  const label = mark.type ? symbolLabel(mark.type) : newer ? NEWER_TYPE_LABEL.toLowerCase() : 'Mark'
  const when = [mark.markedAt ? `Marked ${shortWhen(mark.markedAt)}` : null, item.sharedAt ? `shared ${shortWhen(item.sharedAt)}` : null]
    .filter(Boolean)
    .join(', ')
  // The list's who and when only while this phone shows what the list says (not over this person's own change back to danger).
  const condition = tree && shown === (item.condition?.state ?? 'danger') ? conditionLine(item.condition) : null
  return (
    <div className="feature-sheet feature-read crew-mark-sheet">
      <div className="sheet-header">
        <span className="crew-kind-icon crew-mark-ring" style={{ borderColor: style.color }} aria-hidden="true">
          <SymbolIcon symbol={drawn.shownAs || null} color={style.color} />
        </span>
        <h2 className="read-name">
          {crewMarkTitle(item.by, label)}
          {tree && shown === 'safe' ? ', marked safe' : ''}
        </h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="sheet-scroll">
        {tree && (
          <div className="crew-state" role="status">
            <span className="crew-state-word">{shown === 'safe' ? 'Safe tree' : 'Danger tree'}</span>
            {condition && <span>{condition}</span>}
            {shown === 'safe' && <span className="crew-note">{SAFE_NOT_ASSESSMENT}</span>}
          </div>
        )}
        {newer && (
          <div className="crew-note" role="status">
            {NEWER_TYPE_LINE}
          </div>
        )}
        <div className="sheet-stat">{formatCoord(mark.position, getUnitSettings().coords)}</div>
        {when && <div className="sheet-stat">{when.charAt(0).toUpperCase() + when.slice(1)}</div>}
        <div className="crew-note">Only its type, place and time are shared: what its maker wrote stays on their phone.</div>
        {tree && shown === 'danger' && <div className="crew-note">{DANGER_TREE_NOTE}</div>}
        {tree && session && shown && (
          <TreeConditionControls session={session} itemId={item.id} shown={shown} canChange={!!item.canChange} />
        )}
      </div>
      <div className="read-footer">
        {tree && item.canChange
          ? 'Shared with the crew in the crew app. Only whether it is a danger tree or a safe tree can be changed here.'
          : 'Shared with the crew in the crew app. Read-only: it stays theirs.'}
      </div>
    </div>
  )
}
