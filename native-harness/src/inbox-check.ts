// Receiving files from other apps (docs/crew-app-handoff.md §11): the app's
// real receiver (../../src/lib/receive-files.ts) on the files iOS put in this
// app's Documents/Inbox when they were opened in it (`xcrun simctl openurl`
// with a file's address, or "Open in" from the share sheet).
//
// Like the crew app's maps page, this page imports no Capacitor package:
// window.Capacitor is the bridge iOS injects.
//
// Steps (results in maps/_harness/results/inbox.json):
//   1. what iOS reported for each opened file (opened.log, written by SceneDelegate)
//   2. list Documents/Inbox
//   3. every file but the last goes in the list the crew app would leave
//      (carmanah.mapsIncoming.v1, the address alone); the last is reported the
//      way Capacitor's App plugin reports an opened file (appUrlOpen)
//   4. the receiver reads each copy through the web view. A recording stand-in
//      takes the place of the importer; like the importer, it turns a photo
//      away. A copy is deleted only once the stand-in has taken the file.
//   5. files that are not copies made for the page are handed over with
//      `remove: true`: one in the app's Documents, and the same one reached
//      through the Inbox with "..". They must be read and still be there.
//   6. a web link is handed over, to see it refused
//   7. list Documents/Inbox again: only what wasn't imported is left

import { INCOMING_KEY, installFileReceiver, ourCopyPath } from '../../src/lib/receive-files.ts'

const HARNESS = 'maps/_harness'
const log: string[] = []
const out = document.getElementById('out')!
function say(line: string) {
  log.push(line)
  out.textContent = log.join('\n')
  console.log('[inbox-check]', line)
}

type Cap = { nativePromise(p: string, m: string, o?: unknown): Promise<any>; convertFileSrc(uri: string): string }
const cap = () => (window as unknown as { Capacitor: Cap }).Capacitor
const fs = (method: string, options: unknown) => cap().nativePromise('Filesystem', method, options)

async function readText(path: string): Promise<string | null> {
  try {
    return (await fs('readFile', { path, directory: 'LIBRARY_NO_CLOUD', encoding: 'utf8' })).data as string
  } catch {
    return null
  }
}
async function writeText(path: string, text: string) {
  await fs('writeFile', { path, directory: 'LIBRARY_NO_CLOUD', data: text, encoding: 'utf8', recursive: true })
}
async function inbox(): Promise<{ name: string; size: number }[]> {
  try {
    const { files } = await fs('readdir', { path: 'Inbox', directory: 'DOCUMENTS' })
    return (files as { name: string; size: number }[]).map((f) => ({ name: f.name, size: f.size })).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}
async function exists(path: string): Promise<boolean> {
  try {
    await fs('stat', { path, directory: 'DOCUMENTS' })
    return true
  } catch {
    return false
  }
}
const printable = (bytes: Uint8Array) => Array.from(bytes, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')

async function run() {
  const opened = (await readText(`${HARNESS}/opened.log`))?.trim().split('\n') ?? []
  say(`iOS reported ${opened.length} opened file(s)`)
  for (const line of opened) say(`  ${line}`)

  const before = await inbox()
  say(`Documents/Inbox: ${JSON.stringify(before)}`)
  const uris: string[] = []
  for (const f of before) uris.push((await fs('getUri', { path: `Inbox/${f.name}`, directory: 'DOCUMENTS' })).uri as string)

  const page = { protocol: location.protocol, host: location.host, origin: location.origin }
  const example = uris[0] ? cap().convertFileSrc(uris[0]) : null
  const exampleUrl = example ? new URL(example) : null
  say(`page ${JSON.stringify(page)}`)
  if (exampleUrl) say(`web view address ${example} → protocol ${exampleUrl.protocol} host ${exampleUrl.host} origin ${exampleUrl.origin}`)

  const viaList = uris.slice(0, -1)
  const viaEvent = uris.slice(-1)
  // As the crew pages' script leaves it (handoff §11.4): the address, nothing about deleting.
  localStorage.setItem(INCOMING_KEY, JSON.stringify(viaList.map((url) => ({ url }))))
  say(`ours to delete, by address: ${uris.filter((uri) => ourCopyPath(uri) !== null).length} of ${uris.length}`)

  const received: { name: string; type: string; size: number; head: string; taken: boolean; inboxThen: number }[] = []
  const messages: { message: string; isError: boolean }[] = []
  const receiver = installFileReceiver(window)
  say(`left in the list: ${viaList.length}; still listed before the app is ready: ${localStorage.getItem(INCOMING_KEY) !== null}; waiting: ${receiver.waiting}`)
  for (const url of viaEvent) say(`reported as appUrlOpen: ${receiver.handleUrlOpen({ url })}`)
  receiver.connect({
    async importFiles(files) {
      const outcomes: (string | null)[] = []
      for (const file of files) {
        const head = printable(new Uint8Array(await file.slice(0, 48).arrayBuffer()))
        // Like the importer: a photo isn't a map.
        const taken = !/\.jpe?g$/i.test(file.name)
        // The copy must still be there while its import is running.
        const inboxThen = (await inbox()).length
        received.push({ name: file.name, type: file.type, size: file.size, head, taken, inboxThen })
        say(`  importer got "${file.name}" (${file.type || 'no type'}, ${file.size} bytes, ${taken ? 'taken' : 'turned away'}; Inbox holds ${inboxThen}): ${head}`)
        outcomes.push(taken ? null : "This isn't a map file the app can read.")
      }
      return outcomes
    },
    notify: (message, isError = false) => {
      messages.push({ message, isError })
      say(`  message${isError ? ' (error)' : ''}: ${message}`)
    },
  })
  // Hand-overs run in order, so this one settles after everything above.
  const last = await window.carmanahMaps!.importFiles([{ name: 'last.kml', bytes: new TextEncoder().encode('<kml></kml>') }])
  const listAfter = localStorage.getItem(INCOMING_KEY)
  say(`list after the imports: ${listAfter}`)

  // Not copies made for the page: read them, never delete them, whatever is asked.
  const ORIGINAL = 'Original (keep).kml'
  await fs('writeFile', { path: ORIGINAL, directory: 'DOCUMENTS', data: '<kml><Document><name>Original</name></Document></kml>', encoding: 'utf8' })
  const originalUri = (await fs('getUri', { path: ORIGINAL, directory: 'DOCUMENTS' })).uri as string
  const inboxUri = originalUri.slice(0, originalUri.lastIndexOf('/')) + '/Inbox'
  const sly = [
    originalUri,
    `${inboxUri}/../${encodeURIComponent(ORIGINAL)}`,
    `${inboxUri}/%2e%2e/${encodeURIComponent(ORIGINAL)}`,
    `${inboxUri}/..%2F${encodeURIComponent(ORIGINAL)}`,
  ]
  const kept: { url: string; read: boolean; reason: string | null; stillThere: boolean }[] = []
  for (const url of sly) {
    const result = await window.carmanahMaps!.importFiles([{ url, name: 'Original.kml', remove: true }])
    const row = { url, read: result.accepted.length === 1, reason: result.rejected[0]?.reason ?? null, stillThere: await exists(ORIGINAL) }
    kept.push(row)
    say(`  not ours ${url.slice(url.indexOf('/Documents'))}: read ${row.read}, still there ${row.stillThere}${row.reason ? ` (${row.reason})` : ''}`)
  }
  await fs('deleteFile', { path: ORIGINAL, directory: 'DOCUMENTS' }).catch(() => {})

  // A web link must be refused without a request (this page's CSP would block one anyway).
  const webLink = await window.carmanahMaps!.importFiles([{ url: 'https://example.com/perimeter.kml' }])

  const after = await inbox()
  say(`Documents/Inbox afterwards: ${JSON.stringify(after)}`)
  return {
    opened,
    page,
    webViewAddress: exampleUrl && { href: example, protocol: exampleUrl.protocol, host: exampleUrl.host, origin: exampleUrl.origin },
    before,
    uris,
    received: received.filter((f) => f.name !== 'last.kml' && f.name !== 'Original.kml'),
    messages,
    last,
    listAfter,
    kept,
    webLink,
    after,
  }
}

async function save(name: string, data: unknown) {
  await writeText(`${HARNESS}/results/${name}.json`, JSON.stringify({ name, at: new Date().toISOString(), userAgent: navigator.userAgent, data, log }, null, 2))
}

;(async () => {
  const cmd = await readText(`${HARNESS}/command.json`)
  if (cmd && JSON.parse(cmd).page === 'inbox') {
    await fs('deleteFile', { path: `${HARNESS}/command.json`, directory: 'LIBRARY_NO_CLOUD' }).catch(() => {})
  }
  try {
    await save('inbox', { ok: true, ...(await run()) })
    say('DONE ok')
  } catch (err) {
    say(`FAILED: ${(err as Error).stack ?? err}`)
    await save('inbox', { ok: false, error: String((err as Error).stack ?? err) })
  }
  await fs('deleteFile', { path: `${HARNESS}/opened.log`, directory: 'LIBRARY_NO_CLOUD' }).catch(() => {})
  await save('done', { action: 'inbox-check' })
})()
