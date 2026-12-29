// @vitest-environment jsdom
/**
 * useCrew().whenReady() (what an import at launch waits on before it asks):
 * under React's Strict Mode, which runs each effect twice in development,
 * the first, discarded run must never answer "no sharing" for the live one.
 * PR #50's review: on the reviewed head the discarded run resolved it null.
 *
 * The sharing code's loader and the hand-off check are stubbed; the session
 * is the real one, against the stand-in.
 */
import 'fake-indexeddb/auto'
import { act, createElement, StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { createCrewStandin } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../src/lib/crew/wanted', () => ({ crewShareWanted: () => true }))
vi.mock('../src/lib/crew/page', async (original) => {
  const page = await original<typeof import('../src/lib/crew/page')>()
  return {
    ...page,
    crewBridge: async () => {
      const target = new EventTarget()
      return wrapBridge(createCrewStandin({ target }).bridge, target)
    },
  }
})

describe('whenReady() under Strict Mode', () => {
  it('answers with the live session, never null from the discarded first run', async () => {
    const { useCrew } = await import('../src/hooks/useCrew')
    const answers: unknown[] = []
    function Probe() {
      const crew = useCrew(null)
      useEffect(() => {
        void crew.whenReady().then((s) => answers.push(s))
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      return null
    }
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))))
    await act(async () => {
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0), { timeout: 3000 })
    })
    expect(answers.every((s) => s !== null)).toBe(true)
    await act(async () => root.unmount())
    host.remove()
  })
})
