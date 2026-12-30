/**
 * Selectors the oldest browsers we support can't read: Chrome 87 (Android's
 * floor) and Safari on iOS 15.0. A browser that can't read one selector of a
 * rule drops the whole rule, every other selector in its list with it, so a
 * rule like `.a .tool-bar, html:is(.b) .tool-bar { display: none }` hides
 * nothing there. Read from built CSS (test/embedded-build.test.ts,
 * test/notices.test.ts), so what the bundler writes is what is checked.
 *
 * A rule inside `@supports selector(...)` is left out: both browsers read that
 * test (Chrome 83, Safari 14.1) and skip the rule on purpose.
 */

/** Pseudo-classes newer than the floor, and the first Chrome / iOS Safari with them. */
const NEWER: [RegExp, string][] = [
  [/:is\(/, ':is() (Chrome 88)'],
  [/:where\(/, ':where() (Chrome 88)'],
  [/:has\(/, ':has() (Chrome 105, iOS 15.4)'],
  [/:user-(in)?valid\b/, ':user-valid/:user-invalid (Chrome 119, iOS 16.5)'],
  [/:dir\(/, ':dir() (Chrome 120, iOS 16.4)'],
  [/:(popover-)?open\b/, ':open/:popover-open (Chrome 114)'],
  [/:state\(/, ':state() (Chrome 125)'],
  [/:nth(-last)?-child\([^)]*\bof\b/, ':nth-child(… of …) (Chrome 111)'],
  [/&/, 'nesting & (Chrome 112, iOS 16.5)'],
]

/** At-rules newer than the floor. */
const NEWER_AT: [RegExp, string][] = [
  [/^@container\b/, '@container (Chrome 105, iOS 16)'],
  [/^@layer\b/, '@layer (Chrome 99, iOS 15.4)'],
  [/^@scope\b/, '@scope (Chrome 118)'],
  [/^@starting-style\b/, '@starting-style (Chrome 117)'],
]

/** Split at top-level commas (not inside brackets, parentheses or quotes). */
export function splitList(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim())
      from = i + 1
    }
  }
  parts.push(text.slice(from).trim())
  return parts.filter(Boolean)
}

/** The argument of each `:name(` in a selector, brackets balanced. */
function argumentsOf(selector: string, name: string): string[] {
  const found: string[] = []
  const open = `:${name}(`
  for (let at = selector.indexOf(open); at >= 0; at = selector.indexOf(open, at + 1)) {
    let depth = 0
    let quote = ''
    for (let i = at + open.length - 1; i < selector.length; i++) {
      const c = selector[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '(' || c === '[') depth++
      else if (c === ')' || c === ']') {
        depth--
        if (depth === 0) {
          found.push(selector.slice(at + open.length, i))
          break
        }
      }
    }
  }
  return found
}

/** Strings and attribute values out of the way, so their text is never read as a selector. */
const blank = (selector: string) => selector.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'/g, '""')

/** What in one selector list the floor can't read (empty if nothing). */
export function newerInSelectorList(list: string): string[] {
  const found = new Set<string>()
  const selectors = splitList(list)
  for (const selector of selectors) {
    const plain = blank(selector)
    for (const [pattern, what] of NEWER) if (pattern.test(plain)) found.add(what)
    // :not() of a list or of more than one compound (Chrome 88): `:not(a, b)`, `:not(a b)`.
    for (const arg of argumentsOf(plain, 'not')) {
      if (splitList(arg).length > 1 || /\S\s*[\s>+~]\s*\S/.test(arg.trim())) found.add(':not() of a list (Chrome 88)')
    }
  }
  // iOS before 15.4 can't read :focus-visible: alone in its rule it only loses itself.
  const visible = selectors.filter((s) => s.includes(':focus-visible')).length
  if (visible && visible < selectors.length) found.add(':focus-visible beside other selectors (iOS 15.4)')
  return [...found]
}

/** Every rule of a style sheet the floor can't read: "<what> in <selector list>". */
export function selectorsTheFloorLacks(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: string[] = []
  const context: string[] = []
  let from = 0
  let quote = ''
  let parens = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === '(') parens++
    else if (c === ')') parens--
    else if (parens > 0) continue
    else if (c === ';') from = i + 1
    else if (c === '{') {
      const prelude = text.slice(from, i).trim()
      context.push(prelude)
      from = i + 1
      if (prelude.startsWith('@')) {
        for (const [pattern, what] of NEWER_AT) if (pattern.test(prelude)) found.push(`${what} in ${prelude}`)
        continue
      }
      const skipped = context.some((p) => /^@supports\b.*\bselector\(/.test(p) || /^@(-webkit-)?keyframes\b/.test(p))
      // A declaration block inside a rule (nesting) is caught by '&' or reads as a selector here.
      if (!skipped) for (const what of newerInSelectorList(prelude)) found.push(`${what} in ${prelude}`)
    } else if (c === '}') {
      context.pop()
      from = i + 1
    }
  }
  return found
}
