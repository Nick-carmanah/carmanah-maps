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
 *     (`carmanah.mapsIncoming.v1`). It is taken up at start; each entry
 *     comes off the list once the page has dealt with it.
 *  3. While the page is open: the store app's "a file was opened" event
 *     (Capacitor's App plugin, `appUrlOpen`), once the host's hand-off says
 *     `receivesFiles: true`; and on the installed website the browser's
 *     launch queue (`file_handlers` in the web manifest).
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
 *
 * Nothing is lost on the way. A copy made for the page (the app's
 * `Documents/Inbox` on iOS, `cache/incoming/` on Android) is deleted only
 * after its import has succeeded, and no other file is ever deleted
 * ({@link ourCopyPath}). A file that wasn't imported stays where it is, and
 * the person is told why. A link that isn't a file is kept for the host
 * ({@link OPENED_LINKS_KEY}).
 *
 * Known limit: there is no size cap, as the file picker has none either. A
 * file is read into memory whole before it is imported.
 */
import { phoneKind, type PickerPlatform } from './import-accept'
import { isPdfBytes } from './pdf-sniff'
import { filesystemPlugin, nativeCapacitor, type CapacitorGlobal } from './storage/capacitor'
import { MAPS_CONTEXT_KEY, parseMapsContext } from './storage/owner'
import { lowerFirst, PHONE_FULL, plainError } from './plain-errors'

/** localStorage key for files the host saved before it opened the page: a
 * JSON array of {@link IncomingUrl}. The page takes each entry off the list
 * once it has dealt with it. */
export const INCOMING_KEY = 'carmanah.mapsIncoming.v1'

/**
 * localStorage key for links the store app reported while this page was the
 * one listening and that are not files: a JSON array of addresses, oldest
 * first. They are the host's to act on; its pages read the key and remove it.
 */
export const OPENED_LINKS_KEY = 'carmanah.mapsOpenedLinks.v1'

/** sessionStorage key: the files of the last "Open with" launch that this window has finished with. */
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
  /**
   * Nothing the host has to set. The page deletes a copy once it has
   * imported it, and only a copy made for it: a file in the app's
   * `Documents/Inbox` (iOS) or `cache/incoming/` (Android). `false` keeps
   * even that. `true` changes nothing: no other file is ever deleted.
   */
  remove?: boolean
}

export type IncomingFile = IncomingBytes | IncomingUrl

export interface ReceiveResult {
  /** Names of the files that were imported. */
  accepted: string[]
  /** Files that were not, each with the reason the person was shown. */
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
   * files. A copy the host made elsewhere than the two folders the page
   * cleans up itself is the host's to delete after that.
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
  /**
   * The app's own import, as for files picked with "+ → Files". It shows its
   * own messages and says how each file went, in order: null once a file is
   * imported, else why it wasn't.
   */
  importFiles(files: File[]): Promise<(string | null)[]>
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
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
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
const GAVE_UP = "wasn't imported: the app stopped twice while reading it. It may be too large for this phone."
const NOT_IMPORTED = "wasn't imported."
/** Why a handed-over file couldn't be taken, in plain words (no raw error text: src/lib/plain-errors.ts). */
const unreadable = (err?: unknown) =>
  err !== undefined && plainError(err) === PHONE_FULL
    ? `couldn't be saved: ${lowerFirst(PHONE_FULL)}`
    : "couldn't be read. Try sending it again."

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

// ---- Which files are ours to delete ----

const UUID = '[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}'
/** iOS: the Inbox folders of the app's own data container, where "Open in" and AirDrop put a copy. */
const IOS_INBOX = new RegExp(`/Containers/Data/Application/${UUID}/(?:Documents/Inbox|tmp/[^/]+-Inbox)/[^/]+$`)
/** Android: `incoming/` in the app's own cache folder, which the crew app's native side fills. */
const ANDROID_INCOMING =
  /^\/(?:data\/(?:user\/\d+|data)|mnt\/expand\/[^/]+\/user\/\d+)\/[^/]+\/cache\/incoming\/(?:[^/]+\/)?[^/]+$/

/**
 * The path of a copy made for us, or null for any other address. Only such a
 * copy is ever deleted: an original opened in place, a file in the app's own
 * storage or anything reached with `..` never is, whatever the caller asked.
 * The address is read the way the native side reads it: query and fragment
 * dropped, then decoded once.
 */
export function ourCopyPath(address: string): string | null {
  const match = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(address.trim())
  if (!match) return null
  let path: string
  try {
    path = decodeURIComponent(match[1])
  } catch {
    return null
  }
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null
  const segments = path.split('/').slice(1)
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  return IOS_INBOX.test(path) || ANDROID_INCOMING.test(path) ? path : null
}

/** The same address twice within this long is one hand-over reported twice. */
const REPEAT_MS = 3000

/** A file on the saved list is tried this many times. One that stops the page each time must not do it forever. */
const MAX_TRIES = 2

/** How many links the page keeps for the host at most (the oldest go first). */
const MAX_KEPT_LINKS = 20

/** An entry of the saved list, as the page keeps it. */
interface ListEntry extends IncomingUrl {
  /** How many times the page has started on it. */
  tries?: number
}

/** A file from the saved list that has stopped the page too often to try again. */
class GivenUp {
  constructor(
    readonly url: string,
    readonly name?: string,
  ) {}
}

interface Job {
  items: unknown
  resolve(result: ReceiveResult): void
  /** The page is about to start on an item. */
  starting?(index: number): void
  /** An item has been dealt with: imported, or not and the person told. */
  settled?(index: number): void
}

export class FileReceiver {
  readonly api: CarmanahMapsApi
  private readonly env: ReceiverEnv
  private target: ReceiveTarget | null = null
  private queue: Job[] = []
  private busy = false
  private recent = new Map<string, number>()
  private firstLaunch = true
  /**
   * The host says its app is offered for map files from other apps (the
   * hand-off's `receivesFiles`). Until it does, the import menu tells people
   * to save the file first, and this page doesn't listen for opened files.
   */
  hostReceivesFiles = false

  constructor(env: ReceiverEnv) {
    this.env = env
    this.api = Object.freeze({
      version: 1 as const,
      importFiles: (files: IncomingFile[] | IncomingFile) => this.enqueue({ items: files }),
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
   * Take up the list the host left before opening the page. An entry stays
   * on the list until the page has dealt with it, so a file whose import was
   * cut short (the page reloaded, or the phone closed it) is imported at the
   * next start. One that has been started on twice already is given up, so
   * a file that stops the page can't do it at every start.
   */
  takePending(): number {
    const list = this.readList()
    const todo: IncomingUrl[] = []
    const givenUp: GivenUp[] = []
    for (const { tries = 0, ...entry } of list) {
      if (tries >= MAX_TRIES) givenUp.push(new GivenUp(entry.url, entry.name))
      else if (!this.seenLately(entry.url)) todo.push(entry)
    }
    if (givenUp.length) {
      this.writeList(list.filter((entry) => (entry.tries ?? 0) < MAX_TRIES))
      void this.enqueue({ items: givenUp })
    }
    if (todo.length) void this.enqueueListed(todo)
    return todo.length
  }

  /**
   * The store app says an address was opened (Capacitor App plugin,
   * `appUrlOpen`). A file is imported. Any other link is the host's: it is
   * kept under {@link OPENED_LINKS_KEY} for the host's pages to act on.
   * Returns whether the address was a file.
   */
  handleUrlOpen(event: UrlOpenEvent | null | undefined): boolean {
    const url = typeof event?.url === 'string' ? event.url : ''
    if (!/^(file|content):/i.test(url)) {
      if (url) this.keepForHost(url)
      return false
    }
    // Reported twice, or already waiting its turn: one hand-over.
    const list = this.readList()
    if (this.seenLately(url) || list.some((entry) => entry.url === url)) return true
    // An original opened in place is never ours to delete. (It also never
    // sits in one of our folders, which is the check that counts.)
    const entry: IncomingUrl = event?.iosOpenInPlace === true ? { url, remove: false } : { url }
    // On the list until it is dealt with, like a file the host left there.
    this.writeList([...list, entry])
    void this.enqueueListed([entry])
    return true
  }

  /** The installed website was opened with files ("Open with" on a computer). */
  async handleLaunch(params: LaunchParams | null | undefined): Promise<ReceiveResult | null> {
    const first = this.firstLaunch
    this.firstLaunch = false
    const opened: { item: IncomingBytes; mark: string }[] = []
    for (const handle of params?.files ?? []) {
      try {
        const file = await handle.getFile()
        opened.push({
          item: { name: file.name, bytes: file, type: file.type },
          mark: `${file.name}|${file.size}|${file.lastModified}`,
        })
      } catch {
        // The person didn't allow it, or the file has gone.
      }
    }
    // Chrome hands the last launch over again after a reload (and this page
    // reloads itself when an update arrives). What that launch had finished
    // with is skipped; a file the reload cut short is imported now.
    const done = new Set(first && this.env.reloaded ? this.launchMarks() : [])
    const todo = opened.filter(({ mark }) => !done.has(mark))
    if (!todo.length) return null
    this.saveLaunchMarks(done)
    return this.enqueue({
      items: todo.map(({ item }) => item),
      settled: (index) => {
        done.add(todo[index].mark)
        this.saveLaunchMarks(done)
      },
    })
  }

  private seenLately(url: string): boolean {
    const now = this.env.now()
    for (const [seen, at] of this.recent) if (now - at > REPEAT_MS) this.recent.delete(seen)
    if (this.recent.has(url)) return true
    this.recent.set(url, now)
    return false
  }

  // ---- The saved list, the kept links and the last launch ----

  private readList(): ListEntry[] {
    let raw: string | null = null
    try {
      raw = this.env.storage?.getItem(INCOMING_KEY) ?? null
    } catch {
      return []
    }
    if (raw === null) return []
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      // not a list: nothing to take up
    }
    const list: ListEntry[] = []
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      const e = (typeof entry === 'string' ? { url: entry } : entry) as Partial<ListEntry> | null
      if (!e || typeof e !== 'object' || typeof e.url !== 'string' || !e.url) continue
      list.push({
        url: e.url,
        ...(typeof e.name === 'string' ? { name: e.name } : {}),
        ...(typeof e.type === 'string' ? { type: e.type } : {}),
        ...(typeof e.remove === 'boolean' ? { remove: e.remove } : {}),
        ...(typeof e.tries === 'number' && e.tries > 0 ? { tries: Math.floor(e.tries) } : {}),
      })
    }
    // Something there, and none of it usable: clear it away.
    if (!list.length) this.writeList([])
    return list
  }

  private writeList(list: ListEntry[]): void {
    try {
      if (list.length) this.env.storage?.setItem(INCOMING_KEY, JSON.stringify(list))
      else this.env.storage?.removeItem(INCOMING_KEY)
    } catch {
      // Storage full or blocked: the list holds for this page load only.
    }
  }

  /** Import entries of the saved list, counting each start and taking each off the list once dealt with. */
  private enqueueListed(entries: IncomingUrl[]): Promise<ReceiveResult> {
    const urlOf = (index: number) => entries[index].url
    return this.enqueue({
      items: entries,
      starting: (index) =>
        this.writeList(
          this.readList().map((entry) => (entry.url === urlOf(index) ? { ...entry, tries: (entry.tries ?? 0) + 1 } : entry)),
        ),
      settled: (index) => this.writeList(this.readList().filter((entry) => entry.url !== urlOf(index))),
    })
  }

  /** A link that isn't a file belongs to the host. This page is the only one listening: don't lose it. */
  private keepForHost(url: string): void {
    try {
      const storage = this.env.storage
      if (!storage) return
      let kept: unknown = null
      try {
        kept = JSON.parse(storage.getItem(OPENED_LINKS_KEY) ?? '[]')
      } catch {
        // not a list: start again
      }
      const links = Array.isArray(kept) ? kept.filter((link): link is string => typeof link === 'string') : []
      if (links[links.length - 1] !== url) links.push(url)
      storage.setItem(OPENED_LINKS_KEY, JSON.stringify(links.slice(-MAX_KEPT_LINKS)))
    } catch {
      // Storage full or blocked: nothing more this page can do for the link.
    }
  }

  private launchMarks(): string[] {
    try {
      return (this.env.session?.getItem(LAST_LAUNCH_KEY) ?? '').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }

  private saveLaunchMarks(marks: Set<string>): void {
    try {
      this.env.session?.setItem(LAST_LAUNCH_KEY, [...marks].join('\n'))
    } catch {
      // no session storage: a repeated launch can't be told apart
    }
  }

  // ---- One hand-over at a time ----

  private enqueue(job: Omit<Job, 'resolve'>): Promise<ReceiveResult> {
    return new Promise((resolve) => {
      this.queue.push({ ...job, resolve })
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
          result = await this.run(job, this.target)
        } catch (err) {
          result = { accepted: [], rejected: [{ name: FALLBACK_NAME, reason: unreadable(err) }] }
        }
        job.resolve(result)
      }
    } finally {
      this.busy = false
    }
  }

  private async run(job: Job, target: ReceiveTarget): Promise<ReceiveResult> {
    const result: ReceiveResult = { accepted: [], rejected: [] }
    // What this page turned away itself. The importer tells the person about its own.
    const untold: ReceiveResult['rejected'] = []
    const input = job.items
    const single = !!input && typeof input === 'object' && !Array.isArray(input) && ('bytes' in input || 'url' in input)
    const items: unknown[] = Array.isArray(input) ? input : single ? [input] : []
    if (!items.length) {
      result.rejected.push({ name: FALLBACK_NAME, reason: NOT_A_FILE })
      untold.push(...result.rejected)
    }

    // Reading a saved copy can take a moment: say so at once (not for an address we will refuse).
    if (items.some((item) => !(item instanceof GivenUp) && isUrlItem(item) && this.isLocal(item.url))) {
      target.notify(items.length === 1 ? `Opening "${labelOf(items[0])}"…` : `Opening ${items.length} files…`)
    }

    // One file at a time, each finished with before the next: a page that
    // stops halfway has neither lost a file nor will it import one twice.
    for (const [index, item] of items.entries()) {
      job.starting?.(index)
      const outcome = await this.importOne(item, target)
      if (outcome.reason === null) {
        result.accepted.push(outcome.name)
      } else {
        const rejection = { name: outcome.name, reason: outcome.reason }
        result.rejected.push(rejection)
        if (!outcome.told) untold.push(rejection)
      }
      // Off the list first, then the copy: stopping in between leaves a stray
      // copy for the host's clean-up, not a second import.
      job.settled?.(index)
      // Only what was imported is deleted. A copy that wasn't stays for the host's clean-up.
      if (outcome.reason === null && outcome.copy) await this.removeCopy(outcome.copy)
    }

    if (untold.length) target.notify(rejectionMessage(untold), true)
    return result
  }

  /** Read one item and hand it to the app's import. `reason` is null once it is imported. */
  private async importOne(
    item: unknown,
    target: ReceiveTarget,
  ): Promise<{ name: string; reason: string | null; told: boolean; copy: string | null }> {
    let received: { file: File; copy: string | null }
    try {
      received = await this.toFile(item)
    } catch (err) {
      const reason = err instanceof Refusal ? err.message : unreadable(err)
      return { name: labelOf(item), reason, told: false, copy: null }
    }
    const { file, copy } = received
    try {
      // Only the importer saying so counts as imported: nothing less deletes a copy.
      const [outcome] = await target.importFiles([file])
      const reason = outcome === null ? null : typeof outcome === 'string' && outcome ? outcome : NOT_IMPORTED
      return { name: file.name, reason, told: true, copy }
    } catch (err) {
      return { name: file.name, reason: unreadable(err), told: false, copy: null }
    }
  }

  /** The file for an item, and the copy to delete once it is imported (if it is one of ours). */
  private async toFile(item: unknown): Promise<{ file: File; copy: string | null }> {
    if (item instanceof GivenUp) throw new Refusal(GAVE_UP)
    if (!item || typeof item !== 'object') throw new Refusal(NOT_A_FILE)
    const it = item as Partial<IncomingBytes & IncomingUrl>
    let blob: Blob
    let copy: string | null = null
    if (it.bytes != null) {
      blob = toBlob(it.bytes)
    } else if (typeof it.url === 'string' && it.url) {
      const read = await this.readLocal(it.url)
      blob = read.blob
      if (it.remove !== false && read.fileUri) copy = ourCopyPath(read.fileUri)
    } else {
      throw new Refusal(NOT_A_FILE)
    }
    if (!blob.size) throw new Refusal(EMPTY)

    const name = labelOf(item)
    const kind = sniffKind(new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer()))
    const type = cleanType(it.type) || cleanType(blob.type)
    const file = new File([blob], importName(name, kind, type), { type: kind === 'pdf' ? 'application/pdf' : type })
    return { file, copy }
  }

  /** Fetch a copy saved on this device. Anything that isn't local is refused, unfetched. */
  private async readLocal(raw: string): Promise<{ blob: Blob; fileUri: string | null }> {
    const { fetchUrl, fileUri } = this.localAddress(raw.trim())
    let response: Response
    try {
      // A local file never redirects; an address that does is not what it claimed.
      response = await this.env.fetch(fetchUrl, { redirect: 'error' })
    } catch {
      throw new Refusal(unreadable())
    }
    if (!response.ok) throw new Refusal(unreadable())
    return { blob: await response.blob(), fileUri }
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

  /**
   * Delete a copy made for us, by the path {@link ourCopyPath} vouched for.
   * This is the only place that deletes, and it checks again: nothing else
   * can be deleted through here, whatever asked for it. If the copy can't be
   * deleted, the host's own clean-up gets it.
   */
  private async removeCopy(path: string): Promise<void> {
    try {
      // The address the native side gets is built from the checked path, not passed through.
      const address = `file://${path.split('/').map(encodeURIComponent).join('/')}`
      if (ourCopyPath(address) !== path) return
      const cap = this.env.capacitor()
      const filesystem = cap && (filesystemPlugin(cap) as unknown as { deleteFile(o: { path: string }): Promise<void> } | null)
      await filesystem?.deleteFile({ path: address })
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
      // The store app, and only once it says it is offered for map files. Having
      // the App plugin is not that statement: the plugin gives an opened link to
      // whichever page listens first, so until the host asks, its own pages
      // keep every link.
      receiver.hostReceivesFiles = hostReceivesFiles(storageOf(win, 'localStorage'))
      if (receiver.hostReceivesFiles) {
        const listening = appPlugin(cap)?.addListener('appUrlOpen', (event) => void receiver.handleUrlOpen(event))
        void Promise.resolve(listening).catch(() => {})
      }
    } else {
      // The installed website on a computer: "Open with → Carmanah Maps".
      win.launchQueue?.setConsumer((params) => void receiver.handleLaunch(params))
    }
  } catch {
    // No way to listen here. importFiles and the saved list still work.
  }
  return receiver
}

/** The hand-off's `receivesFiles: true` (docs/crew-app-handoff.md §11): the host's app is offered for map files. */
function hostReceivesFiles(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return parseMapsContext(storage?.getItem(MAPS_CONTEXT_KEY) ?? null).receivesFiles === true
  } catch {
    return false
  }
}

// ---- Where another app can't hand a file over ----

/**
 * A line for the import menu's Files item on a phone where "Open in Carmanah"
 * doesn't exist: a website can't be offered for a file (on iPhone not even
 * when it is on the Home Screen), and neither can a store app that hasn't
 * said it is (the hand-off's `receivesFiles`). Null where it doesn't apply.
 */
export function saveFirstHint(platform: PickerPlatform, receiver: Pick<FileReceiver, 'hostReceivesFiles'>): string | null {
  if (receiver.hostReceivesFiles) return null
  const phone = phoneKind(platform)
  if (phone === 'ios') return 'Sent by AirDrop or WhatsApp? Save it to Files, then pick it here.'
  if (phone === 'android') return 'Sent on WhatsApp? Save it to your phone, then pick it here.'
  return null
}
