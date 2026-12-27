// Every daily data source, by id. The daily job (scripts/feeds/daily.ts)
// runs each one; the app reads them through ./client.ts. Adding a source:
// write `<id>.ts` beside this file (./source.ts says what it gives) and list
// it here (docs/daily-fire-data.md §7).
//
// Shared by the app and the job: no DOM, no Node, imports carry .ts.

import { firesSource } from './fires.ts'
import { heatSource } from './heat.ts'
import type { FeedSource } from './source.ts'

export const FEED_SOURCES: Record<string, FeedSource<unknown, unknown>> = {
  fires: firesSource as FeedSource<unknown, unknown>,
  heat: heatSource as FeedSource<unknown, unknown>,
}
