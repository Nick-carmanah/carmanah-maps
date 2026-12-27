/**
 * A plain message, instead of a blank page, on a browser too old for the map.
 *
 * The oldest Chrome the page runs on is 86, which on an Android phone means
 * Android System WebView 86 (worked out from the built scripts, and kept there
 * by test/embedded-build.test.ts):
 *  - the scripts use `??=` and `||=`, which Chrome reads from 85; an older one
 *    can't read the app's main script at all, so nothing would show;
 *  - MapLibre's credit box calls Element.replaceChildren(), from Chrome 86, as
 *    the map loads.
 * Importing a GeoPDF needs more (pdf.js: about Chrome 98), and says so itself
 * if it fails. iPhones from iOS 15 pass.
 *
 * build/browser-check.ts copies checkBrowser() below, as text, into
 * index.html as an inline script in <head>, the same way as the look
 * (src/lib/theme-boot.ts): it has to stand alone and be plain old JavaScript
 * that any browser reads (no imports, no outside constants, no arrows, no
 * type annotations), because its whole point is to run where the app's own
 * scripts can't. It must stay the last thing in this file.
 *
 * It tests for what Chrome 86 brought (and two things from 85, for browsers
 * that aren't Chrome), not for a version number. The message goes over
 * everything, so if the app's script starts anyway, it stays covered. Its
 * look is in index.css (.old-browser).
 */

/** The oldest Chrome, and so Android System WebView, the map page runs on. */
export const MIN_CHROME = 86

export function checkBrowser() {
  var ok = false
  try {
    ok = 'replaceChildren' in Element.prototype && 'any' in Promise && 'replaceAll' in String.prototype
  } catch (e) {
    ok = false
  }
  if (ok) return
  var agent = navigator.userAgent || ''
  var chrome = /Chrom(?:e|ium)\/(\d+)/.exec(agent)
  var android = /Android/i.test(agent)
  // In the crew app the page loads /capacitor.js first: offer the way back.
  var crewApp = !!document.querySelector('script[src="/capacitor.js"]')
  var lines = android
    ? [
        ['h1', 'This phone’s web browser is too old for the map'],
        ['p', 'The map needs Android System WebView version 86 or newer.' + (chrome ? ' This phone has version ' + chrome[1] + '.' : '')],
        ['p', 'Open the Google Play Store, update Android System WebView and Google Chrome, then open the map again.'],
      ]
    : [
        ['h1', 'This browser is too old for the map'],
        ['p', 'The map needs Chrome 86, Safari 15, Firefox 79 or newer.' + (chrome ? ' This is Chrome ' + chrome[1] + '.' : '')],
        ['p', 'Update this browser, then open the map again.'],
      ]
  document.documentElement.setAttribute('data-old-browser', '')
  var show = function () {
    if (document.getElementById('old-browser')) return
    var box = document.createElement('div')
    box.id = 'old-browser'
    box.className = 'old-browser'
    box.setAttribute('role', 'alert')
    for (var i = 0; i < lines.length; i++) {
      var line = document.createElement(lines[i][0])
      line.textContent = lines[i][1]
      box.appendChild(line)
    }
    if (crewApp) {
      var home = document.createElement('a')
      home.textContent = '‹ Back to the Carmanah app'
      home.setAttribute('href', '/')
      home.className = 'btn'
      box.appendChild(home)
    }
    document.body.appendChild(box)
  }
  if (document.body) show()
  else document.addEventListener('DOMContentLoaded', show)
}
