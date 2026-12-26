import type { Map as MlMap } from 'maplibre-gl'
import { nwcgIconUrl } from '../lib/nwcg'
import { getIcon } from '../lib/store'
import { ICON_PREFIX, isFieldSymbol, isImportedIcon, nwcgSymbol } from '../lib/symbol-set'
import { MAP_SYMBOL_SCALE, renderSymbolImage } from '../lib/symbol-set/draw'

/**
 * Pin symbols as map images, for the map on screen (MapView) and the hidden
 * one that draws "Send this area as a map" (print-render), so both show the
 * same picture at the same size.
 *
 * A pin with a symbol is drawn by a layer whose icon is the image
 * `sym-<key>`. Nothing is registered up front: the map asks for an image the
 * first time a pin needs it (`styleimagemissing`), so only the symbols in
 * use are ever drawn. A field symbol is drawn there and then; an NWCG icon
 * (an app file) and an imported icon (the icons store) arrive a moment later.
 *
 * A pin is never left without a picture. If its symbol's image can't be made
 * (a stored icon that is gone or unreadable, an app file that didn't load),
 * a plain grey pin takes its place: wrong colour, but on the map, with its
 * name, and it still opens.
 *
 * The grey pin is a stand-in, not the answer: this module remembers which
 * images are stand-ins, and a later try that gets the real picture puts it
 * in the stand-in's place. On the map on screen the tries are made here
 * (`serveSymbolImages`); the printed map tries twice and then says which
 * symbols it could not draw (print-render).
 */
export const SYMBOL_IMAGE_PREFIX = 'sym-'

/** Longest side of an imported icon on the map, in CSS pixels, whatever size it was saved at. */
const IMPORTED_ICON_PX = 28
/** NWCG icons are 64 px files, drawn at 32. */
const NWCG_PIXEL_RATIO = 2

/** The image id the pin layers ask for. */
export const symbolImageId = (key: string) => SYMBOL_IMAGE_PREFIX + key

/**
 * How putting a symbol's picture on the map went.
 *
 * - `drawn`: the picture is on the map.
 * - `failed`: it could not be loaded this time. The stand-in shows; a later
 *   try may get it.
 * - `none`: there is no picture for this key (a key the app doesn't know, a
 *   stored icon that is gone). The stand-in shows; trying again won't help.
 */
export type SymbolImageOutcome = 'drawn' | 'failed' | 'none'

type RawImage = { width: number; height: number; data: Uint8ClampedArray }

let standInPixels: RawImage | undefined

/**
 * The stand-in for a picture that can't be made: a plain grey pin with a dark
 * edge, the size of the plain pins' dot. Made from numbers alone, so it needs
 * no canvas and can't itself fail.
 */
export function standInImage(): RawImage {
  if (standInPixels) return standInPixels
  const scale = MAP_SYMBOL_SCALE
  const side = 20 * scale
  const centre = side / 2
  const edgeAt = 9 * scale
  const fillTo = 7 * scale
  const fill = [0x9c, 0xa3, 0xaf]
  const edge = [0x1a, 0x1a, 0x1a]
  const within = (radius: number, distance: number) => Math.min(1, Math.max(0, radius - distance + 0.5))
  const data = new Uint8ClampedArray(side * side * 4)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const distance = Math.hypot(x + 0.5 - centre, y + 0.5 - centre)
      const cover = within(edgeAt, distance)
      if (cover === 0) continue
      const inFill = within(fillTo, distance)
      const i = (y * side + x) * 4
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(edge[c] + (fill[c] - edge[c]) * inFill)
      data[i + 3] = Math.round(cover * 255)
    }
  }
  standInPixels = { width: side, height: side, data }
  return standInPixels
}

/** What this module knows about one map's symbol images. */
interface MapPictures {
  /** Keys whose image is the stand-in for now. */
  standIns: Set<string>
  /** Pictures being fetched, so two requests for one key share one try. */
  loading: Map<string, Promise<SymbolImageOutcome>>
}

const PICTURES = new WeakMap<MlMap, MapPictures>()

function picturesOf(map: MlMap): MapPictures {
  let pictures = PICTURES.get(map)
  if (!pictures) {
    pictures = { standIns: new Set(), loading: new Map() }
    PICTURES.set(map, pictures)
  }
  return pictures
}

/** Is the picture this map shows for a key the grey stand-in? */
export function isStandIn(map: MlMap, key: string): boolean {
  return !!PICTURES.get(map)?.standIns.has(key) && map.hasImage(symbolImageId(key))
}

type Picture = { data: Parameters<MlMap['addImage']>[1]; pixelRatio: number }

/** Put a real picture on the map, in the stand-in's place if one is there. */
function put(map: MlMap, pictures: MapPictures, key: string, picture: Picture): void {
  const id = symbolImageId(key)
  if (map.hasImage(id)) {
    // Someone else already put the real picture there.
    if (!pictures.standIns.has(key)) return
    // (updateImage would need the two to be the same size; they aren't.)
    map.removeImage(id)
  }
  map.addImage(id, picture.data, { pixelRatio: picture.pixelRatio })
  pictures.standIns.delete(key)
}

function putStandIn(map: MlMap, pictures: MapPictures, key: string): void {
  const id = symbolImageId(key)
  if (!map.hasImage(id)) map.addImage(id, standInImage(), { pixelRatio: MAP_SYMBOL_SCALE })
  pictures.standIns.add(key)
}

/** The picture for a key that has to be fetched. Null = there is none. Throws if it couldn't be read. */
async function fetchPicture(map: MlMap, key: string): Promise<Picture | null> {
  if (isImportedIcon(key)) {
    const asset = await getIcon(key.slice(ICON_PREFIX.length))
    if (!asset) return null
    const bitmap = await createImageBitmap(asset.blob)
    return { data: bitmap, pixelRatio: Math.max(1, Math.max(bitmap.width, bitmap.height) / IMPORTED_ICON_PX) }
  }
  const nwcg = nwcgSymbol(key)
  if (nwcg) {
    const image = await map.loadImage(nwcgIconUrl(nwcg.file))
    return { data: image.data, pixelRatio: NWCG_PIXEL_RATIO }
  }
  return null
}

async function fetchAndPut(map: MlMap, pictures: MapPictures, key: string): Promise<SymbolImageOutcome> {
  let picture: Picture | null = null
  let failed = false
  try {
    picture = await fetchPicture(map, key)
  } catch {
    failed = true
  }
  try {
    if (picture) {
      put(map, pictures, key, picture)
      return 'drawn'
    }
    putStandIn(map, pictures, key)
    return failed ? 'failed' : 'none'
  } catch {
    // The map was removed while the picture was on its way, or can't take
    // images: there is nothing to put it on.
    return 'failed'
  }
}

/**
 * Put the picture for one symbol key on the map as `sym-<key>`, if it isn't
 * there, or if what is there is the stand-in from a try that failed. A field
 * symbol is added before this returns its promise (so a `styleimagemissing`
 * handler that calls it draws the pin in the same frame); the others when
 * their picture has loaded. Never throws and never rejects: the promise says
 * how it went.
 */
export function addSymbolImage(map: MlMap, key: string): Promise<SymbolImageOutcome> {
  if (typeof key !== 'string' || !key) return Promise.resolve('none')
  const pictures = picturesOf(map)
  try {
    if (map.hasImage(symbolImageId(key)) && !pictures.standIns.has(key)) return Promise.resolve('drawn')
    if (isFieldSymbol(key)) {
      const image = renderSymbolImage(key)
      if (image) {
        put(map, pictures, key, { data: image, pixelRatio: MAP_SYMBOL_SCALE })
        return Promise.resolve('drawn')
      }
      // No canvas to draw on (it happens when a phone is short of memory).
      putStandIn(map, pictures, key)
      return Promise.resolve('failed')
    }
  } catch {
    return Promise.resolve('failed')
  }
  const running = pictures.loading.get(key)
  if (running) return running
  const attempt = fetchAndPut(map, pictures, key)
  pictures.loading.set(key, attempt)
  void attempt.then(() => {
    if (pictures.loading.get(key) === attempt) pictures.loading.delete(key)
  })
  return attempt
}

/**
 * For the printed map ("Send this area as a map"): put the pictures for
 * these symbol keys on the map, all there before the first frame is taken. A
 * picture that doesn't load gets one more try. What comes back is the keys
 * still without their picture: those pins are drawn as plain grey pins, and
 * the person is told which symbols (send-area-problems.ts).
 */
export async function addSymbolImagesForPrint(map: MlMap, keys: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(keys)].filter(Boolean)
  const first = await Promise.all(wanted.map((key) => addSymbolImage(map, key)))
  const missing: string[] = []
  for (let i = 0; i < wanted.length; i++) {
    if (first[i] === 'drawn') continue
    if (first[i] === 'failed' && (await addSymbolImage(map, wanted[i])) === 'drawn') continue
    missing.push(wanted[i])
  }
  return missing
}

/**
 * How long after a failed try the next one is made, in milliseconds. After
 * the last of these, a picture is only tried again when the phone comes back
 * into signal or the app comes back on screen.
 */
export const SYMBOL_RETRY_AFTER_MS: readonly number[] = [2_000, 10_000, 60_000]

/**
 * Answer the map's requests for symbol images as they come, and keep trying
 * for a picture that didn't load: the stand-in shows meanwhile and gives way
 * when a try succeeds. Stops by itself when the map is removed; the function
 * it returns stops it sooner.
 */
export function serveSymbolImages(map: MlMap): () => void {
  /** Tries that have failed, by key, for pictures still worth trying for. */
  const failures = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let stopped = false

  const request = (key: string) => {
    if (stopped) return
    void addSymbolImage(map, key).then((outcome) => {
      if (stopped) return
      if (outcome !== 'failed') {
        failures.delete(key)
        return
      }
      const before = failures.get(key) ?? 0
      failures.set(key, before + 1)
      const wait = SYMBOL_RETRY_AFTER_MS[before]
      if (wait === undefined || timers.has(key)) return
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          request(key)
        }, wait),
      )
    })
  }

  const onMissing = (e: { id: string }) => {
    if (e.id.startsWith(SYMBOL_IMAGE_PREFIX)) request(e.id.slice(SYMBOL_IMAGE_PREFIX.length))
  }
  /** Back in signal, or back on screen: try now for whatever is still a stand-in. */
  const nudge = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    for (const key of [...failures.keys()]) {
      const timer = timers.get(key)
      if (timer !== undefined) {
        clearTimeout(timer)
        timers.delete(key)
      }
      request(key)
    }
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    failures.clear()
    map.off('styleimagemissing', onMissing)
    if (typeof window !== 'undefined') window.removeEventListener('online', nudge)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', nudge)
  }

  map.on('styleimagemissing', onMissing)
  map.once('remove', stop)
  if (typeof window !== 'undefined') window.addEventListener('online', nudge)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', nudge)
  return stop
}

/**
 * How far below a pin its name sits, in ems of the 12 px label: clear of the
 * plain dot, and of the taller picture when the pin has a symbol.
 */
export const PIN_LABEL_OFFSET = [
  'case',
  ['!=', ['coalesce', ['get', 'symbol'], ''], ''],
  ['literal', [0, 1.7]],
  ['literal', [0, 1.2]],
] as unknown as [number, number]
