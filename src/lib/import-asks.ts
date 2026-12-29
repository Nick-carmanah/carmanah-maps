/**
 * The import's asks about sharing what it brought with the crew
 * (session.importAsk, docs/crew-app-handoff.md §16.9 "Brought in"), one at
 * a time:
 *
 *  - all the files of one pick (or one drop, or one hand-over of several)
 *    are asked about together, once, when the last of them is in;
 *  - a link, a QR code or a `?kml=` link is asked about on its own;
 *  - one that comes while another is open waits its turn, and an open ask
 *    never changes: what its Share sends is what it showed.
 *
 * No sharing code here (the website's build has none): the session is asked
 * for through `session()`, which answers null where there is no sharing.
 */
import type { UserFeature } from './features'
import type { ImportAsk } from './crew/session'

interface Asker {
  importAsk(features: readonly UserFeature[]): Promise<ImportAsk | null>
  /** An ask that waited its turn, counted again as it comes to the front; null when nothing of it is left. */
  importAskAgain(ask: ImportAsk): Promise<ImportAsk | null>
  /** How many marks went unasked about because the crew app didn't answer. */
  importAskMissed(features: readonly UserFeature[]): number
  /** The same, for an ask that waited its turn and came to the front with no answer. */
  importAskMissedFor(ask: ImportAsk): number
}

/** An ask waiting or shown, and its number (the sheet's key). */
export interface QueuedAsk {
  n: number
  ask: ImportAsk
}

export class ImportAsks {
  private queue: QueuedAsk[] = []
  /** Asks that waited their turn and haven't been counted again yet (not shown until they are). */
  private readonly waiting = new Set<QueuedAsk>()
  private n = 0
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly session: () => Promise<Asker | null>,
    /** Marks went unasked about because the crew app didn't answer: say so (crew/words.ts unaskedWords). */
    private readonly onMissed: (n: number) => void = () => {},
  ) {}

  /** Ask about what one import brought: once, after any ask open now; nothing when there is nothing to ask. */
  async about(features: readonly UserFeature[]): Promise<void> {
    if (!features.length) return
    let ask: ImportAsk | null = null
    let missed = 0
    try {
      const s = await this.session()
      ask = s ? await s.importAsk(features) : null
      if (s && !ask) missed = s.importAskMissed(features)
    } catch {
      return
    }
    if (missed) this.onMissed(missed)
    if (!ask) return
    const queued = { n: ++this.n, ask }
    // One behind another waits its turn, and is counted again when it gets there.
    if (this.queue.length) this.waiting.add(queued)
    this.queue = [...this.queue, queued]
    this.emit()
  }

  /** The files of one pick: what each brings is gathered, and asked about once, when the pick is done. */
  pick(): { add(features: readonly UserFeature[]): void; done(): Promise<void> } {
    const all: UserFeature[] = []
    return {
      add: (features) => void all.push(...features),
      done: () => this.about(all),
    }
  }

  /** The ask shown now, or null. The same object until it is answered; one that waited shows once counted again. */
  readonly current = (): QueuedAsk | null => {
    const head = this.queue[0]
    return head && !this.waiting.has(head) ? head : null
  }

  /** This ask was answered or closed: it goes, and the next one is counted again, then shows (or goes, if nothing of it is left). */
  answered(n: number): void {
    const before = this.queue.length
    this.queue = this.queue.filter((q) => q.n !== n)
    if (this.queue.length === before) return
    this.emit()
    void this.toFront()
  }

  /** The ask now at the front, if it waited: counted again (shared or deleted meanwhile, they go). */
  private async toFront(): Promise<void> {
    const head = this.queue[0]
    if (!head || !this.waiting.has(head)) return
    let again: ImportAsk | null = null
    let missed = 0
    try {
      const s = await this.session()
      again = s ? await s.importAskAgain(head.ask) : null
      if (s && !again) missed = s.importAskMissedFor(head.ask)
    } catch {
      again = null
    }
    this.waiting.delete(head)
    if (!this.queue.includes(head)) return
    // Dropped for want of an answer from the crew app: said, as for an import with none.
    if (missed) this.onMissed(missed)
    if (!again) {
      this.queue = this.queue.filter((q) => q !== head)
      this.emit()
      return void this.toFront()
    }
    this.queue = this.queue.map((q) => (q === head ? { n: head.n, ask: again! } : q))
    this.emit()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
