// @vitest-environment jsdom
/**
 * "Built-in layers" in the Layers panel (src/components/ReferenceLayers.tsx).
 * The public test site is built from the repo, which has no packs
 * (docs/built-in-layers.md): there the section must not be in the panel at
 * all, not even as a heading over an empty group.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import ReferenceLayers from '../src/components/ReferenceLayers'
import type { ReferenceGroupRow } from '../src/hooks/useReferenceLayers'
import { groupReferencePacks, groupState, ReferenceLibrary, type ReferencePack } from '../src/lib/reference-layers'

const PUBLIC = join(__dirname, '../public')

/** The panel section for these packs, all on, as the app renders it. */
function section(packs: ReferencePack[]): string {
  const groups: ReferenceGroupRow[] = groupReferencePacks(packs).map((group) => ({
    name: group.name,
    state: groupState(
      new Set(),
      group.packs.map((p) => p.id),
    ),
    count: group.packs.reduce((n, p) => n + (p.pins ?? 0), 0),
    packs: group.packs.map((pack) => ({ pack, on: true, count: pack.pins ?? null, failed: false })),
  }))
  const noop = () => {}
  return renderToStaticMarkup(
    createElement(ReferenceLayers, {
      groups,
      onToggleGroup: noop,
      onTogglePack: noop,
      onFocusPack: noop,
      onSharePack: noop,
    }),
  )
}

/** The packs of a build that has these index files, read from this checkout's public folder. */
async function packsOf(indexes: string[]): Promise<ReferencePack[]> {
  const fetch = (async (input: RequestInfo | URL) =>
    new Response(readFileSync(join(PUBLIC, String(input))))) as typeof globalThis.fetch
  const library = new ReferenceLibrary({ baseUrl: '/', indexes, fetch })
  const packs = await library.loadIndex()
  expect(library.problems).toEqual([])
  return packs
}

describe('the Built-in layers section of the Layers panel', () => {
  it('is not there at all in a build with no packs: the public test site', async () => {
    // What CI builds from the repo: the committed index and nothing else.
    const packs = await packsOf(['index.json'])
    expect(packs).toEqual([])
    expect(groupReferencePacks(packs)).toEqual([])
    expect(section(packs)).toBe('')
  })

  it('is not there in a build with no index file either', async () => {
    expect(section(await packsOf([]))).toBe('')
  })

  it('has its heading, a group row and the pin count once a build has a pack', async () => {
    const html = section(await packsOf(['index.json', 'sample/index.json']))
    expect(html).toContain('Built-in layers')
    expect(html).toContain('Medical centres')
    expect(html).toContain('aria-label="Show Medical centres"')
    expect(html).toMatch(/\b6\b/)
  })
})
