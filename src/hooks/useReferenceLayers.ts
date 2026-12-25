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
import { drawReference, removeReference } from '../map/reference-layers'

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

  useEffect(() => {
    let live = true
    void library.loadIndex().then((list) => {
      if (!live) return
      for (const problem of library.problems) console.warn(`[built-in layers] ${problem}`)
      setPacks(list)
    })
    return () => {
      live = false
    }
  }, [library])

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

  useEffect(() => {
    if (!map) return
    if (drawReference(map, visible)) return
    // Style still loading: draw once it's there.
    const retry = () => drawReference(map, visible)
    map.once('load', retry)
    return () => {
      map.off('load', retry)
    }
  }, [map, visible])
  useEffect(() => {
    if (!map) return
    return () => removeReference(map)
  }, [map])

  const apply = useCallback((next: Set<string>) => {
    offRef.current = next
    setOff(next)
    saveReferenceOff(next)
    // Switching something on again is the way to retry a pack that didn't load.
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
        notify(`Could not share ${p.title}: ${(err as Error).message}`, true)
      }
    },
    [library, notify],
  )

  return { groups, togglePack, toggleGroup, feature, pack, bounds, share }
}

export type ReferenceLayers = ReturnType<typeof useReferenceLayers>
