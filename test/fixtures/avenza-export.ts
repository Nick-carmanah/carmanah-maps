/**
 * A KML with the shape of a real Avenza Maps layer export, as checked against
 * real exports in December 2026 (docs/avenza-layers.md, "What an Avenza KML
 * export looks like"). Only the structure is real: every name, note, date,
 * address, number and coordinate here is invented (the pins sit on a remote
 * icefield, away from any real clinic). Never put a real export in this repo.
 *
 * What it reproduces:
 * - a Document with no name, one Schema (Avenza's nine built-in fields, then
 *   the fields the person added), all strings;
 * - one Folder for the layer, its name ending in a space, pointing at style0
 *   and the schema;
 * - placemarks with a TimeStamp, multi-line notes in the "Description" field
 *   (there is no <description> element), the added fields on some pins only,
 *   names that are plain, CDATA or start with a space, and coordinates with
 *   line breaks around "lon,lat,elevation" (elevation 0 on one);
 * - the Styles after the Folder: style0 for the layer (Avenza's red pin, a
 *   line and a fill), style1 for the pins (Avenza's built-in first-aid icon);
 * - a file name that ends in a space before ".kml".
 */

export const AVENZA_EXPORT_FILE_NAME = 'Test clinics .kml'

export const AVENZA_FIRST_AID_HREF = 'http://download.avenza.com/images/pdfmaps_icons/FirstAid.png'

/** The pins, in file order: what the importer should make of each. */
export const AVENZA_EXPORT_PINS: {
  name: string
  when: string
  notes: string
  coordinates: number[]
  attributes?: { k: string; v: string }[]
}[] = [
  {
    name: 'Test Clinic A',
    when: '2026-03-02T09:14:07-07:00',
    notes: [
      'Walk-in clinic, ground floor',
      'Open 08:00 to 20:00 every day',
      'Phone 250-555-0142',
      'After hours 250-555-0143',
      'Park behind the building, gate code not needed',
      'Ask for the duty nurse',
      'Helipad: none, use Test Hospital D',
    ].join('\n'),
    coordinates: [-125.2001, 51.3502, 12.5],
    attributes: [
      { k: 'Type', v: 'Clinic' },
      { k: 'Address', v: '100 Example Road, Testville' },
      { k: 'PlaceId', v: 'TEST-PLACE-0001' },
    ],
  },
  {
    name: 'Test Clinic B & Pharmacy',
    when: '2026-03-02T09:31:40-07:00',
    notes: [
      'Pharmacy counter inside',
      'Phone 250-555-0150',
      'Closed Sundays',
      'Access from the north side only',
      'Low bridge on the south road: 3.2 m',
    ].join('\n'),
    // Written with elevation 0, which reads as "no elevation".
    coordinates: [-125.1704, 51.3687],
  },
  {
    name: 'Test Clinic C',
    when: '2026-03-03T14:02:11-07:00',
    notes: [
      'First aid post <seasonal>',
      'May to September only',
      'Phone 250-555-0161',
      'Radio: channel 4 & channel 7',
      'Keys at the "blue" office',
      'Stretcher and AED on site',
    ].join('\n'),
    coordinates: [-125.2533, 51.3218, 348],
    attributes: [{ k: 'Type', v: 'First aid post' }],
  },
  {
    name: 'Test Hospital D',
    when: '2026-03-03T16:45:59-07:00',
    notes: [
      'Regional hospital, 24 hour emergency',
      'Emergency entrance on Sample Street',
      'Phone 250-555-0170',
      'Switchboard 250-555-0171',
      'Helipad on the roof, call ahead',
      'Helipad frequency: ask dispatch',
      'Ambulance bay height 3.6 m',
      'Burn unit: no, transfers go out by air',
      'Visitor parking is pay parking',
      'Crew vehicles: lot C, free with a pass',
    ].join('\n'),
    coordinates: [-125.1125, 51.3956, 301.7],
    attributes: [
      { k: 'Type', v: 'Hospital' },
      { k: 'Address', v: '1 Sample Street, Testville' },
      { k: 'PlaceId', v: 'TEST-PLACE-0004' },
    ],
  },
  {
    name: 'Test Nursing Station E',
    when: '2026-03-04T08:05:23-07:00',
    notes: [
      'Nursing station, one nurse',
      'Weekdays 09:00 to 16:00',
      'Phone 250-555-0188',
      'Gravel road, 4x4 after rain',
      'No cell coverage past the cattle guard',
    ].join('\n'),
    coordinates: [-125.3412, 51.4569, 905.4],
  },
]

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** <name> as the real files write it: mostly plain, sometimes CDATA,
 * sometimes with a space in front. */
function nameXml(name: string, i: number): string {
  if (i === 1) return `<![CDATA[${name}]]>`
  if (i === 2) return ` ${xml(name)}`
  return xml(name)
}

function placemarkXml(pin: (typeof AVENZA_EXPORT_PINS)[number], i: number): string {
  // The one pin read back without an elevation was written with 0.
  const [lon, lat, elev = 0] = pin.coordinates
  const fields = (pin.attributes ?? [])
    .map((a) => `\n          <SimpleData name="${a.k}">${xml(a.v)}</SimpleData>`)
    .join('')
  return `      <Placemark>
        <name>${nameXml(pin.name, i)}</name>
        <TimeStamp>
          <when>${pin.when}</when>
        </TimeStamp>
        <styleUrl>#style1</styleUrl>
        <ExtendedData>
          <SchemaData schemaUrl="#schema0">
            <SimpleData name="Description">${xml(pin.notes)}</SimpleData>${fields}
          </SchemaData>
        </ExtendedData>
        <Point>
          <coordinates>
            ${lon},${lat},${elev}
          </coordinates>
        </Point>
      </Placemark>`
}

export const AVENZA_EXPORT_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document>
    <Schema id="schema0" name="schema0">
      <SimpleField name="Description" type="string"/>
      <SimpleField name="pdfmaps_photos" type="string">
        <displayName>Photos</displayName>
      </SimpleField>
      <SimpleField name="Photo Name" type="string"/>
      <SimpleField name="Photo Date" type="string"/>
      <SimpleField name="Photo Timestamp" type="string"/>
      <SimpleField name="Photo Location" type="string"/>
      <SimpleField name="Photo Altitude" type="string"/>
      <SimpleField name="Photo Orientation" type="string"/>
      <SimpleField name="Device Type" type="string"/>
      <SimpleField name="Type" type="string"/>
      <SimpleField name="Address" type="string"/>
      <SimpleField name="PlaceId" type="string"/>
    </Schema>
    <Folder>
      <styleUrl>#style0</styleUrl>
      <name>Test clinics </name>
      <ExtendedData>
        <SchemaData schemaUrl="#schema0"/>
      </ExtendedData>
${AVENZA_EXPORT_PINS.map(placemarkXml).join('\n')}
    </Folder>
    <Style id="style0">
      <IconStyle>
        <color>7f2e80ff</color>
        <Icon>
          <href>http://download.avenza.com/images/pdfmaps_icons/red_pin.png</href>
        </Icon>
        <hotSpot x="0.5" xunits="fraction" y="0.5" yunits="fraction"/>
      </IconStyle>
      <LineStyle>
        <color>ff2e80ff</color>
        <width>4</width>
      </LineStyle>
      <PolyStyle>
        <color>7f2e80ff</color>
      </PolyStyle>
    </Style>
    <Style id="style1">
      <IconStyle>
        <Icon>
          <href>${AVENZA_FIRST_AID_HREF}</href>
        </Icon>
        <hotSpot x="0.5" xunits="fraction" y="0.5" yunits="fraction"/>
      </IconStyle>
    </Style>
  </Document>
</kml>
`
