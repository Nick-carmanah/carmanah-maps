import { createPortal } from 'react-dom'
import { useBackLayer } from '../hooks/useBackLayer'

/**
 * One photo over the whole screen. Close, a tap anywhere or Back puts it away.
 * Drawn in the page's body: inside a sheet, the sheet's blur would hold it to
 * the sheet's own size.
 */
export default function PhotoViewer({ url, onClose }: { url: string; onClose: () => void }) {
  useBackLayer(true, onClose)
  return createPortal(
    <div className="photo-viewer" role="dialog" aria-label="Photo" onClick={onClose}>
      <img src={url} alt="" />
      <button className="btn">Close</button>
    </div>,
    document.body,
  )
}
