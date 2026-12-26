/**
 * The fourteen things crews asked for by name, as the names were written, and
 * the symbol each one means. Typed into the picker's search each finds that
 * symbol first (test/symbol-set.test.ts); in a file (a GPX <sym>, a CSV cell,
 * an icon's file name) each is read as it (and test/symbol-roundtrip.test.ts).
 */
export const ASKED_FOR: [name: string, key: string][] = [
  ['Pump site', 'pump'],
  ['Cell phone service', 'cell-signal'],
  ['Staging', 'staging'],
  ['Repeater or radio tower', 'radio-tower'],
  ['Camp', 'camp'],
  ['Bridge', 'bridge'],
  ['Culvert', 'culvert'],
  ['Hazard tree', 'danger-tree'],
  ['Heli spot', 'helispot'],
  ['Incident commander post', 'command-post'],
  ['Medical', 'medical'],
  ['Mobile weather unit', 'weather-unit'],
  ['Rain gauge', 'rain-gauge'],
  ['Safety zone', 'safety-zone'],
]

/** Other ways the same things are said, and the names these symbols show. */
export const ALSO_CALLED: [name: string, key: string][] = [
  ['Pump', 'pump'],
  ['Cell signal', 'cell-signal'],
  ['Cell service', 'cell-signal'],
  ['Phone service', 'cell-signal'],
  ['Radio tower', 'radio-tower'],
  ['Repeater', 'radio-tower'],
  ['Radio repeater', 'radio-tower'],
  ['Danger tree', 'danger-tree'],
  ['Helispot', 'helispot'],
  ['Command post', 'command-post'],
  ['Incident command post', 'command-post'],
  ['ICP', 'command-post'],
  ['Rain gage', 'rain-gauge'],
]
