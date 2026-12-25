import { describe, expect, it } from 'vitest'
import { findPhoneNumbers, isPhoneLabel, splitPhoneLinks } from '../src/lib/phone-links'

/** The numbers found in `text`, as [text as written, what the link dials]. */
const found = (text: string, phoneField = false) =>
  findPhoneNumbers(text, { phoneField }).map((m) => [m.text, m.dial])

/** Every number here is invented: 555-01xx is reserved for examples. */
describe('phone numbers that become links', () => {
  it.each([
    ['250 555 0100', '+12505550100'],
    ['250-555-0100', '+12505550100'],
    ['250.555.0100', '+12505550100'],
    ['(250) 555-0100', '+12505550100'],
    ['(250)555-0100', '+12505550100'],
    ['(250) 555 0100', '+12505550100'],
    ['(250)-555-0100', '+12505550100'],
    ['250 555-0100', '+12505550100'],
    ['1-800-555-0100', '+18005550100'],
    ['1 800 555 0100', '+18005550100'],
    ['1.800.555.0100', '+18005550100'],
    ['1 (800) 555-0100', '+18005550100'],
    ['1(800)555-0100', '+18005550100'],
    ['+1 250 555 0100', '+12505550100'],
    ['+1-250-555-0100', '+12505550100'],
    ['+1 (250) 555-0100', '+12505550100'],
    ['+12505550100', '+12505550100'],
  ])('%s', (written, dial) => {
    expect(found(written)).toEqual([[written, dial]])
    // The same inside a sentence, and at either end of a line.
    expect(found(`Phone ${written} (24 h)`)).toEqual([[written, dial]])
    expect(found(`First line\n${written}\nLast line`)).toEqual([[written, dial]])
  })

  it('gives a tel: link that dials the number in full', () => {
    const [m] = findPhoneNumbers('Front desk 250-555-0142, ask for the duty nurse')
    expect(m.href).toBe('tel:+12505550142')
    expect(m.text).toBe('250-555-0142')
    expect('Front desk 250-555-0142, ask'.slice(m.start, m.end)).toBe('250-555-0142')
    expect(m.extension).toBeUndefined()
  })

  it('takes an extension into the link, without dialling it', () => {
    for (const [written, ext] of [
      ['250-555-0100 ext 0', '0'],
      ['250-555-0100 ext. 12', '12'],
      ['250-555-0100, ext 12', '12'],
      ['250-555-0100 Ext:12', '12'],
      ['250-555-0100 x123', '123'],
      ['250-555-0100x123', '123'],
      ['250 555 0100 extension 4', '4'],
      ['1-800-555-0100 local 204', '204'],
    ]) {
      const [m] = findPhoneNumbers(`Call ${written} after 17:00`)
      expect(m.text).toBe(written)
      expect(m.extension).toBe(ext)
      expect(m.href).toMatch(/^tel:\+1\d{10}$/)
    }
  })

  it('links a seven-digit local number only where the text calls it a phone number', () => {
    // An extension after it…
    expect(found('555 0100 ext 0')).toEqual([['555 0100 ext 0', '5550100']])
    expect(found('555-0100 x12')).toEqual([['555-0100 x12', '5550100']])
    // …or a word for "phone" straight before it.
    expect(found('Phone 555-0100')).toEqual([['555-0100', '5550100']])
    expect(found('Ph. 555 0100')).toEqual([['555 0100', '5550100']])
    expect(found('Tel: 555-0100')).toEqual([['555-0100', '5550100']])
    expect(found('Phone number: 555-0100')).toEqual([['555-0100', '5550100']])
    expect(found('After hours 555-0100')).toEqual([['555-0100', '5550100']])
    expect(findPhoneNumbers('Phone 555-0100')[0].href).toBe('tel:5550100')
    // Bare, it could be anything.
    expect(found('555-0100')).toEqual([])
    expect(found('555 0100')).toEqual([])
    expect(found('Lot 555-0100')).toEqual([])
    expect(found('Phone 250-555-0100 or 555-0199')).toEqual([['250-555-0100', '+12505550100']])
    // Never with a dot (a decimal) or with no separator.
    expect(found('Phone 555.0100')).toEqual([])
    expect(found('Phone 5550100')).toEqual([])
    // The end of something longer.
    expect(found('123 555 0100 ext 5')).toEqual([])
    expect(found('Bay 1 555-0100 ext 5')).toEqual([])
  })

  it('links a number with no separators only where the text calls it a phone number', () => {
    expect(found('2505550100')).toEqual([])
    expect(found('12505550100')).toEqual([])
    expect(found('Record 2505550100')).toEqual([])
    expect(found('Phone 2505550100')).toEqual([['2505550100', '+12505550100']])
    expect(found('Cell: 12505550100')).toEqual([['12505550100', '+12505550100']])
    expect(found('250 5550100')).toEqual([])
    expect(found('Tel 250 5550100')).toEqual([['250 5550100', '+12505550100']])
    expect(found('(250) 5550100')).toEqual([['(250) 5550100', '+12505550100']])
  })

  it('reads a field known to hold phone numbers more freely', () => {
    expect(found('2505550100', true)).toEqual([['2505550100', '+12505550100']])
    expect(found('555-0100', true)).toEqual([['555-0100', '5550100']])
    // Still not anything at all.
    expect(found('0830-1630', true)).toEqual([])
    expect(found('800-1600', true)).toEqual([])
    expect(found('5550100', true)).toEqual([])
    expect(found('12', true)).toEqual([])
    expect(found('49 02.536N 122 17.908W', true)).toEqual([])
  })

  it('finds every number in a clinic’s notes and nothing else', () => {
    const notes = [
      'Test Valley Health Centre',
      '100 Example Road, Testville BC Z9Z 9Z9',
      'Open 0830-1630 Mon to Fri, closed 1200-1300',
      'Phone 250 555 0142',
      'After hours 250-555-0143 / 1-800-555-0144',
      'Switchboard 555 0145 ext 0',
      'Beds 12, trauma bays 2, ER 24 h',
      'Helipad 49 02.536N 122 17.908 W, elev 348 m, freq 122.2',
      'Also 49.04227, -122.29847 and 10U 551234 5432109',
    ].join('\n')
    expect(found(notes)).toEqual([
      ['250 555 0142', '+12505550142'],
      ['250-555-0143', '+12505550143'],
      ['1-800-555-0144', '+18005550144'],
      ['555 0145 ext 0', '5550145'],
    ])
  })

  it('links both of two numbers on a line', () => {
    expect(found('250-555-0100 or 250-555-0101')).toHaveLength(2)
    expect(found('250-555-0100, 250-555-0101')).toHaveLength(2)
    expect(found('250-555-0100/250-555-0101')).toHaveLength(2)
    expect(found('250-555-0100; 1-800-555-0101.')).toHaveLength(2)
  })

  it('links a number in brackets or at the end of a sentence', () => {
    expect(found('(250-555-0100)')).toEqual([['250-555-0100', '+12505550100']])
    expect(found('Call 250-555-0100.')).toEqual([['250-555-0100', '+12505550100']])
    expect(found('Call 250-555-0100, then wait')).toEqual([['250-555-0100', '+12505550100']])
    expect(found('Tel:250-555-0100')).toEqual([['250-555-0100', '+12505550100']])
  })
})

describe('things that are not phone numbers', () => {
  it.each([
    // Coordinates: degrees and decimal minutes, decimal degrees, DMS, UTM, MGRS.
    ['49 02.536N'],
    ['122 17.908 W'],
    ['49 02.536N 122 17.908W'],
    ['N49 02.536 W122 17.908'],
    ['49 02.536 122 17.908'],
    ['49.04227, -122.29847'],
    ['49.0422 -122.2984'],
    ['49.2827, -123.1207'],
    ['-123.1207 49.2827'],
    ['54.5182 -128.6032'],
    ['49° 02\' 32.1" N 122° 17\' 54.5" W'],
    ['49 02 32 N 122 17 54 W'],
    ['10U 551234 5432109'],
    ['10 U 551234 5432109'],
    ['551234E 5432109N'],
    ['10UEV5123432109'],
    ['10U EV 51234 32109'],
    // Postal codes.
    ['Z9Z 9Z9'],
    ['Z9Z9Z9'],
    ['99999-1234'],
    // Times and dates.
    ['0830-1630'],
    ['Open 0830-1630'],
    ['830-1630'],
    ['Open 800-1600'],
    ['08:30-16:30'],
    ['0800 1600'],
    ['2026-03-02'],
    ['2026-03-02T09:14:07-07:00'],
    ['20260302 0914'],
    ['Dec 24 2026 0830'],
    // Radio frequencies and channels.
    ['122.2'],
    ['Freq 122.2'],
    ['Tx 163.890 Rx 168.275 Tone 250.3'],
    ['151.205 151.8050'],
    ['Channel 4 & channel 7'],
    // Plain numbers.
    ['Beds 12'],
    ['12'],
    ['Elevation 2505 ft'],
    ['348 m'],
    ['2505550100'],
    ['Record 2505550100'],
    ['Population 1 250 000'],
    ['250 000 0000'],
    ['Low bridge on the south road: 3.2 m'],
    ['TEST-PLACE-0001'],
    // Shaped like a phone number, but not a North American one.
    ['123-456-7890'],
    ['250-155-0100'],
    ['055-555-0100'],
    // Part of something longer.
    ['250-555-0100-22'],
    ['12-250-555-0100'],
    ['250 555 01000'],
    ['2250 555 0100'],
    ['1250 555 0100'],
    ['250 555 0100.5'],
    ['192.168.100.1234'],
    ['168.100.1234'],
    ['ID250-555-0100'],
    ['250-555-0100N'],
    ['SN 250555-0100'],
    // Oddly grouped: more likely rooms and a time than a number.
    ['201-250 0800'],
    ['250.555 0100'],
    ['250 555.0100'],
    // Another country's number.
    ['+44 250 555 0100'],
    ['+49 251 555 0100'],
    ['+250 555 0100'],
    // A number split over two lines or by a tab.
    ['250\n555 0100'],
    ['250 555\n0100'],
    ['250\t555\t0100'],
    [''],
  ])('%j', (text) => {
    expect(found(text)).toEqual([])
  })

  it('does not link a number because another line calls something a phone', () => {
    expect(found('Phone:\n555-0100')).toEqual([])
    expect(found('Phone 250-555-0100\nRoom 555-0100')).toEqual([['250-555-0100', '+12505550100']])
  })
})

describe('splitPhoneLinks', () => {
  it('cuts text into plain stretches and numbers, losing nothing', () => {
    const text = 'Phone 250-555-0142\nAfter hours 250-555-0143 ext 2.'
    const parts = splitPhoneLinks(text)
    expect(parts.map((p) => (typeof p === 'string' ? p : `<${p.text}>`))).toEqual([
      'Phone ',
      '<250-555-0142>',
      '\nAfter hours ',
      '<250-555-0143 ext 2>',
      '.',
    ])
    expect(parts.map((p) => (typeof p === 'string' ? p : p.text)).join('')).toBe(text)
  })

  it('returns text with no numbers whole, and nothing for no text', () => {
    expect(splitPhoneLinks('Keys at the "blue" office')).toEqual(['Keys at the "blue" office'])
    expect(splitPhoneLinks('')).toEqual([])
  })
})

describe('isPhoneLabel', () => {
  it('knows the field names that hold phone numbers', () => {
    for (const label of ['Phone', 'phone number', 'Telephone', 'Tel', 'Tel.', 'Cell', 'Cell #', 'Mobile', 'Contact', 'After hours phone']) {
      expect(isPhoneLabel(label), label).toBe(true)
    }
    for (const label of ['Type', 'Address', 'PlaceId', 'Beds', 'Hotel', 'Fax', 'Phone/fax', 'Hours', 'Contactless', 'Excellent']) {
      expect(isPhoneLabel(label), label).toBe(false)
    }
  })
})
