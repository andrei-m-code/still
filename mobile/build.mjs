// Builds the phone app.
//   node mobile/build.mjs           the web UI into build/mobile/assets/www, which both apps carry
//   node mobile/build.mjs android   and build/mobile/Still.apk (needs a JDK and the Android SDK)
//   node mobile/build.mjs install   and puts that on the Android phone plugged in, and opens it
// iOS is built by Xcode from mobile/ios, after this has made the web UI.
import { execFileSync, execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const out = join(root, 'build', 'mobile')
const www = join(out, 'assets', 'www')

// ------------------------------------------------------------ the web UI

rmSync(www, { recursive: true, force: true })
mkdirSync(www, { recursive: true })
if (!existsSync(join(root, 'node_modules', 'esbuild'))) execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' })
const esbuild = createRequire(join(root, 'package.json'))('esbuild')
esbuild.buildSync({
  entryPoints: [join(here, 'web', 'src', 'main.ts')], bundle: true, minify: true, format: 'iife', target: ['chrome110', 'safari17'],
  charset: 'utf8', legalComments: 'none', logLevel: 'warning', outfile: join(www, 'app.js'),
})
const fonts = readdirSync(join(here, 'web', 'fonts')).map(f => `mobile/web/fonts/${f}`) // and their licenses
for (const f of ['mobile/web/index.html', 'mobile/web/mobile.css', 'ui/style.css', 'node_modules/@xterm/xterm/css/xterm.css', 'docs/icon.png', ...fonts]) {
  copyFileSync(join(root, f), join(www, f.split('/').pop()))
}
console.log(`web UI in ${www}`)

// ------------------------------------------------------------ Android

if (['android', 'install'].includes(process.argv[2])) android(process.argv[2] === 'install')

// JAVA_HOME, else the javac on the PATH, else where a JDK usually is: Android Studio brings one.
function javaHome() {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME
  try { execFileSync('javac', ['-version'], { stdio: 'ignore' }); return '' } catch { /* not on the PATH */ }
  const inside = d => (existsSync(d) ? readdirSync(d).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(n => join(d, n)) : [])
  return [...inside(join(homedir(), 'AppData', 'Local', 'Programs', 'Java')), ...inside('C:\\Program Files\\Java'), ...inside('C:\\Program Files\\Eclipse Adoptium'),
    'C:\\Program Files\\Android\\Android Studio\\jbr', '/Applications/Android Studio.app/Contents/jbr/Contents/Home']
    .find(d => existsSync(join(d, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac'))) ?? ''
}

function android(install) {
  const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), 'AppData', 'Local', 'Android', 'Sdk'), join(homedir(), 'Library', 'Android', 'sdk'), join(homedir(), 'Android', 'Sdk')]
    .find(d => d && existsSync(join(d, 'platforms')))
  if (!sdk) fail('The Android SDK was not found. Set ANDROID_HOME. See mobile/README.md.')
  const newest = dir => {
    const names = readdirSync(join(sdk, dir)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return join(sdk, dir, names.at(-1) ?? fail(`Nothing in ${join(sdk, dir)}.`))
  }
  const tools = newest('build-tools'), jar = join(newest('platforms'), 'android.jar')
  const win = process.platform === 'win32'
  const java = javaHome()
  const jdk = name => (java ? join(java, 'bin', name) : name)
  const run = (command, args) => {
    try {
      // d8 and apksigner are scripts around a jar: Windows runs them through its shell, which needs the quoting.
      if (win && /\.bat$/.test(command)) execSync([command, ...args].map(a => `"${a}"`).join(' '), { stdio: 'inherit' })
      else execFileSync(command, args, { stdio: 'inherit' })
    } catch (e) {
      fail(e.code === 'ENOENT' ? `${command} was not found. See mobile/README.md.` : `${command} failed.`)
    }
  }
  if (java) { // d8 and apksigner look for it themselves
    process.env.JAVA_HOME = java
    process.env.PATH = join(java, 'bin') + delimiter + process.env.PATH
  }

  const work = join(out, 'android'), src = join(here, 'android')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(join(work, 'classes'), { recursive: true })
  mkdirSync(join(work, 'dex'))
  const unsigned = join(work, 'unsigned.apk'), aligned = join(work, 'aligned.apk'), apk = join(out, 'Still.apk')
  const version = createRequire(join(root, 'package.json'))('./package.json').version
  const code = version.split('.').reduce((n, x) => n * 1000 + Number(x), 0)

  run(join(tools, 'aapt2'), ['compile', '--dir', join(src, 'res'), '-o', join(work, 'res.zip')])
  run(join(tools, 'aapt2'), ['link', '-I', jar, '--manifest', join(src, 'AndroidManifest.xml'), '-A', www,
    '--java', join(work, 'gen'), '--min-sdk-version', '29', '--target-sdk-version', '35', '--version-code', String(code), '--version-name', version,
    '-o', unsigned, join(work, 'res.zip')])
  const files = (dir, end) => readdirSync(dir, { recursive: true }).filter(f => f.endsWith(end)).map(f => join(dir, f))
  run(jdk('javac'), ['--release', '11', '-classpath', jar, '-d', join(work, 'classes'), '-Xlint:-options', ...files(join(src, 'java'), '.java'), ...files(join(work, 'gen'), '.java')])
  run(join(tools, win ? 'd8.bat' : 'd8'), ['--release', '--min-api', '29', '--lib', jar, '--output', join(work, 'dex'), ...files(join(work, 'classes'), '.class')])
  run(jdk('jar'), ['--update', '--file', unsigned, '-C', join(work, 'dex'), 'classes.dex'])
  run(join(tools, 'zipalign'), ['-f', '-p', '4', unsigned, aligned])

  // Signed with a key of this computer's own, which is enough to install it by hand. A store wants another.
  const key = process.env.STILL_KEYSTORE || join(homedir(), '.android', 'debug.keystore')
  const pass = process.env.STILL_KEYSTORE_PASS || 'android'
  if (!existsSync(key)) {
    mkdirSync(dirname(key), { recursive: true })
    run(jdk('keytool'), ['-genkeypair', '-keystore', key, '-storepass', pass, '-keypass', pass, '-alias', 'androiddebugkey', '-keyalg', 'RSA', '-validity', '10000', '-dname', 'CN=Android Debug,O=Android,C=US'])
  }
  run(join(tools, win ? 'apksigner.bat' : 'apksigner'), ['sign', '--ks', key, '--ks-pass', `pass:${pass}`, '--out', apk, aligned])
  console.log(apk)
  if (!install) return console.log('To put it on a phone with USB debugging on: node mobile/build.mjs install')
  const adb = join(sdk, 'platform-tools', 'adb')
  run(adb, ['install', '-r', apk])
  run(adb, ['shell', 'am', 'start', '-n', 'app.still.mobile/.MainActivity'])
}

function fail(message) {
  console.error(message)
  process.exit(1)
}
