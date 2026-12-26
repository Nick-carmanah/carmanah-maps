/**
 * A small reader of SVG path data for tests: the end point of every command,
 * in the path's own units. Enough to check that a drawing stays inside its
 * box and that its data is well formed; it does not trace curves, so a curve
 * that bulges past its end points is not seen.
 */
const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }

export function pathEndPoints(d: string): [number, number][] {
  let i = 0
  const space = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++
  }
  const number = () => {
    space()
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(d.slice(i))
    if (!m) throw new Error(`Number expected at ${i} in "${d.slice(0, 40)}…"`)
    i += m[0].length
    return Number(m[0])
  }
  const flag = () => {
    space()
    if (d[i] !== '0' && d[i] !== '1') throw new Error(`Arc flag expected at ${i} in "${d.slice(0, 40)}…"`)
    return Number(d[i++])
  }
  const more = () => {
    space()
    return i < d.length && /[-+.\d]/.test(d[i])
  }
  const out: [number, number][] = []
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let cmd = ''
  space()
  while (i < d.length) {
    if (/[a-z]/i.test(d[i])) cmd = d[i++]
    else if (!cmd) throw new Error(`Command expected at ${i}`)
    const lower = cmd.toLowerCase()
    if (!(lower in ARGS)) throw new Error(`Unknown path command "${cmd}"`)
    if (out.length === 0 && lower !== 'm') throw new Error('A path starts with M')
    const rel = cmd === lower
    if (lower === 'z') {
      x = startX
      y = startY
      space()
      continue
    }
    do {
      if (lower === 'h') x = (rel ? x : 0) + number()
      else if (lower === 'v') y = (rel ? y : 0) + number()
      else if (lower === 'a') {
        number()
        number()
        number()
        flag()
        flag()
        const ex = number()
        const ey = number()
        x = (rel ? x : 0) + ex
        y = (rel ? y : 0) + ey
      } else {
        for (let k = 0; k < ARGS[lower] - 2; k++) number()
        const ex = number()
        const ey = number()
        x = (rel ? x : 0) + ex
        y = (rel ? y : 0) + ey
      }
      out.push([x, y])
      if (lower === 'm') {
        startX = x
        startY = y
        // Further pairs after a moveto are linetos.
        cmd = rel ? 'l' : 'L'
        break
      }
    } while (more())
    space()
  }
  return out
}
