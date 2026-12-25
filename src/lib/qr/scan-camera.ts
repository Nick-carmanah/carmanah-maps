/**
 * The scanner's camera: opens it, hands each picture to the scan loop
 * (scan-loop.ts) and reports what comes of it, until stopped. No React in
 * here, so the ways it can fail are tested (test/qr-scan-camera.test.ts).
 */
import { cameraErrorMessage } from './scan'
import { ScanLoop, type ScanGrab, type ScanOutcome, type ScanView } from './scan-loop'

export interface ScannerCallbacks {
  /** Collect files from another phone's Send by QR screen? Asked before every picture. */
  takesFiles: () => boolean
  /** What to show; called only when it changes. */
  onView: (view: ScanView) => void
  /** A single code's text. The scan is over. */
  onLink: (text: string) => void
  /** A whole file, checked. The scan is over. */
  onFile: (file: File) => void
  /** The camera or the scanning can't go on; the camera is already off. */
  onFail: (message: string) => void
}

const sameView = (a: ScanView, b: ScanView) =>
  a.stalled === b.stalled &&
  a.note === b.note &&
  a.receiving?.have === b.receiving?.have &&
  a.receiving?.count === b.receiving?.count

/** Start scanning into `video`. Returns the function that stops it and turns the camera off. */
export function startScanner(video: HTMLVideoElement, callbacks: ScannerCallbacks): () => void {
  let stream: MediaStream | null = null
  let rafId = 0
  let stopped = false
  const loop = new ScanLoop({ takesFiles: callbacks.takesFiles() })
  let shown: ScanView = loop.view()
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  const stop = () => {
    stopped = true
    cancelAnimationFrame(rafId)
    window.clearInterval(viewTimer)
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
  }
  const fail = (err: unknown) => {
    stop()
    callbacks.onFail(cameraErrorMessage(err))
  }
  const show = () => {
    const next = loop.view()
    if (sameView(shown, next)) return
    shown = next
    callbacks.onView(next)
  }

  const grab: ScanGrab = (rect, scale) => {
    const width = Math.max(1, Math.round(rect.width * scale))
    const height = Math.max(1, Math.round(rect.height * scale))
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    ctx!.drawImage(video, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height)
    return ctx!.getImageData(0, 0, width, height)
  }

  const tick = () => {
    if (stopped) return
    let outcome: ScanOutcome | null = null
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth) {
      try {
        loop.takesFiles = callbacks.takesFiles()
        outcome = loop.step(video.videoWidth, video.videoHeight, grab)
      } catch {
        // No memory for a picture, a canvas the phone won't give: stop and
        // say so, rather than leave the camera on with nothing reading it.
        fail({ name: 'ScanStopped' })
        return
      }
      show()
    }
    if (!outcome) {
      rafId = requestAnimationFrame(tick)
      return
    }
    // The camera stays on until the caller closes the scanner, as it always has.
    stopped = true
    if ('file' in outcome) callbacks.onFile(outcome.file)
    else callbacks.onLink(outcome.link)
  }

  // "Stalled" and a note running out are about time passing, not a new picture.
  const viewTimer = window.setInterval(() => {
    if (!stopped) show()
  }, 400)

  if (!ctx) {
    fail({ name: 'ScanStopped' })
  } else if (!navigator.mediaDevices?.getUserMedia) {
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
        video.srcObject = s
        video.play().catch(() => {})
        rafId = requestAnimationFrame(tick)
      })
      .catch((err) => {
        if (!stopped) fail(err)
      })
  }

  return stop
}
