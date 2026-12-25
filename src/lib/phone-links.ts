/**
 * Phone numbers in free text (a pin's notes, an attribute value), so the pin
 * sheet can offer them as "tap to call" links.
 *
 * The text comes from imported layers: a clinic's notes hold its address,
 * hours, phone numbers, helipad details and sometimes coordinates, all as
 * loosely written lines. A wrong link on a fire map is worse than a missing
 * one (someone taps "0830-1630" and the phone dials it), so the rule here is:
 * when in doubt, don't link.
 *
 * What is linked: North American numbers (area code and exchange both start
 * 2-9), written
 *   250 555 0100 · 250-555-0100 · 250.555.0100 · (250) 555-0100 · 250 555-0100
 * with an optional leading 1 or +1 and an optional extension
 *   1-800-555-0100 · +1 250 555 0100 · 250-555-0100 ext 12 · 250-555-0100 x12
 * A seven-digit local number (555-0100) or one written with no separators
 * (2505550100) is linked only where the text says it is a phone number: an
 * extension after it, a word such as "Phone" or "Tel" straight before it, or
 * a field the caller knows holds phone numbers (`phoneField`). A seven-digit
 * link is marked `local`: it dials as written, and where ten digits are
 * needed (British Columbia) the caller has to add the area code.
 *
 * Spaces are the weakest way to write a number, because spaces also sit
 * between numbers that have nothing to do with each other. "250 555 0100"
 * is linked, but not where the text around it says the groups are separate
 * things (see `separateNumbers`): "Room 204 555-0100" is room 204 and a
 * local number, "Elev 800 950 1200 m" is three elevations.
 *
 * What is not linked: coordinates (49 02.536N, -123.1207), postal codes,
 * times (0830-1630), radio frequencies (122.2), dates, plain counts, lists
 * of numbers, numbers that are part of a longer run of digits, and numbers
 * after another country's code (+44 …).
 *
 * The link dials the number only. An extension is part of the link's text,
 * for the caller to key in: phones differ in how they take one in a link.
 *
 * The text is somebody's file, so it can be anything, including one line of
 * a hundred thousand digits. `check` therefore looks only a fixed distance
 * either side of a candidate (BEFORE_WINDOW, AFTER_WINDOW), which keeps the
 * whole pass in step with the length of the text.
 *
 * No lookbehind in the patterns: Safari before 16.4 cannot parse it, which
 * would stop the whole app loading there.
 */

export interface PhoneMatch {
  /** Where the number sits in the text, extension included. */
  start: number
  end: number
  /** As written, e.g. "1-800-555-0100 ext 0". */
  text: string
  /** What the link dials: "+1" and ten digits, or a local number's seven. */
  dial: string
  /** Extension digits: shown, not dialled. */
  extension?: string
  /** A seven-digit number with no area code: dialled as written. */
  local?: true
  /** `tel:` link for `dial`. */
  href: string
}

export interface PhoneOptions {
  /** The text is a field that holds phone numbers (see isPhoneLabel): also
   * link local seven-digit numbers and numbers written without separators. */
  phoneField?: boolean
}

const SPACE = '[ \\u00a0\\u202f]'
/** Hyphen-minus, hyphen, non-breaking hyphen, figure dash, en dash. */
const DASH = '[-\\u2010-\\u2013]'
const SEP = `(?:${SPACE}|${DASH}|\\.)`

/** A run shaped like a phone number; `check` decides whether it is one. */
const CANDIDATE =
  `((\\+)?1(${SEP})?)?` + // 1 country code, 2 its "+", 3 its separator
  `(?:\\((\\d{3})\\)(?:${SPACE}|${DASH})?|(\\d{3})(${SEP})?)?` + // 4 "(area)", 5 area, 6 separator
  `(\\d{3})(${SEP})?(\\d{4})` // 7 exchange, 8 separator, 9 line

/** "ext 12", "ext. 12", "x12", "extension 12", "local 12", after the number. */
const EXTENSION = /^,? ?(?:(?:extension|extn|ext|local|loc)\.? ?[:#]? ?|x)(\d{1,6})(?![\p{L}\p{N}_])/iu

/**
 * A word that says the next thing is a phone number, at the end of the text
 * before it. "Emergency room" and "health unit" are here as whole phrases:
 * the lists crews import give those numbers that way, and on their own
 * "room" and "unit" would say the opposite (see NUMBER_LABELS).
 */
const CUE_BEFORE =
  /(?:^|[^\p{L}\p{N}])(?:phone|telephone|tel|ph|cell(?:phone)?|mobile|call|text|toll[ -]?free|after[ -]?hours|emerg(?:ency)?\.? (?:room|unit)|health unit|emergency|office|dispatch|contact)\.?(?: ?(?:#|no\.?|number))? ?[:=\u2013-]? ?$/iu

/**
 * "Call security @ 555-0100", "call the duty nurse at 555-0100": a word for
 * calling, up to three words, then the number. Weaker than CUE_BEFORE (the
 * number is not straight after the word), so it only says that a number
 * with no area code or no separators is a phone number; it does not settle
 * whether spaced groups belong together. Not "call sign".
 */
const CALL_PHRASE_BEFORE =
  /(?:^|[^\p{L}\p{N}])(?:call(?! ?sign)|phone|dial|contact|reach)(?: \p{L}[\p{L}'\u2019-]{0,11}){1,3}(?: ?@| at| on)? ?[:=\u2013-]? ?$/iu

/** Another country's code before the number ("+44 20…"): not ours to dial as +1. */
const FOREIGN_CODE_BEFORE = /\+\d{1,4}[ .\u00a0-]?$/

const WORD_CHAR = /[\p{L}\p{N}_]/u
const NOT_WORD_CHAR = /[^\p{L}\p{N}_]/u
const DIGIT = /\d/
/** Joins two numbers into one thing when it sits between digits. Not "/":
 * "250-555-0100/250-555-0101" is two numbers. A comma joins too ("1,250"),
 * except straight after a phone number: "250-555-0100,250-555-0101". */
const JOINER = /[.,:\u2010-\u2013-]/
/** The text before ends in a digit or ")" and at most one separator. */
const TAIL_OF_GROUP = /[\d)][ .\u00a0\u202f\u2010-\u2013-]?$/

/**
 * How far `check` looks before and after a candidate, in characters, and
 * never past the line it is on. Each is longer than what the patterns that
 * read it need (a cue or a label with its "no." and colon; an extension; a
 * unit), so a look this far sees what an unbounded one would. The one
 * thing that can fall outside is the start of a long "call … at" phrase,
 * and then the number is simply not linked.
 */
const BEFORE_WINDOW = 40
const AFTER_WINDOW = 24

// ---- Groups of digits with spaces between them ----

/** The word before a number, with the same "no.", "#" and colon a cue can have. */
const WORD_BEFORE = /(?:^|[^\p{L}\p{N}])(\p{L}{1,14})\.?(?: ?(?:#|no\.?|number))? ?[:=#\u2013-]? ?$/iu

/**
 * Words that take a number of their own: "Room 204", "Elev 800", "Ch 5".
 * After one of these, "204 555-0100" is that number and then something
 * else, not an area code and a number. Only words that are no way to
 * introduce a phone number belong here ("Station" and "Ward" do not: a
 * nursing station's number is a phone number).
 */
const NUMBER_LABELS: ReadonlySet<string> = new Set(
  [
    // A numbered place.
    'room rm bay bed unit site suite ste apt floor flr level lvl wing bldg building block blk door lot',
    'stall bunk cabin tent trailer zone sector div division section box locker',
    // A measurement or a count.
    'elev elevation alt altitude height ht depth length width dist distance vol volume cap capacity',
    'weight wt fuel pop population temp rh wind speed gust vis ceiling pressure flow min max avg total',
    'count qty approx about between',
    // Radio.
    'freq frequency ch chan channel tx rx tone ctcss nac repeater rpt simplex tac vhf uhf mhz khz',
    // A position or a road.
    'km kp mile mi mp marker hwy highway rte route fsr exit jct junction grid utm easting northing',
    'lat lon latitude longitude mgrs brg bearing hdg heading az azimuth',
    // A reference number.
    'id ref file case incident permit licence license plate tag serial sn model part item code pin',
    'passcode password combo combination acct account invoice ticket claim policy phn mrn chart badge',
    'tail callsign flight flt vin',
    // A numbered resource.
    'engine tanker tender truck dozer crew',
  ]
    .join(' ')
    .split(' '),
)

/** A unit of measure straight after a number: "1200 m", "1200 ft", "151.3 MHz". */
const UNIT_AFTER =
  /^[ \u00a0\u202f]?(km\/h|m\/s|l\/min|l\/s|mhz|khz|hz|kms?|mm|cm|ft|feet|foot|miles?|mi|nmi?|hectares?|ha|acres?|ac|kg|lbs?|gallons?|gal|lit(?:re|er)s?|kilomet(?:re|er)s?|met(?:re|er)s?|masl|asl|agl|knots?|kts?|kph|mph|gpm|lpm|psi|kpa|degrees?|deg|m|l)(?![\p{L}\p{N}_]|[-\u2010-\u2013/]\p{L})/iu

/** "24 h", "24hrs", "24/7" after a number says when it answers, and is no part of a list. */
const ROUND_THE_CLOCK = /^[ \u00a0\u202f]24(?:\/7(?!\d)|[ -]?(?:hours?|hrs?|h)(?![\p{L}\p{N}_]))/iu

const ENDS_DIGIT_SPACE = /\d[ \u00a0\u202f]$/
const STARTS_SPACE_DIGIT = /^[ \u00a0\u202f]\d/

function numberLabelBefore(before: string): boolean {
  const word = WORD_BEFORE.exec(before)?.[1].toLowerCase()
  if (word === undefined) return false
  return NUMBER_LABELS.has(word) || (word.endsWith('s') && NUMBER_LABELS.has(word.slice(0, -1)))
}

function unitAfter(after: string): boolean {
  const unit = UNIT_AFTER.exec(after)
  if (!unit) return false
  // "250 555 0100 L. Sample": one capital and a full stop is somebody's initial.
  const initial = unit[1].length === 1 && unit[1] === unit[1].toUpperCase() && after[unit[0].length] === '.'
  return !initial
}

/**
 * Do the surroundings say that digit groups written with spaces between
 * them are separate numbers, not one phone number?
 *  - a word before that takes a number of its own: "Room 204 555-0100";
 *  - a unit after: "800 950 1200 m";
 *  - more numbers either side, the same way: "650 800 950 1200", "97 250 555 0100".
 * A phone number straight before does not count ("250 555 0100 250 555 0101"
 * is two numbers), nor does "24 h" after.
 */
function separateNumbers(before: string, after: string, hasExtension: boolean, followsNumber: boolean): boolean {
  if (before.endsWith('#') || numberLabelBefore(before)) return true
  if (ENDS_DIGIT_SPACE.test(before) && !followsNumber) return true
  if (hasExtension) return false
  if (unitAfter(after)) return true
  return STARTS_SPACE_DIGIT.test(after) && !ROUND_THE_CLOCK.test(after)
}

/** Does a field name say its values are phone numbers ("Phone", "Tel.", "Cell #")? */
export function isPhoneLabel(label: string): boolean {
  return /phone|\btel\b|\bcell|mobile|\bcontact\b|\bcall\b/i.test(label) && !/\bfax\b/i.test(label)
}

type SepKind = 'space' | 'dash' | 'dot' | undefined

function sepKind(sep: string | undefined): SepKind {
  if (sep === undefined) return undefined
  if (sep === '.') return 'dot'
  return /[ \u00a0\u202f]/.test(sep) ? 'space' : 'dash'
}

/** "830-1630": both halves read as clock times on the quarter hour. */
function looksLikeHours(exchange: string, line: string): boolean {
  const quarter = (mm: string) => mm === '00' || mm === '15' || mm === '30' || mm === '45'
  return quarter(exchange.slice(1)) && quarter(line.slice(2)) && Number(line.slice(0, 2)) <= 24
}

/** Every phone number in `text`, in order. See the rules at the top of this file. */
export function findPhoneNumbers(text: string, opts: PhoneOptions = {}): PhoneMatch[] {
  const out: PhoneMatch[] = []
  const candidate = new RegExp(CANDIDATE, 'g')
  let m: RegExpExecArray | null
  let lastEnd = -1
  while ((m = candidate.exec(text))) {
    const found = check(text, m, opts, lastEnd)
    // After a miss, try the next starting point: a number may begin inside this run.
    candidate.lastIndex = found ? found.end : m.index + 1
    if (found) {
      out.push(found)
      lastEnd = found.end
    }
  }
  return out
}

/** `lastEnd`: where the phone number found before this one ends, or -1. */
function check(text: string, m: RegExpExecArray, opts: PhoneOptions, lastEnd: number): PhoneMatch | null {
  const [whole, code, plus, codeSep, parenArea, plainArea, areaSep, exchange, lineSep, line] = m
  const area = parenArea ?? plainArea
  // A "1" with no area code after it is not a country code but the end of
  // something else ("Bay 1 555-0100"): the number then starts at the exchange.
  const usesCode = code !== undefined && area !== undefined
  const start = m.index + (usesCode ? 0 : (code ?? '').length)
  const numberEnd = m.index + whole.length

  // ---- Shape ----
  if (!/[2-9]/.test(exchange[0])) return null
  if (area !== undefined && !/[2-9]/.test(area[0])) return null

  // ---- What it touches ----
  // First, because it is cheap and it is what rules out a long run of digits.
  const prev = text[start - 1]
  const prev2 = text[start - 2]
  /** One character ("," "/" or a space) after the phone number before it. */
  const followsNumber = lastEnd >= 0 && lastEnd === start - 1
  if (prev !== undefined) {
    if (WORD_CHAR.test(prev) || prev === '+') return null
    // The fraction of a decimal, or the next part of a longer code: "49.2827",
    // "12-250-555-0100", "1,250". Not the second of "250-555-0100,250-555-0101".
    if (JOINER.test(prev) && prev2 !== undefined && DIGIT.test(prev2) && !(prev === ',' && followsNumber)) {
      return null
    }
  }

  const before = lookBefore(text, start)
  const after = lookAfter(text, numberEnd)
  const ext = EXTENSION.exec(after)
  /** A word for "phone" straight before, or a field of phone numbers. */
  const cue = opts.phoneField === true || CUE_BEFORE.test(before)
  /** That, or the line says to call somebody and then gives this. */
  const called = cue || (CALL_PHRASE_BEFORE.test(before) && !numberLabelBefore(before))
  const s1 = sepKind(areaSep)
  const s2 = sepKind(lineSep)

  if (area === undefined) {
    // Local seven-digit number: "555-0100" or "555 0100", and only where the
    // text says it is a phone number.
    if (s2 !== 'space' && s2 !== 'dash') return null
    if (!ext && !called) return null
    if (!ext && looksLikeHours(exchange, line)) return null
    // The tail of a longer group of numbers ("123 555 0100", "(12) 555-0100").
    if (TAIL_OF_GROUP.test(before)) return null
  } else if (parenArea !== undefined) {
    // "(250) 555-0100", "(250)555 0100", "(250) 5550100": the brackets say enough.
  } else if (s1 === undefined && s2 === undefined) {
    // "2505550100": only with "+1" in front, or where it is called a phone number.
    if (!(usesCode && plus) && !called) return null
  } else if (s1 === undefined) {
    return null // "250555-0100"
  } else if (s2 === undefined) {
    if (!called) return null // "250 5550100"
  } else if (!(s1 === s2 || (s1 === 'space' && s2 === 'dash'))) {
    // Same separator twice, or "250 555-0100". Not "201-250 0800" (rooms, then
    // a time), and no dots mixed with anything else (decimals).
    return null
  }
  if (
    usesCode &&
    !plus &&
    codeSep === undefined &&
    parenArea === undefined &&
    (s1 !== undefined || s2 !== undefined)
  ) {
    return null // "1250 555 0100" reads as 4-3-4, not as 1 and a number
  }
  // A space after the area code, and nothing that settles it ("+1", brackets,
  // a word for "phone"): the groups may be separate numbers.
  if (
    parenArea === undefined &&
    s1 === 'space' &&
    !(usesCode && plus) &&
    !cue &&
    separateNumbers(before, after, ext !== null, followsNumber)
  ) {
    return null
  }

  // ---- What is around it ----
  if (FOREIGN_CODE_BEFORE.test(before)) return null

  let end = numberEnd
  let extension: string | undefined
  if (ext) {
    end = numberEnd + ext[0].length
    extension = ext[1]
  } else {
    const next = text[numberEnd]
    const next2 = text[numberEnd + 1]
    if (next !== undefined) {
      if (WORD_CHAR.test(next)) return null
      // More digits follow: "250-555-0100-22", "555 0100.5".
      if (/[.\u2010-\u2013-]/.test(next) && next2 !== undefined && DIGIT.test(next2)) return null
    }
  }

  const dial = area !== undefined ? `+1${area}${exchange}${line}` : `${exchange}${line}`
  return {
    start,
    end,
    text: text.slice(start, end),
    dial,
    ...(extension !== undefined ? { extension } : {}),
    ...(area === undefined ? { local: true as const } : {}),
    href: `tel:${dial}`,
  }
}

/**
 * The text before `at`: the same line only, and at most BEFORE_WINDOW of it.
 * Where that cuts a word in two, the piece of the word goes as well, so what
 * is left starts where the line starts or between words, and a pattern
 * cannot take the tail of "microphone" for "phone".
 */
function lookBefore(text: string, at: number): string {
  const from = Math.max(0, at - BEFORE_WINDOW)
  const near = text.slice(from, at)
  const lineStart = near.lastIndexOf('\n') + 1
  if (lineStart > 0 || from === 0) return near.slice(lineStart)
  if (!WORD_CHAR.test(text[from - 1])) return near
  const gap = near.search(NOT_WORD_CHAR)
  return gap < 0 ? '' : near.slice(gap)
}

/** The text from `at` on: the same line only, and at most AFTER_WINDOW of it. */
function lookAfter(text: string, at: number): string {
  const near = text.slice(at, at + AFTER_WINDOW)
  const end = near.indexOf('\n')
  return end < 0 ? near : near.slice(0, end)
}

/** `text` cut into plain stretches and phone numbers, in order, for drawing. */
export function splitPhoneLinks(text: string, opts: PhoneOptions = {}): (string | PhoneMatch)[] {
  const parts: (string | PhoneMatch)[] = []
  let at = 0
  for (const match of findPhoneNumbers(text, opts)) {
    if (match.start > at) parts.push(text.slice(at, match.start))
    parts.push(match)
    at = match.end
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}
