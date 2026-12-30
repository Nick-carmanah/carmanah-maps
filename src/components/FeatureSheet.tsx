import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { displaySymbol } from '../lib/avenza-icons'
import { FEATURE_COLORS, type UserFeature } from '../lib/features'
import { DEFAULT_FENCE_RADIUS_M } from '../lib/fences'
import {
  attrValueValid,
  fieldNameProblem,
  isAutoLayer,
  isAvenzaPhotoField,
  layerTree,
  normalizeAttrValue,
  sheetSchema,
  type AttrField,
  type Layer,
} from '../lib/layers'
import { inputDistanceUnit } from '../lib/units'
import { useUnitSettings } from '../hooks/useUnitSettings'
import { buildConventionName, TRACK_TYPES } from '../lib/naming'
import { symbolLayer } from '../lib/symbol-set'
import { symbolChoicePatch } from '../lib/symbols'
import { navTargetPosition } from '../hooks/useNavigation'
import FeatureIcon from './FeatureIcon'
import FeatureReadView, { type PhotoThumb } from './FeatureReadView'
import FeatureStatLine from './FeatureStatLine'
import GoogleMapsButton from './GoogleMapsButton'
import PhotoViewer from './PhotoViewer'
import SymbolField from './SymbolField'
import { useBackLayer } from '../hooks/useBackLayer'
import type { ReactNode } from 'react'

export type { PhotoThumb }

/** What every feature sheet takes, whether or not the feature can be edited. */
interface SheetProps {
  feature: UserFeature
  /** Layers to find the feature's own layer in (the order of its fields, and
   * the layer picker). `[]` for a feature that is in none of them. */
  layers: Layer[]
  photos: PhotoThumb[]
  onClose: () => void
  /** "Navigate" button. Left out, there is none. */
  onNavigate?: (id: string) => void
  /** More navigation actions (add to route, project from here, follow a line). */
  navigation?: ReactNode
  /** Read view only: extra main actions, as buttons next to "Navigate" in
   * the row that stays in view while the rest scrolls. */
  actions?: ReactNode
  /** Read view only: an extra line along the bottom of the sheet, e.g. where
   * a built-in pin's details come from. It stays in view while the rest
   * scrolls. */
  footer?: ReactNode
  /** Read view only: a saved track's "Share with crew" (CrewShare.tsx). */
  crew?: ReactNode
}

/** A feature in My Data: opens to read, "Edit" leads to the form. */
interface EditableSheetProps extends SheetProps {
  readOnly?: false
  /** Show the edit form straight away: for a feature the person has just
   * made, or asked to edit from a list. "Done" then closes the sheet
   * instead of going back to the read view. */
  startInEdit?: boolean
  /** Id of the top-level layer with this name, created if needed. */
  onEnsureLayer: (name: string) => string
  onChange: (feature: UserFeature) => void
  /** The phone couldn't store the last change. The sheet says so, keeps what
   * was typed, and offers Try again; Done tries again first. */
  unsaved?: boolean
  /** Store the feature as it is now, again. Resolves whether it worked. */
  onSaveAgain?: () => Promise<boolean>
  onDelete: (id: string) => void
  onAddPhotos: (files: FileList) => void
  onDeletePhoto: (id: string) => void
}

/** A feature that cannot be changed (a layer that ships with the app): the
 * read view only, with no Edit, no Delete and no edit form. */
interface ReadOnlySheetProps extends SheetProps {
  readOnly: true
}

export type FeatureSheetProps = EditableSheetProps | ReadOnlySheetProps

/**
 * Bottom sheet for a pin, line or area.
 *
 * It opens as a read view (FeatureReadView): name, coordinates, notes as
 * plain text with phone numbers to tap, the attributes that have a value,
 * photos and the actions. "Edit" swaps to the form below it in this file;
 * "Done" there comes back to the read view. With `startInEdit` (a feature
 * the person has just made) it opens in the form, and "Done" closes it.
 *
 * With `readOnly` there is only the read view, and none of the editing
 * props are needed:
 *
 *   <FeatureSheet readOnly feature={pin} layers={[]} photos={[]}
 *     footer="Built-in layer" onClose={close} />
 */
export default function FeatureSheet(props: FeatureSheetProps) {
  // One sheet per feature: tapping another pin while this is open starts
  // again from the read view, with nothing half-done carried over.
  return <SheetForFeature key={props.feature.id} {...props} />
}

function SheetForFeature(props: FeatureSheetProps) {
  const startInEdit = !props.readOnly && props.startInEdit === true
  const [editing, setEditing] = useState(startInEdit)
  // Asked to edit while this feature's read view was already open.
  useEffect(() => {
    if (startInEdit) setEditing(true)
  }, [startInEdit])
  // Back from the form, like Done, returns to the read view it came from.
  useBackLayer(editing && !startInEdit, () => setEditing(false))
  const { feature, layers, photos, onClose, onNavigate, navigation, actions, footer, crew } = props

  if (props.readOnly || !editing) {
    return (
      <FeatureReadView
        notice={!props.readOnly && props.unsaved ? <UnsavedNotice onSaveAgain={props.onSaveAgain} /> : undefined}
        feature={feature}
        layer={layers.find((l) => l.id === feature.layerId)}
        photos={photos}
        onClose={onClose}
        onEdit={props.readOnly ? undefined : () => setEditing(true)}
        onDelete={props.readOnly ? undefined : props.onDelete}
        onNavigate={onNavigate}
        navigation={navigation}
        actions={actions}
        footer={footer}
        crew={crew}
      />
    )
  }
  return <FeatureEditForm {...props} onDone={startInEdit ? onClose : () => setEditing(false)} />
}

/** The phone didn't store the last change: said where the change is, with a way to try again. */
function UnsavedNotice({ onSaveAgain }: { onSaveAgain?: () => Promise<boolean> }) {
  const [trying, setTrying] = useState(false)
  return (
    <div className="sheet-unsaved" role="alert">
      <span>Not saved: the phone didn't take this change. It's kept here for now.</span>
      {onSaveAgain && (
        <button
          className="btn"
          disabled={trying}
          onClick={() => {
            setTrying(true)
            void onSaveAgain().finally(() => setTrying(false))
          }}
        >
          {trying ? 'Trying…' : 'Try again'}
        </button>
      )}
    </div>
  )
}

/** The edit form: name, notes, color, symbol, layer, attributes (the layer's
 * typed schema, then per-feature fields), photos, navigate, delete. */
function FeatureEditForm({
  feature,
  layers,
  onEnsureLayer,
  photos,
  onChange,
  unsaved,
  onSaveAgain,
  onDelete,
  onNavigate,
  onAddPhotos,
  onDeletePhoto,
  onDone,
  navigation,
}: EditableSheetProps & {
  /** Leaves the form: back to the read view, or closes the sheet. */
  onDone: () => void
}) {
  const update = (patch: Partial<UserFeature>) =>
    onChange({ ...feature, ...patch, updatedAt: Date.now() })

  // Done with a change the phone didn't store tries once more, and stays in
  // the form, with what was typed, if that fails too.
  const [finishing, setFinishing] = useState(false)
  const done = async () => {
    if (unsaved && onSaveAgain) {
      setFinishing(true)
      const ok = await onSaveAgain()
      setFinishing(false)
      if (!ok) return
    }
    onDone()
  }

  // Two-tap delete (native confirm dialogs are unreliable in embedded views).
  const [armed, setArmed] = useState(false)
  const [newLayerName, setNewLayerName] = useState<string | null>(null)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  const [viewPhoto, setViewPhoto] = useState<string | null>(null)
  // The same two taps for a photo: it can't be brought back either.
  const [armedPhoto, setArmedPhoto] = useState<string | null>(null)
  useEffect(() => {
    if (!armedPhoto) return
    const t = setTimeout(() => setArmedPhoto(null), 4000)
    return () => clearTimeout(t)
  }, [armedPhoto])
  const photoInputRef = useRef<HTMLInputElement>(null)

  const layer = layers.find((l) => l.id === feature.layerId)
  // Avenza's photo fields stay in the layer's schema but aren't shown empty
  // (sheetSchema). Which of them are shown is decided when the form opens on
  // this pin in this layer, not at every key: a value typed into one by hand
  // ("+ Add field") stays in the row it is typed in.
  const photoFieldsShown = useMemo(
    () => new Set(sheetSchema(layer, feature).map((f) => f.name)),
    // Once per pin and layer, on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [feature.id, layer?.id],
  )
  const schema = (layer?.schema ?? []).filter((f) => !isAvenzaPhotoField(layer, f.name) || photoFieldsShown.has(f.name))
  const listed = new Set(schema.map((f) => f.name))
  const attributes = feature.attributes ?? []
  // Each field row keeps a key of its own, not its position: a row removed or
  // merged away never hands its boxes (and the focus in them) to another field.
  // The keys follow every change made here. A change from elsewhere that alters
  // how many fields there are starts them anew; one that keeps the number keeps
  // them, row by row.
  const nextKey = useRef(0)
  const rowKeys = useRef<number[]>([])
  if (rowKeys.current.length !== attributes.length) rowKeys.current = attributes.map(() => nextKey.current++)
  const keys = rowKeys.current
  /** Store the pin's fields, `fieldKeys` saying which row each one is. */
  const setFields = (next: { k: string; v: string }[], fieldKeys: number[]) => {
    rowKeys.current = fieldKeys
    // What was said about a name refused earlier goes once it no longer holds:
    // its row removed, or the field it clashed with emptied or gone.
    setRefused((r) => {
      if (!r) return r
      const at = fieldKeys.indexOf(r.key)
      return at >= 0 && nameFor(next, at, r.text, next[at].k).problem ? r : null
    })
    update({ attributes: next })
  }
  /** The field row being typed in (its key): it stays where it is, whatever name it is given. */
  const [typingIn, setTypingIn] = useState<number | null>(null)
  /** The field's name when its name box was entered. A name typed that can't
   * be taken is never stored: the pin keeps this one meanwhile, and it is
   * what the box shows again when it is left. */
  const nameAtFocus = useRef('')
  /** What a field's name box shows while it isn't what the pin stores: a name
   * it doesn't take (and why), or spaces around a name, which aren't stored. */
  const [draft, setDraft] = useState<{ key: number; text: string; problem: string | null } | null>(null)
  /** Why the last name typed (`text`) wasn't taken, once its box was left, and the row it was typed in. */
  const [refused, setRefused] = useState<{ key: number; text: string; problem: string } | null>(null)
  const nameProblem = draft?.problem ?? refused?.problem ?? null
  /** An empty entry under one of the layer's listed fields: no row of its own,
   * just that field with nothing in it yet (left by a name typed earlier). */
  const emptyField = (a: { k: string; v: string }) => a.v === '' && listed.has(a.k)
  /**
   * What field `i` of `attrs` stores for the name typed as `text`, its name
   * being `before` until now; and why not, if it can't have it.
   * - The text exactly as `before`: that name, as it is (also one with spaces
   *   around it, from before names were trimmed, or from a file).
   * - Otherwise the name without spaces around it, under the exact name of the
   *   layer's field it matches, if any (a file's field may be "Crew ").
   * - Not one of Avenza's two built-ins (fieldNameProblem), and not a name, spaces
   *   around it not counting, that another of the pin's fields has: two values
   *   under one name don't both survive a file. A listed field with nothing in
   *   it doesn't count: the name joins it (`joins`).
   * A name that can't be had leaves the field `before`.
   */
  const nameFor = (attrs: { k: string; v: string }[], i: number, text: string, before: string) => {
    const trimmed = text.trim()
    const k =
      text === before
        ? before
        : (trimmed &&
            (layer?.schema.find((f) => f.name === trimmed) ?? layer?.schema.find((f) => f.name.trim() === trimmed))?.name) ||
          trimmed
    const problem =
      k === before
        ? null
        : (fieldNameProblem(trimmed) ??
          (attrs.some((a, j) => j !== i && a.k.trim() === trimmed && trimmed !== '' && !emptyField(a))
            ? `This pin already has a field called “${trimmed}”. Pick another name.`
            : null))
    const joins = problem || !trimmed ? [] : attrs.flatMap((a, j) => (j !== i && a.k.trim() === trimmed && emptyField(a) ? [j] : []))
    return { k: problem ? before : k, problem, joins }
  }
  /** `attrs` (with `fieldKeys`) with field `i` named `k`, and the listed fields it joins gone. */
  const named = (attrs: { k: string; v: string }[], fieldKeys: number[], i: number, k: string, joins: number[]) => ({
    attrs: attrs.flatMap((a, j) => (joins.includes(j) ? [] : [j === i ? { ...a, k } : a])),
    keys: fieldKeys.filter((_, j) => !joins.includes(j)),
  })
  // The symbol the map draws: the pin's own, or the one standing in for an
  // Avenza built-in icon (the pin then still has no `symbol` of its own).
  const shownSymbol = displaySymbol(feature)

  // The notes box is as tall as its text; CSS caps it at about 8 lines, then
  // it scrolls inside.
  const notesRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const fit = () => {
      const el = notesRef.current
      if (!el) return
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [feature.id, feature.notes])

  // Numbers follow the unit settings; re-render when they change.
  useUnitSettings()
  const radiusUnit = inputDistanceUnit()
  const radiusM = feature.geofence?.radiusM ?? DEFAULT_FENCE_RADIUS_M
  const radiusStep = radiusUnit.label === 'm' ? 50 : radiusUnit.label === 'ft' ? 100 : 1

  const setAttr = (i: number, patch: Partial<{ k: string; v: string }>) =>
    setFields(
      attributes.map((a, j) => (j === i ? { ...a, ...patch } : a)),
      keys,
    )
  const schemaValue = (name: string) => attributes.find((a) => a.k === name)?.v ?? ''
  /** A layer field's box is its first entry on the pin. Another under the
   * same name (from a file or from before) is left alone: it has a row of its own. */
  const setSchemaValue = (field: AttrField, raw: string) => {
    const v = field.type === 'boolean' ? normalizeAttrValue('boolean', raw) : raw
    const at = attributes.findIndex((a) => a.k === field.name)
    if (at < 0) {
      if (v !== '') setFields([...attributes, { k: field.name, v }], [...keys, nextKey.current++])
    } else if (v === '') {
      setFields(
        attributes.filter((_, j) => j !== at),
        keys.filter((_, j) => j !== at),
      )
    } else {
      setFields(
        attributes.map((a, j) => (j === at ? { k: field.name, v } : a)),
        keys,
      )
    }
  }
  // Picking a symbol or track type files the feature into that type's layer,
  // but only while it sits in one of the automatic layers.
  const autoLayer = (name: string) => (isAutoLayer(layer) ? { layerId: onEnsureLayer(name) } : {})

  /** A symbol chosen in the form: its key, or '' for a plain pin. */
  const pickSymbol = (key: string) => {
    const files = key ? symbolLayer(key) : undefined
    update({ ...symbolChoicePatch(feature, key), ...(files ? autoLayer(files) : {}) })
  }

  return (
    <div className="feature-sheet feature-edit">
      <div className="sheet-header">
        <FeatureIcon feature={feature} />
        <input
          className="name-input"
          value={feature.name}
          onChange={(e) => update({ name: e.target.value })}
          placeholder="Name"
        />
        <button className="btn" onClick={done} disabled={finishing}>
          Done
        </button>
      </div>
      <div className="sheet-scroll">
        {unsaved && <UnsavedNotice onSaveAgain={onSaveAgain} />}
        <FeatureStatLine feature={feature} />
        <textarea
          ref={notesRef}
          className="notes-input"
          value={feature.notes}
          onChange={(e) => update({ notes: e.target.value })}
          placeholder="Notes (crew, hazards, status…)"
          rows={2}
        />

        {feature.kind === 'line' && (
          <div className="track-type-row">
            {TRACK_TYPES.map((t) => (
              <button
                key={t.what}
                className="btn small"
                onClick={() =>
                  update({ color: t.color, name: buildConventionName(t.what), ...autoLayer(t.layer) })
                }
                title={`${t.label} — sets color and name${isAutoLayer(layer) ? ', and files it in ' + t.layer : ''}`}
              >
                <span className="type-dot" style={{ background: t.color }} />
                {t.label}
              </button>
            ))}
          </div>
        )}

        {feature.kind === 'pin' && <SymbolField feature={feature} onPick={pickSymbol} />}

        <div className="layer-field">
          <span>Layer</span>
          {newLayerName === null ? (
            <select
              value={feature.layerId}
              onChange={(e) => {
                if (e.target.value === '__new') setNewLayerName('')
                else update({ layerId: e.target.value })
              }}
            >
              {layerTree(layers).map(({ layer: l, depth }) => (
                <option key={l.id} value={l.id}>
                  {'\u00a0\u00a0'.repeat(depth)}
                  {l.name}
                </option>
              ))}
              <option value="__new">New layer…</option>
            </select>
          ) : (
            <>
              <input
                autoFocus
                value={newLayerName}
                onChange={(e) => setNewLayerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newLayerName.trim()) {
                    update({ layerId: onEnsureLayer(newLayerName.trim()) })
                    setNewLayerName(null)
                  }
                  if (e.key === 'Escape') setNewLayerName(null)
                }}
                placeholder="e.g. Danger trees"
              />
              <button
                className="btn small"
                disabled={!newLayerName.trim()}
                onClick={() => {
                  update({ layerId: onEnsureLayer(newLayerName.trim()) })
                  setNewLayerName(null)
                }}
              >
                Add
              </button>
            </>
          )}
        </div>

        <div className="fence-row">
          <label>
            <input
              type="checkbox"
              checked={feature.geofence?.enabled ?? false}
              onChange={(e) =>
                update({
                  geofence: {
                    radiusM: feature.geofence?.radiusM ?? DEFAULT_FENCE_RADIUS_M,
                    enabled: e.target.checked,
                  },
                })
              }
            />
            Geofence alerts (entry/exit)
          </label>
          {feature.kind !== 'area' && feature.geofence?.enabled && (
            <span className="fence-radius">
              <input
                type="number"
                min={Math.ceil(50 / radiusUnit.meters)}
                step={radiusStep}
                value={Math.round(radiusM / radiusUnit.meters)}
                onChange={(e) =>
                  update({
                    geofence: {
                      enabled: true,
                      radiusM: Math.max(50, Number(e.target.value) * radiusUnit.meters),
                    },
                  })
                }
              />
              {radiusUnit.label} radius
            </span>
          )}
        </div>

        <div className="attr-section">
          {schema.map((field) => {
            const v = schemaValue(field.name)
            const listId = `pick-${feature.id}-${field.name}`
            return (
              <div className="attr-row" key={`s-${field.name}`}>
                <span className="attr-label" title={field.name}>
                  {field.name}
                </span>
                {field.type === 'boolean' ? (
                  <select value={v} onChange={(e) => setSchemaValue(field, e.target.value)}>
                    <option value="">—</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                    {v !== '' && v !== 'true' && v !== 'false' && <option value={v}>{v}</option>}
                  </select>
                ) : (
                  <input
                    value={v}
                    list={field.picklist?.length ? listId : undefined}
                    inputMode={
                      field.type === 'integer' ? 'numeric' : field.type === 'real' ? 'decimal' : undefined
                    }
                    className={attrValueValid(field.type, v) ? '' : 'invalid'}
                    placeholder={field.picklist?.length ? 'Pick or type…' : field.type === 'string' ? '' : '0'}
                    onChange={(e) => setSchemaValue(field, e.target.value)}
                  />
                )}
                {field.picklist?.length ? (
                  <datalist id={listId}>
                    {field.picklist.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                ) : null}
              </div>
            )
          })}
          {attributes.map((a, i) => {
            const key = keys[i]
            // The first entry under a listed field's name is that field's box.
            const first = attributes.findIndex((b) => b.k === a.k) === i
            if (listed.has(a.k) && first && typingIn !== key) return null
            // Kept on the phone, but files leave out a value with no name: every
            // file one with none at all, a CSV one whose name is only spaces.
            // And one name twice: this app's files keep both, another app may not.
            const hint =
              a.k.trim() === '' && a.v.trim() !== '' && typingIn !== key
                ? a.k === ''
                  ? 'No exported file has a place for a value with no name. Give this field a name.'
                  : 'A CSV has no place for a value whose field name is only spaces. Give this field a name.'
                : a.k.trim() !== '' && !first
                  ? `This pin has “${a.k}” more than once: another app may show only one of them. Rename or remove one.`
                  : null
            return (
              <Fragment key={key}>
                <div
                  className="attr-row"
                  onFocus={() => setTypingIn(key)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTypingIn(null)
                  }}
                >
                  <input
                    value={draft?.key === key ? draft.text : a.k}
                    placeholder="Field"
                    className={draft?.key === key && draft.problem ? 'invalid' : ''}
                    onFocus={() => {
                      nameAtFocus.current = a.k
                    }}
                    onChange={(e) => {
                      const text = e.target.value
                      const { k, problem, joins } = nameFor(attributes, i, text, nameAtFocus.current)
                      setRefused(null)
                      setDraft(problem || text !== k ? { key, text, problem } : null)
                      if (k === a.k && !joins.length) return
                      const next = named(attributes, keys, i, k, joins)
                      setFields(next.attrs, next.keys)
                    }}
                    onBlur={() => {
                      if (draft?.key !== key) return
                      if (draft.problem) setRefused({ key, text: draft.text, problem: draft.problem })
                      setDraft(null)
                    }}
                  />
                  <input
                    value={a.v}
                    placeholder="Value"
                    onChange={(e) => setAttr(i, { v: e.target.value })}
                  />
                  <button
                    // Safari doesn't focus a button it is tapped on: without this,
                    // the tap takes the focus out of the row, a row named like one
                    // of the layer's fields moves into it, and the tap lands on nothing.
                    // The focus stays where it was: rows keep their own keys, so a
                    // box stays with its own field when another row goes.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      let attrs = attributes.filter((_, j) => j !== i)
                      let fieldKeys = keys.filter((_, j) => j !== i)
                      setTypingIn((t) => (t === key ? null : t))
                      // A name refused because of this row may be free now: look again.
                      if (draft && draft.key !== key && draft.problem) {
                        const at = fieldKeys.indexOf(draft.key)
                        const again = nameFor(attrs, at, draft.text, nameAtFocus.current)
                        if (!again.problem) {
                          const next = named(attrs, fieldKeys, at, again.k, again.joins)
                          attrs = next.attrs
                          fieldKeys = next.keys
                          setDraft(draft.text !== again.k ? { ...draft, problem: null } : null)
                        }
                      } else if (draft?.key === key) setDraft(null)
                      // What was said about this row's name goes with it; another row's
                      // stays, unless what it said no longer holds (setFields).
                      setFields(attrs, fieldKeys)
                    }}
                    aria-label={`Remove the field ${a.k}`}
                  >
                    ✕
                  </button>
                </div>
                {hint && <div className="settings-hint">{hint}</div>}
              </Fragment>
            )
          })}
          {nameProblem && (
            <div className="settings-hint error" role="alert">
              {nameProblem}
            </div>
          )}
          <button
            className="btn small"
            onClick={() => setFields([...attributes, { k: '', v: '' }], [...keys, nextKey.current++])}
          >
            + Add field
          </button>
        </div>

        <div className="photo-strip">
          {photos.map((p) => (
            <span className="photo-thumb" key={p.id}>
              <img src={p.url} alt="" onClick={() => setViewPhoto(p.url)} />
              <button
                className={armedPhoto === p.id ? 'armed' : ''}
                onClick={() => (armedPhoto === p.id ? onDeletePhoto(p.id) : setArmedPhoto(p.id))}
                aria-label={armedPhoto === p.id ? 'Tap again to delete the photo' : 'Delete photo'}
              >
                {armedPhoto === p.id ? 'Delete?' : '✕'}
              </button>
            </span>
          ))}
          <button className="btn small" onClick={() => photoInputRef.current?.click()}>
            📷 Add photo
          </button>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) onAddPhotos(e.target.files)
              e.target.value = ''
            }}
          />
        </div>

        <div className="feature-links">
          <GoogleMapsButton position={navTargetPosition(feature)} />
        </div>

        {navigation}

        <div className="sheet-row">
          {/* A symbol has its own colours, so a pin that shows one has no
              colour to pick here. It keeps the colour it had, and shows it
              again as a plain pin (SymbolField says so). */}
          {shownSymbol ? (
            <span />
          ) : (
            <div className="color-swatches">
              {FEATURE_COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch${feature.color === c ? ' selected' : ''}`}
                  style={{ background: c }}
                  onClick={() => update({ color: c, iconHref: undefined })}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
          )}
          <span className="sheet-actions">
            {onNavigate && (
              <button className="btn" onClick={() => onNavigate(feature.id)}>
                🧭 Navigate
              </button>
            )}
            <button
              className="btn danger"
              onClick={() => (armed ? onDelete(feature.id) : setArmed(true))}
            >
              {armed ? 'Tap again to delete' : 'Delete'}
            </button>
          </span>
        </div>
      </div>

      {viewPhoto && <PhotoViewer url={viewPhoto} onClose={() => setViewPhoto(null)} />}
    </div>
  )
}
