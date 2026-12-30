/**
 * A stand-in for rclone 1.76.1, as far as scripts/packs/upload.ts and
 * publish.ts use it, for tests: the folder STANDIN_BUCKET is the bucket.
 * As that rclone does, `cat` of a file that isn't there prints nothing and
 * succeeds, and a listing of a folder that isn't there is `[]`. Every call
 * is logged as a JSON line to STANDIN_LOG.
 *
 * Write it as an executable named `rclone` into a folder that comes first on
 * PATH. Failures on demand (STANDIN_FAIL, comma-separated): `lsjson`,
 * `lsjson:<dir>`, `lsjson-garbage`, `cat`, `cat:<key>`, `cat-empty`,
 * `cat-short`, `copyto`, `copyto:<key>`, `copyto-none[:<key>]`,
 * `copyto-short[:<key>]`. STANDIN_OLD=1: a folder that isn't there is
 * "directory not found" (exit 3), as older rclone says. STANDIN_MEANWHILE:
 * see the copyto branch.
 */
export const RCLONE_STANDIN = `#!/usr/bin/env node
// A stand-in for rclone 1.76.1, for tests: the folder STANDIN_BUCKET is the bucket.
const fs = require('node:fs')
const path = require('node:path')
const root = process.env.STANDIN_BUCKET
const fails = (process.env.STANDIN_FAIL || '').split(',').filter(Boolean)
const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'version') { process.stdout.write('rclone v1.76.1 (stand-in)\\n'); return }
if (cmd === 'listremotes') { process.stdout.write(process.env.R2_REMOTE + ':\\n'); return }
fs.appendFileSync(process.env.STANDIN_LOG, JSON.stringify([cmd, ...args]) + '\\n')
const keyOf = (arg) => {
  const m = /^[^:/]+:[^/]+\\/?(.*)$/.exec(arg || '')
  if (!m) { process.stderr.write('ERROR : not a remote path: ' + arg + '\\n'); process.exit(1) }
  return m[1].replace(/\\/$/, '')
}
const failing = (key) => fails.includes(cmd) || fails.includes(cmd + ':' + key)
const said = (code, text) => { process.stderr.write(text + '\\n'); process.exitCode = code }
if (cmd === 'lsjson') {
  const dir = keyOf(args[args.length - 1])
  const at = path.join(root, dir)
  if (failing(dir)) said(1, 'ERROR : : error listing: operation error S3: ListObjectsV2, https response error StatusCode: 500')
  // lsjson-garbage: an answer that says it worked but isn't a list of files.
  else if (fails.includes('lsjson-garbage')) process.stdout.write('{"oops":1}\\n')
  else if (!fs.existsSync(at)) {
    if (process.env.STANDIN_OLD === '1') said(3, 'ERROR : : error listing: directory not found')
    else process.stdout.write('[]\\n')
  } else {
    const files = fs.readdirSync(at).filter((n) => fs.statSync(path.join(at, n)).isFile())
    process.stdout.write(JSON.stringify(files.map((n) => ({ Path: n, Name: n, Size: fs.statSync(path.join(at, n)).size, IsDir: false }))) + '\\n')
  }
} else if (cmd === 'cat') {
  const key = keyOf(args[0])
  const at = path.join(root, key)
  if (failing(key)) said(1, 'ERROR : ' + key + ': Failed to open: operation error S3: GetObject, https response error StatusCode: 500')
  // cat-empty: the read gives nothing and succeeds, as rclone 1.76.1 does for a file it doesn't find.
  else if (fails.includes('cat-empty')) {}
  // cat-short: the read stops part way, and says it worked.
  else if (fails.includes('cat-short') && fs.existsSync(at)) process.stdout.write(fs.readFileSync(at).subarray(0, 40))
  // Not there: nothing, and success.
  else if (fs.existsSync(at) && fs.statSync(at).isFile()) process.stdout.write(fs.readFileSync(at))
} else if (cmd === 'copyto') {
  const key = keyOf(args[1])
  const mode = (m) => fails.includes(m) || fails.includes(m + ':' + key)
  if (failing(key)) said(1, 'ERROR : ' + key + ': Failed to copy: StatusCode: 500')
  // copyto-none: says it worked and wrote nothing. copyto-short: wrote all but the last byte.
  else if (mode('copyto-none')) {}
  else if (mode('copyto-short')) {
    fs.mkdirSync(path.dirname(path.join(root, key)), { recursive: true })
    fs.writeFileSync(path.join(root, key), fs.readFileSync(args[0]).subarray(0, -1))
  } else {
    fs.mkdirSync(path.dirname(path.join(root, key)), { recursive: true })
    fs.copyFileSync(args[0], path.join(root, key))
    // STANDIN_MEANWHILE: a file that becomes catalog.json once a first upload is done, as if another
    // publish finished meanwhile (used once: the file is moved).
    // 'gone': catalog.json is deleted instead, as if someone took it away meanwhile.
    const meanwhile = process.env.STANDIN_MEANWHILE
    const catalog = path.join(root, 'catalog.json')
    if (meanwhile === 'gone' && key !== 'catalog.json' && fs.existsSync(catalog)) fs.unlinkSync(catalog)
    else if (meanwhile && key !== 'catalog.json' && fs.existsSync(meanwhile)) fs.renameSync(meanwhile, catalog)
  }
} else said(1, 'stand-in: unknown command ' + cmd)
`

