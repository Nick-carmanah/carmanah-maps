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
//      (carmanah.mapsIncoming.v1, remove: true); the last is reported the way
//      Capacitor's App plugin reports an opened file (appUrlOpen)
//   4. the receiver reads each copy through the web view and deletes it; a
//      recording stand-in takes the place of the importer
//   5. a web link is handed over, to see it refused
//   6. list Documents/Inbox again: it should be empty

import { INCOMING_KEY, installFileReceiver } from '../../src/lib/receive-files.ts'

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
  localStorage.setItem(INCOMING_KEY, JSON.stringify(viaList.map((url) => ({ url, remove: true }))))

  const received: { name: string; type: string; size: number; head: string }[] = []
  const messages: { message: string; isError: boolean }[] = []
  const receiver = installFileReceiver(window)
  say(`left in the list: ${viaList.length}; list removed at start: ${localStorage.getItem(INCOMING_KEY) === null}; waiting: ${receiver.waiting}`)
  for (const url of viaEvent) say(`reported as appUrlOpen: ${receiver.handleUrlOpen({ url })}`)
  receiver.connect({
    async importFiles(files) {
      for (const file of files) {
        const head = printable(new Uint8Array(await file.slice(0, 48).arrayBuffer()))
        received.push({ name: file.name, type: file.type, size: file.size, head })
        say(`  importer got "${file.name}" (${file.type || 'no type'}, ${file.size} bytes): ${head}`)
      }
    },
    notify: (message, isError = false) => {
      messages.push({ message, isError })
      say(`  message${isError ? ' (error)' : ''}: ${message}`)
    },
  })
  // Hand-overs run in order, so this one settles after everything above.
  const last = await window.carmanahMaps!.importFiles([{ name: 'last.kml', bytes: new TextEncoder().encode('<kml></kml>') }])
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
    received: received.filter((f) => f.name !== 'last.kml'),
    messages,
    last,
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
