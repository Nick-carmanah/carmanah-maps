import { useMemo, type ReactNode } from 'react'
import {
  referenceFields,
  referenceNotice,
  type ReferenceFeature,
  type ReferencePack,
} from '../lib/reference-layers'
import FeatureSheet from './FeatureSheet'

interface ReferencePinSheetProps {
  feature: ReferenceFeature
  /** The pack the pin is from (its "as of" date goes in the notice). */
  pack: ReferencePack | undefined
  /** More navigation actions (add to route). */
  navigation?: ReactNode
  onNavigate: () => void
  /** "Copy to my layers": make an ordinary, editable pin from this one. */
  onCopy: () => void
  onClose: () => void
}

const nothing = () => {}
const noLayer = () => ''

/**
 * The details of a built-in layer's pin (src/lib/reference-layers.ts): the
 * pin sheet, read-only, with the built-in notice and "Copy to my layers".
 *
 * This is the one place that decides how a built-in pin is shown. When the
 * read-first pin view exists, swap FeatureSheet for it here.
 */
export default function ReferencePinSheet({
  feature,
  pack,
  navigation,
  onNavigate,
  onCopy,
  onClose,
}: ReferencePinSheetProps) {
  // The fields worth reading: those with a value, without Avenza's bookkeeping.
  const shown = useMemo(() => ({ ...feature, attributes: referenceFields(feature) }), [feature])
  return (
    <FeatureSheet
      feature={shown}
      readOnly={{
        notice: referenceNotice(pack),
        actions: (
          <button className="btn" onClick={onCopy} title="Make a copy you can edit, in My data">
            Copy to my layers
          </button>
        ),
      }}
      navigation={navigation}
      onNavigate={onNavigate}
      onClose={onClose}
      layers={[]}
      photos={[]}
      onEnsureLayer={noLayer}
      onChange={nothing}
      onDelete={nothing}
      onAddPhotos={nothing}
      onDeletePhoto={nothing}
    />
  )
}
