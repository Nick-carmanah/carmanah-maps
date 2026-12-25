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
    // It dials as written, and says so: where ten digits are needed the call
    // does not connect until the caller adds the area code.
    expect(findPhoneNumbers('Phone 555-0100')[0].local).toBe(true)
    expect(findPhoneNumbers('555 0100 ext 0')[0].local).toBe(true)
    expect(findPhoneNumbers('555-0100', { phoneField: true })[0].local).toBe(true)
    for (const full of ['250-555-0100', 'Phone 250 555 0100', '(250) 555-0100', '+12505550100', '1-800-555-0100']) {
      expect(findPhoneNumbers(full)[0].local, full).toBeUndefined()
    }
    // …or the line says to call somebody, and this is how.
    expect(found('Call security @ 555-0100 before landing')).toEqual([['555-0100', '5550100']])
    expect(found('Hospital main line 250-555-0100. Call security @ 555-0101')).toEqual([
      ['250-555-0100', '+12505550100'],
      ['555-0101', '5550101'],
    ])
    expect(found('Call the duty nurse at 555-0100')).toEqual([['555-0100', '5550100']])
    expect(found('contact Dr Sample: 555 0100')).toEqual([['555 0100', '5550100']])
    expect(found('Reach O’Sample on 2505550100')).toEqual([['2505550100', '+12505550100']])
    // Not a time, a number label, a call sign, or a call that is too far back.
    expect(found('Call security before 830-1630')).toEqual([])
    expect(found('Call ahead, gate 555-0100')).toEqual([])
    expect(found('Call for room 555-0100')).toEqual([])
    expect(found('Call sign Sample 555-0100')).toEqual([])
    expect(found('Call 2 hours ahead 555-0100')).toEqual([])
    expect(found('Call one two three four 555-0100')).toEqual([])
    expect(found('Security @ 555-0100')).toEqual([])
    expect(found('Recall notice lot 555-0100')).toEqual([])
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

  it('links each of the numbers in a list with commas and no spaces', () => {
    expect(found('250-555-0100,250-555-0101')).toEqual([
      ['250-555-0100', '+12505550100'],
      ['250-555-0101', '+12505550101'],
    ])
    expect(found('250 555 0100,250 555 0101')).toEqual([
      ['250 555 0100', '+12505550100'],
      ['250 555 0101', '+12505550101'],
    ])
    expect(found('(250) 555-0100,(250) 555-0101')).toHaveLength(2)
    expect(found('Phone 250-555-0100,250-555-0101,1-800-555-0102')).toEqual([
      ['250-555-0100', '+12505550100'],
      ['250-555-0101', '+12505550101'],
      ['1-800-555-0102', '+18005550102'],
    ])
    expect(found('250-555-0100 x12,250-555-0101')).toEqual([
      ['250-555-0100 x12', '+12505550100'],
      ['250-555-0101', '+12505550101'],
    ])
    // A comma after any other digits still joins: "1,250" is a number.
    expect(found('1,250-555-0100')).toEqual([])
    expect(found('12,250 555 0100')).toEqual([])
  })

  it('links a number written with spaces where the real lists have one', () => {
    // On a line of its own, or first on its line.
    expect(found('Sample Lake Hospital\n250 555 0100\nHelipad on the roof')).toEqual([['250 555 0100', '+12505550100']])
    expect(found('250 555 0100 front desk')).toEqual([['250 555 0100', '+12505550100']])
    expect(found('- 250 555 0100')).toEqual([['250 555 0100', '+12505550100']])
    // After a word for "phone".
    for (const cue of ['Phone', 'Ph', 'Tel:', 'Cell', 'Call', 'Emergency', 'After hours', 'Toll free']) {
      expect(found(`${cue} 250 555 0100`), cue).toEqual([['250 555 0100', '+12505550100']])
    }
    // After a word for who answers.
    for (const who of ['ER', 'Hospital', 'Nursing station', 'Security', 'Ambulance', 'Front desk', 'Dr Sample']) {
      expect(found(`${who} 250 555 0100`), who).toEqual([['250 555 0100', '+12505550100']])
    }
    // "Emergency room" and "health unit" are who answers too, though "room"
    // and "unit" alone take a number of their own. The lists crews import
    // write their numbers exactly so.
    for (const who of ['Emergency room', 'Emergency Room:', 'Emerg room', 'Emerg. room', 'Emergency unit', 'Sample Valley Health Unit', 'health unit']) {
      expect(found(`${who} 250 555 0100`), who).toEqual([['250 555 0100', '+12505550100']])
      expect(found(`Sample Lake Hospital\n${who} 250 555 0100 `), who).toEqual([['250 555 0100', '+12505550100']])
    }
    expect(found('Emergency room 204 555-0100')).toEqual([['204 555-0100', '+12045550100']])
    expect(found('Reach the nurse at 250 555 0100')).toEqual([['250 555 0100', '+12505550100']])
    expect(found('Room 204, 250 555 0100')).toEqual([['250 555 0100', '+12505550100']])
    // With when it answers after it.
    for (const hours of ['24 h', '24 hrs', '24hrs', '24 hours', '24/7', '(24 h)', 'M-F 0800-1600', 'weekdays']) {
      expect(found(`250 555 0100 ${hours}`), hours).toEqual([['250 555 0100', '+12505550100']])
    }
    // Followed by a name: a capital and a full stop is an initial, not litres.
    expect(found('250 555 0100 L. Sample')).toEqual([['250 555 0100', '+12505550100']])
    // Two in a row, where the text has said they are phone numbers.
    expect(found('Phone 250 555 0100 250 555 0101')).toEqual([
      ['250 555 0100', '+12505550100'],
      ['250 555 0101', '+12505550101'],
    ])
    expect(found('250 555 0100 or 250 555 0101')).toHaveLength(2)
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
    // Groups of digits with spaces between them that are separate things.
    // A word before that takes a number of its own, then something else…
    ['Room 204 555-0100'],
    ['Room 204 555 0100'],
    ['Rm. 204 555-0100'],
    ['Room: 204 555-0100'],
    ['Room #204 555-0100'],
    ['Room no. 204 555-0100'],
    ['ROOM 204 555-0100'],
    ['Rooms 204 555-0100'],
    ['#204 555-0100'],
    ['Bay 204 555-0100'],
    ['Bed 204 555-0100'],
    ['Unit 204 555-0100'],
    ['Site 204 555-0100'],
    ['Suite 204 555-0100'],
    ['Floor 204 555-0100'],
    ['Box 204 555-0100'],
    ['Elev 800 950 1200'],
    ['Elev. 800 950 1200'],
    ['Elevation: 800 950 1200'],
    ['Alt 800 950 1200'],
    ['Freq 250 555 0100'],
    ['Ch 250 555 0100'],
    ['Channel 250 555 0100'],
    ['km 204 555-0100'],
    ['Hwy 204 555-0100'],
    ['Engine 204 555-0100'],
    ['Permit 204 555 0100'],
    ['Room 204 555-0100 ext 5'],
    ['Bay 1 800 555 0100'],
    ['Meeting room 204 555-0100'],
    ['Storage unit 204 555-0100'],
    ['Call Room 204 555-0100'],
    ['Call the front desk, room 204 555-0100'],
    ['Emergency exit 204 555-0100'],
    // …a unit after…
    ['Elev 800 950 1200 m'],
    ['800 950 1200 m'],
    ['800 950 1200m'],
    ['Benches at 800 950 1200 m'],
    ['800 950 1200 ft'],
    ['800 950 1200 km'],
    ['800 950 1200 MHz'],
    ['800 950 1200 kHz'],
    ['800 950 1200 ha'],
    ['800 950 1200 L'],
    ['Tanks 400 800 1200 L'],
    ['800 950 1200 m.'],
    ['800 950 1200 M'],
    ['800 950 1200 feet'],
    ['800 950 1200 metres'],
    // …or more numbers either side.
    ['650 800 950 1200'],
    ['800 950 1200 1500'],
    ['Elev 650 800 950 1200 1500 m'],
    ['Hwy 97 250 555 0100'],
    ['Bay 2 250 555 0100'],
    ['Open 0800-1600 250 555 0100'],
    ['250 555 0100 8-4'],
    ['250 555 0100 250 555 0101'],
    ['250 555 0100 12'],
    // A number split over two lines or by a tab.
    ['250\n555 0100'],
    ['250 555\n0100'],
    ['250\t555\t0100'],
    [''],
  ])('%j', (text) => {
    expect(found(text)).toEqual([])
  })

  it('keeps a dashed or bracketed number after a word that takes a number', () => {
    // Only spaces leave it open whether the groups belong together.
    expect(found('Room 204-555-0100')).toEqual([['204-555-0100', '+12045550100']])
    expect(found('Unit 2 (250) 555-0100')).toEqual([['(250) 555-0100', '+12505550100']])
    expect(found('250-555-0100 m')).toEqual([['250-555-0100', '+12505550100']])
    expect(found('Elev +1 250 555 0100')).toEqual([['+1 250 555 0100', '+12505550100']])
    // The local number after a room links only if the text calls it a phone.
    expect(found('Room 204 Phone 555-0100')).toEqual([['555-0100', '5550100']])
  })

  it('does not link a number because another line calls something a phone', () => {
    expect(found('Phone:\n555-0100')).toEqual([])
    expect(found('Phone 250-555-0100\nRoom 555-0100')).toEqual([['250-555-0100', '+12505550100']])
  })
})

describe('text of any size', () => {
  /** 200 KB on one line, made of `piece` over and over. */
  const oneLine = (piece: string) => piece.repeat(Math.ceil(200_000 / piece.length)).slice(0, 200_000)

  // A note is somebody's file. Looked through with the whole line in hand at
  // every candidate, one long line took seconds (and four times as long for
  // twice the text); it now takes a few milliseconds. The bound is loose
  // enough for a slow machine and far below what the old way took.
  it.each([
    ['digits', '2505550100'],
    ['one digit', '2'],
    ['numbers with spaces', '250 555 0100 '],
    ['numbers with dashes', '250-555-0100, '],
    ['numbers after a word for phone', 'Phone 250 555 0100 or 555-0100 ext 2; '],
    ['seven-digit numbers', '555-0100 '],
    ['brackets and plus signs', '+1 (250) '],
    ['words', 'Room Elev Phone '],
    ['spaces', ' '],
  ])('looks through 200 KB of %s on one line in well under a second', (_what, piece) => {
    const text = oneLine(piece)
    expect(text).toHaveLength(200_000)
    expect(text).not.toContain('\n')
    const started = performance.now()
    const links = findPhoneNumbers(text)
    const took = performance.now() - started
    expect(took).toBeLessThan(1000)
    // And it still found what is there.
    if (piece === '250-555-0100, ') expect(links).toHaveLength(Math.floor(200_000 / piece.length))
    if (piece === '2505550100') expect(links).toEqual([])
  })

  it('finds the same numbers far along a long line as at the start of one', () => {
    const filler = 'x'.repeat(100_000)
    const tail = ' Phone 555-0100, Room 204 555-0101, 250 555 0102 ext 3, +44 250 555 0103'
    const want = [
      ['555-0100', '5550100'],
      ['250 555 0102 ext 3', '+12505550102'],
    ]
    expect(found(tail)).toEqual(want)
    expect(found(filler + tail)).toEqual(want)
    // The look-back stops part-way through a very long word. What is left of
    // the word is not read as a word: this is not "phone", and not "room".
    expect(found(`${'x'.repeat(60)}phone 555-0100`)).toEqual([])
    expect(found(`${'x'.repeat(60)}room 204 555-0100`)).toEqual([['204 555-0100', '+12045550100']])
    expect(found(`${'x'.repeat(60)} microphone 555-0100`)).toEqual([])
    // Nor does it see the cue on a line that is further back than it looks.
    expect(found(`Phone ${'x'.repeat(60)} 555-0100`)).toEqual([])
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
