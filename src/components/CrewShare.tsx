import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CrewStatus } from '../lib/crew/bridge'
import { LIST_EVERY_MS, type CrewSession, type DrawnTrack, type ShareView } from '../lib/crew/session'
import { CREW_PATTERNS, type CrewStyle } from '../lib/crew/styles'
import {
  asOfLine,
  audienceLine,
  countOf,
  CREW_PROMISE,
  crewTrackTitle,
  emptyListLine,
  IMPORT_DOUBLES,
  importedSheetLine,
  keptLine,
  LAYER_PROMISE,
  listBrokenLine,
  LONG_WAITS,
  NEWER_TYPE_LABEL,
  DANGER_TREE_NOTE,
  MARK_DELETES,
  markEditsWords,
  MARK_WHAT_IS_SENT,
  MARK_WHERE,
  staysWords,
  conditionLine,
  SAFE_NOT_ASSESSMENT,
  myShareWord,
  olderLine,
  SHARE_PROMISE,
  shareStateLine,
  shareStateWord,
  shortWhen,
  WHAT_IS_SENT,
  treeKeptLine,
} from '../lib/crew/words'
import { kindLabel, kindOf, kindSymbol, kindWord, kindWords, markKind } from '../lib/crew/kinds'
import { isStayingType } from '../lib/crew/mark-item'
import type { UserFeature } from '../lib/features'
import SymbolIcon from './SymbolIcon'
import { CrewKindsSheet, TreeConditionControls } from './CrewKinds'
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

/** What a confirm sheet says for one mark, before anything is sent. `imported`: it came in from outside (arrived.ts). */
export function markConfirmLines(type: string, many: string, imported = false): string[] {
  return [
    MARK_WHAT_IS_SENT,
    markEditsWords(isStayingType(type)),
    isStayingType(type) ? staysWords(many) : MARK_DELETES,
    ...(type === 'danger-tree' ? [DANGER_TREE_NOTE] : []),
    ...(imported ? [IMPORT_DOUBLES] : []),
    MARK_WHERE,
    LONG_WAITS,
  ]
}

/** In a saved track's or a mark's sheet: Share with crew, or how its share stands, with what can be done about it. */
export function CrewShareSection({ feature, view, session, status }: SectionProps) {
  const [confirm, setConfirm] = useState<null | 'new' | 'changed' | 'again'>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [armed, arm, disarm] = useArmed()
  const [kindsOpen, setKindsOpen] = useState(false)
  // The sheet opening is one of the times to ask the crew app again.
  useEffect(() => session.refresh('sheet'), [session])
  const isMark = view.kind !== 'unknown' && view.item === 'mark'
  const thing = isMark ? 'mark' : 'track'
  const kind = kindOf(feature)
  // A shared danger tree given another type here is still the crew's danger tree: its words are a danger tree's.
  const sharedAs = view.kind === 'shared' && view.retyped ? (view.record.symbol ?? '') : ''
  const kindName = sharedAs ? kindWords(markKind(sharedAs)) : kind ? kindWords(kind) : 'marks'
  const type = sharedAs || (kind ? kindSymbol(kind) : '')
  const stays = isMark && (view.kind === 'shared' ? !!view.stays : isStayingType(type))

  /** Say the result against the share as it is once the call is done. */
  // What was said holds for the share, its state and the deployment shown when it was said (another named: it goes).
  const aboutHere = (view: ShareView) => `${aboutOf(view)}@${session.deployment ?? ''}`
  const say = (text: string, error: boolean) => setSaid({ text, error, about: aboutHere(session.view(feature)) })
  const stop = async (id: string) => {
    disarm()
    if (isMark) {
      // Every version of this mark on this deployment (a move with no signal can leave two), and nothing of it goes again by
      // itself; of what this button showed (the crew's tree for the tree's note, else the pin's share).
      const all = await session.stopMark(feature.id, { byPerson: true, forId: id })
      // A danger tree of this mark below what was stopped (older notes) stays with the crew: said so, not as a fault.
      const tree = all.kept ? ` ${treeKeptLine(true)}` : all.keptPending ? ` ${treeKeptLine(false)}` : ''
      if (!all.ok && all.code === 'tree-kept') say(all.message ?? treeKeptLine(true), false)
      else if (!all.ok) {
        // The crew app's own words for a refusal of the join's (cleaned in bridge.ts), else ours.
        const appWords = all.code === 'no-answer' ? undefined : all.message
        say(appWords ?? 'The crew app didn’t answer, so stopping isn’t confirmed: the crew may still have it. Stop again.', true)
      }
      else if (all.waiting) say(`Stopping: the crew app does it when it has signal.${tree}`, false)
      // Only `gone`: it was off already, or a newer version (a danger tree, from another phone) is live in its place; never
      // said taken off by this Stop (§16.9 item 6). The list is read again.
      else if (!stays && all.gone)
        say(`This ${kind ? kindWord(kind).toLowerCase() : 'mark'} isn’t shared any more. What the crew has shows in Layers → Crew → Shared by you.`, false)
      // Another share of this pin still shared (a first one not confirmed, the tree beside it): only this one is said stopped.
      else if (!stays && session.sharedBeside(feature.id, id)) say('Stopped sharing.', false)
      else say(stays ? 'Taken off for the crew. It stays on your map.' : 'Stopped sharing. The crew no longer gets this mark.', false)
      return
    }
    // Tapped here: a mark whose kind is kept shared is left out of it from now on.
    const out = await session.stopSharing(id, { byPerson: true })
    if (!out.ok) say(out.code === 'no-answer' ? 'The crew app didn’t answer, so stopping isn’t confirmed.' : out.message, true)
    else
      say(
        out.removed
          ? stays
            ? 'Taken off for the crew. It stays on your map.'
            : `Stopped sharing. The crew no longer gets this ${thing}.`
          : 'Stopping: the crew app does it when it has signal.',
        false,
      )
  }
  /** Said before the first share of a mark: the crew never reads its name or notes. */
  const textStays = isMark ? <div className="crew-note">{MARK_WHAT_IS_SENT}</div> : null
  const assessment = isMark && type === 'danger-tree' ? <div className="crew-note">{DANGER_TREE_NOTE}</div> : null

  let body
  if (view.kind === 'unknown') {
    body = (
      <div className="crew-note crew-cannot">
        The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.
      </div>
    )
  } else if (view.kind === 'none' && view.problem) {
    // The crew app would refuse it: say why, and offer nothing to tap.
    body = <div className="crew-note crew-cannot">{view.problem}</div>
  } else if (view.kind === 'none' && view.kept === 'pending') {
    // Its kind is kept shared: it goes once the person is done with it.
    body = (
      <>
        <div className="crew-state" role="status">
          <span className="crew-state-word">Shared when you close this</span>
          <span>Your {kindName} are kept shared on this deployment, so this one goes to the crew when you close this sheet.</span>
        </div>
        {textStays}
        <div className="crew-actions">
          <button className="btn" onClick={() => void session.leaveOut(feature.id)}>
            Don’t share this one
          </button>
        </div>
        <div className="crew-note">{CREW_PROMISE}</div>
      </>
    )
  } else if (view.kind === 'none') {
    body = (
      <>
        {view.imported && <div className="crew-note">{importedSheetLine(kindName)}</div>}
        {view.kept === 'stopped' && (
          <div className="crew-note">Not shared: you stopped sharing this one. Your other {kindName} are kept shared.</div>
        )}
        {view.kept === 'held' && view.held && !view.replaceGone && <div className="crew-note">Not shared by itself: {view.held}</div>}
        {view.kept === 'held' && view.held && view.replaceGone && (
          <div className="crew-note" role="status">
            {view.held}
          </div>
        )}
        {view.refused && !view.replaceGone && (
          <div className="crew-note" role="status">
            Not shared: the crew app refused it. {view.refused}
          </div>
        )}
        {view.stopRefused && (
          <div className="crew-note" role="status">
            Not taken off: the crew app refused it. {view.stopRefused} What the crew has shows in Layers → Crew → Shared by you.
          </div>
        )}
        {view.replaceGone && view.refused && (
          <div className="crew-note" role="status">
            {view.refused}
          </div>
        )}
        <button className="btn primary crew-share-btn" onClick={() => setConfirm('new')}>
          {view.replaceGone ? 'Share it as it is now' : 'Share with crew'}
        </button>
        {textStays}
        {assessment}
        <div className="crew-note">{isMark ? CREW_PROMISE : SHARE_PROMISE}</div>
      </>
    )
  } else if (view.elsewhere) {
    // Shared on another deployment: nothing about it is known here, and Stop can't reach it from here.
    const problem = session.problemOf(feature)
    const stopping = view.state === 'removing' || view.state === 'stopping'
    body = (
      <>
        <div className="crew-state" role="status">
          <span className="crew-state-word">{stopping ? 'Being stopped on another deployment' : 'Shared on another deployment'}</span>
          <span>
            {stopping
              ? `You asked to stop sharing this ${thing} on another deployment than the one the crew app shows now; whether it has gone is known only there. To stop it again, go back to that deployment.`
              : `You shared this ${thing} on another deployment than the one the crew app shows now, so nothing about it is known here. To stop it there, go back to that deployment.`}
          </span>
        </div>
        {problem ? (
          <div className="crew-note crew-cannot">{problem}</div>
        ) : (
          <button className="btn primary crew-share-btn" onClick={() => setConfirm('new')}>
            Share with this crew
          </button>
        )}
        {textStays}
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
        {view.stopRefused && (
          <div className="crew-note" role="status">
            Not taken off: the crew app refused it. {view.stopRefused}
          </div>
        )}
        {isMark && view.kept && live && <div className="crew-note">Kept shared with your {kindName} on this deployment.</div>}
        {isMark && live && <div className="crew-note">The crew gets its type, place and time; its name and notes stay on this phone.</div>}
        {changed && live && isMark && !view.changeRefused && !view.retyped && <EditLine outcome={session.editOutcome(feature, record)} />}
        {changed && live && isMark && view.changeRefused && (
          <div className="crew-note">
            Your change couldn’t be sent: {view.changeRefused} {sent ? 'The crew has it as it was.' : 'What you shared before stays as it was.'}
          </div>
        )}
        {changed && live && !isMark && (
          <div className="crew-note">
            {sent ? 'Changed since you shared it: the crew has it as it was then.' : 'Changed since you tapped Share.'}
          </div>
        )}
        {older.length > 0 && olderLine(view) && <div className="crew-note crew-older">{olderLine(view)}</div>}
        {live && !isMark && <div className="crew-note">If you delete this track, the crew keeps it until you stop sharing it.</div>}
        {live && isMark && !stays && <div className="crew-note">Deleting it stops sharing it with the crew too.</div>}
        {live && stays && view.retyped && (
          <div className="crew-note" role="status">
            {view.condition ? (
              <>
                You gave this pin another type on this phone. The crew’s list still has it as{' '}
                {view.condition.state === 'safe' ? 'a safe tree' : 'a danger tree'} where you shared it: changing its type here doesn’t change it
                for them.{' '}
                {view.canChange
                  ? `For the crew, ${session.conditionShownFor(view) === 'safe' ? 'mark it a danger tree again' : 'mark it safe'} or take it off for the crew below.`
                  : 'To take it off for the crew, use the button below.'}
              </>
            ) : (
              <>
                You gave this pin another type on this phone. What you shared was a danger tree, and changing its type here doesn’t change what goes
                to the crew. To take it off for the crew, use the button below.
              </>
            )}
          </div>
        )}
        {live && stays && <div className="crew-note">{staysWords(kindName)} To take this one off for everyone, use the button below.</div>}
        {/* What the crew sees: only the crew's list says, with when it was made; nothing before the list has it. */}
        {live && stays && view.condition && (
          <div className="crew-state" role="status">
            <span>
              The crew’s list{view.conditionAsOf ? ` (as of ${shortWhen(view.conditionAsOf)})` : ''} has it as{' '}
              {view.condition.state === 'safe' ? 'a safe tree' : 'a danger tree'}.
              {conditionLine(view.condition) ? ` ${conditionLine(view.condition)}` : ''}
            </span>
            {view.condition.state === 'safe' && <span className="crew-note">{SAFE_NOT_ASSESSMENT}</span>}
          </div>
        )}
        {live && stays && sent && !view.condition && (
          <div className="crew-note">What the crew sees of it shows here once the crew’s list has it.</div>
        )}
        {live && stays && sent && (
          <TreeConditionControls
            session={session}
            itemId={record.id}
            shown={session.conditionShownFor(view)}
            canChange={!!view.canChange}
          />
        )}
        {live && assessment}
        <div className="crew-actions">
          {/* Try again sends the same id, which the crew app counts as the item it may already have: never for one changed since. */}
          {state === 'sending' && !busy && !changed && (
            <button className="btn" onClick={() => setConfirm('again')}>
              Try again
            </button>
          )}
          {/* A danger tree is never replaced by another type: a retyped one offers only what its words say. */}
          {changed && live && !busy && (!isMark || (!!view.changeRefused && !view.retyped)) && (
            <button className="btn primary" onClick={() => setConfirm('changed')}>
              Share this version
            </button>
          )}
          {live && (
            <button className="btn danger" disabled={busy} onClick={() => (armed ? void stop(record.id) : arm())}>
              {stays ? (armed ? 'Tap again: off for everyone' : 'Take it off for the crew') : armed ? 'Tap again to stop sharing' : 'Stop sharing'}
            </button>
          )}
          {(state === 'removing' || state === 'stopping') && (
            <button className="btn" disabled={busy} onClick={() => void stop(record.id)}>
              Stop again
            </button>
          )}
          {/* A mark's versions are one thing: no control for one of them (its Stop stops them all). */}
          {sent &&
            !isMark &&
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
      {said && said.about === aboutHere(view) && (
        <div className={said.error ? 'crew-message error' : 'crew-message'} role={said.error ? 'alert' : 'status'}>
          {said.text}
        </div>
      )}
      {/* All of a kind is on the one share screen, never a button per kind here. */}
      {view.kind !== 'unknown' && (
        <button className="btn link crew-more-link" onClick={() => setKindsOpen(true)}>
          Share more with crew…
        </button>
      )}
      {kindsOpen && <CrewKindsSheet session={session} onClose={() => setKindsOpen(false)} />}
      {confirm && (
        <CrewShareConfirm
          session={session}
          title={confirm === 'changed' ? 'Share this version with the crew?' : `Share this ${thing} with the crew?`}
          {...(isMark ? { lines: markConfirmLines(type, kindName, feature.importedAt !== undefined) } : {})}
          onCancel={() => setConfirm(null)}
          onShare={async (crewKey) => {
            const current = view.kind === 'shared' ? view.record : undefined
            // Only to the deployment the confirm showed.
            const out =
              confirm === 'changed' && current
                ? await session.shareChanged(feature, current, crewKey)
                : confirm === 'again' && current
                  ? await session.share(feature, current, undefined, crewKey)
                  : await session.share(feature, undefined, undefined, crewKey)
            // The crew app is on another deployment now: the confirm stays, showing who would get it now.
            if (!out.ok && out.code === 'crew-changed') return out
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

/** What closing a changed mark's sheet will do, said as it is. */
function EditLine({ outcome }: { outcome: ReturnType<CrewSession['editOutcome']> }) {
  if (outcome.will === 'go') return <div className="crew-note">Changed: the crew gets it as it is now when you close this sheet.</div>
  if (outcome.will === 'wait')
    return (
      <div className="crew-note">
        Changed: what you shared stays as it was for now. It goes as it is now once the crew app can share again: {outcome.why}
      </div>
    )
  return (
    <div className="crew-note">
      Changed here, and this version won’t go to the crew: {outcome.why} What you shared stays as it was; to take it off for the crew, stop
      sharing it.
    </div>
  )
}

interface ConfirmProps {
  session: CrewSession
  title: string
  /** What is said under who will see it; a track's words when not given. */
  lines?: readonly string[]
  /** The button's words ("Share with crew"). */
  action?: string
  /** The other button's words ("Cancel"). */
  cancel?: string
  /**
   * Share tapped, with the deployment this confirm showed (its crewKey; null when the crew app named none): what is shared
   * goes there only. An answer that the crew app is on another deployment now (`crew-changed`) keeps this open, showing
   * who would get it now, to be asked again.
   */
  onShare: (crewKey: string | null) => Promise<void | { ok: boolean; code?: string }>
  onCancel: () => void
}

/** Who will see it and what is sent, before anything is. */
export function CrewShareConfirm({ session, title, lines, action = 'Share with crew', cancel = 'Cancel', onShare, onCancel }: ConfirmProps) {
  const [status, setStatus] = useState<CrewStatus | null | 'asking'>('asking')
  const [sending, setSending] = useState(false)
  /** At the tap the crew app named another deployment, or couldn't share: nothing was sent, and the sheet shows it as it is now. */
  const [moved, setMoved] = useState(false)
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

  // Share is offered only with a deployment named: what goes is pinned to it.
  const canShare = status !== 'asking' && status !== null && status.canShare && status.crewKey !== null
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
        ) : status.crewKey === null ? (
          <p role="alert">The crew app hasn’t said which deployment you’re on yet, so nothing is shared from here. Try again in a moment.</p>
        ) : (
          <>
            {moved && (
              <p role="alert">Nothing was sent: the crew app’s answer changed since this opened. Check who will see it now, then share again.</p>
            )}
            <p className="crew-confirm-who">{audienceLine(status)}</p>
            {lines ? (
              <>
                {lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
                <p className="crew-note">{CREW_PROMISE} You can stop sharing at any time.</p>
              </>
            ) : (
              <>
                <p>{WHAT_IS_SENT}</p>
                <p>{LONG_WAITS}</p>
                <p className="crew-note">{SHARE_PROMISE} You can stop sharing it at any time.</p>
              </>
            )}
          </>
        )}
        <div className="crew-actions">
          {canShare ? (
            <button
              className="btn primary"
              disabled={sending}
              onClick={async () => {
                setSending(true)
                // What goes, goes to the deployment shown here: asked once more at the tap, and if the crew app names
                // another (or can't share now), nothing is sent and this shows it as it is now.
                const now = await session.statusForTap()
                if (!now || !now.canShare || now.crewKey !== status.crewKey) {
                  setStatus(now)
                  setMoved(true)
                  setSending(false)
                  return
                }
                setMoved(false)
                const out = await onShare(status.crewKey)
                // The crew app answered that it is on another deployment now (§16.9 item 10): nothing went; shown as it is now.
                if (out && !out.ok && out.code === 'crew-changed') {
                  setStatus(await session.statusForTap())
                  setMoved(true)
                  setSending(false)
                }
              }}
            >
              {sending ? 'Sharing…' : action}
            </button>
          ) : (
            (status === null || (status !== 'asking' && status.canShare && status.crewKey === null)) && (
              <button className="btn" onClick={ask}>
                Try again
              </button>
            )
          )}
          {/* Once sent, there is nothing to cancel: the answer comes within 10 s. */}
          <button className="btn" disabled={sending} onClick={onCancel}>
            {cancel}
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

/** "Your track, 14:02", "Your Hotspot, 14:02" or the thing's own name: each row told apart, to the eye and to a screen reader. */
function rowNames(
  shares: readonly { id: string; featureId: string; sharedAt: number | null; item?: 'track' | 'mark'; symbol?: string }[],
  trackName?: (featureId: string) => string | undefined,
): Map<string, string> {
  const base = shares.map((s) => {
    const fallback = s.item === 'mark' ? `Your ${kindLabel(markKind(s.symbol ?? ''))}` : 'Your track'
    const name = (s.featureId && trackName?.(s.featureId)?.trim()) || fallback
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
  const { list, status, drawn, notDrawn, layerOn, listProblem, stopped, drawnMarks, marksNotDrawn, marksOff } = snap
  // snap is read so this redraws with the session; mine() reads the same state.
  const mine = snap && session.mine()
  const markTypes = snap && session.crewMarkTypes()
  const names = rowNames([...mine, ...stopped.filter((g) => !mine.some((m) => m.id === g.id))], trackName)
  const [armedId, setArmedId] = useState<string | null>(null)
  const [kindsOpen, setKindsOpen] = useState(false)
  /** What the last Stop on each row came to, said on the row until its state moves on. */
  const [stopSaid, setStopSaid] = useState<Record<string, { text: string; state: string }>>({})
  useEffect(() => {
    if (!armedId) return
    const t = setTimeout(() => setArmedId(null), 4000)
    return () => clearTimeout(t)
  }, [armedId])
  const stop = async (id: string) => {
    setArmedId(null)
    // Tapped on its row: a mark here as on its sheet (every version, never sent again by itself); left out of its kind kept shared from now on.
    const out = await session.stopShare(id)
    const text = !out.ok
      ? out.code === 'no-answer' || out.code === 'nonsense' || out.code === 'broken'
        ? 'Stopping is not confirmed: the crew app didn’t answer.'
        : out.message
      : out.removed
        ? out.gone
          ? 'It isn’t shared any more.'
          : 'Stopped.'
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
      <div className="crew-share-entry">
        <button className="btn" onClick={() => setKindsOpen(true)}>
          Share with crew…
        </button>
      </div>
      {kindsOpen && <CrewKindsSheet session={session} onClose={() => setKindsOpen(false)} />}
      {/* Plain while it is on: what goes to the crew by itself. */}
      {session.keptKinds().map((k) => (
        <div className="meta crew-more crew-kept-on" role="status" key={`kept-${k}`}>
          {keptLine(kindWords(k), session.keptPauseFor(k))}
        </div>
      ))}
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
        <button
          onClick={() => {
            // The person's own ask: the list at its pace whatever wait stands after failures, and status() too.
            session.askList()
            session.refresh('layer')
          }}
          aria-label="Ask the crew app again"
        >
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
      {/* Said only once a list of a run that named tracks is held: the danger trees' own run says nothing of tracks or other marks. */}
      {layerOn && list && snap.mainHeld && drawn.length === 0 && notDrawn.notYet === 0 && notDrawn.overLimit === 0 && markTypes.size === 0 && (
        <div className="meta crew-more">{emptyListLine(list)}</div>
      )}
      {/* A switch per kind of crew-mates' mark there is: crew danger trees without everyone's tracks. */}
      {[...markTypes.entries()]
        .sort((a, b) => kindLabel(markKind(a[0])).localeCompare(kindLabel(markKind(b[0]))))
        .map(([symbol, n]) => {
          // A plain pin among crew-mates' marks is a type this version doesn't know (plain pins are never shared): said so.
          const label = symbol ? kindLabel(markKind(symbol)) : `${NEWER_TYPE_LABEL} (update the app to see what it is)`
          const on = !marksOff.has(symbol)
          return (
            <label className="layer-row crew-kind-row" key={`kind-${symbol}`}>
              <input
                type="checkbox"
                checked={on}
                onChange={() => session.setMarksShown(symbol, !on)}
                aria-label={`Crew-mates’ ${kindWords(markKind(symbol))} on your map`}
              />
              <span className="crew-kind-icon" aria-hidden="true">
                <SymbolIcon symbol={symbol || null} />
              </span>
              <span className="name">
                Crew: {label}
                <div className="meta">
                  {/* A type switched off isn't asked for, so how many isn't known: only that it's hidden here. */}
                  {n > 0 ? `${countOf(n, 'shared', 'shared')}, ` : ''}
                  {/* Switched on but not yet in a list that named it: being asked for while an ask is going or due, else not known. */}
                  {on ? (n > 0 || session.typeListed(symbol) ? 'shown on your map' : session.listDue() ? 'asking the crew app for them' : 'none known yet') : 'hidden on your map only'}
                </div>
              </span>
            </label>
          )
        })}
      {snap.marksNotListed && (
        <div className="meta crew-more" role="status">
          This crew app can’t list crew-mates’ marks yet, so none is shown on your map.
        </div>
      )}
      {/* Entries that couldn't be read (not those past the reading limit, said below), in either run: said without a number. */}
      {list && list.skipped - list.cut > 0 && list.items.length > 0 && (
        <div className="meta crew-more">Some of the crew’s list couldn’t be read, so something taken off since may still show.</div>
      )}
      {marksNotDrawn.notYet > 0 && (
        <div className="meta crew-more">
          {countOf(marksNotDrawn.notYet, 'crew mark', 'crew marks')} couldn’t be read from the crew’s list, so {marksNotDrawn.notYet === 1 ? 'it isn’t' : 'they aren’t'}{' '}
          shown.
        </div>
      )}
      {snap.listBroken && (
        <div className="meta crew-more" role="status">
          {listBrokenLine({
            listHeld: !!snap.list,
            mainHeld: snap.mainHeld,
            // By the run's age when drawn, not only by its timer (a phone woken from sleep).
            dangerFresh: session.dangerUpToDate(),
            dangerCopyAsOf: snap.dangerCopyAsOf,
            dangerAsOf: snap.dangerAsOf,
            againInMinutes:
              snap.listAgainAt === null ? null : snap.listAgainAt - Date.now() > LIST_EVERY_MS + 1000 ? Math.round((snap.listAgainAt - Date.now()) / 60_000) : 0,
          })}
        </div>
      )}
      {marksNotDrawn.overLimit > 0 && (
        <div className="meta crew-more">
          {countOf(marksNotDrawn.overLimit, 'crew mark isn’t', 'crew marks aren’t')} drawn: the map shows danger trees first, then the newest.
        </div>
      )}
      {list && list.cut > 0 && (
        <div className="meta crew-more" role="status">
          The crew’s list is longer than this map reads at once, so the newest of the crew’s tracks and marks aren’t shown here.
        </div>
      )}
      {drawnMarks.length > 0 && <div className="meta crew-more">Tap a crew mark on the map to read it.</div>}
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
            const stays = share.item === 'mark' && isStayingType(share.symbol)
            const where = share.elsewhere
              ? 'Shared on another deployment than the one shown now.'
              : share.listed === false && (share.state === 'sent' || stopping)
                ? 'Not in the crew’s list now.'
                : null
            return (
              <div className="layer-row" key={share.id}>
                <span className="name">
                  {name}
                  <div className="meta">
                    {share.refused
                      ? `Refused by the crew app: ${share.refused}`
                      : share.stopRefused
                        ? `Not taken off: the crew app refused it. ${share.stopRefused}`
                        : myShareWord(share.state, share.busy)}
                  </div>
                  {where && <div className="meta">{where}</div>}
                  <div className="meta crew-stop-said" role="status">
                    {result && result.state === share.state ? result.text : ''}
                  </div>
                </span>
                {!share.refused && (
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
                  {armedId === share.id ? 'Tap again' : stopping ? 'Stop again' : stays ? 'Take off for crew' : 'Stop sharing'}
                </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {/* What goes by itself, said as it is: tracks never; a kind of mark kept shared, each new one made here; marks brought in, never. */}
      <div className="meta crew-more">{session.takesMarks ? LAYER_PROMISE : SHARE_PROMISE} Read-only here.</div>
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
