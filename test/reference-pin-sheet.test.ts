// @vitest-environment jsdom
/**
 * A built-in pin's details (src/components/ReferencePinSheet.tsx): the pin
 * sheet's read view (docs/pin-sheet.md), with nothing that edits. Phone
 * numbers are links that call; "Copy to my layers" sits beside Navigate in
 * the row that stays in view; the "Built-in layer … confirm before relying
 * on it" line is under it, always in view.
 *
 * Drawn as the app first draws it (server rendering: no browser needed).
 * What a tap does is checked by hand in a browser. The details checked one by
 * one are the synthetic sample pack's (invented places, 555 numbers); the
 * five medical centre packs are drawn too, for what every pin must have.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import ReferencePinSheet from '../src/components/ReferencePinSheet'
import { ReferenceLibrary, type ReferenceFeature, type ReferencePack } from '../src/lib/reference-layers'

// The real hook subscribes to the settings store, which React's server
// renderer can't do; the settings themselves are the real ones.
vi.mock('../src/hooks/useUnitSettings', async () => {
  const { getUnitSettings } = await import('../src/lib/units')
  return { useUnitSettings: () => getUnitSettings() }
})

const REFERENCE = join(import.meta.dirname, '../public/reference')
const NOTICE = 'Built-in layer · information as of October 2024 · confirm before relying on it'

/** The packs an index lists, with their pins, read from the repo's files by the app's own loader. */
async function packsOf(index: string): Promise<Array<{ pack: ReferencePack; pins: ReferenceFeature[] }>> {
  const library = new ReferenceLibrary({
    baseUrl: '/',
    indexes: [index],
    fetch: (async (input: RequestInfo | URL) =>
      new Response(readFileSync(join(REFERENCE, decodeURIComponent(String(input).replace('/reference/', '')))))) as typeof fetch,
  })
  const packs = await library.loadIndex()
  expect(library.problems).toEqual([])
  return Promise.all(packs.map(async (pack) => ({ pack, pins: await library.loadPack(pack) })))
}

const nothing = () => {}
const draw = (feature: ReferenceFeature, pack: ReferencePack | undefined) =>
  renderToStaticMarkup(
    createElement(ReferencePinSheet, { feature, pack, onNavigate: nothing, onCopy: nothing, onClose: nothing }),
  )

const text = (html: string) => html.replace(/<[^>]+>/g, '')
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]))
const links = (html: string) => [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1])
const fields = (html: string) => [...html.matchAll(/<dt>(.*?)<\/dt>/g)].map((m) => m[1])
/** The buttons in the row that stays in view under the scrolling part. */
const pinned = (html: string) => {
  const from = html.indexOf('<div class="sheet-row read-actions">')
  const to = html.indexOf('<div class="read-footer">')
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return buttons(html.slice(from, to))
}

describe('a built-in pin’s details', () => {
  it('opens in the read view: name, note, and nothing that edits', async () => {
    const [{ pack, pins }] = await packsOf('sample/index.json')
    const html = draw(pins[4], { ...pack, asOf: '2024-10' })
    expect(html).toContain('<h2 class="read-name">Osprey Ridge Regional Hospital</h2>')
    expect(text(html)).toContain('Helipad on roof, 15 m x 15 m, lit.')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<textarea')
    expect(html).not.toContain('<select')
    const shown = buttons(html)
    expect(shown).not.toContain('✎ Edit')
    expect(shown.filter((b) => /delete|edit/i.test(b))).toEqual([])
    expect(shown).toContain('Close')
  })

  it('makes the phone numbers in the note links that call', async () => {
    const [{ pack, pins }] = await packsOf('sample/index.json')
    expect(links(draw(pins[4], pack))).toEqual(['tel:+12505550136', 'tel:+12505550137'])
    // Written with spaces, and after "ER", too.
    expect(links(draw(pins[0], pack))).toEqual(['tel:+12505550101', 'tel:+12505550102'])
  })

  it('lists the fields worth reading: not Avenza’s place id, nor the place search’s type', async () => {
    const [{ pack, pins }] = await packsOf('sample/index.json')
    // The pin goes to the sheet whole: the read view needs its PlaceId to know the Type is the place search's.
    expect(pins[4].attributes?.map((a) => a.k)).toEqual(expect.arrayContaining(['Type', 'Address', 'PlaceId']))
    const html = draw(pins[4], pack)
    expect(fields(html)).toEqual(['Address'])
    expect(html).toContain('100 Sample Street, Osprey Ridge, British Columbia, V0X 0X0')
    expect(html).not.toContain('100000001')
    // A pin with no fields has no list at all.
    expect(fields(draw(pins[0], pack))).toEqual([])
  })

  it('keeps Navigate and “Copy to my layers” in the row that stays in view, with the notice under it', async () => {
    const [{ pack, pins }] = await packsOf('sample/index.json')
    const html = draw(pins[4], { ...pack, asOf: '2024-10' })
    expect(pinned(html)).toEqual(['🧭 Navigate', 'Copy to my layers'])
    // The notice is the sheet's last child, outside the part that scrolls.
    expect(html.endsWith(`<div class="read-footer">${NOTICE}</div></div>`)).toBe(true)
    expect(html.indexOf('<div class="sheet-scroll">')).toBeLessThan(html.indexOf('<div class="sheet-row read-actions">'))
  })

  it('says only what it knows when a pack has no date, or the pack is gone', async () => {
    const [{ pack, pins }] = await packsOf('sample/index.json')
    expect(draw(pins[0], { ...pack, asOf: undefined })).toContain(
      '<div class="read-footer">Built-in layer · confirm before relying on it</div>',
    )
    expect(draw(pins[0], undefined)).toContain('<div class="read-footer">Built-in layer · confirm before relying on it</div>')
  })
})

describe('every pin of the medical centre packs', () => {
  it('opens read-only, with the notice, Navigate and “Copy to my layers”, and never Avenza’s bookkeeping', async () => {
    const packs = await packsOf('index.json')
    expect(packs.flatMap((p) => p.pins)).toHaveLength(92)
    let calls = 0
    for (const { pack, pins } of packs) {
      for (const pin of pins) {
        const html = draw(pin, pack)
        const what = `${pack.id} ${pin.id}`
        expect(html.includes('<input') || html.includes('<textarea') || html.includes('<select'), what).toBe(false)
        expect(buttons(html).filter((b) => /delete|edit/i.test(b)), what).toEqual([])
        expect(pinned(html), what).toEqual(['🧭 Navigate', 'Copy to my layers'])
        expect(html.endsWith(`<div class="read-footer">${NOTICE}</div></div>`), what).toBe(true)
        expect(fields(html), what).not.toContain('PlaceId')
        if (pin.attributes?.some((a) => a.k === 'PlaceId' && a.v.trim())) expect(fields(html), what).not.toContain('Type')
        for (const href of links(html)) expect(href, what).toMatch(/^tel:\+?\d[\d,;]*$/)
        calls += links(html).length
      }
    }
    // The lists are mostly phone numbers: nearly every pin has at least one to call.
    expect(calls).toBeGreaterThan(92)
  })
})
