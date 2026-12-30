// @vitest-environment jsdom
/**
 * On the website a share hands the phone the file and nothing else. Seen in
 * Safari on an iPhone (simulator, 2026-12-26): Layers → Share on a layer →
 * "Save to Files" offered "Save as 2 Items" and wrote a text.txt (22 bytes,
 * the file's name) beside the .kmz, because the Web Share call passed a
 * `title` with the file. All three website share calls are checked here:
 * exports (src/lib/export.ts), Send this area (src/lib/send-area.ts) and My
 * Maps (src/lib/library/library.ts).
 *
 * The store build is different: there the Share plugin's title is only the
 * subject line (iOS sets the share sheet's "subject"; Android EXTRA_SUBJECT;
 * @capacitor/share 8.0.3) and adds no item, so it keeps it
 * (test/native-share.test.ts checks what goes to the plugin).
 */
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shareOrDownload } from '../src/lib/export'
import { shareMapFile } from '../src/lib/send-area'
import { shareOrDownloadFile } from '../src/lib/library/library'

afterEach(() => {
  vi.restoreAllMocks()
  delete (navigator as unknown as Record<string, unknown>).share
  delete (navigator as unknown as Record<string, unknown>).canShare
})

/** A Web Share API that takes files, and what each call was given. */
function webShare() {
  const shared: ShareData[] = []
  const asked: ShareData[] = []
  Object.assign(navigator, {
    canShare: vi.fn((data: ShareData) => {
      asked.push(data)
      return true
    }),
    share: vi.fn(async (data: ShareData) => {
      shared.push(data)
    }),
  })
  return { shared, asked }
}

/** Only `files`, holding exactly this one file: no title, text or url to become a second item. */
function expectTheFileAlone(data: ShareData | undefined, name: string) {
  expect(data).toBeDefined()
  expect(Object.keys(data!)).toEqual(['files'])
  expect(data!.files).toHaveLength(1)
  expect(data!.files![0]).toBeInstanceOf(File)
  expect(data!.files![0].name).toBe(name)
}

describe('sharing a file on the website', () => {
  it('an export (Layers → Share, Export…) shares the file alone', async () => {
    const { shared } = webShare()
    expect(await shareOrDownload('fire-edge-2026-12-29.kmz', 'application/vnd.google-earth.kmz', 'kmz bytes')).toBe(
      'shared',
    )
    expect(shared).toHaveLength(1)
    expectTheFileAlone(shared[0], 'fire-edge-2026-12-29.kmz')
    expect(shared[0].files![0].type).toBe('application/vnd.google-earth.kmz')
  })

  it('Send this area shares the PDF alone', async () => {
    const { shared } = webShare()
    const pdf = new File(['%PDF-1.7'], 'Division A.pdf', { type: 'application/pdf' })
    expect(await shareMapFile(pdf)).toBe('shared')
    expect(shared).toHaveLength(1)
    expectTheFileAlone(shared[0], 'Division A.pdf')
    expect(shared[0].files![0]).toBe(pdf)
  })

  it('My Maps shares the map file alone', async () => {
    const { shared } = webShare()
    const map = new File(['%PDF-1.7'], 'Unit 4.pdf', { type: 'application/pdf' })
    expect(await shareOrDownloadFile(map)).toBe('shared')
    expect(shared).toHaveLength(1)
    expectTheFileAlone(shared[0], 'Unit 4.pdf')
    expect(shared[0].files![0]).toBe(map)
  })

  it('asks canShare about the same file alone', async () => {
    const { asked } = webShare()
    await shareOrDownload('pins.gpx', 'application/gpx+xml', '<gpx/>')
    await shareMapFile(new File(['x'], 'a.pdf'))
    await shareOrDownloadFile(new File(['x'], 'b.pdf'))
    expect(asked).toHaveLength(3)
    for (const data of asked) expect(Object.keys(data)).toEqual(['files'])
  })
})
