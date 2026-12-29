/**
 * "Share with crew" on the dev server (`npm run dev`), with no crew app:
 * dev/crew-share-standin.ts answers at /crew-share.js, where the crew app's
 * own script will be (docs/crew-app-handoff.md §16), and /crew-standin.html
 * is a small page to sign in as a made-up person and pick what the stand-in
 * plays (no signal, refusals, a new crewKey, hostile answers…).
 *
 * `apply: 'serve'`: none of this exists in a build. And crewStandinGuard()
 * makes a build fail if anything from dev/ ever ends up in it
 * (test/crew-share-build.test.ts); test/embedded-build.test.ts and
 * test/notices.test.ts check both builds for the stand-in too.
 */
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { Plugin } from 'vite'

export const STANDIN_SOURCE = 'dev/crew-share-standin.ts'
export const STANDIN_PAGE = '/crew-standin.html'
/** Words only the sharing code has (src/lib/crew): the website's build must have none of them, the crew app's only in its own chunk. */
export const SHARING_MARKS = ['carmanahcrewchange', 'Only what you choose to share', 'Shared by you', 'To make room, stop sharing']

/** Words only the stand-in has: a build that contains any of them has the stand-in in it (the build tests). */
export const STANDIN_MARKS = ['carmanahCrewStandin', 'crew-share-standin', 'carmanah-crew-standin', 'standin-person-a', 'Crew share stand-in']

/** The stand-in as one plain script that defines window.carmanahCrew. */
export async function standinScript(root: string): Promise<string> {
  const { transformWithEsbuild } = await import('vite')
  const source = readFileSync(resolve(root, STANDIN_SOURCE), 'utf8')
  const { code } = await transformWithEsbuild(source, STANDIN_SOURCE, {
    loader: 'ts',
    format: 'iife',
    globalName: '__carmanahCrewStandinModule',
    target: 'es2020',
  })
  return `${code}\n;__carmanahCrewStandinModule.installCrewStandin(window, { persist: true });\n`
}

export const STANDIN_PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Crew share stand-in (dev only)</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 16px; max-width: 520px; }
  button, select { font: inherit; padding: 8px 12px; margin: 4px 4px 4px 0; }
  p.small { color: #555; font-size: 14px; }
  code { background: #eee; padding: 1px 4px; }
</style>
<h1>Crew share stand-in</h1>
<p class="small">Dev server only. Plays the crew app's <code>/crew-share.js</code> with a made-up deployment. Nothing real.</p>
<h2>Who is signed in</h2>
<p><button data-owner="dev-a">Person A</button><button data-owner="dev-b">Person B</button><button data-owner="">Signed out (guest)</button></p>
<p id="who"></p>
<h2>What the crew app does</h2>
<p><select id="mode"></select> <select id="code"></select></p>
<p><button id="key">Change crewKey (another deployment)</button></p>
<p><label><input type="checkbox" id="v1"> An older crew app: tracks only (no <code>kinds</code>; takes effect when the map next opens)</label></p>
<p><button id="send">Send what is waiting now</button><button id="add">A crew-mate shares a track</button></p>
<p><button id="addmark">A crew-mate shares a mark</button> <select id="marksym"><option value="hotspot">Hotspot</option><option value="danger-tree">Danger tree</option><option value="hazard">Hazard</option></select></p>
<p><button id="refusewaiting">The server refuses what is waiting (full)</button></p>
<p><button id="marksafe">A crew-mate marks your newest danger tree safe</button> <button id="leave">You leave the deployment (your items stay, with your name)</button> <button id="forget">Your name is no longer available</button></p>
<p><label><input type="checkbox" id="fewtypes"> The crew app takes only Hotspot and Danger tree marks (<code>markTypes</code>; takes effect when the map next opens)</label></p>
<p><label><input type="checkbox" id="smallpages"> Pages of 2 entries (<code>next</code>; takes effect when the map next opens)</label> <label><input type="checkbox" id="oldlist"> The crew app lists marks the old way, without their bodies</label></p>
<p>Other things waiting in the crew app (the Home count): <button id="less">−</button><span id="other"></span><button id="more">+</button></p>
<p><button id="reset">Start again</button></p>
<p><a href="/">Open the map</a></p>
<script type="module">
  const KEY = 'carmanah-crew-standin'
  const HANDOFF = 'carmanah.mapsContext.v1'
  const modes = ['signal','no-signal','waiting-then-sent','refuse','not-on-a-crew','bodies-unavailable','never-answers','throws','nonsense','hostile','spin']
  const codes = ['unavailable','not-on-a-crew','too-big','not-allowed','gone','not-valid','full']
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') } catch { return {} } }
  const write = (patch) => { localStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch })); show() }
  const mode = document.getElementById('mode'), code = document.getElementById('code')
  for (const m of modes) mode.add(new Option(m, m))
  for (const c of codes) code.add(new Option('refuse with: ' + c, c))
  function show() {
    const s = read()
    mode.value = s.mode || 'signal'
    code.value = s.refuseCode || 'full'
    document.getElementById('v1').checked = !!s.tracksOnly
    document.getElementById('fewtypes').checked = Array.isArray(s.markTypes) && s.markTypes.length === 2
    document.getElementById('smallpages').checked = s.pageSize === 2
    document.getElementById('oldlist').checked = s.oldList === true
    document.getElementById('other').textContent = ' ' + (s.otherWaiting || 0) + ' '
    const h = JSON.parse(localStorage.getItem(HANDOFF) || 'null')
    document.getElementById('who').textContent = h ? 'Signed in as ' + h.ownerId + ', crewShare: ' + h.crewShare : 'Signed out: the map runs as guest, with no sharing.'
  }
  for (const b of document.querySelectorAll('[data-owner]')) b.onclick = () => {
    const owner = b.dataset.owner
    if (!owner) localStorage.removeItem(HANDOFF)
    else localStorage.setItem(HANDOFF, JSON.stringify({ ownerId: owner, fireNumber: 'K00000', callSign: 'DEV1', crewShare: 1 }))
    const s = read()
    write({ me: { label: owner === 'dev-b' ? 'Person B (stand-in)' : 'Person A (stand-in)', key: 'standin-' + (owner || 'guest') }, items: s.items })
  }
  mode.onchange = () => write({ mode: mode.value })
  document.getElementById('v1').onchange = (e) => write({ tracksOnly: e.target.checked })
  document.getElementById('addmark').onclick = () => {
    const s = read(); const items = s.items || []; const n = items.length + 1
    const symbol = document.getElementById('marksym').value
    const now = new Date().toISOString()
    const lon = Math.round((-120.6 + Math.random() * 0.03) * 1e5) / 1e5, lat = Math.round((50.4 + Math.random() * 0.02) * 1e5) / 1e5
    items.push({ id: 'standin-addedmark-' + Date.now(), kind: 'mark', by: { label: 'Crew-mate ' + n + ' (stand-in)', key: 'standin-added-' + n }, sharedAt: now, madeAt: now,
      geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { kind: 'mark', type: symbol, markedAt: now, v: 1 } } })
    write({ items })
  }
  document.getElementById('refusewaiting').onclick = () => {
    const s = read()
    write({ queue: (s.queue || []).map((q) => q.action === 'share' ? { ...q, refused: { code: 'full', message: 'The crew app has no room for more marks on this deployment (stand-in).' } } : q) })
  }
  document.getElementById('marksafe').onclick = () => {
    const s = read(); const items = s.items || []
    const mine = items.filter((i) => i.by && i.by.key === (s.me && s.me.key) && i.kind === 'mark' && i.geojson && i.geojson.properties && i.geojson.properties.type === 'danger-tree')
    const last = mine[mine.length - 1]
    if (!last) return
    const now = new Date().toISOString()
    const changes = { ...(s.changes || {}) }
    changes[last.id] = [...(changes[last.id] || []), { id: 'standin-change-' + Date.now(), state: 'safe', by: { label: 'Crew-mate B (stand-in)', key: 'standin-person-b' }, madeAt: now, storedAt: now }]
    write({ changes })
  }
  document.getElementById('leave').onclick = () => {
    write({ crewKey: 'standin-key-left-' + Date.now() })
  }
  document.getElementById('forget').onclick = () => {
    const s = read()
    write({ nameGone: [...(s.nameGone || []), s.me && s.me.key].filter(Boolean) })
  }
  const small = document.getElementById('smallpages')
  small.onchange = () => write({ pageSize: small.checked ? 2 : 500 })
  const old = document.getElementById('oldlist')
  old.onchange = () => write({ oldList: old.checked })
  const few = document.getElementById('fewtypes')
  few.onchange = () => write({ markTypes: few.checked ? ['hotspot', 'danger-tree'] : undefined })
  code.onchange = () => write({ refuseCode: code.value })
  document.getElementById('key').onclick = () => { const s = read(); write({ crewKey: 'standin-key-' + Date.now() }) }
  document.getElementById('send').onclick = () => {
    const s = read(); let items = s.items || []
    for (const q of s.queue || []) {
      if (q.action === 'share' && q.item) items = [...items.filter((i) => i.id !== q.id), q.item]
      if (q.action === 'remove') items = items.filter((i) => i.id !== q.id)
    }
    write({ items, queue: [], reachedAt: new Date().toISOString() })
  }
  document.getElementById('add').onclick = () => {
    const s = read(); const items = s.items || []; const n = items.length + 1
    const coords = []; let x = -120.6 + Math.random() * 0.03, y = 50.4 + Math.random() * 0.02
    for (let i = 0; i < 300; i++) { x += 0.00012 * Math.cos(i / 30); y += 0.00008 * Math.sin(i / 45); coords.push([+x.toFixed(5), +y.toFixed(5)]) }
    const now = new Date().toISOString()
    items.push({ id: 'standin-added-' + Date.now(), kind: 'track', by: { label: 'Crew-mate ' + n + ' (stand-in)', key: 'standin-added-' + n }, sharedAt: now, madeAt: now,
      geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { kind: 'track', startedAt: now, endedAt: now, lengthM: 3000, pointCount: coords.length, v: 1 } } })
    write({ items })
  }
  document.getElementById('less').onclick = () => write({ otherWaiting: Math.max(0, (read().otherWaiting || 0) - 1) })
  document.getElementById('more').onclick = () => write({ otherWaiting: (read().otherWaiting || 0) + 1 })
  document.getElementById('reset').onclick = () => { localStorage.removeItem(KEY); show() }
  show()
</script>
`

/** The dev server's /crew-share.js and /crew-standin.html. */
export function crewShareDev(): Plugin {
  let root = process.cwd()
  return {
    name: 'carmanah-crew-share-dev',
    apply: 'serve',
    configResolved(config) {
      root = config.root
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]
        if (path === '/crew-share.js') {
          standinScript(root).then(
            (code) => {
              res.setHeader('Content-Type', 'text/javascript')
              res.setHeader('Cache-Control', 'no-store')
              res.end(code)
            },
            (err: Error) => next(err),
          )
          return
        }
        if (path === STANDIN_PAGE) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(STANDIN_PAGE_HTML)
          return
        }
        next()
      })
    },
  }
}

/** Fails a build that would ship anything from dev/ (the stand-in above all). */
export function crewStandinGuard(): Plugin {
  let devDir = resolve(process.cwd(), 'dev') + sep
  return {
    name: 'carmanah-crew-standin-guard',
    apply: 'build',
    configResolved(config) {
      devDir = resolve(config.root, 'dev') + sep
    },
    load(id) {
      if (id.split('?')[0].startsWith(devDir)) this.error(`${id}: dev/ is for the dev server and the tests, never a build`)
      return null
    },
  }
}
