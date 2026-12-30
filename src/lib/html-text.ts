/**
 * Plain text from the HTML-ish descriptions in map files (KML, GPX,
 * GeoJSON), and the pictures they name.
 *
 * The tags are taken out here, in one pass from start to end: no pattern
 * looks back over what it has passed, so the time taken grows with the
 * length of the text and nothing faster (a description is somebody's file,
 * and a few hundred kilobytes of half-written tags must not hold the page).
 * Tags are read the way a browser reads them: a quote only matters as an
 * attribute's value, after `=`; comments end where a browser ends them; a
 * tag left open at the very end is dropped, as a browser drops it. When in
 * doubt, the text is shown: only what is between `<script>`, `<style>` or
 * `<template>` and its end tag is left out.
 *
 * What is left is text that can hold no tag any more (every `<` in it is
 * written `&lt;`). The browser's own HTML reader decodes its character
 * references, so every name and number reads as it would on a web page
 * (Windows-style punctuation numbers, names without a semicolon…): a
 * document made from such text holds nothing but text, so it has nothing
 * for the page's Content-Security-Policy to check.
 */

/** Elements whose contents are not shown, when they are closed. */
const HIDDEN = new Set(['script', 'style', 'template'])
/** Elements whose contents a browser shows as written, tags and all (`raw`: character references too). */
const AS_WRITTEN = new Map<string, { raw: boolean }>([
  ['textarea', { raw: false }],
  ['title', { raw: false }],
  ['xmp', { raw: true }],
  ['iframe', { raw: true }],
  ['noembed', { raw: true }],
  ['noframes', { raw: true }],
])
/** Elements whose end starts a new line. */
const BLOCK_END = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

type Piece = { text: string; raw?: boolean } | { tag: string; closing: boolean; attrs: Map<string, string> }

const isLetter = (c: string | undefined) => !!c && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'

/** The tag starting at `start` (just past its `<` or `</`): its name, attributes and where it ends; null if the text ends first. */
function readTag(html: string, start: number): { name: string; attrs: Map<string, string>; selfClosing: boolean; end: number } | null {
  const n = html.length
  let i = start
  while (i < n && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>') i++
  const name = html.slice(start, i).toLowerCase()
  const attrs = new Map<string, string>()
  while (i < n) {
    const c = html[i]
    if (c === '>') return { name, attrs, selfClosing: html[i - 1] === '/', end: i + 1 }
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

/**
 * indexOf that remembers: asked again from a later place, it doesn't search
 * the same stretch twice, and once it knows there is no more, it says so at
 * once. Keeps every search in the pass below, together, in step with the text.
 */
function searcher(find: (from: number) => number) {
  let from = -1
  let at = -1
  return (start: number): number => {
    if (from >= 0 && start >= from && (at < 0 || at >= start)) return at
    from = start
    at = find(start)
    return at
  }
}

/** The description as text runs and tags, in order. */
function pieces(html: string): Piece[] {
  const out: Piece[] = []
  const n = html.length
  const commentEnd = searcher((from) => html.indexOf('-->', from))
  const commentBangEnd = searcher((from) => html.indexOf('--!>', from))
  const endTags = new Map<string, (from: number) => number>()
  /** Where `</name` next starts at or after `from`, any case; -1 if never. */
  const endTag = (name: string, from: number) => {
    let find = endTags.get(name)
    if (!find) {
      find = searcher((start) => {
        for (let at = html.indexOf('</', start); at >= 0; at = html.indexOf('</', at + 2)) {
          if (html.slice(at + 2, at + 2 + name.length).toLowerCase() === name) return at
        }
        return -1
      })
      endTags.set(name, find)
    }
    return find(from)
  }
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
      // As a browser ends a comment: "<!-->", "<!--->", "-->" or "--!>"; open at the end, it takes the rest.
      if (html[lt + 4] === '>') i = lt + 5
      else if (html.startsWith('->', lt + 4)) i = lt + 6
      else {
        const a = commentEnd(lt + 4)
        const b = commentBangEnd(lt + 4)
        if (a < 0 && b < 0) break
        i = b < 0 || (a >= 0 && a < b) ? a + 3 : b + 4
      }
    } else if (next === '!' || next === '?' || (next === '/' && !isLetter(html[lt + 2]))) {
      // "<!…>", "<?…>" and "</…>" that starts no end tag are nothing a person sees ("</>" too).
      const end = html.indexOf('>', lt + 2)
      if (end < 0) break
      i = end + 1
    } else if (isLetter(next) || next === '/') {
      const closing = next === '/'
      const tag = readTag(html, lt + (closing ? 2 : 1))
      if (!tag) break
      out.push({ tag: tag.name, closing, attrs: tag.attrs })
      i = tag.end
      if (closing || tag.selfClosing) continue
      const shown = AS_WRITTEN.get(tag.name)
      if (!HIDDEN.has(tag.name) && !shown) continue
      // Up to its end tag; with none, what follows is shown as written, as a browser shows it.
      const close = endTag(tag.name, i)
      const end = close < 0 ? -1 : html.indexOf('>', close)
      if (end < 0) {
        out.push({ text: html.slice(i), raw: shown?.raw ?? true })
        break
      }
      if (shown) out.push({ text: html.slice(i, close), raw: shown.raw })
      i = end + 1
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
  const lf = html.replace(/\r\n?/g, '\n')
  if (!/[<&]/.test(lf)) return lf.trim()
  // The text runs, each closed off from the next with a character that ends
  // any character reference and that the HTML reader drops (U+0000): a
  // reference cut in two by a tag reads as a browser reads it.
  let text = ''
  for (const p of pieces(lf)) {
    if ('text' in p) text += `${p.raw ? p.text.replace(/&/g, '&amp;') : p.text}\u0000`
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

/**
 * Character references in text that holds no tag, decoded as a browser
 * decodes them: by the browser's own HTML reader where there is one (the
 * page), from a table otherwise (Node, for tests and scripts). U+0000 is
 * dropped, as the HTML reader drops it.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text.replace(/\u0000/g, '')
  if (typeof DOMParser !== 'undefined') {
    // Every "<" written as "&lt;": what the reader gets can only ever be text.
    return new DOMParser().parseFromString(text.replace(/</g, '&lt;'), 'text/html').body?.textContent ?? ''
  }
  return decodeByTable(text).replace(/\u0000/g, '')
}

/** Windows-1252's characters for the numbers 128 to 159, which browsers read in their place. */
const WINDOWS_1252 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178'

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

/** `&amp;`, `&#233;`, `&#xE9;` and the names above, decoded as a browser does; anything else left as written. */
export function decodeByTable(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (all, ref: string) => {
    if (ref[0] !== '#') {
      const code = NAMED_ENTITIES.get(ref)
      return code === undefined ? all : String.fromCodePoint(code)
    }
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    // As a browser does: nothing, a surrogate or past Unicode is the replacement character.
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
    if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252[code - 0x80]
    return String.fromCodePoint(code)
  })
}
