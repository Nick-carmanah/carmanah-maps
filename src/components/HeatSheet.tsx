import type { ReactNode } from 'react'
import type { UserFeature } from '../lib/features'
import type { HeatDetection, HeatSourceId } from '../lib/heat/format'
import {
  AGE_STEPS,
  ageStep,
  agoText,
  confidenceText,
  frpText,
  HEAT_NOTE_SHORT,
  localTimeText,
  pixelMetres,
  satelliteText,
  SOURCE_NAME,
  squareText,
} from '../lib/heat/layer'
import { HEAT_COLOURS_DEFAULT, heatColours } from '../map/heat-layers'
import { formatDistance } from '../lib/units'
import FeatureSheet from './FeatureSheet'

interface HeatSheetProps {
  detection: HeatDetection
  /** Its place in the set: what the sheet is known by. */
  index: number
  source: HeatSourceId
  now: number
  /** More navigation actions (add to route). */
  navigation?: ReactNode
  onNavigate: () => void
  /** "Mark as a hotspot": a pin of the person's own, where the square's middle is. */
  onMark: () => void
  /** The pin is being saved: the button waits. */
  marking?: boolean
  onClose: () => void
}

/**
 * What one heat detection says, when it is tapped on the map: when it was
 * seen (local time and how long ago), by which satellite, how sure it is, and
 * the one plain line that the fire is somewhere inside the square. Laid out
 * as a built-in pin's details are (the pin sheet's read view, read-only),
 * with the layer's note along the bottom.
 */
export default function HeatSheet({ detection: d, index, source, now, navigation, onNavigate, onMark, marking = false, onClose }: HeatSheetProps) {
  const step = ageStep(d.t, now)
  const colours = typeof document === 'undefined' ? HEAT_COLOURS_DEFAULT : heatColours()
  const { nominal } = pixelMetres(d)
  const frp = frpText(d.frp)
  const attributes = [
    { k: 'Seen', v: `${agoText(d.t, now)}, ${localTimeText(d.t)}` },
    { k: 'Age on the map', v: step >= 0 ? AGE_STEPS[step].label : 'Older than 5 days' },
    { k: 'Satellite', v: `${satelliteText(d)}${nominal ? ` (${d.sensor === 'viirs' ? '375 m' : '1 km'} pixels)` : ''}` },
    { k: 'Confidence', v: confidenceText(d.conf) },
    ...(frp ? [{ k: 'Heat given off', v: `${frp} (fire radiative power)` }] : []),
    { k: 'Source', v: SOURCE_NAME[source] },
  ]
  const feature: UserFeature = {
    id: `heat:${index}`,
    kind: 'pin',
    name: 'Heat detection',
    notes: squareText(d, (m) => formatDistance(m)),
    color: colours.steps[Math.max(0, step)] ?? colours.steps[colours.steps.length - 1],
    coordinates: [d.lon, d.lat],
    layerId: '',
    attributes,
    createdAt: d.t,
    updatedAt: d.t,
  }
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
        <button className="btn" onClick={onMark} disabled={marking} title="Save a Hotspot pin of your own at the middle of this square">
          {marking ? 'Saving…' : 'Mark as a hotspot'}
        </button>
      }
      footer={HEAT_NOTE_SHORT}
    />
  )
}
