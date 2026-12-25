import { useEffect, useRef, useState } from 'react'
import { useScreenAwake } from '../hooks/useScreenAwake'
import { cameraErrorMessage, readQr, trackRect, trackScale, type ScanRect } from '../lib/qr/scan'
import { QrReceiver, isQrTransferFrame } from '../lib/qr/transfer'
import './QrTransfer.css'

interface QrScannerProps {
  onResult: (text: string) => void
  onClose: () => void
  onError: (message: string) => void
  /**
   * A file sent from another phone's "Send by QR" screen, complete and
   * checked. Without this the scanner only reads single codes, as before.
   */
  onFile?: (file: File) => void
}

interface Receiving {
  have: number
  count: number
}

/** Keep looking where the code last was for this long after losing it. */
const TRACK_KEEP_MS = 700
/** No new frame for this long while receiving: tell the person. */
const STALL_MS = 2500

/**
 * Full-screen camera QR scanner. A single code (a fire's QR code, which holds
 * a link to its KML) goes to onResult. The animated codes of another phone's
 * "Send by QR" screen are collected, with progress, until the file is whole,
 * and that goes to onFile (docs/offline-sharing.md).
 */
export default function QrScanner({ onResult, onClose, onError, onFile }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const callbacksRef = useRef({ onResult, onClose, onError, onFile })
  callbacksRef.current = { onResult, onClose, onError, onFile }
  const [receiving, setReceiving] = useState<Receiving | null>(null)
  const [stalled, setStalled] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // A long file takes longer than a phone's auto-lock.
  useScreenAwake(receiving !== null)

  useEffect(() => {
    let stream: MediaStream | null = null
    let rafId = 0
    let stopped = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const receiver = new QrReceiver()
    // Where the last code was read, to look there first (camera pixels).
    let track: { rect: ScanRect; version: number; at: number } | null = null
    let lastNewAt = 0
    let tries = 0

    const takeFrame = (bytes: number[]) => {
      const status = receiver.accept(bytes)
      if (status === 'damaged' || status === 'not-a-frame') return
      if (status === 'newer-version') {
        setNote('That code comes from a newer Carmanah Maps. Update this phone to receive it.')
        return
      }
      if (status === 'other-transfer') return
      setNote(status === 'switched' ? 'The other phone started again. Starting over.' : null)
      if (status !== 'duplicate') lastNewAt = performance.now()
      setReceiving((prev) =>
        prev && prev.have === receiver.have && prev.count === receiver.count
          ? prev
          : { have: receiver.have, count: receiver.count },
      )
      if (status !== 'complete') return
      let file: File
      try {
        file = receiver.file()
      } catch {
        receiver.reset()
        setReceiving(null)
        setNote('That didn’t arrive intact. Keep pointing at the code to try again.')
        return
      }
      stopped = true
      navigator.vibrate?.(60)
      callbacksRef.current.onFile?.(file)
    }

    const tick = () => {
      if (stopped) return
      const video = videoRef.current
      if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth) {
        const now = performance.now()
        if (track && now - track.at > TRACK_KEEP_MS) track = null
        const rect = track?.rect ?? { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight }
        const scale = track ? trackScale(rect, track.version) : 1
        const width = Math.max(1, Math.round(rect.width * scale))
        const height = Math.max(1, Math.round(rect.height * scale))
        if (canvas.width !== width) canvas.width = width
        if (canvas.height !== height) canvas.height = height
        ctx.drawImage(video, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height)
        const image = ctx.getImageData(0, 0, width, height)
        // On a followed code: as it is, then smoothed. On the whole picture
        // that would double the work, so take turns.
        const code = readQr(image.data, width, height, track ? 'both' : tries++ % 2 ? 'smooth' : 'plain')
        if (code) {
          // Back to camera pixels.
          const place = (p: { x: number; y: number }) => ({ x: rect.x + p.x / scale, y: rect.y + p.y / scale })
          const l = code.location
          track = {
            rect: trackRect(
              {
                ...l,
                topLeftCorner: place(l.topLeftCorner),
                topRightCorner: place(l.topRightCorner),
                bottomLeftCorner: place(l.bottomLeftCorner),
                bottomRightCorner: place(l.bottomRightCorner),
              },
              video.videoWidth,
              video.videoHeight,
            ),
            version: code.version,
            at: now,
          }
          if (callbacksRef.current.onFile && isQrTransferFrame(code.binaryData)) {
            takeFrame(code.binaryData)
            if (stopped) return
          } else if (code.data && !receiver.started) {
            stopped = true
            callbacksRef.current.onResult(code.data)
            return
          }
          // Any other code while a file is coming in: ignored.
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    const stallTimer = window.setInterval(() => {
      setStalled(receiver.started && !receiver.complete && performance.now() - lastNewAt > STALL_MS)
    }, 400)

    const fail = (err: unknown) => {
      callbacksRef.current.onError(cameraErrorMessage(err))
      callbacksRef.current.onClose()
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      fail({ name: 'NoCameraApi' })
    } else {
      navigator.mediaDevices
        // 1080p if the camera has it: an animated code's squares are small.
        .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } })
        .then((s) => {
          if (stopped) {
            s.getTracks().forEach((t) => t.stop())
            return
          }
          stream = s
          const video = videoRef.current
          if (video) {
            video.srcObject = s
            video.play().catch(() => {})
            rafId = requestAnimationFrame(tick)
          }
        })
        .catch(fail)
    }

    return () => {
      stopped = true
      cancelAnimationFrame(rafId)
      window.clearInterval(stallTimer)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  const percent = receiving ? Math.round((receiving.have / receiving.count) * 100) : 0

  return (
    <div className="scanner-overlay">
      <video ref={videoRef} muted playsInline />
      <div className="scanner-hint">
        {receiving
          ? 'Receiving from the other phone'
          : onFile
            ? 'Point at a fire’s QR code, or at another phone’s Send by QR screen'
            : "Point at a fire's QR code to load its map"}
      </div>
      <div className={`scanner-frame${receiving ? ' qr-receiving' : ''}`} />
      {(receiving || note) && (
        <div className="qr-receive" role="status">
          {receiving && (
            <>
              <div className="qr-receive-count">
                {receiving.have} of {receiving.count}
              </div>
              <div
                className="qr-receive-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={receiving.count}
                aria-valuenow={receiving.have}
              >
                <div style={{ width: `${percent}%` }} />
              </div>
              <div className="qr-receive-hint">
                {stalled
                  ? 'Lost sight of the code. Move in until it fills the square.'
                  : 'Hold steady until the bar is full.'}
              </div>
            </>
          )}
          {note && <div className="qr-receive-note">{note}</div>}
        </div>
      )}
      <button className="btn scanner-close" onClick={onClose}>
        Cancel
      </button>
    </div>
  )
}
