// What a daily data source is (docs/daily-fire-data.md §7, "Adding a source").
//
// One file per source in this folder (fires.ts, heat.ts)
// holds everything about it that both ends need: how to fetch it from its
// publisher, how to read what came back without trusting it, what counts as
// implausible, and what the phone keeps for earlier days. The daily job
// (scripts/feeds/) and the phone (./client.ts) call the same code, so a copy
// from the bucket and one fetched straight from the publisher are alike.
//
// Shared by the app and the job: no DOM, no Node, imports carry .ts.

/**
 * Fetch from a publisher, within limits set by whoever calls the source: a
 * time limit (the phone's, src/lib/net.ts, or the job's) and a cap on the
 * bytes read from one answer (the source's `maxBytes`). Both throw when they
 * can't, or when the server answered with an error. `what` names the request
 * in messages ("fire perimeters"). A source may call them as often as it
 * needs in one fetch (several files, several pages).
 */
export interface GetJson {
  /** The answer's JSON. */
  (url: string, what: string): Promise<unknown>
  /** The answer as text (CSV, say). */
  text: (url: string, what: string) => Promise<string>
}

/**
 * What the job hands a source: its fetchers, its publisher key if it has
 * `keyEnv`, and the run's time (the time its day file is dated by), for a
 * source whose data is dated itself (heat detections keep "since the start
 * of yesterday"). A source that isn't dated ignores it.
 */
export type FetchFor<D> = (get: GetJson, key?: string, now?: number) => Promise<D>

export interface FeedSource<D = unknown, H = unknown> {
  /** Folder in the bucket and key on the phone: a FEED_ID_RE id, e.g. `fires`. */
  id: string
  /** Plain words, for messages: "live fires". */
  name: string
  /** Who publishes it: "BC Wildfire Service". */
  publisher: string
  /**
   * The credit its licence asks for, as plain text: what a copy carries
   * unless `creditOf` says otherwise. The map shows its own HTML credit.
   */
  credit: string
  /** The credit of one copy, for a source whose copies can come from more than one publisher. */
  creditOf?: (data: D) => string
  /**
   * How the daily job fetches it from its publisher. Without it the job
   * skips the source.
   */
  fetchDirect?: FetchFor<D>
  /**
   * How a phone fetches it itself, when there is no bucket, the bucket
   * can't be reached, or its copy is over 3 hours old:
   *  - left out: as the job does (`fetchDirect`), unless it needs a key;
   *  - `false`: never ("job only": a publisher whose server sends no CORS
   *    headers, or that wants a key). With no bucket such a source is "not
   *    set up" on the phone, which is not a problem to report;
   *  - a function: the phone's own way, from another publisher, say.
   */
  phoneFetch?: false | ((get: GetJson) => Promise<D>)
  /**
   * For a source whose publisher wants a key: the name of the environment
   * variable (a repository secret) the job reads it from and hands to
   * fetchDirect. The phone never has it. The job never prints a URL, so a
   * key in one stays out of its log.
   */
  keyEnv?: string
  /**
   * Read data that came from anywhere (the publisher, the bucket, the
   * phone's own store) without trusting it: check its shape, keep only what
   * the app uses, and return it. Throws with the reason. Reading a copy
   * again must give it back unchanged.
   */
  parse: (raw: unknown) => D
  /**
   * Is a fresh copy believable next to the one before it? null if it is,
   * otherwise why not, in plain words. Used by the job (which then keeps the
   * earlier files and fails the run) and the phone (which keeps its copy).
   */
  implausible: (next: D, prev: { data: D; fetchedAt: number } | null, now: number) => string | null
  /**
   * Is a fresh copy the same data as today's file? Then the job leaves the
   * file as it is and only the index says it was checked, so phones fetch
   * nothing new. Default: the same JSON. For a source whose data carries
   * the time it was fetched (heat detections), the same data apart from that.
   */
  sameData?: (next: D, prev: D) => boolean
  /** What the phone keeps for each earlier day (fires: the perimeters only). */
  history: (data: D) => H
  /** Read a kept day's data back without trusting it (from the phone's store). Throws with the reason. */
  parseHistory: (raw: unknown) => H
  /**
   * The biggest day file the job writes or a phone takes, in bytes; also the
   * most a phone reads from any one answer. Sets maxFolderBytes's default.
   */
  maxBytes: number
  /**
   * The biggest answer one of the JOB's requests to the publisher may bring,
   * when the publisher's files are bigger than the day file made from them
   * (NASA's 7-day CSVs, say). Default: maxBytes. Never on a phone: a phone
   * reads at most maxBytes from any answer, whether it fetches the source
   * itself (phoneFetch, or fetchDirect when allowed) or a day file.
   */
  maxFetchBytes?: number
  /** The most `feeds/<id>/` may hold, every day and the index together. Default: (KEEP_DAYS + 1) × maxBytes. */
  maxFolderBytes?: number
  /**
   * How often the job fetches it, in minutes (the job runs hourly; a source
   * that isn't due is left as it is). A number, or a function of the time
   * for a source that wants more in fire season. Default: 60.
   */
  jobEveryMinutes?: number | ((now: number) => number)
}
