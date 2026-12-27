import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LngLatBoundsLike, Map as MlMap } from 'maplibre-gl'
import { shareOrDownload } from '../lib/export'
import { boundsOfPositions } from '../lib/geo'
import {
  groupReferencePacks,
  groupState,
  loadReferenceOff,
  referenceLibrary,
  referencePackId,
  saveReferenceOff,
  toggleGroupOff,
  togglePackOff,
  type GroupState,
  type ReferenceFeature,
  type ReferencePack,
} from '../lib/reference-layers'
import { drawReferenceWhenReady, removeReference } from '../map/reference-layers'
import { lowerFirst, plainError } from '../lib/plain-errors'

/** One pack's row in the Layers panel. */
export interface ReferencePackRow {
  pack: ReferencePack
  on: boolean
  /** Pins in the pack: counted once it's loaded, else the index's figure, else unknown. */
  count: number | null
  /** Switched on, but its file couldn't be read. */
  failed: boolean
}

/** One group's master row, with its packs. */
export interface ReferenceGroupRow {
  name: string
  state: GroupState
  /** Pins in the whole group (packs whose count isn't known yet left out). */
  count: number
  packs: ReferencePackRow[]
}

const KML_MIME = 'application/vnd.google-earth.kml+xml'

/**
 * Built-in (reference) layers for the app (src/lib/reference-layers.ts): the
 * list of packs, which ones this person has on (saved with their other
 * settings; on unless switched off), the pins of the packs that are on
 * (each pack is fetched and parsed the first time it's on), and those pins
 * on the map, on their own source and layers (src/map/reference-layers.ts).
 *
 * Nothing here touches My Data: the pins stay in this hook's memory.
 */
export function useReferenceLayers(map: MlMap | null, notify: (message: string, isError?: boolean) => void) {
  const library = useMemo(referenceLibrary, [])
  const [packs, setPacks] = useState<ReferencePack[]>([])
  const [off, setOff] = useState<Set<string>>(loadReferenceOff)
  const offRef = useRef(off)
  offRef.current = off
  const [loaded, setLoaded] = useState<ReadonlyMap<string, ReferenceFeature[]>>(new Map())
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const loading = useRef(new Set<string>())
  const live = useRef(true)
  const warned = useRef(new Set<string>())

  const readIndex = useCallback(() => {
    void library.loadIndex().then((list) => {
      if (!live.current) return
      // Each problem is said once, however often the index is read again.
      for (const problem of library.problems) {
        if (warned.current.has(problem)) continue
        warned.current.add(problem)
        console.warn(`[built-in layers] ${problem}`)
      }
      setPacks(list)
    })
  }, [library])

  useEffect(() => {
    live.current = true
    readIndex()
    return () => {
      live.current = false
    }
  }, [readIndex])

  /**
   * Try again for whatever couldn't be read: an index file (without it the
   * packs it lists are missing from the panel and the map) and packs that
   * are on but failed to load. Does nothing when nothing is missing, and the
   * library spaces out reads of a missing index, so this is safe to call
   * often. The page can stay open for days; a reload must never be the fix.
   */
  const retry = useCallback(() => {
    if (library.indexIncomplete) readIndex()
    setFailed((prev) => (prev.size ? new Set() : prev))
  }, [library, readIndex])

  // …when the page comes back into view, and when the phone finds signal
  // again. The Layers panel does the same each time it opens.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') retry()
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('online', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener('online', again)
    }
  }, [retry])

  // Each pack is read the first time it's on.
  useEffect(() => {
    for (const pack of packs) {
      if (off.has(pack.id) || loaded.has(pack.id) || failed.has(pack.id) || loading.current.has(pack.id)) continue
      loading.current.add(pack.id)
      library
        .loadPack(pack)
        .then(
          (features) => setLoaded((prev) => new Map(prev).set(pack.id, features)),
          (err: unknown) => {
            console.warn(`[built-in layers] ${pack.id}: ${(err as Error).message}`)
            setFailed((prev) => new Set(prev).add(pack.id))
          },
        )
        .finally(() => loading.current.delete(pack.id))
    }
  }, [packs, off, loaded, failed, library])

  /** The pins on the map: every loaded pack that's on. */
  const visible = useMemo(
    () => packs.filter((p) => !off.has(p.id)).flatMap((p) => loaded.get(p.id) ?? []),
    [packs, off, loaded],
  )

  // On the map now, or as soon as the map has My Data's layers to put them under.
  useEffect(() => {
    if (!map) return
    return drawReferenceWhenReady(map, visible)
  }, [map, visible])
  useEffect(() => {
    if (!map) return
    return () => removeReference(map)
  }, [map])

  const apply = useCallback((next: Set<string>) => {
    offRef.current = next
    setOff(next)
    saveReferenceOff(next)
    // Switching something is also a way to try again for a pack that didn't load.
    setFailed((prev) => (prev.size ? new Set() : prev))
  }, [])

  const togglePack = useCallback((packId: string) => apply(togglePackOff(offRef.current, packId)), [apply])

  const groups = useMemo(
    (): ReferenceGroupRow[] =>
      groupReferencePacks(packs).map((group) => {
        const rows = group.packs.map(
          (pack): ReferencePackRow => ({
            pack,
            on: !off.has(pack.id),
            count: loaded.get(pack.id)?.length ?? pack.pins ?? null,
            failed: !off.has(pack.id) && failed.has(pack.id),
          }),
        )
        return {
          name: group.name,
          state: groupState(
            off,
            group.packs.map((p) => p.id),
          ),
          count: rows.reduce((n, r) => n + (r.count ?? 0), 0),
          packs: rows,
        }
      }),
    [packs, off, loaded, failed],
  )

  const toggleGroup = useCallback(
    (name: string) => {
      const ids = packs.filter((p) => p.group === name).map((p) => p.id)
      apply(toggleGroupOff(offRef.current, ids))
    },
    [packs, apply],
  )

  /** A built-in pin by id (from a map tap), if it's on the map: its pack is on and loaded. */
  const feature = useCallback(
    (id: string | null): ReferenceFeature | undefined => {
      const packId = id ? referencePackId(id) : null
      return packId && !off.has(packId) ? loaded.get(packId)?.find((f) => f.id === id) : undefined
    },
    [loaded, off],
  )

  const pack = useCallback((packId: string) => packs.find((p) => p.id === packId), [packs])

  /** Where a pack's pins are, to fit the map to it. Null until it's loaded. */
  const bounds = useCallback(
    (packId: string): LngLatBoundsLike | null =>
      boundsOfPositions((loaded.get(packId) ?? []).map((f) => f.coordinates)),
    [loaded],
  )

  /** Hand the pack's original file, unchanged, to the share sheet (or download it). */
  const share = useCallback(
    async (p: ReferencePack) => {
      try {
        const how = await shareOrDownload(p.file, KML_MIME, await library.fetchFile(p))
        if (how !== 'cancelled') notify(how === 'shared' ? `Shared ${p.title}` : `Downloaded ${p.file}`)
      } catch (err) {
        notify(`Could not share ${p.title}: ${lowerFirst(plainError(err))}`, true)
      }
    },
    [library, notify],
  )

  return { groups, togglePack, toggleGroup, feature, pack, bounds, share, retry }
}

export type ReferenceLayers = ReturnType<typeof useReferenceLayers>
