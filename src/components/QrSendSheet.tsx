import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { encodeQr, qrToPixels, type QrEcLevel } from '../lib/qr/encode'
import {
  QR_MAX_FILE_BYTES,
  QR_SEND_MAX_BYTES,
  QrSender,
  packFile,
  planTransfer,
  type QrTransferPlan,
} from '../lib/qr/transfer'
import {
  QR_SEND_SIZES,
  QR_SEND_SPEEDS,
  parseQrSendSettings,
  qrBytesText,
  qrSendSeconds,
  qrTooBigReason,
  type QrSendSettings,
} from '../lib/qr/send'
import { useScreenAwake } from '../hooks/useScreenAwake'
import { readOwnerPref, writeOwnerPref } from '../lib/storage/prefs'
import './QrTransfer.css'

interface QrSendSheetProps {
  /** What to send: an exported layer file (KMZ without photos, or KML). */
  file: File
  onClose: () => void
}

/** White border, in modules (the standard asks for four; the panel around it is white too). */
const QUIET = 3
const PREF = 'qr-send'

type Prep = { state: 'packing' } | { state: 'ready'; packed: Uint8Array } | { state: 'refused'; reason: string }

/**
 * "Send by QR": plays a small file as an animated QR code for another
 * phone's scanner to read. Nothing leaves the phone except light from the
 * screen. How it works and what to expect: docs/offline-sharing.md.
 */
export default function QrSendSheet({ file, onClose }: QrSendSheetProps) {
  const [prep, setPrep] = useState<Prep>({ state: 'packing' })
  const [settings, setSettings] = useState<QrSendSettings>(() => parseQrSendSettings(readOwnerPref(PREF)))
  const [paused, setPaused] = useState(false)
  /** Speed, squares and tougher codes on show, in place of the instructions. */
  const [tuning, setTuning] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [side, setSide] = useState(0)
  /** The frame on screen, so pausing and resuming carry on from it. */
  const seqRef = useRef(0)

  const update = (patch: Partial<QrSendSettings>) => {
    const next = { ...settings, ...patch }
    setSettings(next)
    writeOwnerPref(PREF, JSON.stringify(next))
  }

  // Compress the file once.
  useEffect(() => {
    let cancelled = false
    setPrep({ state: 'packing' })
    if (file.size > QR_MAX_FILE_BYTES) {
      setPrep({ state: 'refused', reason: qrTooBigReason(file.size, null) })
      return
    }
    file
      .arrayBuffer()
      .then((buffer) => {
        if (cancelled) return
        const packed = packFile(file.name, file.type, new Uint8Array(buffer))
        setPrep(
          packed.length > QR_SEND_MAX_BYTES
            ? { state: 'refused', reason: qrTooBigReason(file.size, packed.length) }
            : { state: 'ready', packed },
        )
      })
      .catch(() => {
        if (!cancelled) setPrep({ state: 'refused', reason: 'Could not read the file to send.' })
      })
    return () => {
      cancelled = true
    }
  }, [file])

  const fps = QR_SEND_SPEEDS.find((s) => s.id === settings.speed)!.fps
  const level: QrEcLevel = settings.tough ? 'M' : 'L'
  const maxVersion = QR_SEND_SIZES.find((s) => s.id === settings.size)!.version
  const packed = prep.state === 'ready' ? prep.packed : null
  const stream = useMemo((): { plan: QrTransferPlan; sender: QrSender } | null => {
    if (!packed) return null
    const plan = planTransfer(packed.length, maxVersion, level)
    return { plan, sender: new QrSender(packed, plan.chunkSize) }
  }, [packed, maxVersion, level])

  // The code is drawn as large as the space allows, in whole device pixels
  // per module so every square is the same size.
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => setSide(Math.floor(Math.min(stage.clientWidth, stage.clientHeight)))
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(stage)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [prep.state])

  // A new stream starts from its first frame.
  useEffect(() => {
    seqRef.current = 0
  }, [stream])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!stream || !canvas || !side) return
    const { plan, sender } = stream
    const ratio = Math.min(3, window.devicePixelRatio || 1)
    const pixels = Math.max(1, Math.round(side * ratio))
    canvas.width = pixels
    canvas.height = pixels
    const ctx = canvas.getContext('2d')!
    const small = document.createElement('canvas')
    const smallCtx = small.getContext('2d')!

    const paint = (seq: number) => {
      const code = encodeQr(sender.frame(seq), { version: plan.version, level: plan.level })
      const one = qrToPixels(code, 1, QUIET)
      if (small.width !== one.width) {
        small.width = one.width
        small.height = one.height
      }
      smallCtx.putImageData(new ImageData(one.data, one.width, one.height), 0, 0)
      const px = Math.max(1, Math.floor(pixels / one.width))
      const offset = Math.floor((pixels - one.width * px) / 2)
      ctx.imageSmoothingEnabled = false
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, pixels, pixels)
      ctx.drawImage(small, 0, 0, one.width, one.height, offset, offset, one.width * px, one.height * px)
    }

    paint(seqRef.current)
    if (paused) return
    let raf = 0
    let shown = seqRef.current
    const started = performance.now() - (seqRef.current * 1000) / fps
    const tick = () => {
      const seq = Math.floor(((performance.now() - started) * fps) / 1000)
      if (seq !== shown) {
        shown = seq
        seqRef.current = seq
        paint(seq)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [stream, side, fps, paused])

  // Keep the screen on while the code plays, where the browser allows it.
  useScreenAwake(!!stream && !paused)

  const seconds = stream ? qrSendSeconds(stream.plan.count, fps) : 0

  return (
    <div className="qr-send" role="dialog" aria-label="Send by QR">
      <div className="qr-send-header">
        <div className="qr-send-title">
          <strong>Send by QR</strong>
          <span>
            {file.name}
            {packed ? ` · ${qrBytesText(packed.length)}` : ''}
          </span>
        </div>
        <button className="btn" onClick={onClose}>
          Done
        </button>
      </div>

      {prep.state === 'refused' ? (
        <div className="qr-send-refused">
          <strong>Too big to send by QR</strong>
          <p>{prep.reason}</p>
        </div>
      ) : (
        <>
          <div className="qr-send-stage" ref={stageRef}>
            <div className="qr-send-code" style={{ width: side, height: side }}>
              {stream ? (
                <canvas ref={canvasRef} style={{ width: side, height: side }} aria-label="Animated QR code" />
              ) : (
                <span>Preparing…</span>
              )}
            </div>
          </div>

          <div className="qr-send-info">
            {stream && (
              <div className="qr-send-stats">
                {stream.plan.count === 1
                  ? 'One code'
                  : `${stream.plan.count} codes · ${fps} a second`}{' '}
                · about {seconds}&nbsp;s{seconds > 20 ? ' — rest both phones on something' : ''}
              </div>
            )}
            {tuning ? (
              <>
                <div className="qr-send-hint">Not catching? Try Slow, then Big squares.</div>
                <div className="qr-send-row">
                  <span>Speed</span>
                  {QR_SEND_SPEEDS.map((s) => (
                    <button
                      key={s.id}
                      className={`btn small${settings.speed === s.id ? ' active' : ''}`}
                      aria-pressed={settings.speed === s.id}
                      onClick={() => update({ speed: s.id })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="qr-send-row">
                  <span>Squares</span>
                  {QR_SEND_SIZES.map((s) => (
                    <button
                      key={s.id}
                      className={`btn small${settings.size === s.id ? ' active' : ''}`}
                      aria-pressed={settings.size === s.id}
                      onClick={() => update({ size: s.id })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="qr-send-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={settings.tough}
                      onChange={(e) => update({ tough: e.target.checked })}
                    />
                    Tougher codes (glare, cracked screen)
                  </label>
                </div>
              </>
            ) : (
              <div className="qr-send-hint">
                On the other phone tap <b>Scan QR</b> and hold it a hand’s width from this screen, so the code fills
                the square. Turn this screen’s brightness up. No signal needed.
              </div>
            )}
            <div className="qr-send-row">
              <button className="btn" onClick={() => setTuning((t) => !t)} aria-expanded={tuning}>
                {tuning ? 'Hide settings' : 'Not catching?'}
              </button>
              <button className="btn" onClick={() => setPaused((p) => !p)} disabled={!stream}>
                {paused ? 'Resume' : 'Pause'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
