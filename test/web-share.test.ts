// @vitest-environment jsdom
/**
 * Sharing on the website (src/lib/export.ts, shareOrDownload): the phone's
 * share sheet through the Web Share API, else a download. Closing the sheet
 * is a cancel and must not start a download (seen on an iPhone: Safari asked
 * "Do you want to download …kmz?" and the app said "Downloaded …" after the
 * share sheet was dismissed). A share that fails for another reason still
 * downloads: Chrome on Android says it can share a KMZ, KML or GPX, then
 * refuses every time with NotAllowedError, and the download is the only way
 * those leave the phone there.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shareOrDownload } from '../src/lib/export'

const domError = (name: string, message: string) => Object.assign(new Error(message), { name })

let clicks: string[]
let urls: number

beforeEach(() => {
  clicks = []
  urls = 0
  URL.createObjectURL = vi.fn(() => `blob:fake-${++urls}`)
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this.download)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (navigator as unknown as Record<string, unknown>).share
  delete (navigator as unknown as Record<string, unknown>).canShare
})

function webShare(outcome: Error | null) {
  const share = vi.fn(async () => {
    if (outcome) throw outcome
  })
  Object.assign(navigator, { share, canShare: () => true })
  return share
}

describe('shareOrDownload on the website', () => {
  it('shares through the share sheet', async () => {
    const share = webShare(null)
    expect(await shareOrDownload('layer.kmz', 'application/vnd.google-earth.kmz', 'x')).toBe('shared')
    expect(share).toHaveBeenCalledTimes(1)
    expect(clicks).toEqual([])
  })

  it('downloads nothing when the share sheet is closed (Safari: AbortError)', async () => {
    webShare(domError('AbortError', 'Abort due to cancellation of share.'))
    expect(await shareOrDownload('layer.kmz', 'application/vnd.google-earth.kmz', 'x')).toBe('cancelled')
    expect(clicks).toEqual([])
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('downloads nothing when Chrome says the share was cancelled', async () => {
    webShare(domError('AbortError', 'Share canceled'))
    expect(await shareOrDownload('pins.gpx', 'application/gpx+xml', 'x')).toBe('cancelled')
    expect(clicks).toEqual([])
  })

  it('downloads instead on Chrome for Android, whose share refuses a KMZ (NotAllowedError: Permission denied)', async () => {
    webShare(domError('NotAllowedError', 'Permission denied'))
    expect(await shareOrDownload('layer.kmz', 'application/vnd.google-earth.kmz', 'x')).toBe('downloaded')
    expect(clicks).toEqual(['layer.kmz'])
  })

  it('takes only an AbortError as a cancel, whatever another error’s message says', async () => {
    webShare(domError('NotAllowedError', 'The share was cancelled by the system'))
    expect(await shareOrDownload('pins.gpx', 'application/gpx+xml', 'x')).toBe('downloaded')
    expect(clicks).toEqual(['pins.gpx'])
  })

  it('downloads instead when the tap’s permission has lapsed (NotAllowedError)', async () => {
    webShare(
      domError(
        'NotAllowedError',
        'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.',
      ),
    )
    expect(await shareOrDownload('layer.kmz', 'application/vnd.google-earth.kmz', 'x')).toBe('downloaded')
    expect(clicks).toEqual(['layer.kmz'])
  })

  it('downloads instead when the share fails for another reason', async () => {
    webShare(domError('DataError', 'Could not share the file'))
    expect(await shareOrDownload('pins.csv', 'text/csv', 'x')).toBe('downloaded')
    expect(clicks).toEqual(['pins.csv'])
  })

  it('downloads where files can’t be shared', async () => {
    Object.assign(navigator, { share: vi.fn(), canShare: () => false })
    expect(await shareOrDownload('pins.csv', 'text/csv', 'x')).toBe('downloaded')
    expect(clicks).toEqual(['pins.csv'])
  })
})
