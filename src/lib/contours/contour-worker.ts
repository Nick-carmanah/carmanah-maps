import { ContourEngine, type ToEngine } from './engine'

/**
 * The contour lines' worker: engine.ts behind a worker's messages, so that
 * opening terrain tiles and tracing lines happens off the page's own thread.
 * Started by client.ts the first time the Contour lines switch needs a tile,
 * and stopped when it is switched off.
 */

/** What a worker's `self` gives that this uses (the project's types are the page's). */
interface WorkerScope {
  postMessage(message: unknown, transfer: Transferable[]): void
  onmessage: ((e: MessageEvent<ToEngine>) => void) | null
}
const scope = self as unknown as WorkerScope

// A turn of its own with no wait: a timer would be held to 4 ms after a few in a row.
const turns = new MessageChannel()
const waiting: (() => void)[] = []
turns.port1.onmessage = () => waiting.shift()?.()

const engine = new ContourEngine(
  (message, transfer) => scope.postMessage(message, transfer),
  (run) => {
    waiting.push(run)
    turns.port2.postMessage(0)
  },
)

scope.onmessage = (e) => engine.handle(e.data)
