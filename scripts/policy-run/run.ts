/**
 * The policy run: both builds of the page, under the Content-Security-Policy
 * written into their own index.html (build/csp.ts), in headless Google
 * Chrome, through every main path, while every policy violation is
 * collected: from the page (`securitypolicyviolation`), from the browser
 * itself (DevTools issues, workers included) and from the network (requests
 * blocked by the policy). None is allowed. The crafted files of
 * test/fixtures/hostile-files.ts are imported along the way, and nothing of
 * them may run, load or become part of the page.
 *
 *   npm run policy:run                  both builds, built afresh
 *   npm run policy:run -- --embedded    the crew app's build only
 *   npm run policy:run -- --website     the website's build only
 *   CHROME_PATH=/path/to/chrome npm run policy:run
 *
 * Needs Google Chrome (or Chromium) on this computer, and signal for the map
 * tiles, terrain and satellite pictures, which come from their real hosts as
 * on a phone; without signal the run still checks the policy, but says the
 * map didn't draw. BC Wildfire Service's fire data, our bucket, and the
 * address a link downloads from are answered by the run itself (made-up
 * data, test/helpers/fake-bcws.ts), so no request goes to them.
 *
 * The crew app's build is made with a bucket, a satellite file and one link
 * host set (on `.test` names the run answers), so that the policy's
 * build-time hosts are in it and used. Exits 1 if anything is wrong.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launch, sleep, type Browser, type Page } from './cdp.ts'
import { serve } from './serve.ts'
import { ATTACKER, craftedFiles, hostileKml, hostileMarkup, NAME, PWNED, type CraftedFile } from '../../test/fixtures/hostile-files.ts'
import { fakeBcws } from '../../test/helpers/fake-bcws.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const args = new Set(process.argv.slice(2))
const which = args.has('--embedded') ? ['embedded'] : args.has('--website') ? ['website'] : ['embedded', 'website']

/** The made-up hosts the crew app's build is given, and the run answers. */
const BUCKET = 'https://packs.example.test/'
const SATELLITE_FILE = `${BUCKET}imagery/s2/bc/test.pmtiles`
const LINK_HOST = 'https://maps.example.test/'
/** The map opens on Victoria, BC: the made-up fire sits in the middle of the screen. */
const FIRE = { lon: -123.37, lat: 48.43 }

interface StepResult {
  name: string
  ok: boolean
  note: string
}

const results: { build: string; steps: StepResult[]; violations: string[]; hosts: string[]; notExercised: string[] }[] = []

function build(kind: 'embedded' | 'website', out: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
  delete env.GITHUB_ACTIONS // the website at /, as on a computer
  for (const key of ['VITE_PACKS_URL', 'VITE_FEEDS_URL', 'VITE_SATELLITE_PMTILES_URL', 'CARMANAH_MAPS_LINK_HOSTS', 'CARMANAH_MAPS_CREW_HOSTS']) delete env[key]
  if (kind === 'embedded') {
    env.VITE_PACKS_URL = BUCKET
    env.VITE_SATELLITE_PMTILES_URL = SATELLITE_FILE
    env.CARMANAH_MAPS_LINK_HOSTS = LINK_HOST
  }
  const r = spawnSync('npx', ['vite', 'build', ...(kind === 'embedded' ? ['--mode', 'embedded'] : []), '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  })
  if (r.status !== 0) throw new Error(`the ${kind} build failed`)
  // A control, to tell the policy's doing from the page's own: the same build with its policy taken out.
  if (process.env.POLICY_RUN_WITHOUT_POLICY) {
    const index = join(out, 'index.html')
    writeFileSync(index, readFileSync(index, 'utf8').replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, ''))
  }
}

/** In every document: collect violations, and note when the look is first set. */
const INIT = `
  window.__violations = []
  window.__look = []
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__violations.push(e.effectiveDirective + ' refused ' + (e.blockedURI || '(inline)') + (e.sample ? ' "' + e.sample.slice(0, 60) + '"' : '') + ' at ' + (e.sourceFile || '') + ':' + e.lineNumber)
  })
  new MutationObserver((list) => {
    if (list.some((m) => m.target === document.documentElement && m.attributeName === 'data-theme'))
      window.__look.push({ look: document.documentElement.getAttribute('data-theme'), body: !!document.body })
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] })
  try { localStorage.setItem('carmanah-maps.guest.theme', 'sunlight') } catch (e) {}
`

/**
 * Run in the page: anything that could only be there because text from a
 * file was taken as markup or an address. The page's own scripts,
 * stylesheets and credits are known and left alone.
 */
const MADE_FROM_FILES = `(() => {
  const out = []
  if (window.${PWNED}) out.push('a script from a file ran: ' + window.${PWNED})
  const own = (url) => { try { return new URL(url, location.href).origin === location.origin } catch { return false } }
  for (const el of document.querySelectorAll('iframe, frame, object, embed, base, style, form:not(.import-link):not(.map-form), foreignObject')) out.push('<' + el.localName + '> element')
  for (const el of document.querySelectorAll('script')) if (!(window.__ownScripts && window.__ownScripts.has(el)) && (!el.src || !own(el.src))) out.push('<script> ' + (el.src || el.textContent.slice(0, 40)))
  for (const el of document.querySelectorAll('meta[http-equiv]')) if (el.getAttribute('http-equiv') !== 'Content-Security-Policy') out.push('<meta http-equiv>')
  for (const el of document.querySelectorAll('link')) if (!own(el.href)) out.push('<link> ' + el.href)
  for (const el of document.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) {
      const value = el.getAttribute(name) || ''
      if (/^on/i.test(name)) out.push(name + ' handler on <' + el.localName + '>')
      if (/^(href|src|xlink:href|action|formaction|data|srcdoc|poster|background|ping)$/i.test(name) && !/^(script|link)$/.test(el.localName)) {
        const credit = el.closest('.maplibregl-ctrl-attrib') && /^https:/.test(value)
        const fine = credit || /^(tel:\\+?\\d+$|blob:)/.test(value) || (/^data:image\\/(png|jpeg|svg\\+xml)/.test(value) && el.localName === 'img' && !value.includes('${ATTACKER}')) || (own(value) && !/^\\s*(javascript|data):/i.test(value))
        if (!fine) out.push(name + '="' + value.slice(0, 60) + '" on <' + el.localName + '>')
      }
      if (name === 'style' && /url\\(|expression|${ATTACKER}|javascript/i.test(value)) out.push('style="' + value.slice(0, 60) + '" on <' + el.localName + '>')
    }
  }
  return out
})()`

/** One step: run it, record how it went, never stop the run. */
async function step(steps: StepResult[], name: string, fn: () => Promise<string | void>): Promise<boolean> {
  try {
    const note = (await fn()) ?? ''
    steps.push({ name, ok: true, note })
    console.log(`  ✓ ${name}${note ? `: ${note}` : ''}`)
    return true
  } catch (err) {
    steps.push({ name, ok: false, note: (err as Error).message })
    console.log(`  ✗ ${name}: ${(err as Error).message}`)
    return false
  }
}

/** The page's own answers for the hosts the run stands in for. */
function answers(bcws: ReturnType<typeof fakeBcws>, asked: string[]) {
  return async (url: string): Promise<{ status: number; body: string | Uint8Array; type: string } | null> => {
    asked.push(url)
    if (url.startsWith('https://services6.arcgis.com/')) {
      const res = await bcws.fetch(url)
      return { status: res.status, body: new Uint8Array(await res.arrayBuffer()), type: 'application/json' }
    }
    if (url.startsWith(LINK_HOST)) return { status: 200, body: hostileKml('link'), type: 'application/vnd.google-earth.kml+xml' }
    // Our bucket: nothing there yet (no catalog, no satellite file, no fire copy): the page falls back as it would.
    if (url.startsWith(BUCKET)) return { status: 404, body: 'not here', type: 'text/plain' }
    return { status: 404, body: '', type: 'text/plain' }
  }
}

async function importFile(page: Page, file: CraftedFile): Promise<void> {
  await page.eval(
    (b64: string, name: string) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const input = document.querySelector<HTMLInputElement>('.topbar input[type=file]')!
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], name))
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
    Buffer.from(file.bytes).toString('base64'),
    file.name,
  )
}

/** The map screen (a first visit opens on My Maps). */
async function toMap(page: Page): Promise<void> {
  await closeSheets(page)
  // My Maps is only in the page while it is showing (App.tsx: viewer.screen === 'list').
  if (await page.has('.my-maps')) {
    await page.click('.my-maps .map-text', undefined, 1500)
  }
}

async function closeSheets(page: Page): Promise<void> {
  await page.eval(() => {
    const close = [...document.querySelectorAll<HTMLElement>('.panel-close, .sheet-header .btn, .offline-head .btn, .qr-send-header .btn, .scanner-close, .maplibregl-popup-close-button')].filter(
      (b) => b.offsetParent && /Close|Done|Cancel|×|✕|^$/.test((b.textContent ?? '').trim()),
    )
    for (const b of close) b.click()
  })
  await sleep(400)
}

async function runBuild(browser: Browser, kind: 'embedded' | 'website', dir: string): Promise<void> {
  console.log(`\n${kind === 'embedded' ? "The crew app's build (dist-embedded, at /maps/)" : "The website's build (at /)"}`)
  const server = await serve(dir, kind === 'embedded' ? '/maps/' : '/', { capacitorStub: kind === 'embedded' })
  const steps: StepResult[] = []
  const notExercised: string[] = []
  const bcws = fakeBcws([{ number: 'K10001', name: `${NAME} fire ${hostileMarkup('fire-name')}`, lon: FIRE.lon, lat: FIRE.lat, extra: { GEOGRAPHIC_DESCRIPTION: hostileMarkup('fire-place') } }])
  const asked: string[] = []
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(readFileSync(join(dir, 'index.html'), 'utf8'))?.[1].replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  if (!policy && !process.env.POLICY_RUN_WITHOUT_POLICY) throw new Error(`${kind}: index.html has no policy`)
  console.log(`  policy: ${policy}`)
  const url = server.url + (kind === 'embedded' ? 'index.html' : '')
  const page = await browser.page({ url, init: INIT, grant: ['videoCapture'], wait: true })
  await page.intercept(['https://services6.arcgis.com/*', `${LINK_HOST}*`, `${BUCKET}*`, `https://${ATTACKER}/*`, 'https://elsewhere.example.test/*'], answers(bcws, asked))
  await page.goto(url)
  const files = await craftedFiles()

  await step(steps, 'the look-picking script runs in <head> before the page is drawn (Sunlight saved)', async () => {
    await page.until(() => document.querySelector('.maplibregl-canvas'), 'the map', 40_000)
    // The page's own scripts, as it started: anything added later is checked.
    await page.eval(() => ((window as any).__ownScripts = new Set(document.scripts)))
    const look = await page.eval(() => (window as any).__look)
    if (!look.length || look[0].look !== 'sunlight' || look[0].body) throw new Error(`look first set: ${JSON.stringify(look[0])}`)
    return 'set to "sunlight" before <body>'
  })

  if (kind === 'website') {
    await step(steps, "the website's service worker registers and takes the page", async () => {
      await page.until(() => navigator.serviceWorker?.controller || (navigator.serviceWorker as any)?.__ready, 'a controlling service worker', 30_000).catch(async () => {
        const state = await page.eval(() => navigator.serviceWorker.getRegistration().then((r) => (r ? (r.active ? 'active' : 'installing') : 'none')))
        if (state === 'none') throw new Error('no service worker registered')
      })
      return await page.eval(() => navigator.serviceWorker.getRegistration().then((r) => `registered (${r?.active ? 'active' : 'installing'})`))
    })
  }

  await step(steps, 'the map draws: street tiles and terrain', async () => {
    const start = Date.now()
    while (Date.now() - start < 20_000) {
      const streets = page.requests.some((u) => /tiles\.openfreemap\.org\/planet\/.+\.pbf/.test(u))
      const terrain = page.requests.some((u) => u.includes('elevation-tiles-prod/terrarium'))
      if (streets && terrain) return 'vector tiles and terrain tiles asked for'
      await sleep(250)
    }
    throw new Error('no street or terrain tiles asked for (no signal?)')
  })

  await step(steps, '3D hills on and off', async () => {
    await toMap(page)
    await page.click('[data-ctl=terrain]', undefined, 2500)
    await page.click('[data-ctl=terrain]', undefined, 500)
  })

  await step(steps, 'satellite', async () => {
    await toMap(page)
    await page.click('[data-ctl=layers]')
    await page.click('.layer-panel button', 'Satellite', 4000)
    const sat = page.requests.filter((u) => u.includes('World_Imagery') || u.startsWith(SATELLITE_FILE))
    await page.click('.layer-panel button', 'Streets', 500)
    await closeSheets(page)
    if (!sat.length) throw new Error('no satellite request')
    return [...new Set(sat.map((u) => new URL(u).host + (u.startsWith(SATELLITE_FILE) ? ' (our file: not there, so Esri)' : '')))].join(', ')
  })

  await step(steps, "live fires, and a fire's popup with BC Wildfire Service's words in it", async () => {
    await toMap(page)
    await page.click('[data-ctl=layers]')
    // Live fires on; the built-in medical centres off, so their pins (in the middle of the map) don't take the tap.
    await page.eval(() => {
      const fires = document.querySelector<HTMLInputElement>('.layer-panel input[title="Show/hide live fires"]')!
      if (!fires.checked) fires.click()
      const medical = document.querySelector<HTMLInputElement>('.layer-panel input[aria-label="Show Medical centres"], .layer-panel input[title="Show Medical centres"]')
      if (medical?.checked) medical.click()
    })
    await sleep(3000)
    await closeSheets(page)
    const box = await page.eval(() => {
      const r = document.querySelector('.maplibregl-canvas')!.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    let opened = false
    for (let i = 0; i < 12 && !opened; i++) {
      await sleep(500)
      await page.tap(box.x, box.y)
      opened = await page.has('.fire-popup')
    }
    if (!opened) {
      if (process.env.POLICY_RUN_SHOTS) (await import('node:fs')).writeFileSync(join(process.env.POLICY_RUN_SHOTS, `${kind}-fires.png`), await page.screenshot())
      throw new Error(`the popup did not open (fire data asked ${asked.filter((u) => u.includes('services6')).length} times)`)
    }
    const text = await page.eval(() => document.querySelector('.fire-popup')!.textContent)
    if (!text.includes(`<script>window.${PWNED}='fire-name'</script>`)) throw new Error('the fire name was not shown as text')
    await closeSheets(page)
    return 'popup shows the crafted fire name as text'
  })

  await step(steps, 'both looks: Dark, then Sunlight', async () => {
    await toMap(page)
    await page.click('[data-ctl=layers]')
    await page.click('.layer-panel .btn', 'Dark', 600)
    await page.click('.layer-panel .btn', 'Sunlight', 600)
    await closeSheets(page)
  })

  for (const file of files.filter((f) => kind === 'embedded' || f.kind === 'kml' || f.kind === 'geopdf')) {
    await step(steps, `import a crafted ${file.kind.toUpperCase()} file`, async () => {
      const before = await page.eval(() => document.body.textContent!.length)
      await importFile(page, file)
      if (file.kind === 'geopdf') {
        await page.until((name: string) => document.body.textContent!.includes(name), 'the GeoPDF in My Maps', 60_000, 'Crafted <img')
      } else {
        await page.until((n: number) => document.body.textContent!.length !== n, 'the import', 30_000, before)
      }
      await sleep(1500)
      const made = await page.eval(MADE_FROM_FILES)
      if (made.length) throw new Error(made.join('; '))
      if (await page.eval(`!!window.${PWNED}`)) throw new Error('a script from the file ran')
      return ''
    })
  }

  await step(steps, "an imported pin's read view and edit sheet", async () => {
    await toMap(page)
    await page.click('[data-ctl=layers]')
    const opened = await page.eval(() => {
      // The pin of the crafted KML: its ✎ (edit) button opens its sheet.
      const button = [...document.querySelectorAll<HTMLElement>('.layer-panel .sub-row button')].find((el) =>
        (el.getAttribute('aria-label') ?? '').startsWith('Edit Crafted kml pin'),
      )
      button?.click()
      return !!button
    })
    if (!opened) throw new Error('no crafted pin in the layer list')
    await sleep(800)
    const made = await page.eval(MADE_FROM_FILES)
    if (made.length) throw new Error(made.join('; '))
    const shown = await page.eval(() => document.querySelector('.feature-read, .feature-sheet')?.textContent ?? '')
    await closeSheets(page)
    await closeSheets(page)
    if (!shown.includes('<script>')) throw new Error('the pin sheet did not show the crafted text')
    return 'crafted name and notes shown as text'
  })

  await step(steps, 'export and share (KMZ), and the QR "show" screen', async () => {
    await toMap(page)
    await page.click('[data-ctl=layers]')
    await page.click('.layer-panel button', 'Export', 800)
    await page.click('.export-sheet .btn.primary', 'Share', 3000)
    await page.until(() => !document.querySelector('.export-sheet') || !/Preparing/.test(document.querySelector('.export-sheet')!.textContent!), 'the export', 30_000)
    if (!(await page.has('.export-sheet'))) {
      await page.click('[data-ctl=layers]')
      await page.click('.layer-panel button', 'Export', 800)
    }
    await page.click('.export-sheet .btn', 'Send by QR', 3000)
    await page.until(() => document.querySelector('.qr-send canvas, .qr-send-code canvas'), 'the QR codes', 20_000)
    await sleep(1500)
    await closeSheets(page)
    await closeSheets(page)
    return 'shared (downloaded: no share sheet in headless Chrome), QR codes shown'
  })

  await step(steps, 'the QR "scan" screen, with a camera', async () => {
    await toMap(page)
    await page.click('button', 'Scan fire QR', 3000)
    await page.until(() => document.querySelector('video')?.readyState! >= 2, 'the camera picture', 15_000)
    await closeSheets(page)
    return 'camera picture showing'
  })

  await step(steps, 'From a link: a crafted KML from a link host, and a link to another website refused before it is asked', async () => {
    const link = `${LINK_HOST}fires/K10001.kml`
    const other = 'https://elsewhere.example.test/fire.kml'
    for (const url of [link, other]) {
      await page.click('.maps-back')
      await page.click('.my-maps-add')
      await page.click('.import-menu .tool-row', 'From a link')
      await page.eval(() => document.querySelector<HTMLInputElement>('.import-link input')!.focus())
      await page.insertText(url)
      await page.click('.import-link button', 'Import', 3000)
    }
    const got = asked.filter((u) => u.startsWith(LINK_HOST)).length
    const refused = !asked.some((u) => u.startsWith('https://elsewhere.example.test/'))
    if (!got) throw new Error('the link host was not asked')
    if (kind === 'embedded' && !refused) throw new Error('the crew app asked a website not on its list')
    const made = await page.eval(MADE_FROM_FILES)
    if (made.length) throw new Error(made.join('; '))
    return kind === 'embedded' ? 'downloaded from the link host; the other website never asked' : 'downloaded from the link host'
  })

  await step(steps, 'a file handed over by another app: by a blob: address and as bytes', async () => {
    await toMap(page)
    const results = await page.eval(
      async (kml: string) => {
        const api = (window as any).carmanahMaps
        if (!api?.importFiles) throw new Error('window.carmanahMaps.importFiles is missing')
        const byAddress = await api.importFiles([{ url: URL.createObjectURL(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' })), name: 'Handed over by address.kml' }])
        const byBytes = await api.importFiles([{ bytes: new TextEncoder().encode(kml), name: 'Handed over as bytes.kml' }])
        return { byAddress, byBytes }
      },
      hostileKml('handed-over'),
    )
    for (const [how, r] of Object.entries(results) as [string, { accepted: string[]; rejected: { reason: string }[] }][]) {
      if (r.accepted.length !== 1) throw new Error(`${how}: ${JSON.stringify(r.rejected)}`)
    }
    await sleep(1500)
    const made = await page.eval(MADE_FROM_FILES)
    if (made.length) throw new Error(made.join('; '))
    return 'both imported'
  })

  await step(steps, 'send this area as a map (a GeoPDF made on the phone)', async () => {
    await toMap(page)
    await page.click('[data-ctl=bar-more]')
    await page.click('.bar-sheet .tool-row', 'Send this area as a map', 1500)
    await page.click('.send-area-sheet .btn.primary', undefined, 500)
    await page.until(() => document.querySelector('.send-area-result'), 'the map file', 90_000).catch(async (err) => {
      throw new Error(`${(err as Error).message}; the sheet says: ${(await page.eval(() => document.querySelector('.send-area-sheet')?.textContent ?? '(no sheet)')).slice(-60)}; console: ${page.logs.slice(-4).join(' | ').slice(0, 600)}`)
    })
    await page.click('.send-area-sheet .btn', 'Save to Files', 800)
    await page.click('.send-area-sheet .sheet-header .btn', 'Close', 500)
    return 'made and saved'
  })

  await step(steps, 'the offline areas sheet', async () => {
    await toMap(page)
    await page.click('[data-ctl=bar-more]')
    await page.click('.bar-sheet .tool-row', 'Offline maps', 2500)
    await page.until(() => document.querySelector('.offline-sheet'), 'the sheet', 5000)
    await closeSheets(page)
  })

  await step(steps, 'profile and settings, and the open-source notices', async () => {
    await toMap(page)
    await page.click('[data-ctl=bar-more]')
    await page.click('.bar-sheet .tool-row', 'Profile and settings', 1000)
    await page.click('button', 'Open-source notices', 1500).catch(() => {})
    await closeSheets(page)
    await closeSheets(page)
  })

  await step(steps, 'measure a line', async () => {
    await toMap(page)
    await page.click('[data-ctl=bar-measure]', undefined, 600)
    const box = await page.eval(() => {
      const r = document.querySelector('.maplibregl-canvas')!.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.tap(box.x - 60, box.y - 40)
    await page.tap(box.x + 50, box.y + 60)
    await sleep(500)
    await page.click('.measure-chip .btn', 'Done', 500).catch(() => page.click('button', 'Cancel', 500))
  })

  // Nothing from the files ever went anywhere.
  const attacker = page.requests.filter((u) => u.includes(ATTACKER))
  const violations = [...new Set([...(await page.eval(() => (window as any).__violations as string[])), ...page.issues])]

  // The run can see a violation: make two on purpose, last, and take them back out.
  await step(steps, 'the run sees violations (two made on purpose, then not counted)', async () => {
    const before = (await page.eval(() => (window as any).__violations.length)) as number
    await page.eval(() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="csp-canary" style="color: red"></div>')
      const script = document.createElement('script')
      script.textContent = 'window.__canaryRan = true'
      document.body.append(script)
      script.remove()
      document.getElementById('csp-canary')?.remove()
    })
    await sleep(500)
    const fresh = ((await page.eval(() => (window as any).__violations)) as string[]).slice(before)
    if (!fresh.some((v) => v.startsWith('style-src')) || !fresh.some((v) => v.startsWith('script-src')) || (await page.eval(() => !!(window as any).__canaryRan))) throw new Error(`saw ${JSON.stringify(fresh)}`)
    return fresh.join(' | ')
  })

  const hosts = [...new Set(page.requests.filter((u) => /^https?:/.test(u)).map((u) => new URL(u).origin))].filter((o) => o !== new URL(server.url).origin)
  if (attacker.length) violations.push(`asked ${ATTACKER}: ${attacker.join(', ')}`)
  for (const log of page.logs.filter((l) => /Content Security Policy|Refused to/i.test(l))) violations.push(`console: ${log}`)
  if (!(await page.eval(`!window.${PWNED}`))) violations.push('a script from a crafted file ran')
  if (kind === 'embedded') notExercised.push('the crew app\'s /crew-share.js (no hand-off in this run): its loader adds a same-address <script src>, allowed by script-src \'self\'')
  results.push({ build: kind, steps, violations, hosts, notExercised })
  console.log(`  workers: ${page.workers.length ? page.workers.map((w) => w.split(' ')[0] + ' ' + (w.includes('blob:') ? 'blob:' : w.split(' ')[1]?.replace(server.url, ''))).join(', ') : 'none seen'}`)
  console.log(`  outside hosts asked: ${hosts.join(', ')}`)
  console.log(`  violations: ${violations.length ? '\n    ' + violations.join('\n    ') : 'none'}`)
  await page.close()
  await server.close()
}

const out = mkdtempSync(join(tmpdir(), 'carmanah-policy-builds-'))
let browser: Browser | undefined
// However the run ends (Ctrl-C, a kill, an error thrown where no try can catch
// it), Chrome is closed and the temporary folders go with it.
let cleaning: Promise<void> | null = null
const cleanUp = () =>
  (cleaning ??= (async () => {
    await browser?.close().catch(() => {})
    rmSync(out, { recursive: true, force: true })
  })())
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => void cleanUp().finally(() => process.exit(130)))
}
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.once(event, (err: unknown) => {
    console.error(err)
    void cleanUp().finally(() => process.exit(1))
  })
}
try {
  for (const kind of which as ('embedded' | 'website')[]) {
    console.log(`Building ${kind}…`)
    build(kind, join(out, kind))
  }
  browser = await launch()
  for (const kind of which as ('embedded' | 'website')[]) await runBuild(browser, kind, join(out, kind))
} finally {
  await cleanUp()
}

let failed = false
console.log('\nSummary')
for (const r of results) {
  const bad = r.steps.filter((s) => !s.ok)
  console.log(`  ${r.build}: ${r.steps.length - bad.length}/${r.steps.length} steps passed, ${r.violations.length} violation(s)`)
  for (const s of bad) console.log(`    step failed: ${s.name}: ${s.note}`)
  for (const v of r.violations) console.log(`    violation: ${v}`)
  for (const n of r.notExercised) console.log(`    not exercised: ${n}`)
  if (bad.length || r.violations.length) failed = true
}
process.exit(failed ? 1 : 0)
