/**
 * A small driver for headless Google Chrome over the DevTools protocol, for
 * the policy run (./run.ts). Node 22's own WebSocket and fetch; no packages.
 * Each run uses a throwaway profile.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Remove a folder this run made, trying again while something is still letting go of it; says so if it can't. */
export function removeFolder(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (err) {
    console.error(`Could not remove ${path}: ${(err as Error).message}`)
  }
  if (existsSync(path)) console.error(`Left behind, remove it by hand: ${path}`)
}

const CHROME_PATHS = [
  process.env.CHROME_PATH ?? '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

export function findChrome(): string {
  const found = CHROME_PATHS.find((p) => p && existsSync(p))
  if (!found) throw new Error('No Chrome found: set CHROME_PATH to a Chrome or Chromium binary')
  return found
}

type Listener = (message: { method: string; params: any; sessionId?: string }) => void

export interface Browser {
  send(method: string, params?: object, sessionId?: string): Promise<any>
  listeners: Set<Listener>
  page(opts: PageOptions): Promise<Page>
  close(): Promise<void>
}

export interface PageOptions {
  url: string
  width?: number
  height?: number
  /** Run in every document before its own scripts (also in workers? no: the page only). */
  init?: string
  /** Browser permissions to grant on the page's origin, e.g. ['videoCapture']. */
  grant?: string[]
  /** Leave it blank: the caller sets things up (intercept) and calls goto(). */
  wait?: boolean
}

export async function launch({ port = 9300 + (process.pid % 600) } = {}): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'carmanah-policy-run-'))
  const chrome: ChildProcess = spawn(
    findChrome(),
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--mute-audio',
      // The QR scanner's camera: Chrome's own moving test picture.
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let version: { webSocketDebuggerUrl: string } | undefined
  for (let i = 0; i < 100 && !version; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
    } catch {
      await sleep(150)
    }
  }
  if (!version) {
    chrome.kill('SIGKILL')
    await sleep(500)
    removeFolder(profile)
    throw new Error('Chrome did not start')
  }
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let id = 0
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; method: string }>()
  const listeners = new Set<Listener>()
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data))
    if (d.id) {
      const p = pending.get(d.id)
      pending.delete(d.id)
      if (!p) return
      if (d.error) p.reject(new Error(`${p.method}: ${d.error.message}`))
      else p.resolve(d.result)
    } else for (const l of listeners) l(d)
  }
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const n = ++id
      const t = setTimeout(() => {
        pending.delete(n)
        reject(new Error(`${method}: no answer in 30 s`))
      }, 30_000)
      pending.set(n, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)), method })
      ws.send(JSON.stringify({ id: n, method, params, sessionId }))
    })
  return {
    send,
    listeners,
    async page(opts) {
      const { browserContextId } = await send('Target.createBrowserContext')
      const origin = new URL(opts.url).origin
      if (opts.grant?.length) await send('Browser.grantPermissions', { origin, permissions: opts.grant, browserContextId })
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      const page = new Page(send, listeners, sessionId, targetId, browserContextId)
      await page.open(opts)
      return page
    },
    async close() {
      await Promise.race([send('Browser.close').catch(() => {}), sleep(3000)])
      // Chrome and its helpers gone before its folder goes: they write to it as they close.
      const exited = chrome.exitCode !== null || chrome.signalCode !== null ? Promise.resolve() : new Promise((r) => chrome.once('exit', r))
      chrome.kill()
      await Promise.race([exited, sleep(5000)])
      if (chrome.exitCode === null && chrome.signalCode === null) {
        chrome.kill('SIGKILL')
        await Promise.race([exited, sleep(2000)])
      }
      removeFolder(profile)
    },
  }
}

export class Page {
  /** Console errors and uncaught exceptions. */
  readonly logs: string[] = []
  /** Every request the page (or its workers) asked the network for. */
  readonly requests: string[] = []
  /** Content-Security-Policy reports from the browser itself (DevTools issues), workers included. */
  readonly issues: string[] = []
  /** Workers the page started. */
  readonly workers: string[] = []
  private readonly s: (method: string, params?: object) => Promise<any>
  private readonly root: Browser['send']
  private readonly listeners: Set<Listener>
  readonly sessionId: string
  readonly targetId: string
  readonly contextId: string

  // No parameter properties: Node runs this file by stripping its types only.
  constructor(root: Browser['send'], listeners: Set<Listener>, sessionId: string, targetId: string, contextId: string) {
    this.root = root
    this.listeners = listeners
    this.sessionId = sessionId
    this.targetId = targetId
    this.contextId = contextId
    this.s = (method, params) => root(method, params, sessionId)
    // The page's own session and its workers' (auto-attached below).
    const mine = new Set([sessionId])
    listeners.add((d) => {
      if (!d.sessionId || !mine.has(d.sessionId)) return
      if (d.method === 'Target.attachedToTarget') {
        const child = d.params.sessionId as string
        mine.add(child)
        const worker = `${d.params.targetInfo.type} ${d.params.targetInfo.url.slice(0, 80)}`
        this.workers.push(worker)
        for (const m of ['Runtime.enable', 'Network.enable', 'Audits.enable']) void root(m, {}, child).catch(() => {})
        void root('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, child).catch(() => {})
        void root('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {})
        return
      }
      if (d.method === 'Network.loadingFailed' && d.params.blockedReason === 'csp') this.issues.push(`blocked by the policy: request ${d.params.requestId}`)
      if (d.method === 'Runtime.exceptionThrown') this.logs.push('exception: ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text))
      if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error')
        this.logs.push('console.error: ' + d.params.args.map((a: any) => a.value ?? a.description).join(' ').slice(0, 400))
      if (d.method === 'Network.requestWillBeSent') this.requests.push(d.params.request.url)
      if (d.method === 'Audits.issueAdded' && d.params.issue.code === 'ContentSecurityPolicyIssue') {
        const details = d.params.issue.details.contentSecurityPolicyIssueDetails
        this.issues.push(`${details.violatedDirective} ${details.blockedURL ?? details.contentSecurityPolicyViolationType}`)
      }
    })
  }

  async open({ url, width = 393, height = 852, init, wait }: PageOptions): Promise<void> {
    await this.s('Page.enable')
    await this.s('Runtime.enable')
    await this.s('Network.enable')
    await this.s('Audits.enable')
    await this.s('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await this.s('Emulation.setFocusEmulationEnabled', { enabled: true })
    await this.s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await this.s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    if (init) await this.s('Page.addScriptToEvaluateOnNewDocument', { source: init })
    if (!wait) await this.goto(url)
  }

  async goto(url: string): Promise<void> {
    await this.s('Page.navigate', { url })
  }

  async eval<T = any>(fn: string | ((...args: any[]) => any), ...args: unknown[]): Promise<T> {
    const expression = typeof fn === 'string' ? fn : `(${fn})(...${JSON.stringify(args)})`
    const r = await this.s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }

  /** Wait until `fn` (run in the page) is true. */
  async until(fn: string | ((...args: any[]) => any), what: string, ms = 20_000, ...args: unknown[]): Promise<void> {
    const start = Date.now()
    const expression = typeof fn === 'string' ? `!!(${fn})` : `!!(${fn})(...${JSON.stringify(args)})`
    while (Date.now() - start < ms) {
      if (await this.eval(expression).catch(() => false)) return
      await sleep(150)
    }
    throw new Error(`waited ${ms / 1000} s for: ${what}`)
  }

  /** Click the first element matching `selector` (and containing `text`, or with it as its label). */
  async click(selector: string, text?: string, wait = 400): Promise<void> {
    await this.eval(
      (selector: string, text: string | null) => {
        for (const el of document.querySelectorAll<HTMLElement>(selector)) {
          if (text && !(el.textContent ?? '').includes(text) && !(el.getAttribute('aria-label') ?? '').includes(text)) continue
          el.click()
          return true
        }
        throw new Error(`nothing to click: ${selector} ${text ?? ''}`)
      },
      selector,
      text ?? null,
    )
    await sleep(wait)
  }

  async has(selector: string, text?: string): Promise<boolean> {
    return this.eval(
      (selector: string, text: string | null) =>
        [...document.querySelectorAll(selector)].some((el) => !text || (el.textContent ?? '').includes(text) || (el.getAttribute('aria-label') ?? '').includes(text)),
      selector,
      text ?? null,
    )
  }

  /** Answer requests matching `urlPattern` (CDP Fetch patterns) with `answer`. */
  async intercept(
    patterns: string[],
    answer: (url: string) => Promise<{ status: number; body: string | Uint8Array; type: string } | null>,
  ): Promise<void> {
    await this.s('Fetch.enable', { patterns: patterns.map((urlPattern) => ({ urlPattern })) })
    const listener: Listener = (d) => {
      if (d.sessionId !== this.sessionId || d.method !== 'Fetch.requestPaused') return
      const { requestId, request } = d.params
      void answer(request.url).then(
        (reply) => {
          if (!reply) return this.s('Fetch.continueRequest', { requestId })
          const body = typeof reply.body === 'string' ? Buffer.from(reply.body) : Buffer.from(reply.body)
          return this.s('Fetch.fulfillRequest', {
            requestId,
            responseCode: reply.status,
            responseHeaders: [
              { name: 'Content-Type', value: reply.type },
              { name: 'Access-Control-Allow-Origin', value: '*' },
            ],
            body: body.toString('base64'),
          })
        },
      ).catch(() => this.s('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}))
    }
    this.listeners.add(listener)
  }

  /** A finger tap at a point of the page. */
  async tap(x: number, y: number): Promise<void> {
    await this.s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await sleep(50)
    await this.s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  /** Type text into whatever has focus. */
  async insertText(text: string): Promise<void> {
    await this.s('Input.insertText', { text })
  }

  async reload(): Promise<void> {
    await this.s('Page.reload', { ignoreCache: true })
  }

  async screenshot(): Promise<Buffer> {
    const { data } = await this.s('Page.captureScreenshot', { format: 'png' })
    return Buffer.from(data, 'base64')
  }

  async setOffline(offline: boolean): Promise<void> {
    await this.s('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  }

  async close(): Promise<void> {
    await this.root('Target.closeTarget', { targetId: this.targetId }).catch(() => {})
    await this.root('Target.disposeBrowserContext', { browserContextId: this.contextId }).catch(() => {})
  }
}
