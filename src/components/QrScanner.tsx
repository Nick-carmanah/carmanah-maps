import { useEffect, useRef, useState } from 'react'
import { useScreenAwake } from '../hooks/useScreenAwake'
import { startScanner } from '../lib/qr/scan-camera'
import type { ScanView } from '../lib/qr/scan-loop'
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

/**
 * Full-screen camera QR scanner. A single code (a fire's QR code, which holds
 * a link to its KML) goes to onResult. The animated codes of another phone's
 * "Send by QR" screen are collected, with progress, until the file is whole,
 * and that goes to onFile (docs/offline-sharing.md). This is the screen; the
 * camera is src/lib/qr/scan-camera.ts and what is done with each picture is
 * src/lib/qr/scan-loop.ts.
 */
export default function QrScanner({ onResult, onClose, onError, onFile }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const callbacksRef = useRef({ onResult, onClose, onError, onFile })
  callbacksRef.current = { onResult, onClose, onError, onFile }
  const [{ receiving, stalled, note }, setView] = useState<ScanView>({ receiving: null, stalled: false, note: null })
  // A long file takes longer than a phone's auto-lock.
  useScreenAwake(receiving !== null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    return startScanner(video, {
      takesFiles: () => !!callbacksRef.current.onFile,
      onView: setView,
      onLink: (text) => callbacksRef.current.onResult(text),
      onFile: (file) => {
        navigator.vibrate?.(60)
        callbacksRef.current.onFile?.(file)
      },
      onFail: (message) => {
        callbacksRef.current.onError(message)
        callbacksRef.current.onClose()
      },
    })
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
