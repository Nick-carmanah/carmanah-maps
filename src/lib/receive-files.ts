/**
 * Files handed to Carmanah Maps by another app: `window.carmanahMaps`.
 *
 * A map someone AirDrops, sends on WhatsApp or opens from Files reaches the
 * page through here (docs/crew-app-handoff.md, "Receiving files from other
 * apps"). There are three ways in and one path after that:
 *
 *  1. `window.carmanahMaps.importFiles([...])`, called by the host once the
 *     page is loaded, with bytes it already has or with the address of a
 *     copy it saved on the phone.
 *  2. A list the host left in localStorage before it opened the page
 *     (`carmanah.mapsIncoming.v1`). It is read once at start and removed.
 *  3. While the page is open: the store app's "a file was opened" event
 *     (Capacitor's App plugin, `appUrlOpen`), and on the installed website
 *     the browser's launch queue (`file_handlers` in the web manifest).
 *
 * All three end in the app's ordinary import ("+ → Files"): a GeoPDF goes to
 * My Maps, anything else becomes layers, with the same messages, and a file
 * that isn't a map gets the importer's own message. Whatever arrives before
 * the app has started waits in a queue.
 *
 * Only files that are already on this device come in this way: bytes, or an
 * address on the page's own origin (in the store app that covers the web
 * view's addresses for local files). A web link never does: "From a link"
 * has its own checks.
 */
import { phoneKind, type PickerPlatform } from './import-accept'
import { isPdfBytes } from './importers'
import { filesystemPlugin, nativeCapacitor, type CapacitorGlobal } from './storage/capacitor'

/** localStorage key for files the host saved before it opened the page: a
 * JSON array of {@link IncomingUrl}. The page reads it once and removes it. */
export const INCOMING_KEY = 'carmanah.mapsIncoming.v1'

/** sessionStorage key: the files of the last "Open with" launch this window handled. */
export const LAST_LAUNCH_KEY = 'carmanah-maps.lastLaunch'

export type FileBytes = ArrayBuffer | ArrayBufferView | Blob

/** A file the host already holds in memory. */
export interface IncomingBytes {
  /** The file's name as the sender had it, e.g. "K61067 perimeter.kmz". */
  name: string
  bytes: FileBytes
  /** MIME type, if the sender gave one. A hint only: the content decides. */
  type?: string
}

/** A file the host saved where this page can fetch it. */
export interface IncomingUrl {
  /**
   * In the store app: the copy's `file://` address (or, on Android, a
   * `content://` one), or what `Capacitor.convertFileSrc` made of it.
   * Anywhere: an address on the page's own origin. Never a web link.
   */
  url: string
  /** The file's name as the sender had it. Without one, the address's last part is used. */
  name?: string
  type?: string
  /** Store app, `file://` addresses: delete the copy once it has been read. */
  remove?: boolean
}

export type IncomingFile = IncomingBytes | IncomingUrl

export interface ReceiveResult {
  /** Names of the files given to the importer. Its own messages say how each went. */
  accepted: string[]
  /** Files that never reached the importer, each with the message the person saw. */
  rejected: { name: string; reason: string }[]
}

/** What the host calls: `window.carmanahMaps`. */
export interface CarmanahMapsApi {
  /** Goes up only when something here changes in a way that breaks callers. */
  readonly version: 1
  /**
   * Import files another app handed over, the way "+ → Files" does. Safe to
   * call as soon as the page's script has run: calls wait until the app has
   * started. Never rejects. It settles once the page has finished with the
   * files, so a copy at `url` can be deleted after that.
   */
  importFiles(files: IncomingFile[] | IncomingFile): Promise<ReceiveResult>
}

declare global {
  interface Window {
    carmanahMaps?: CarmanahMapsApi
  }
}

/** The app's side: where received files go and where messages show. */
export interface ReceiveTarget {
  /** The app's own import, as for files picked with "+ → Files". */
  importFiles(files: File[]): Promise<void> | void
  /** The app's toast. */
  notify(message: string, isError?: boolean): void
}

/** What the receiver needs from the page. Tests pass stand-ins. */
export interface ReceiverEnv {
  /** The page's own address, for the same-origin rule. */
  location: { protocol: string; host: string; href: string }
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** `window.Capacitor` in the store app, else null. */
  capacitor(): CapacitorGlobal | null
  /** localStorage, or null where it can't be used. */
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null
  /** sessionStorage, or null where it can't be used. */
  session: Pick<Storage, 'getItem' | 'setItem'> | null
  /** Whether this page load is a reload of the page. */
  reloaded: boolean
  now(): number
}

/** A file opened through the store app, as Capacitor's App plugin reports it. */
export interface UrlOpenEvent {
  url?: unknown
  /** iOS: true when the address is the original file, not a copy made for us. */
  iosOpenInPlace?: unknown
}

/** `launchQueue`'s parameters when the installed website is opened with files. */
export interface LaunchParams {
  files?: readonly { getFile(): Promise<File> }[]
}

// ---- A usable name for a file, from its first bytes ----

export type FileKind = 'pdf' | 'zip' | 'kml' | 'gpx' | 'geojson' | 'text' | 'binary'

const HEAD_BYTES = 4096

/** Extensions the importer knows: a name that ends in one is left as it is. */
const KNOWN_EXTENSIONS = new Set(['pdf', 'kml', 'kmz', 'gpx', 'geojson', 'json', 'csv', 'tsv', 'txt', 'zip', 'shp'])

/** Extension for a MIME type, used only when the name has none we know. */
const TYPE_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/vnd.google-earth.kml+xml': 'kml',
  'application/vnd.google-earth.kmz': 'kmz',
  'application/gpx+xml': 'gpx',
  'application/geo+json': 'geojson',
  'text/csv': 'csv',
  'text/comma-separated-values': 'csv',
}

/**
 * What a file looks like from its first bytes, to name one that arrived
 * without a usable name: senders such as WhatsApp and Android file managers
 * often give none. Whether it really is a map is the importer's call
 * (importers.ts), and a PDF is whatever the importer says is one.
 */
export function sniffKind(head: Uint8Array): FileKind {
  if (isPdfBytes(head)) return 'pdf'
  // A zip (KMZ, zipped shapefile): a first entry, or the end record of an empty archive.
  if (head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6))) {
    return 'zip'
  }
  const utf16 = head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : head[0] === 0xfe && head[1] === 0xff ? 'utf-16be' : null
  let text: string | null = null
  if (utf16) {
    text = new TextDecoder(utf16).decode(head)
  } else if (!head.includes(0)) {
    text = new TextDecoder().decode(head)
  }
  if (text === null) return 'binary'
  const start = text.replace(/^\uFEFF/, '').trimStart()
  if (start.startsWith('<')) {
    if (/<kml[\s>]/i.test(start)) return 'kml'
    if (/<gpx[\s>]/i.test(start)) return 'gpx'
    return 'text'
  }
  return start.startsWith('{') || start.startsWith('[') ? 'geojson' : 'text'
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** A display name from whatever the host sent: no folders, no control characters, not endless. */
function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const last = raw.split(/[\\/]/).pop() ?? ''
  const name = last.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (name.length <= 120) return name
  const ext = extensionOf(name)
  return ext && ext.length <= 8 ? `${name.slice(0, 119 - ext.length)}.${ext}` : name.slice(0, 120)
}

/** The file name at the end of an address, or '' when it has none worth showing. */
function nameFromUrl(url: string): string {
  let last = url.split(/[?#]/)[0].split('/').pop() ?? ''
  try {
    last = decodeURIComponent(last)
  } catch {
    // keep it as written
  }
  const name = cleanName(last)
  // content:// addresses usually end in an id ("…/item/1234"), not a name.
  return /^content:/i.test(url) && !KNOWN_EXTENSIONS.has(extensionOf(name)) ? '' : name
}

const FALLBACK_NAME = 'Shared file'

/**
 * The name the importer gets. It names the layer or map after the file and
 * reads CSV only by extension, so a file that arrived without a usable name
 * gets the extension its content (or, for CSV and KMZ, the sender's type)
 * calls for.
 */
function importName(name: string, kind: FileKind, type: string): string {
  const ext = extensionOf(name)
  if (kind === 'pdf') return ext === 'pdf' ? name : `${name}.pdf`
  if (KNOWN_EXTENSIONS.has(ext)) return name
  const hinted = TYPE_EXTENSIONS[type] ?? ''
  const add =
    kind === 'kml' || kind === 'gpx' || kind === 'geojson'
      ? kind
      : kind === 'zip'
        ? hinted === 'kmz' ? 'kmz' : ''
        : kind === 'text'
          ? hinted === 'csv' ? 'csv' : ''
          : ''
  return add ? `${name}.${add}` : name
}

/** The sender's MIME type if it says anything, else ''. */
function cleanType(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const type = raw.split(';')[0].trim().toLowerCase()
  return /^[\w.+-]+\/[\w.+-]+$/.test(type) && type !== 'application/octet-stream' ? type : ''
}

// ---- Why a file never reached the importer (the text follows the file's name in the message) ----

const NOT_A_FILE = "wasn't handed over as a file."
const EMPTY = 'is empty. Ask the sender to send it again.'
const NOT_LOCAL = "isn't a file on this device. For a web link, use My Maps → + → From a link."
const unreadable = (detail?: string) => `couldn't be read${detail ? ` (${detail})` : ''}. Try sending it again.`

class Refusal extends Error {}

function isBlob(value: unknown): value is Blob {
  const v = value as Blob | null
  return !!v && typeof v === 'object' && typeof v.size === 'number' && typeof v.slice === 'function' && typeof v.arrayBuffer === 'function'
}

function toBlob(bytes: unknown): Blob {
  if (isBlob(bytes)) return bytes
  if (ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) === '[object ArrayBuffer]') {
    return new Blob([bytes as BlobPart])
  }
  throw new Refusal(NOT_A_FILE)
}

function isUrlItem(item: unknown): item is IncomingUrl {
  return !!item && typeof item === 'object' && typeof (item as IncomingUrl).url === 'string' && (item as IncomingBytes).bytes == null
}

/** A name for messages about an item, before (or without) reading it. */
function labelOf(item: unknown): string {
  const it = (item && typeof item === 'object' ? item : {}) as Partial<IncomingBytes & IncomingUrl>
  return (
    cleanName(it.name) ||
    (isBlob(it.bytes) ? cleanName((it.bytes as File).name) : '') ||
    (typeof it.url === 'string' ? nameFromUrl(it.url) : '') ||
    FALLBACK_NAME
  )
}

function rejectionMessage(rejected: ReceiveResult['rejected']): string {
  const [first, ...rest] = rejected
  const more = rest.length ? ` ${rest.length} more file${rest.length === 1 ? ' was' : 's were'} not opened either.` : ''
  return `"${first.name}" ${first.reason}${more}`
}

/**
 * Where a copy made for us sits, so it is ours to delete once read: the
 * Inbox folder iOS fills for "Open in" and AirDrop, and the `incoming/`
 * folder in the app's cache that the crew app's Android side fills.
 */
const OUR_COPY = /\/(Documents\/Inbox|tmp\/[^/]+-Inbox)\/[^/]+$|\/cache\/incoming\/([^/]+\/)?[^/]+$/

/** The same address twice within this long is one hand-over reported twice. */
const REPEAT_MS = 3000

interface Job {
  items: unknown
  resolve(result: ReceiveResult): void
}

export class FileReceiver {
  readonly api: CarmanahMapsApi
  private readonly env: ReceiverEnv
  private target: ReceiveTarget | null = null
  private queue: Job[] = []
  private busy = false
  private recent = new Map<string, number>()
  private firstLaunch = true
  /** Set once the store app's "a file was opened" event is being listened to. */
  hostListens = false

  constructor(env: ReceiverEnv) {
    this.env = env
    this.api = Object.freeze({
      version: 1 as const,
      importFiles: (files: IncomingFile[] | IncomingFile) => this.enqueue(files),
    })
  }

  /** How many hand-overs are waiting for the app to start. */
  get waiting(): number {
    return this.queue.length
  }

  /**
   * The app is ready: import what is waiting, in the order it arrived, and
   * everything after it. Returns a function that disconnects the app again
   * (what arrives then waits for the next connect).
   */
  connect(target: ReceiveTarget): () => void {
    this.target = target
    void this.pump()
    return () => {
      if (this.target === target) this.target = null
    }
  }

  /**
   * Read the list the host left before opening the page, and remove it, so a
   * file that stops the page can't do it again at the next start.
   */
  takePending(): number {
    let raw: string | null = null
    try {
      raw = this.env.storage?.getItem(INCOMING_KEY) ?? null
      if (raw !== null) this.env.storage?.removeItem(INCOMING_KEY)
    } catch {
      return 0
    }
    if (!raw) return 0
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return 0
    }
    const items: IncomingUrl[] = []
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      const e = (typeof entry === 'string' ? { url: entry } : entry) as Partial<IncomingUrl> | null
      if (!e || typeof e !== 'object' || typeof e.url !== 'string' || !e.url || this.seenLately(e.url)) continue
      items.push({
        url: e.url,
        ...(typeof e.name === 'string' ? { name: e.name } : {}),
        ...(typeof e.type === 'string' ? { type: e.type } : {}),
        ...(e.remove === true ? { remove: true } : {}),
      })
    }
    if (items.length) void this.enqueue(items)
    return items.length
  }

  /**
   * The store app says an address was opened (Capacitor App plugin,
   * `appUrlOpen`). Files are imported; any other link is left to the host.
   * Returns whether the address was a file.
   */
  handleUrlOpen(event: UrlOpenEvent | null | undefined): boolean {
    const url = typeof event?.url === 'string' ? event.url : ''
    if (!/^(file|content):/i.test(url)) return false
    if (this.seenLately(url)) return true
    // A copy made for us is ours to remove. An original opened in place never
    // is; it is also never in one of those folders, which is the check that
    // counts (the plugin's iosOpenInPlace isn't dependable).
    const remove = /^file:/i.test(url) && event?.iosOpenInPlace !== true && OUR_COPY.test(url.split(/[?#]/)[0])
    void this.enqueue([{ url, remove }])
    return true
  }

  /** The installed website was opened with files ("Open with" on a computer). */
  async handleLaunch(params: LaunchParams | null | undefined): Promise<ReceiveResult | null> {
    const first = this.firstLaunch
    this.firstLaunch = false
    const items: IncomingBytes[] = []
    const marks: string[] = []
    for (const handle of params?.files ?? []) {
      try {
        const file = await handle.getFile()
        items.push({ name: file.name, bytes: file, type: file.type })
        marks.push(`${file.name}|${file.size}|${file.lastModified}`)
      } catch {
        // The person didn't allow it, or the file has gone.
      }
    }
    if (!items.length) return null
    // Chrome has handed the last launch over again after a reload (and this
    // page reloads itself when an update arrives): import those files once.
    const launch = marks.join('\n')
    try {
      if (first && this.env.reloaded && this.env.session?.getItem(LAST_LAUNCH_KEY) === launch) return null
      this.env.session?.setItem(LAST_LAUNCH_KEY, launch)
    } catch {
      // no session storage: nothing to compare with
    }
    return this.enqueue(items)
  }

  private seenLately(url: string): boolean {
    const now = this.env.now()
    for (const [seen, at] of this.recent) if (now - at > REPEAT_MS) this.recent.delete(seen)
    if (this.recent.has(url)) return true
    this.recent.set(url, now)
    return false
  }

  private enqueue(items: unknown): Promise<ReceiveResult> {
    return new Promise((resolve) => {
      this.queue.push({ items, resolve })
      void this.pump()
    })
  }

  /** One hand-over at a time, so two imports never interleave. */
  private async pump(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      while (this.target && this.queue.length) {
        const job = this.queue.shift()!
        let result: ReceiveResult
        try {
          result = await this.run(job.items, this.target)
        } catch (err) {
          result = { accepted: [], rejected: [{ name: FALLBACK_NAME, reason: unreadable((err as Error)?.message) }] }
        }
        job.resolve(result)
      }
    } finally {
      this.busy = false
    }
  }

  private async run(input: unknown, target: ReceiveTarget): Promise<ReceiveResult> {
    const result: ReceiveResult = { accepted: [], rejected: [] }
    const single = !!input && typeof input === 'object' && !Array.isArray(input) && ('bytes' in input || 'url' in input)
    const items: unknown[] = Array.isArray(input) ? input : single ? [input] : []
    if (!items.length) result.rejected.push({ name: FALLBACK_NAME, reason: NOT_A_FILE })

    // Reading a saved copy can take a moment: say so at once (not for an address we will refuse).
    if (items.some((item) => isUrlItem(item) && this.isLocal(item.url))) {
      target.notify(items.length === 1 ? `Opening "${labelOf(items[0])}"…` : `Opening ${items.length} files…`)
    }

    const files: File[] = []
    for (const item of items) {
      try {
        files.push(await this.toFile(item))
      } catch (err) {
        result.rejected.push({
          name: labelOf(item),
          reason: err instanceof Refusal ? err.message : unreadable((err as Error)?.message),
        })
      }
    }

    if (files.length) {
      try {
        await target.importFiles(files)
        result.accepted = files.map((f) => f.name)
      } catch (err) {
        for (const f of files) result.rejected.push({ name: f.name, reason: unreadable((err as Error)?.message) })
      }
    }
    if (result.rejected.length) target.notify(rejectionMessage(result.rejected), true)
    return result
  }

  private async toFile(item: unknown): Promise<File> {
    if (!item || typeof item !== 'object') throw new Refusal(NOT_A_FILE)
    const it = item as Partial<IncomingBytes & IncomingUrl>
    let blob: Blob
    if (it.bytes != null) {
      blob = toBlob(it.bytes)
    } else if (typeof it.url === 'string' && it.url) {
      blob = await this.readLocal(it.url, it.remove === true)
    } else {
      throw new Refusal(NOT_A_FILE)
    }
    if (!blob.size) throw new Refusal(EMPTY)

    const name = labelOf(item)
    const kind = sniffKind(new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer()))
    const type = cleanType(it.type) || cleanType(blob.type)
    return new File([blob], importName(name, kind, type), { type: kind === 'pdf' ? 'application/pdf' : type })
  }

  /** Fetch a copy saved on this device. Anything that isn't local is refused, unfetched. */
  private async readLocal(raw: string, remove: boolean): Promise<Blob> {
    const { fetchUrl, fileUri } = this.localAddress(raw.trim())
    let response: Response
    try {
      // A local file never redirects; an address that does is not what it claimed.
      response = await this.env.fetch(fetchUrl, { redirect: 'error' })
    } catch {
      throw new Refusal(unreadable())
    }
    if (!response.ok) throw new Refusal(unreadable(`HTTP ${response.status}`))
    const blob = await response.blob()
    if (remove && fileUri) await this.removeCopy(fileUri)
    return blob
  }

  private isLocal(raw: string): boolean {
    try {
      this.localAddress(raw.trim())
      return true
    } catch {
      return false
    }
  }

  private localAddress(raw: string): { fetchUrl: string; fileUri: string | null } {
    const { location } = this.env
    let address = raw
    let fileUri: string | null = null
    if (/^(file|content):/i.test(address)) {
      // Only the store app can read these, through its web view's own local-file addresses.
      const converted = this.env.capacitor()?.convertFileSrc(address)
      if (typeof converted !== 'string' || !converted || converted === address) throw new Refusal(NOT_LOCAL)
      if (/^file:/i.test(address)) fileUri = address
      address = converted
    }
    const isBlobUrl = /^blob:/i.test(address)
    let url: URL
    try {
      url = new URL(isBlobUrl ? address.slice(5) : address, location.href)
    } catch {
      throw new Refusal(NOT_LOCAL)
    }
    // Scheme and host, not `origin`: browsers disagree on the origin of capacitor://localhost.
    if (url.protocol !== location.protocol || url.host !== location.host) throw new Refusal(NOT_LOCAL)
    return { fetchUrl: isBlobUrl ? address : url.href, fileUri }
  }

  /** Delete a copy the host asked us to remove. If it can't be, the host's own clean-up gets it. */
  private async removeCopy(fileUri: string): Promise<void> {
    try {
      const cap = this.env.capacitor()
      const filesystem = cap && (filesystemPlugin(cap) as unknown as { deleteFile(o: { path: string }): Promise<void> } | null)
      await filesystem?.deleteFile({ path: fileUri })
    } catch {
      // left for the host
    }
  }
}

// ---- The one receiver of the page ----

interface AppPlugin {
  addListener(event: 'appUrlOpen', listener: (event: UrlOpenEvent) => void): unknown
}

/** Capacitor's App plugin, or null if this app wasn't built with it. */
function appPlugin(cap: CapacitorGlobal): AppPlugin | null {
  const registered = cap.Plugins?.App as AppPlugin | undefined
  if (registered && typeof registered.addListener === 'function') return registered
  if (cap.PluginHeaders && !cap.PluginHeaders.some((h) => h.name === 'App')) return null
  const plugin = cap.registerPlugin?.('App') as AppPlugin | undefined
  return plugin && typeof plugin.addListener === 'function' ? plugin : null
}

type HostWindow = Pick<Window, 'location' | 'fetch'> & {
  carmanahMaps?: CarmanahMapsApi
  localStorage?: Storage
  sessionStorage?: Storage
  performance?: Pick<Performance, 'getEntriesByType'>
  launchQueue?: { setConsumer(consumer: (params: LaunchParams) => void): void }
}

/** A window's storage, or null where the browser blocks it (reading the property can throw). */
function storageOf(win: HostWindow, which: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return win[which] ?? null
  } catch {
    return null
  }
}

function wasReloaded(win: HostWindow): boolean {
  try {
    const [entry] = win.performance?.getEntriesByType('navigation') ?? []
    return (entry as PerformanceNavigationTiming | undefined)?.type === 'reload'
  } catch {
    return false
  }
}

let installed: { win: HostWindow; receiver: FileReceiver } | null = null

/**
 * Put `window.carmanahMaps` in place and start listening. Call it before the
 * app renders, so nothing handed over early is missed; the app then calls
 * `connect` on the receiver this returns once it can import.
 */
export function installFileReceiver(win: HostWindow = window): FileReceiver {
  if (installed?.win === win) return installed.receiver
  const receiver = new FileReceiver({
    location: win.location,
    fetch: (url, init) => win.fetch(url, init),
    capacitor: nativeCapacitor,
    storage: storageOf(win, 'localStorage'),
    session: storageOf(win, 'sessionStorage'),
    reloaded: wasReloaded(win),
    now: () => Date.now(),
  })
  installed = { win, receiver }
  win.carmanahMaps = receiver.api
  receiver.takePending()

  const cap = nativeCapacitor()
  try {
    if (cap) {
      // The store app: a file opened while this page is showing.
      const plugin = appPlugin(cap)
      const listening = plugin?.addListener('appUrlOpen', (event) => void receiver.handleUrlOpen(event))
      receiver.hostListens = !!plugin
      void Promise.resolve(listening).catch(() => {})
    } else {
      // The installed website on a computer: "Open with → Carmanah Maps".
      win.launchQueue?.setConsumer((params) => void receiver.handleLaunch(params))
    }
  } catch {
    // No way to listen here. importFiles and the saved list still work.
  }
  return receiver
}

// ---- Where another app can't hand a file over ----

/**
 * A line for the import menu's Files item on a phone where "Open in Carmanah"
 * doesn't exist: a website can't be offered for a file (on iPhone not even
 * when it is on the Home Screen), and neither can a store app that doesn't
 * report opened files. Null where it doesn't apply.
 */
export function saveFirstHint(platform: PickerPlatform, receiver: Pick<FileReceiver, 'hostListens'>): string | null {
  if (receiver.hostListens) return null
  const phone = phoneKind(platform)
  if (phone === 'ios') return 'Sent by AirDrop or WhatsApp? Save it to Files, then pick it here.'
  if (phone === 'android') return 'Sent on WhatsApp? Save it to your phone, then pick it here.'
  return null
}
