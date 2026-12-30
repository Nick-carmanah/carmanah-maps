// @vitest-environment jsdom
/**
 * A short `?kml=` address naming one of the page's own files (the README's
 * `?kml=test-fire.kml`) is the website's alone: where the importer reads the
 * build it is in (src/lib/embedded.ts), the crew app's build refuses it
 * before anything is asked, and the website fetches it from its own folder.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('../src/lib/embedded')
  vi.resetModules()
  vi.unstubAllGlobals()
})

async function importerIn(build: 'crew app' | 'website') {
  vi.resetModules()
  vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: build === 'crew app' }))
  const fetched: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fetched.push(String(input))
    return new Response('<kml xmlns="http://www.opengis.net/kml/2.2"/>')
  }))
  const { fetchFileFromUrl } = await import('../src/lib/importers')
  return { fetchFileFromUrl, fetched }
}

describe("a ?kml= link naming one of the page's own files", () => {
  it("is refused in the crew app's build, and never asked for", async () => {
    const { fetchFileFromUrl, fetched } = await importerIn('crew app')
    await expect(fetchFileFromUrl('test-fire.kml')).rejects.toThrow("That isn't a web link")
    await expect(fetchFileFromUrl('/maps/precache-manifest.json')).rejects.toThrow("That isn't a web link")
    expect(fetched).toEqual([])
  })

  it("is fetched from the website's own folder in the website's build", async () => {
    const { fetchFileFromUrl, fetched } = await importerIn('website')
    const file = await fetchFileFromUrl('test-fire.kml')
    expect(file.name).toBe('test-fire.kml')
    expect(fetched).toEqual([new URL('/test-fire.kml', location.href).href])
  })
})
