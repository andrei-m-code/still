// Builds the web app, Still as a server gives it to a browser, into build/web or the folder named:
//   node web/build.mjs [folder]
// Still Cloud's server takes it in when it is built, and serves cloud.html in place of index.html: the same
// page, connected to each of an account's computers (web/src/cloud.ts).
// It is the desktop's own page (ui/) with, in front of it, what signs in and stands where the native side does
// (web/src), and the menus and dialogs the Windows app draws (desktop/web).
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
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

// Built aside first: a build that fails leaves the last one in place.
const next = mkdtempSync(join(root, 'build', 'web-'))
try {
  for (const [entry, out] of [[join(here, 'src', 'main.ts'), 'host.js'], [join(here, 'src', 'cloud.ts'), 'cloud.js'], [join(root, 'ui', 'src', 'main.ts'), 'app.js']]) {
    esbuild.buildSync({
      entryPoints: [entry], bundle: true, minify: true, format: 'iife', target: ['chrome111', 'firefox115', 'safari16.4'],
      charset: 'utf8', legalComments: 'none', logLevel: 'warning', outfile: join(next, out),
    })
  }
  for (const f of ['web/index.html', 'web/cloud.html', 'web/web.css', 'web/cloud.css', 'ui/style.css', 'node_modules/@xterm/xterm/css/xterm.css', 'desktop/web/shim.js', 'desktop/web/platform.css', 'docs/icon.png']) {
    copyFileSync(join(root, f), join(next, f.split('/').pop()))
  }
  for (const f of readdirSync(dist)) if (f !== 'README') rmSync(join(dist, f), { recursive: true })
  for (const f of readdirSync(next)) renameSync(join(next, f), join(dist, f))
} finally {
  rmSync(next, { recursive: true, force: true })
}
const size = readdirSync(dist).reduce((n, f) => n + statSync(join(dist, f)).size, 0)
console.log(`built the web app into ${relative(process.cwd(), dist) || '.'} (${(size / 1048576).toFixed(1)} MB)`)
