import type { ReactNode } from 'react'
import {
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

/**
 * The details of a built-in layer's pin (src/lib/reference-layers.ts): the
 * pin sheet's read view (docs/pin-sheet.md), read-only, with the built-in
 * notice along the bottom and "Copy to my layers" next to Navigate.
 *
 * This is the one place that decides how a built-in pin is shown. The pin
 * goes to the sheet whole: the read view itself leaves out empty fields and
 * what Avenza's place search adds (`readAttributes` in src/lib/layers.ts),
 * and it needs the pin's `PlaceId` to know which pins those are.
 */
export default function ReferencePinSheet({
  feature,
  pack,
  navigation,
  onNavigate,
  onCopy,
  onClose,
}: ReferencePinSheetProps) {
  return (
    <FeatureSheet
      readOnly
      feature={feature}
      layers={[]}
      photos={[]}
      navigation={navigation}
      onNavigate={onNavigate}
      onClose={onClose}
      actions={
        <button className="btn" onClick={onCopy} title="Make a copy you can edit, in My data">
          Copy to my layers
        </button>
      }
      footer={referenceNotice(pack)}
    />
  )
}
