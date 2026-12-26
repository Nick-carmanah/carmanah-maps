/**
 * Picks the look (Dark or Sunlight) before anything is drawn.
 *
 * build/theme-boot.ts copies bootTheme() below, as text, into index.html as
 * an inline script in <head>, so a phone set to Sunlight never shows a dark
 * first frame. For that the function has to stand alone and be plain
 * JavaScript: nothing from outside its own body (no imports, no constants of
 * this file), no type annotations, and only syntax every phone we support
 * runs. It must stay the last thing in this file.
 *
 * Where a page's rules (a Content-Security-Policy) refuse inline scripts,
 * installTheme() in src/lib/theme.ts still sets the look as the app starts;
 * a phone set to Sunlight may then show a dark frame first. The embedded
 * build writes what such a policy needs to let this script run into
 * precache-manifest.json (`inlineScripts`, build/embedded.ts).
 *
 * It repeats, in a few lines, what src/lib/theme.ts and src/lib/storage/ do
 * with their own helpers: whose setting to read (the crew app's hand-off,
 * else `guest`) and where it is kept. test/theme.test.ts runs both over the
 * same cases so the two can't drift apart.
 */
export function bootTheme() {
  var look = 'dark'
  try {
    var owner = 'guest'
    try {
      var context = JSON.parse(localStorage.getItem('carmanah.mapsContext.v1') || 'null')
      if (
        context &&
        typeof context === 'object' &&
        typeof context.ownerId === 'string' &&
        /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/.test(context.ownerId)
      ) {
        owner = context.ownerId
      }
    } catch (e) {
      // No usable hand-off: the guest's setting.
    }
    var choice = localStorage.getItem('carmanah-maps.' + owner + '.theme')
    if (choice === 'sunlight') look = 'sunlight'
    else if (choice === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)
      look = 'sunlight'
  } catch (e) {
    // Storage blocked: Dark, the default.
  }
  document.documentElement.setAttribute('data-theme', look)
  var meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', look === 'sunlight' ? '#ffffff' : '#1a1a1a')
}
