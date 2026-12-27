// What a daily data source is (docs/daily-fire-data.md §7, "Adding a source").
//
// One file per source in this folder (fires.ts, and later heat detections)
// holds everything about it that both ends need: how to fetch it from its
// publisher, how to read what came back without trusting it, what counts as
// implausible, and what the phone keeps for earlier days. The daily job
// (scripts/feeds/) and the phone (./client.ts) call the same code, so a copy
// from the bucket and one fetched straight from the publisher are alike.
//
// Shared by the app and the job: no DOM, no Node, imports carry .ts.

/**
 * Fetch a URL and parse its JSON, within limits set by whoever calls the
 * source: the phone's time limit (src/lib/net.ts) or the job's, and a cap on
 * the bytes read. Throws when it can't, or when the server answered with an
 * error. `what` names the request in messages ("fire perimeters").
 */
export type GetJson = (url: string, what: string) => Promise<unknown>

export interface FeedSource<D = unknown, H = unknown> {
  /** Folder in the bucket and key on the phone: a FEED_ID_RE id, e.g. `fires`. */
  id: string
  /** Plain words, for messages: "live fires". */
  name: string
  /** Who publishes it: "BC Wildfire Service". */
  publisher: string
  /** The credit its licence asks for, as plain text (the map shows its own HTML credit). */
  credit: string
  /**
   * Fetch it from the publisher. Both the job and the phone call this; the
   * phone does when there is no bucket, or the bucket's copy is old.
   * Leave it out for a source the phone can't fetch itself (one that needs
   * a key): the phone then gets it from the bucket only.
   */
  fetchDirect?: (get: GetJson, key?: string) => Promise<D>
  /**
   * For a source whose publisher wants a key: the name of the environment
   * variable (a repository secret) the job reads it from and hands to
   * fetchDirect. The phone never has it, so such a source reaches phones
   * through the bucket only. The job never prints a URL, so a key in one
   * stays out of its log.
   */
  keyEnv?: string
  /**
   * Read data that came from anywhere (the publisher, the bucket, the
   * phone's own store) without trusting it: check its shape, keep only what
   * the app uses, and return it. Throws with the reason.
   */
  parse: (raw: unknown) => D
  /**
   * Is a fresh copy believable next to the one before it? null if it is,
   * otherwise why not, in plain words. Used by the job (which then keeps the
   * earlier files and fails the run) and the phone (which keeps its copy).
   */
  implausible: (next: D, prev: { data: D; fetchedAt: number } | null, now: number) => string | null
  /** What the phone keeps for each earlier day (fires: the perimeters only). */
  history: (data: D) => H
  /** Read a kept day's data back without trusting it (from the phone's store). Throws with the reason. */
  parseHistory: (raw: unknown) => H
  /** The biggest day file the job writes or the phone accepts, in bytes. */
  maxBytes: number
}
