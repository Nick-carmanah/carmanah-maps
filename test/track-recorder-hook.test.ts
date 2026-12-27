// @vitest-environment jsdom
/**
 * The recorder alone (src/hooks/useTrackRecorder.ts), with the look for an
 * unfinished track held in the test's hands: a tap on Track while the look
 * is still on, when the look then fails, looks again and offers the track it
 * finds instead of starting over it. Invented positions.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { addFix, newLiveTrack } from '../src/lib/track'
import type { RestoredTrack } from '../src/lib/track-journal'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const looks = vi.hoisted(() => ({ calls: [] as { resolve: (r: unknown) => void; reject: (e: unknown) => void }[] }))
vi.mock('../src/lib/track-journal', async (original) => ({
  ...(await original<typeof import('../src/lib/track-journal')>()),
  loadJournal: () => new Promise((resolve, reject) => looks.calls.push({ resolve, reject })),
}))

const { useTrackRecorder } = await import('../src/hooks/useTrackRecorder')
const journal = await import('../src/lib/track-journal')

/** A track of `n` fixes, as a start would read it back. */
function found(n: number): RestoredTrack {
  const t = newLiveTrack()
  for (let i = 0; i < n; i++) addFix(t, { position: [-120.25, 50.5 + i * 0.0001], time: 1_800_000_000_000 + i * 1000 })
  const records = journal.journalRecords({ phase: 'recording', points: t.points, starts: t.starts, recordedMs: 9000, startedAt: 1 }, 0, 2, { id: 'r1', writer: 'w1' })
  return journal.readRecording(records[journal.recordKey('r1')], [records[journal.pageKey('r1', 0)]])!
}

describe('Track tapped while looking for an unfinished track', () => {
  it('the look fails: it looks again, and offers the track found instead of starting a new one', async () => {
    let api!: ReturnType<typeof useTrackRecorder>
    const notes: string[] = []
    function Harness() {
      api = useTrackRecorder((m) => void notes.push(m))
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    expect(looks.calls).toHaveLength(1)
    // Tapped while the look is still on.
    await act(async () => api.start())
    expect(api.phase).toBe('idle')
    // The look fails: it looks again...
    await act(async () => looks.calls[0].reject(new Error('refused')))
    expect(looks.calls).toHaveLength(2)
    // ...and this time finds the track: offered, not started over.
    await act(async () => looks.calls[1].resolve(found(6)))
    expect(api.phase).toBe('paused')
    expect(api.recovered).toBe(true)
    expect(api.points).toHaveLength(6)
    expect(notes.join(' ')).toContain("wasn't finished")
    await act(async () => root.unmount())
  })
})
