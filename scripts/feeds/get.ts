// The daily job's way of fetching from a publisher: a time limit, a cap on
// the bytes read from one answer (the source's `maxFetchBytes`, or its
// `maxBytes`), and errors that
// name the request but never its URL (a publisher's key can be in one;
// docs/daily-fire-data.md §3). JSON or text (CSV).

import type { GetJson } from '../../src/lib/feeds/source.ts'

export interface GetOptions {
  /** Whole request, answer included. */
  timeoutMs?: number
  /** Most bytes read from one answer. */
  maxBytes?: number
  fetchImpl?: typeof fetch
}

export function nodeGetJson({ timeoutMs = 90_000, maxBytes = 60 * 1024 * 1024, fetchImpl = fetch }: GetOptions = {}): GetJson {
  const text = async (url: string, what: string): Promise<string> => {
    let res: Response
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json, text/csv, text/plain' } })
    } catch (err) {
      const name = (err as Error)?.name
      throw new Error(`${what}: ${name === 'TimeoutError' || name === 'AbortError' ? `no answer in ${timeoutMs / 1000} s` : 'no connection'}`)
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {})
      throw new Error(`${what}: the server answered ${res.status}`)
    }
    const declared = Number(res.headers.get('content-length') ?? NaN)
    if (declared > maxBytes) {
      void res.body?.cancel().catch(() => {})
      throw new Error(`${what}: the answer is ${declared} bytes, over the ${maxBytes} this job reads`)
    }
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = res.body?.getReader()
    if (!reader) throw new Error(`${what}: empty answer`)
    for (;;) {
      let step: Awaited<ReturnType<typeof reader.read>>
      try {
        step = await reader.read()
      } catch {
        throw new Error(`${what}: the answer stopped part way`)
      }
      if (step.done) break
      total += step.value.byteLength
      if (total > maxBytes) {
        void reader.cancel().catch(() => {})
        throw new Error(`${what}: the answer passed the ${maxBytes} bytes this job reads`)
      }
      chunks.push(step.value)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const json = async (url: string, what: string): Promise<unknown> => {
    const body = await text(url, what)
    try {
      return JSON.parse(body)
    } catch {
      throw new Error(`${what}: the answer isn't JSON`)
    }
  }
  return Object.assign(json, { text })
}
