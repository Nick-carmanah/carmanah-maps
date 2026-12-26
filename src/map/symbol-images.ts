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
 */
export const SYMBOL_IMAGE_PREFIX = 'sym-'

/** Longest side of an imported icon on the map, in CSS pixels, whatever size it was saved at. */
const IMPORTED_ICON_PX = 28
/** NWCG icons are 64 px files, drawn at 32. */
const NWCG_PIXEL_RATIO = 2

/** The image id the pin layers ask for. */
export const symbolImageId = (key: string) => SYMBOL_IMAGE_PREFIX + key

/** The stand-in for a picture that can't be made: a plain grey pin, the size of the plain pins' dot. */
function fallbackImage(): ImageData | null {
  if (typeof document === 'undefined') return null
  const scale = MAP_SYMBOL_SCALE
  const side = 20 * scale
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.beginPath()
  ctx.arc(side / 2, side / 2, 8 * scale, 0, Math.PI * 2)
  ctx.fillStyle = '#9ca3af'
  ctx.fill()
  ctx.lineWidth = 2 * scale
  ctx.strokeStyle = '#1a1a1a'
  ctx.stroke()
  return ctx.getImageData(0, 0, side, side)
}

function addFallback(map: MlMap, id: string): void {
  if (map.hasImage(id)) return
  const image = fallbackImage()
  if (image) map.addImage(id, image, { pixelRatio: MAP_SYMBOL_SCALE })
}

/**
 * Put the picture for one symbol key on the map as `sym-<key>`, if it isn't
 * there. A field symbol is added before this returns its promise (so a
 * `styleimagemissing` handler that calls it draws the pin in the same frame);
 * the others when their picture has loaded. Never throws.
 */
export async function addSymbolImage(map: MlMap, key: string): Promise<void> {
  const id = symbolImageId(key)
  if (!key || map.hasImage(id)) return
  try {
    if (isFieldSymbol(key)) {
      const image = renderSymbolImage(key)
      if (image) map.addImage(id, image, { pixelRatio: MAP_SYMBOL_SCALE })
      else addFallback(map, id)
      return
    }
    if (isImportedIcon(key)) {
      const asset = await getIcon(key.slice(ICON_PREFIX.length))
      if (asset) {
        const bitmap = await createImageBitmap(asset.blob)
        const pixelRatio = Math.max(1, Math.max(bitmap.width, bitmap.height) / IMPORTED_ICON_PX)
        if (!map.hasImage(id)) map.addImage(id, bitmap, { pixelRatio })
        return
      }
    }
    const nwcg = nwcgSymbol(key)
    if (nwcg) {
      const image = await map.loadImage(nwcgIconUrl(nwcg.file))
      if (!map.hasImage(id)) map.addImage(id, image.data, { pixelRatio: NWCG_PIXEL_RATIO })
      return
    }
  } catch {
    // Fall through to the stand-in below.
  }
  try {
    addFallback(map, id)
  } catch {
    // The map is gone, or can't take images: nothing more to do.
  }
}

/** Answer the map's requests for symbol images as they come. */
export function serveSymbolImages(map: MlMap): void {
  map.on('styleimagemissing', (e) => {
    if (e.id.startsWith(SYMBOL_IMAGE_PREFIX)) void addSymbolImage(map, e.id.slice(SYMBOL_IMAGE_PREFIX.length))
  })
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
