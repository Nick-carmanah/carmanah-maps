// Backgrounded/embedded tabs suspend requestAnimationFrame, which stalls
// MapLibre's style load entirely. Race each frame request against a 250ms
// timer so the map keeps working when the tab isn't front-and-center.
// In an active tab the native frame always wins and this is a no-op.
{
  const nativeRaf = window.requestAnimationFrame.bind(window)
  const nativeCancel = window.cancelAnimationFrame.bind(window)
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const id = nativeRaf((t) => {
      clearTimeout(timers.get(id))
      timers.delete(id)
      cb(t)
    })
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id)
        nativeCancel(id)
        cb(performance.now())
      }, 250),
    )
    return id
  }
  window.cancelAnimationFrame = (id: number): void => {
    clearTimeout(timers.get(id))
    timers.delete(id)
    nativeCancel(id)
  }
}

import './lib/old-safari' // first: the packages below need it on iOS 15
import { installAppGeolocation } from './lib/app-geolocation'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'maplibre-gl/dist/maplibre-gl.css'
import './theme.css' // every colour, in both looks
import './index.css'
import App from './App.tsx'
import SafetyScreen from './components/SafetyScreen'
import './sunlight.css' // last: what only the Sunlight look draws
import { installFileReceiver } from './lib/receive-files'
import { installTheme } from './lib/theme'

// The look was set before the first paint (build/theme-boot.ts); this keeps it
// right from here on, and sets it where inline scripts aren't allowed.
installTheme()

// window.carmanahMaps: files another app hands over wait here until the app has started.
installFileReceiver()

// If drawing the app ever fails, a plain screen with Reload, not a blank page.
// Positions through the app's Geolocation plugin where it has one, before anything asks for one.
installAppGeolocation()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SafetyScreen>
      <App />
    </SafetyScreen>
  </StrictMode>,
)
