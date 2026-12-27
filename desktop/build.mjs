// Builds Still for Windows into build/windows: the UI, the session worker and the app.
//   node desktop/build.mjs
// Needs Node, Go 1.26 or later and a C compiler for the worker: Zig by default (`ZIG` names it).
import { execFileSync, execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const out = join(root, 'build', 'windows')
const dist = join(here, 'dist')
mkdirSync(out, { recursive: true })
mkdirSync(dist, { recursive: true })

if (!existsSync(join(root, 'node_modules', 'esbuild'))) execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' })
const esbuild = createRequire(join(root, 'package.json'))('esbuild')
esbuild.buildSync({
  entryPoints: [join(root, 'ui', 'src', 'main.ts')], bundle: true, minify: true, format: 'iife', target: 'chrome120',
  legalComments: 'none', logLevel: 'warning', outfile: join(dist, 'app.js'),
})
for (const f of ['ui/index.html', 'ui/style.css', 'node_modules/@xterm/xterm/css/xterm.css', 'docs/icon.png']) {
  copyFileSync(join(root, f), join(dist, f.split('/').pop()))
}

// Each program is built beside the old one, so a build that fails leaves the old one in place. A worker that holds a
// session can't be written over, only moved aside. It carries on from there.
function build(file, command, args, options = {}) {
  const next = file.replace(/\.exe$/, '.new.exe')
  try {
    execFileSync(command, args(next), { stdio: 'inherit', ...options })
  } catch (e) {
    if (e.code !== 'ENOENT') process.exit(1) // it said why itself
    console.error(`${command} was not found. See desktop/README.md for what the build needs.`)
    process.exit(1)
  }
  if (existsSync(file)) {
    try { rmSync(file) } catch { renameSync(file, `${file}.${Date.now()}.old`) }
  }
  renameSync(next, file)
}

const worker = join(out, 'still-worker.exe')
build(worker, process.env.ZIG || 'zig', to => ['cc', '-target', 'x86_64-windows-gnu', '-O2', '-s', '-Wall', '-Wextra', '-Wno-unused-parameter',
  '-municode', '-o', to, join(root, 'native', 'worker.c'), '-lws2_32', '-ladvapi32'])
rmSync(join(out, 'still-worker.new.pdb'), { force: true })

// The logo, as a Windows resource that Go links into the app.
execFileSync(process.env.ZIG || 'zig', ['rc', '/:output-format', 'coff', '/:auto-includes', 'none',
  '/fo', join(here, 'rsrc_windows_amd64.syso'), '--', join(here, 'still.rc')], { stdio: 'inherit' })

const app = join(out, 'Still.exe')
build(app, 'go', to => ['build', '-trimpath', '-tags', 'production', '-ldflags', '-s -w -H windowsgui', '-o', to, '.'],
  { cwd: here, env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' } }) // a release is built on a Mac

for (const f of [app, worker]) console.log(`built ${f} (${(statSync(f).size / 1048576).toFixed(1)} MB)`)
