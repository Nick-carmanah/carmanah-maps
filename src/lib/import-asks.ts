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
}

/** An ask waiting or shown, and its number (the sheet's key). */
export interface QueuedAsk {
  n: number
  ask: ImportAsk
}

export class ImportAsks {
  private queue: QueuedAsk[] = []
  private n = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly session: () => Promise<Asker | null>) {}

  /** Ask about what one import brought: once, after any ask open now; nothing when there is nothing to ask. */
  async about(features: readonly UserFeature[]): Promise<void> {
    if (!features.length) return
    let ask: ImportAsk | null = null
    try {
      const s = await this.session()
      ask = s ? await s.importAsk(features) : null
    } catch {
      return
    }
    if (!ask) return
    this.queue = [...this.queue, { n: ++this.n, ask }]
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

  /** The ask shown now, or null. The same object until it is answered. */
  readonly current = (): QueuedAsk | null => this.queue[0] ?? null

  /** This ask was answered or closed: it goes, and the next one shows. */
  answered(n: number): void {
    const before = this.queue.length
    this.queue = this.queue.filter((q) => q.n !== n)
    if (this.queue.length !== before) this.emit()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
