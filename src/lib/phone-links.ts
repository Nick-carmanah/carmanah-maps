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
 * a field the caller knows holds phone numbers (`phoneField`).
 *
 * What is not: coordinates (49 02.536N, -123.1207), postal codes, times
 * (0830-1630), radio frequencies (122.2), dates, plain counts, numbers that
 * are part of a longer run of digits, and numbers after another country's
 * code (+44 …).
 *
 * The link dials the number only. An extension is part of the link's text,
 * for the caller to key in: phones differ in how they take one in a link.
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

/** A word that says the next thing is a phone number, at the end of the text before it. */
const CUE_BEFORE =
  /(?:^|[^\p{L}\p{N}])(?:phone|telephone|tel|ph|cell(?:phone)?|mobile|call|text|toll[ -]?free|after[ -]?hours|emergency|office|dispatch|contact)\.?(?: ?(?:#|no\.?|number))? ?[:=\u2013-]? ?$/iu

/** Another country's code before the number ("+44 20…"): not ours to dial as +1. */
const FOREIGN_CODE_BEFORE = /\+\d{1,4}[ .\u00a0-]?$/

const WORD_CHAR = /[\p{L}\p{N}_]/u
const DIGIT = /\d/
/** Joins two numbers into one thing when it sits between digits. Not "/":
 * "250-555-0100/250-555-0101" is two numbers. */
const JOINER = /[.,:\u2010-\u2013-]/
/** The text before ends in a digit or ")" and at most one separator. */
const TAIL_OF_GROUP = /[\d)][ .\u00a0\u202f\u2010-\u2013-]?$/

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
  while ((m = candidate.exec(text))) {
    const found = check(text, m, opts)
    // After a miss, try the next starting point: a number may begin inside this run.
    candidate.lastIndex = found ? found.end : m.index + 1
    if (found) out.push(found)
  }
  return out
}

function check(text: string, m: RegExpExecArray, opts: PhoneOptions): PhoneMatch | null {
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

  const before = text.slice(lineStart(text, start), start)
  const after = text.slice(numberEnd, lineEnd(text, numberEnd))
  const ext = EXTENSION.exec(after)
  const cue = opts.phoneField === true || CUE_BEFORE.test(before)
  const s1 = sepKind(areaSep)
  const s2 = sepKind(lineSep)

  if (area === undefined) {
    // Local seven-digit number: "555-0100" or "555 0100", and only where the
    // text says it is a phone number.
    if (s2 !== 'space' && s2 !== 'dash') return null
    if (!ext && !cue) return null
    if (!ext && looksLikeHours(exchange, line)) return null
    // The tail of a longer group of numbers ("123 555 0100", "(12) 555-0100").
    if (TAIL_OF_GROUP.test(before)) return null
  } else if (parenArea !== undefined) {
    // "(250) 555-0100", "(250)555 0100", "(250) 5550100": the brackets say enough.
  } else if (s1 === undefined && s2 === undefined) {
    // "2505550100": only with "+1" in front, or where it is called a phone number.
    if (!(usesCode && plus) && !cue) return null
  } else if (s1 === undefined) {
    return null // "250555-0100"
  } else if (s2 === undefined) {
    if (!cue) return null // "250 5550100"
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

  // ---- What is around it ----
  const prev = text[start - 1]
  const prev2 = text[start - 2]
  if (prev !== undefined) {
    if (WORD_CHAR.test(prev) || prev === '+') return null
    // The fraction of a decimal, or the next part of a longer code: "49.2827", "12-250-555-0100".
    if (JOINER.test(prev) && prev2 !== undefined && DIGIT.test(prev2)) return null
  }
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
    href: `tel:${dial}`,
  }
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf('\n', at - 1) + 1
}

function lineEnd(text: string, at: number): number {
  const i = text.indexOf('\n', at)
  return i < 0 ? text.length : i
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
