// Builds the web app, Still as a server gives it to a browser, into build/web or the folder named:
//   node web/build.mjs [folder]
// Still Cloud's server takes it in when it is built, and serves cloud.html in place of index.html: the same
// page, connected to each of an account's computers (web/src/cloud.ts).
// It is the desktop's own page (ui/) with, in front of it, what signs in and stands where the native side does
// (web/src), and the menus and dialogs the Windows app draws (desktop/web). A touch screen gets the phone's page
// (mobile/web) in its place. A build is named by what is in it, in `build` for the service, which tells the page, and
// in the page itself and its service worker (web/src/fresh.ts, sw.ts).
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const dist = process.argv[2] ? resolve(process.argv[2]) : join(root, 'build', 'web')
mkdirSync(join(root, 'build'), { recursive: true })
mkdirSync(dist, { recursive: true })

if (!existsSync(join(root, 'node_modules', 'esbuild'))) execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' })
const esbuild = createRequire(join(root, 'package.json'))('esbuild')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// Built aside first: a build that fails leaves the last one in place.
const next = mkdtempSync(join(root, 'build', 'web-'))
try {
  const entries = { 'host.js': 'web/src/main.ts', 'cloud.js': 'web/src/cloud.ts', 'sw.js': 'web/src/sw.ts', 'app.js': 'ui/src/main.ts', 'phone.js': 'mobile/web/src/main.ts' }
  for (const [out, entry] of Object.entries(entries)) {
    esbuild.buildSync({
      entryPoints: [join(root, entry)], bundle: true, minify: true, format: 'iife', target: ['chrome111', 'firefox115', 'safari16.4'],
      charset: 'utf8', legalComments: 'none', logLevel: 'warning', outfile: join(next, out),
      define: { BUILD: '"@BUILD@"', FILES: '__FILES__', VERSION: JSON.stringify(version) },
    })
  }
  for (const f of ['web/index.html', 'web/cloud.html', 'web/web.css', 'web/cloud.css', 'ui/style.css', 'node_modules/@xterm/xterm/css/xterm.css', 'desktop/web/shim.js', 'desktop/web/platform.css', 'docs/icon.png',
    'web/manifest.json', 'mobile/web/mobile.css', ...['web/icons', 'mobile/web/fonts'].flatMap(d => readdirSync(join(root, d)).map(f => `${d}/${f}`))]) {
    copyFileSync(join(root, f), join(next, f.split('/').pop()))
  }
  // The build's name goes into the page, and then the hash of every file into its service worker.
  const hash = f => createHash('sha256').update(readFileSync(join(next, f))).digest('base64')
  const files = readdirSync(next).sort()
  const build = createHash('sha256').update(files.map(f => f + hash(f)).join('\n')).digest('hex').slice(0, 16)
  const fill = (f, what, by) => {
    const was = readFileSync(join(next, f), 'utf8')
    if (!was.includes(what)) throw new Error(`${f} has no ${what} in it`)
    writeFileSync(join(next, f), was.replaceAll(what, () => by))
  }
  fill('cloud.js', '@BUILD@', build)
  fill('sw.js', '@BUILD@', build)
  fill('sw.js', '__FILES__', JSON.stringify(Object.fromEntries(files.filter(f => f !== 'sw.js' && !f.endsWith('.txt')).map(f => [f, `sha256-${hash(f)}`]))))
  writeFileSync(join(next, 'build'), build)
  for (const f of readdirSync(dist)) if (f !== 'README') rmSync(join(dist, f), { recursive: true })
  for (const f of readdirSync(next)) renameSync(join(next, f), join(dist, f))
} finally {
  rmSync(next, { recursive: true, force: true })
}
const size = readdirSync(dist).reduce((n, f) => n + statSync(join(dist, f)).size, 0)
console.log(`built the web app into ${relative(process.cwd(), dist) || '.'} (${(size / 1048576).toFixed(1)} MB)`)
