/**
 * Plain text from the HTML-ish descriptions in map files (KML, GPX,
 * GeoJSON), and the pictures they name, read in one pass from start to end.
 *
 * The HTML is never parsed into a document, not even an inert one: such a
 * document takes the page's Content-Security-Policy, and a `<base>` or a
 * style in a file would be checked against it. And no pattern here can look
 * back over what it has passed, so the time taken grows with the length of
 * the text and nothing faster: a description is somebody's file, and a few
 * hundred kilobytes of half-written tags must not hold the page.
 *
 * Tags are read the way a browser reads them: a quote only matters as an
 * attribute's value, after `=`; a tag, comment or element left open at the
 * end takes the rest of the text with it.
 */

/** Elements whose contents are never shown as text. */
const UNSEEN = new Set(['script', 'style', 'template', 'title', 'textarea', 'iframe', 'noscript', 'noembed', 'noframes', 'xmp', 'object', 'svg', 'math'])
/** Elements whose end starts a new line. */
const BLOCK_END = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

type Piece = { text: string } | { tag: string; closing: boolean; attrs: Map<string, string> }

const isLetter = (c: string | undefined) => !!c && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'

/** The tag starting at `start` (just past its `<` or `</`): its name, attributes and where it ends; null if the text ends first. */
function readTag(html: string, start: number): { name: string; attrs: Map<string, string>; end: number } | null {
  const n = html.length
  let i = start
  while (i < n && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>') i++
  const name = html.slice(start, i).toLowerCase()
  const attrs = new Map<string, string>()
  while (i < n) {
    const c = html[i]
    if (c === '>') return { name, attrs, end: i + 1 }
    if (isSpace(c) || c === '/') {
      i++
      continue
    }
    // An attribute: its name, then perhaps `=` and a value.
    const nameStart = i
    while (i < n && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') i++
    const attr = html.slice(nameStart, i).toLowerCase()
    while (i < n && isSpace(html[i])) i++
    if (html[i] !== '=') {
      if (!attrs.has(attr)) attrs.set(attr, '')
      continue
    }
    i++
    while (i < n && isSpace(html[i])) i++
    let value: string
    if (html[i] === '"' || html[i] === "'") {
      const close = html.indexOf(html[i], i + 1)
      if (close < 0) return null
      value = html.slice(i + 1, close)
      i = close + 1
    } else {
      const valueStart = i
      while (i < n && !isSpace(html[i]) && html[i] !== '>') i++
      value = html.slice(valueStart, i)
    }
    if (!attrs.has(attr)) attrs.set(attr, value)
  }
  return null
}

/** Where `</name` next starts at or after `from`, any case; -1 if never. */
function closingTag(html: string, name: string, from: number): number {
  for (let at = html.indexOf('</', from); at >= 0; at = html.indexOf('</', at + 2)) {
    if (html.slice(at + 2, at + 2 + name.length).toLowerCase() === name) return at
  }
  return -1
}

/** The description as text runs and tags, in order. */
function pieces(html: string): Piece[] {
  const out: Piece[] = []
  const n = html.length
  let i = 0
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      out.push({ text: html.slice(i) })
      break
    }
    if (lt > i) out.push({ text: html.slice(i, lt) })
    const next = html[lt + 1]
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
    } else if (next === '!' || next === '?') {
      const end = html.indexOf('>', lt + 2)
      if (end < 0) break
      i = end + 1
    } else if (isLetter(next) || (next === '/' && isLetter(html[lt + 2]))) {
      const closing = next === '/'
      const tag = readTag(html, lt + (closing ? 2 : 1))
      if (!tag) break
      out.push({ tag: tag.name, closing, attrs: tag.attrs })
      i = tag.end
      if (!closing && UNSEEN.has(tag.name)) {
        const close = closingTag(html, tag.name, i)
        if (close < 0) break
        const end = html.indexOf('>', close)
        if (end < 0) break
        i = end + 1
      }
    } else {
      // A "<" that starts no tag is text, as in "3 < 4".
      out.push({ text: '<' })
      i = lt + 1
    }
  }
  return out
}

/** Plain text from an HTML-ish description; only ever shown as text. */
export function htmlToText(html: string): string {
  if (!/[<&]/.test(html)) return html.trim()
  let text = ''
  for (const p of pieces(html)) {
    if ('text' in p) text += p.text
    else if ((!p.closing && p.tag === 'br') || (p.closing && BLOCK_END.has(p.tag))) text += '\n'
  }
  const lines = decodeHtmlEntities(text).split('\n')
  for (let k = 0; k < lines.length; k++) {
    let end = lines[k].length
    while (end > 0 && (lines[k][end - 1] === ' ' || lines[k][end - 1] === '\t')) end--
    lines[k] = lines[k].slice(0, end)
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** `<img src="…">` addresses in a description, and the words of its text, which some writers use to list pictures by name. */
export function htmlPictures(html: string): { sources: string[]; words: string[] } {
  const sources: string[] = []
  const words: string[] = []
  for (const p of pieces(html)) {
    if ('text' in p) {
      for (const word of p.text.split(/\s+/)) if (word) words.push(word)
    } else if (!p.closing && p.tag === 'img' && p.attrs.get('src')) {
      sources.push(p.attrs.get('src')!)
    }
  }
  return { sources, words }
}

/** HTML's names for U+00A0 to U+00FF, in order. */
const LATIN1_NAMES =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'

const NAMED_ENTITIES = new Map<string, number>([
  ['amp', 38], ['lt', 60], ['gt', 62], ['quot', 34], ['apos', 39],
  ['ensp', 0x2002], ['emsp', 0x2003], ['thinsp', 0x2009], ['ndash', 0x2013], ['mdash', 0x2014],
  ['lsquo', 0x2018], ['rsquo', 0x2019], ['ldquo', 0x201c], ['rdquo', 0x201d], ['bull', 0x2022],
  ['hellip', 0x2026], ['prime', 0x2032], ['Prime', 0x2033], ['euro', 0x20ac], ['trade', 0x2122],
  ...LATIN1_NAMES.split(' ').map((name, i): [string, number] => [name, 0xa0 + i]),
])

/** `&amp;`, `&#233;`, `&#xE9;` and the names above, decoded; anything else left as written. */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (all, ref: string) => {
    if (ref[0] !== '#') {
      const code = NAMED_ENTITIES.get(ref)
      return code === undefined ? all : String.fromCodePoint(code)
    }
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    // As a browser does: nothing, a surrogate or past Unicode is the replacement character.
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
    return String.fromCodePoint(code)
  })
}
