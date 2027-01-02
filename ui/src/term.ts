// One xterm.js view per session. Lives as long as the session, mounts wherever the canvas puts it.

import { type IDisposable, type ITheme, Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { b64, boot, type Held, mobile, mod, pc, rpc, send, typed, windows } from './bridge'
import { calm } from './motion'
import { type Reader } from './reader'
import { type Session, isAgent, mine, sess, ws } from './store'
import { cssVars, termColors, themeById } from './themes'
import { carry } from './connect'
import { h, icon, toast } from './ui'
import { tr } from './words'

export const MONO = '"Berkeley Mono", "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace'
const system = matchMedia('(prefers-color-scheme: dark)')
/** Light or dark as the app shows: the system's, unless the page had to make the choice itself (settings.ts). */
const isDark = (): boolean => (document.documentElement.style.colorScheme || (system.matches ? 'dark' : 'light')) === 'dark'

/** The theme a session draws in: its own, else the app's. */
export const themeFor = (s?: Session): string => s?.theme || ws.settings.theme
export const themeDark = (id: string): boolean => themeById(id)?.dark ?? isDark()

export function termTheme(id = ws.settings.theme): ITheme {
  const t = themeById(id)
  if (t) return termColors(t)
  return isDark()
    ? {
        background: '#17191b', foreground: '#e3e6e2', cursor: '#d8dfff', cursorAccent: '#17191b',
        selectionBackground: 'rgba(166,189,255,.28)', selectionInactiveBackground: 'rgba(166,189,255,.14)',
        scrollbarSliderBackground: 'rgba(255,255,255,.3)', scrollbarSliderHoverBackground: 'rgba(255,255,255,.44)', scrollbarSliderActiveBackground: 'rgba(255,255,255,.54)',
        black: '#2a2e31', red: '#f07a7a', green: '#8ccf8c', yellow: '#e3c27a', blue: '#8aaeff', magenta: '#c79bf2', cyan: '#7ccbd6', white: '#d8dcd8',
        brightBlack: '#6b7270', brightRed: '#ff9a9a', brightGreen: '#a8e0a8', brightYellow: '#f0d595', brightBlue: '#a6bdff', brightMagenta: '#d9b5fa', brightCyan: '#9bdce5', brightWhite: '#f4f6f3',
      }
    : {
        background: '#fcfcfa', foreground: '#202320', cursor: '#355cba', cursorAccent: '#fcfcfa',
        selectionBackground: 'rgba(53,92,186,.2)', selectionInactiveBackground: 'rgba(53,92,186,.1)',
        scrollbarSliderBackground: 'rgba(0,0,0,.28)', scrollbarSliderHoverBackground: 'rgba(0,0,0,.42)', scrollbarSliderActiveBackground: 'rgba(0,0,0,.52)',
        black: '#202320', red: '#c4423a', green: '#2f8a43', yellow: '#a06a00', blue: '#355cba', magenta: '#8b47b8', cyan: '#1a7f8e', white: '#c9ccc6',
        brightBlack: '#7a807a', brightRed: '#d9534a', brightGreen: '#3ba055', brightYellow: '#b98a1a', brightBlue: '#4a72d6', brightMagenta: '#a35dcc', brightCyan: '#2794a3', brightWhite: '#f3f4f1',
      }
}

/** Hears what the user types into a live session. Set by actions. */
let inputHook: (sid: string, d: string) => void = () => {}
export function onInput(fn: (sid: string, d: string) => void): void { inputHook = fn }

/** Hears terminal titles from live output, never from replays. Set by actions. */
let titleHook: (sid: string, title: string) => void = () => {}
export function onTitle(fn: (sid: string, title: string) => void): void { titleHook = fn }

/** Hears terminal notifications (OSC 9) from live output, never from replays. Set by actions. */
let notifyHook: (sid: string, text: string) => void = () => {}
export function onNotify(fn: (sid: string, text: string) => void): void { notifyHook = fn }

/** Hears what Antigravity reports of itself (OSC 7501). A replay's last report is the current one. Set by actions. */
let statusHook: (sid: string, d: string) => void = () => {}
export function onStatus(fn: (sid: string, d: string) => void): void { statusHook = fn }

export interface RunInfo {
  id: string; pid: number; child: number; started: number; cols: number; rows: number; rcols: number; rrows: number
  trunc: number; alt: number; kp: number; modes: Record<string, number>; claude: string
}

const enc = new TextEncoder()

function concat(parts: Uint8Array[], len: number): Uint8Array {
  if (parts.length === 1) return parts[0]
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

/** The output in a replay's records, each with its type, length and time in front (native/worker.c). */
function* printed(d: Uint8Array): Generator<Uint8Array> {
  for (let off = 0; off + 13 <= d.length;) {
    const l = (d[off + 1] | (d[off + 2] << 8) | (d[off + 3] << 16) | (d[off + 4] << 24)) >>> 0
    if (off + 13 + l > d.length) return
    if (d[off] === 0x6f) yield d.subarray(off + 13, off + 13 + l)
    off += 13 + l
  }
}

/** How much of a run's last output is kept, to say after a lost connection where to go on. An agent at work redraws
 *  the same few lines, so it takes some to be found in one place only. */
const LAST = 1 << 10

/** ⌘-click opens a link, as in Terminal: a plain click belongs to the selection and to the program. Web links
 *  go to the browser, and a file link to the editor. On a phone, which has no ⌘, a tap does. */
function openLink(e: MouseEvent, uri: string, away = false): void {
  if (!mod(e) && !mobile) return
  if (/^https?:/i.test(uri)) void rpc('open.url', { url: uri })
  else if (/^file:/i.test(uri) && !away) { // a file on a server is no file of this computer's
    try { void rpc('open.file', { path: decodeURIComponent(new URL(uri).pathname), app: ws.settings.editor }) } catch { /* not a path */ }
  }
}

// A terminal keeps its WebGL renderer for a while after it leaves the screen: making one takes tens of milliseconds,
// most of what switching sessions costs. A page holds only so many, so the ones longest out of sight give theirs up.
const GL_IDLE = 6, GL_MAX = 12
const glIdle: TermView[] = []
let glCount = 0

/** The keys that page an agent's screen up and down. */
const PAGES = /^\x1b\[(?:[56](?:;\d+)?~|1;[2-8][HF])$/

/** What a terminal sends unasked by its user: its kind, where the cursor is, a mode, its colors, its size, and
 *  that it took or lost the keyboard. */
const ANSWER = /^(?:\x1b\[[?>]?[\d;]*c|\x1b\[\??\d+;\d+(?:;\d+)?R|\x1b\[\?[\d;]+\$y|\x1b\[\d*n|\x1b\[[468];\d+;\d+t|\x1b\[\?\d*u|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[[IO])+$/

/** For this long after a key, the wheel or a new size, what the program draws is its answer to that. */
const POKED = 1500
/** A program that draws by itself again within this long has kept drawing. */
export const PAUSE = 2000

export class TermView {
  readonly el: HTMLElement
  private host: HTMLElement
  readonly term: Terminal
  private fit = new FitAddon()
  private search = new SearchAddon()
  private gl?: WebglAddon
  private opened = false
  mounted = false
  run: string | null = null
  live = false
  replaying = false
  private pending: Uint8Array[] = []
  /** The last of what this run printed here, on a server (`after`). */
  private last: Uint8Array | undefined
  private veil?: HTMLElement
  private endbar?: HTMLElement
  private jump?: HTMLElement
  private findbar?: HTMLElement
  private findCount?: IDisposable
  private ro?: ResizeObserver
  private fitTimer = 0
  private sent = ''
  /** On a server one window sets a terminal's size: the size it has, the size this window would give it, and
   *  whether this is that window. */
  private pty?: { cols: number; rows: number }
  private want?: { cols: number; rows: number }
  private holding = false
  private sizeTimer = 0
  private chip?: HTMLElement
  /** When the screen last changed (the program drew, or it got a new size), and since when and until when the
   *  program last kept drawing by itself: with nobody having just typed, scrolled or resized (`poked`), and no
   *  pause longer than `PAUSE`. A screen that keeps moving by itself is a program at work (`pulse` in actions). */
  outAt = 0
  selfFrom = 0
  selfAt = 0
  private poked = 0
  /** What is typed while Still itself works the prompt: it goes there after. */
  hold?: string[]
  title = ''
  /** The last thing Antigravity reported of itself in this run. */
  private status = ''
  info?: RunInfo
  /** Called once the first frame of a (re)attached run is in sync. */
  onSynced?: () => void

  constructor(readonly sid: string) {
    this.host = h('div', { class: 'xt' })
    this.el = h('div', { class: 'term inert', 'data-sid': sid }, this.host)
    const st = ws.settings
    // The terminal of a session on a server is that machine's, so its system says whether it is ConPTY. A server
    // doesn't say which build of Windows it is, and any that is likely is new enough to reflow.
    const on = sess(sid)?.host
    const conpty = on ? ws.hosts?.[on]?.os === 'windows' : windows
    this.term = new Terminal({
      fontFamily: st.fontFamily || MONO,
      fontSize: st.fontSize,
      lineHeight: st.lineHeight,
      fontWeight: '400',
      fontWeightBold: '600',
      cursorBlink: false,
      cursorStyle: 'block',
      cursorInactiveStyle: 'outline',
      scrollback: 10000,
      allowProposedApi: true,
      macOptionIsMeta: st.optionMeta,
      macOptionClickForcesSelection: true,
      minimumContrastRatio: st.minContrast,
      drawBoldTextInBrightColors: false,
      rescaleOverlappingGlyphs: true,
      smoothScrollDuration: 0,
      theme: termTheme(),
      // Hyperlinks a program marks itself (OSC 8), which is how agents print most of theirs.
      linkHandler: { activate: (e, uri) => openLink(e, uri, !!sess(this.sid)?.host), allowNonHttpProtocols: true },
      // ConPTY wraps and repaints its own way, and the terminal has to know to reflow with it.
      ...(conpty ? { windowsPty: { backend: 'conpty' as const, buildNumber: on ? 22000 : boot.build } } : {}),
    })
    this.term.loadAddon(this.fit)
    this.term.loadAddon(this.search)
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = '11'
    this.term.loadAddon(new WebLinksAddon(openLink))
    this.colors()

    this.term.onData(d => {
      if (!this.run || !this.live || this.replaying) return
      if (PAGES.test(d) && this.theirs() && isAgent(sess(this.sid)?.kind)) { this.front?.aside(); return }
      // What the terminal says by itself is an answer to the program, not typing. On a server the two part ways:
      // every copy of a shared terminal answers, and the program must hear one.
      const answer = ANSWER.test(d)
      if (this.hold && !answer) { this.hold.push(d); return }
      send(answer ? 'wa' : 'w', { id: this.run, d })
      if (answer) return
      this.poked = performance.now()
      if (!d.startsWith('\x1b[<') && !d.startsWith('\x1b[M')) inputHook(this.sid, d) // mouse reports aren't typing
    })
    // A smaller size cuts the last lines off until the program has drawn anew: a screen like that says nothing yet.
    this.term.onResize(() => { this.outAt = performance.now() })
    this.term.onBinary(d => { if (this.run && this.live && !this.replaying) { send('wb', { id: this.run, d }); this.poked = performance.now() } })
    this.term.onTitleChange(t => { this.title = t; if (this.live && !this.replaying) titleHook(this.sid, t) })
    // "4;…" is a progress report, not a message.
    this.term.parser.registerOscHandler(9, d => { if (this.live && !this.replaying && !d.startsWith('4;')) notifyHook(this.sid, d); return true })
    this.term.parser.registerOscHandler(7501, d => { this.status = d; if (this.live && !this.replaying) statusHook(this.sid, d); return true })
    this.term.onScroll(() => this.updateJump())
    this.term.attachCustomKeyEventHandler(e => {
      if (e.type !== 'keydown') return true
      if (e.metaKey) return false
      // Windows has no ⌘: Ctrl+V pastes, and Ctrl+C copies while something is selected, as Windows Terminal does.
      // Linux keeps both for the program, as its terminals do: there Ctrl+Shift+C copies, and the webview pastes on Ctrl+Shift+V.
      if (pc && e.ctrlKey && !e.altKey) {
        if (windows && e.code === 'KeyV') return false // the webview pastes, and the terminal takes what it pastes
        if (e.code === 'KeyC' && (e.shiftKey || windows && this.term.hasSelection())) {
          if (this.term.hasSelection()) void rpc('clip.write', { text: this.term.getSelection() })
          this.term.clearSelection()
          e.preventDefault()
          return false
        }
      }
      // Shift+Enter adds a line in an agent's prompt: Claude and Antigravity take Esc Enter, Codex Ctrl+J.
      const kind = sess(this.sid)?.kind
      if (e.key === 'Enter' && e.shiftKey && !e.altKey && !e.ctrlKey && isAgent(kind)) {
        if (this.run && this.live && !this.replaying) { send('w', { id: this.run, d: kind === 'codex' ? '\n' : '\x1b\r' }); this.poked = performance.now() }
        e.preventDefault()
        return false
      }
      return true
    })
  }

  // ---------------------------------------------------------- placement

  mount(parent: HTMLElement): void {
    if (this.el.parentElement !== parent) parent.append(this.el)
    this.mounted = true
    if (!this.opened) {
      this.term.open(this.host)
      this.opened = true
    }
    this.glBusy()
    // The Linux app's WebKitGTK doesn't always show a WebGL canvas until the next frame, so the screen trails typing
    // by a key (seen on a Raspberry Pi 5). Its terminals use the DOM renderer. A browser on Linux, the Mac's
    // WKWebView and Windows' WebView2 keep WebGL.
    if (!this.gl && !(boot.os === 'linux' && !boot.web)) {
      while (glCount >= GL_MAX && glIdle.length) glIdle.shift()!.dropGl()
      try {
        const gl = new WebglAddon()
        gl.onContextLoss(() => { if (this.gl === gl) { this.glBusy(); this.dropGl() } })
        this.term.loadAddon(gl)
        this.gl = gl
        glCount++
      } catch { /* DOM renderer */ }
    }
    if (!this.ro) {
      // Windows on the board all change size with the app's window: they refit once it settles, not at every
      // step, so the programs in them don't redraw and scroll over and over.
      this.ro = new ResizeObserver(() => this.scheduleFit(this.el.closest('.win') ? 180 : 40))
    }
    this.ro.observe(this.host)
    this.scheduleFit(0)
  }

  unmount(): void {
    this.mounted = false
    this.ro?.disconnect()
    this.el.remove()
    if (this.gl && !glIdle.includes(this)) glIdle.push(this)
    while (glIdle.length > GL_IDLE) glIdle.shift()!.dropGl()
  }

  private glBusy(): void {
    const i = glIdle.indexOf(this)
    if (i >= 0) glIdle.splice(i, 1)
  }

  private dropGl(): void {
    if (!this.gl) return
    this.gl.dispose()
    this.gl = undefined
    glCount--
  }

  /** The session as its conversation, which stands before the terminal and takes the keyboard while it shows. */
  front?: Reader

  focus(): void { if (this.front?.on) this.front.focus(); else if (this.opened) this.term.focus() }

  /** Puts words where one writes in this session, as a file dropped on it does with its path. */
  /** Pastes into it, also where it hasn't been on the screen yet: xterm types the words then, and fails on the field it
   *  doesn't have, so that no Return would follow. */
  give(text: string): void {
    if (this.term.textarea) { this.term.paste(text); return }
    const t = text.replace(/\r?\n/g, '\r')
    this.term.input(this.term.modes.bracketedPasteMode ? `\x1b[200~${t.replace(/\x1b/g, '')}\x1b[201~` : t, true)
  }
  insert(text: string): void { if (this.front?.on) this.front.insert(text); else { this.term.paste(text); this.term.focus() } }
  /** Takes files that were dropped here: with the next message to an agent, else as their paths. */
  take(files: (Held | File)[]): void {
    if (this.front?.on && this.front.attach(files)) return
    const put = (list: Held[]) => { if (list.length) this.insert(list.map(f => typed(f.path)).join(' ') + ' ') }
    const s = sess(this.sid)
    if (!s?.host) { put(files as Held[]); return } // only a browser has them without a path, and no session of its own
    // Its computer has none of them: they go there first.
    void (async () => { const there: Held[] = []; for (const f of files) there.push(await carry(s, f)); return there })().then(put, e => toast(String((e as Error).message ?? e), true))
  }

  /** The program has asked for mouse reports, so the wheel goes to it rather than to the scrollback. One that draws the
   *  whole screen without them would get arrow keys, which in somebody else's session it doesn't (`wheel`). */
  takesWheel(): boolean { return this.opened && (this.term.modes.mouseTrackingMode !== 'none' || this.theirs() && this.term.buffer.active.type === 'alternate') }

  /** Whether the session is somebody else's. There is one screen for everyone who looks, so whoever started it is the
   *  one to scroll it: the others would move it for all. Their server sees to that too. */
  private theirs(): boolean { const s = sess(this.sid); return !!s?.host && !mine(s) }

  private wheelRest = 0
  /** Scrolls by a wheel event over this terminal, focused or not: a mouse-reporting app (Claude's full
   *  screen) gets wheel reports at the pointer, and anything else scrolls its scrollback. */
  wheel(e: WheelEvent): boolean {
    if (!this.opened) return false
    const screen = this.el.querySelector('.xterm-screen')
    const r = screen?.getBoundingClientRect()
    if (!r?.height) return false
    const cellH = r.height / this.term.rows
    this.wheelRest += e.deltaMode === 1 ? e.deltaY * cellH : e.deltaMode === 2 ? e.deltaY * r.height : e.deltaY
    const lines = Math.trunc(this.wheelRest / cellH)
    this.wheelRest -= lines * cellH
    if (!lines) return true
    if (this.theirs() && this.takesWheel()) { this.front?.aside(); return true }
    if (this.term.modes.mouseTrackingMode !== 'none') {
      if (!this.run || !this.live || this.replaying) return true
      const col = Math.min(this.term.cols, Math.max(1, Math.ceil((e.clientX - r.left) / (r.width / this.term.cols))))
      const row = Math.min(this.term.rows, Math.max(1, Math.ceil((e.clientY - r.top) / cellH)))
      const one = `\x1b[<${lines < 0 ? 64 : 65};${col};${row}M`
      // Up to a screenful at once: a busy page gets its wheel events late and merged into few large ones, and
      // a smaller limit threw most of that distance away.
      send('w', { id: this.run, d: one.repeat(Math.min(Math.abs(lines), this.term.rows)) })
      this.poked = performance.now()
    } else if (this.term.buffer.active.type === 'normal') this.term.scrollLines(lines)
    else return false
    return true
  }

  dispose(): void {
    if (this.run) send('detach', { id: this.run })
    this.ro?.disconnect()
    this.glBusy()
    this.dropGl()
    this.term.dispose()
    this.el.remove()
  }

  scheduleFit(delay = 40): void {
    clearTimeout(this.fitTimer)
    this.fitTimer = window.setTimeout(() => this.doFit(), delay)
  }

  doFit(): void {
    if (!this.mounted || !this.opened || this.host.clientWidth < 20 || this.host.clientHeight < 20) return
    const d = this.fit.proposeDimensions()
    if (!d || !isFinite(d.cols) || !isFinite(d.rows)) return
    const o = this.term.options, base = ws.settings.fontSize
    // What fits this window in the font of the settings. `d` was measured in the font in use, which is smaller
    // while someone else's size shows.
    const k = (o.fontSize || base) / base
    const cols = Math.max(20, Math.floor(d.cols * k)), rows = Math.max(4, Math.floor(d.rows * k))
    this.want = { cols, rows }
    const pty = this.live ? this.pty : undefined
    if (!mobile && pty && pty.cols === cols && pty.rows === rows) this.holding = true
    // A terminal on a server has the size of one window, its owner's. In any other window it is drawn at that
    // size, in a smaller font where it has to be, so that everyone who watches sees the same lines.
    if (pty && !this.holding) {
      // A phone pans sideways and up, so there a large terminal doesn't shrink out of reading to fit.
      const across = Math.max(mobile ? 8 / base : 0, cols / pty.cols)
      const size = Math.max(6, Math.floor(base * Math.min(1, across, mobile ? 1 : rows / pty.rows) * 2) / 2)
      if (o.fontSize !== size) o.fontSize = size
      if (pty.cols !== this.term.cols || pty.rows !== this.term.rows) this.term.resize(pty.cols, pty.rows)
    } else {
      if (o.fontSize !== base) { o.fontSize = base; this.scheduleFit(30) } // measured again in its own font
      if (cols !== this.term.cols || rows !== this.term.rows) this.term.resize(cols, rows)
    }
    this.syncSize()
  }

  syncSize(): void {
    // A phone never sizes a terminal: the program would draw for a phone's width on the computer too.
    if (!this.run || !this.live || this.replaying || mobile) return
    const { cols, rows } = this.pty && this.want ? this.want : this.term
    const k = `${cols}x${rows}`
    if (k === this.sent) return
    this.sent = k
    send('resize', { id: this.run, cols, rows })
    this.poked = performance.now()
    if (!this.pty) return
    // The server gives the terminal this size if it is this window's to set. If it doesn't, the size it has shows.
    clearTimeout(this.sizeTimer)
    this.sizeTimer = window.setTimeout(() => {
      if (this.pty && this.want && (this.pty.cols !== this.want.cols || this.pty.rows !== this.want.rows)) { this.holding = false; this.doFit() }
    }, 600)
  }

  /** The terminal has a new size, set by the window it follows. */
  sized(cols: number, rows: number): void {
    // A session of this computer is this window's to size: what its worker says is this window's own, repeated.
    if (!sess(this.sid)?.host) return
    this.pty = { cols, rows }
    this.holding = !mobile && !!this.want && this.want.cols === cols && this.want.rows === rows
    if (!this.replaying) this.doFit()
  }

  /** The server can't be reached, or the session is no longer shown to you. It runs on there. */
  away(why: string): void {
    this.live = false
    this.typing()
    this.showVeil(why)
  }

  /** Says over the terminal who else writes in the session. */
  typing(who: Node[] = []): void {
    this.chip?.remove()
    this.chip = who.length ? h('div', { class: 'term-typing' }, ...who) : undefined
    if (this.chip) this.el.append(this.chip)
  }

  /** Until then, what is drawn may be somebody's typing. */
  touched(until: number): void { this.poked = performance.now() + until - Date.now() }

  size(): { cols: number; rows: number } {
    if (this.mounted && this.opened) {
      const d = this.fit.proposeDimensions()
      if (d && isFinite(d.cols) && isFinite(d.rows)) return { cols: Math.max(20, d.cols), rows: Math.max(4, d.rows) }
    }
    return { cols: this.term.cols, rows: this.term.rows }
  }

  applySettings(): void {
    const st = ws.settings
    const o = this.term.options
    o.fontFamily = st.fontFamily || MONO
    o.fontSize = st.fontSize
    o.lineHeight = st.lineHeight
    o.macOptionIsMeta = st.optionMeta
    this.colors()
    this.scheduleFit(0)
    this.front?.paint()
  }

  /** Claude draws in the theme it started with. Started in the other brightness (or unknown), its faint
   *  colors are raised until they read on this background. */
  colors(): void {
    const st = ws.settings.minContrast
    const s = sess(this.sid)
    const rec = s?.kind === 'claude' ? s.runs[s.runs.length - 1] : undefined
    const id = themeFor(s)
    this.term.options.minimumContrastRatio = !rec || rec.dark === themeDark(id) ? st : Math.max(st, 4.5)
    this.term.options.theme = termTheme(id)
    // A theme of its own colors the whole view, so what Still draws over the terminal reads on it too.
    const own = id !== ws.settings.theme ? themeById(id) : undefined
    for (const k of [...Object.keys(cssVars(themeById('paper')!)), 'background', 'color']) this.el.style.removeProperty(k)
    if (own) for (const [k, v] of Object.entries({ ...cssVars(own), background: own.bg, color: own.text })) this.el.style.setProperty(k, v)
  }

  // ---------------------------------------------------------- runs

  /** Binds this view to a run. `fresh` keeps what is on screen (a new run in the same session). */
  attach(runId: string, fresh: boolean): void {
    if (this.run !== runId) { this.title = this.status = ''; this.last = undefined } // the last run's say nothing of this one
    this.run = runId
    this.live = true
    this.sent = ''
    this.pty = undefined
    this.holding = false
    this.freshAttach = fresh
    this.el.classList.remove('inert')
    this.term.options.disableStdin = false
    this.clearEnd()
    if (!fresh) this.showVeil(tr('Reconnecting…'))
    // One without a run takes no keys, so a session that was selected while it was stopped gets them now, unless they
    // went elsewhere meanwhile.
    if (!mobile && this.mounted && document.activeElement === document.body && this.el.closest('.group.focused, .win.focused')) this.focus()
  }
  private freshAttach = false

  /** What to ask a server to go on after when a run is attached again (`run.attach`): the end of what this terminal has
   *  of it. Nothing when it has none, or is still playing what came before. */
  after(runId: string): string | undefined {
    return this.run === runId && this.last && !this.replaying ? btoa(String.fromCharCode(...this.last)) : undefined
  }

  /** Keeps the end of what is printed. */
  private keep(b: Uint8Array): void {
    if (b.length >= LAST) this.last = b.slice(-LAST)
    else if (b.length) { const all = this.last ? concat([this.last, b], this.last.length + b.length) : b.slice(); this.last = all.length > LAST ? all.slice(-LAST) : all }
  }

  detach(): void {
    if (this.run) send('detach', { id: this.run })
    this.live = false
    this.onSynced?.()
  }

  markEnded(): void {
    this.live = false
    this.onSynced?.()
    this.el.classList.add('inert')
    this.term.options.disableStdin = true
  }

  /** The size before a run was attached, at which what came `since` begins: somebody may have changed it meanwhile. */
  private had = [0, 0]

  onInfo(info: RunInfo): void {
    this.info = info
    this.had = [this.term.cols, this.term.rows]
    if (sess(this.sid)?.host) this.sized(info.cols, info.rows)
  }

  /** Output played back (a saved run, or what a reattached one printed before) doesn't rush past: the terminal
   *  stays out of sight until it is all there, then fades in. */
  private cover(on: boolean): void { this.el.classList.toggle('playing', on) }

  /** `cut`: the app left out the start of what a full-screen program printed. `since`: the server sent only what came
   *  after what is here already (`after`), so the screen stays and that is added to it. */
  async onReplay(data: Uint8Array, cut = false, since = false): Promise<void> {
    if (sess(this.sid)?.host) {
      if (!since) this.last = undefined
      for (const b of printed(data)) this.keep(b)
    }
    const stays = since || this.freshAttach
    if (!since) this.status = ''
    const info = this.info
    // With the start gone (left out, or dropped by a full buffer) a full-screen program is asked to draw its
    // screen again, and the terminal shows once that has had a moment to land, not half a picture before it.
    const repaint = !since && !!info?.alt && (cut || !!info.trunc)
    clearTimeout(this.revealTimer)
    this.replaying = true
    if (!stays) { this.cover(true); this.term.reset() }
    try {
      await this.play(...(since ? this.had : stays ? [0, 0] : [info?.rcols ?? 0, info?.rrows ?? 0]) as [number, number], data)
      if (info && !stays) {
        let fix = ''
        const isAlt = this.term.buffer.active.type === 'alternate'
        if (!!info.alt !== isAlt) fix += info.alt ? '\x1b[?1049h' : '\x1b[?1049l'
        for (const m in info.modes) fix += `\x1b[?${m}${info.modes[m] ? 'h' : 'l'}`
        fix += info.kp ? '\x1b=' : '\x1b>'
        await new Promise<void>(r => this.term.write(fix, r))
      }
    } finally {
      this.replaying = false
      this.doFit() // before it shows, so it appears at its size
      if (!repaint) this.cover(false)
    }
    if (this.live && this.title) titleHook(this.sid, this.title) // the replay's last title is the current one
    if (this.live && this.status) statusHook(this.sid, this.status)
    const p = this.pending
    this.pending = []
    for (const b of p) this.term.write(b)
    this.syncSize()
    if (repaint) {
      if (this.run) send('nudge', { id: this.run })
      this.poked = performance.now()
      this.awaited = true
      this.revealIn(1000) // a program that draws nothing shows what was replayed
    } else this.hideVeil()
    this.updateJump()
    this.onSynced?.()
  }

  private awaited = false
  private revealTimer = 0
  private revealIn(ms: number): void {
    clearTimeout(this.revealTimer)
    this.revealTimer = window.setTimeout(() => { this.awaited = false; this.cover(false); this.hideVeil() }, ms)
  }

  data(b: Uint8Array): void {
    if (sess(this.sid)?.host) this.keep(b)
    if (this.replaying) { this.pending.push(b); return }
    if (this.awaited) { this.awaited = false; this.revealIn(200) }
    const now = (this.outAt = performance.now())
    if (now - this.poked > POKED) {
      if (now - this.selfAt > PAUSE) this.selfFrom = now
      this.selfAt = now
    }
    this.term.write(b, () => this.updateJumpSoon())
  }

  /** Plays journal records (output and resizes) into the terminal. */
  async play(cols: number, rows: number, d: Uint8Array): Promise<void> {
    if (cols > 1 && rows > 0 && (cols !== this.term.cols || rows !== this.term.rows)) this.term.resize(cols, rows)
    let parts: Uint8Array[] = []
    let len = 0
    const flush = () => new Promise<void>(res => {
      if (!len) return res()
      const b = concat(parts, len)
      parts = []
      len = 0
      this.term.write(b, res)
    })
    let off = 0
    while (off + 13 <= d.length) {
      const t = d[off]
      const l = (d[off + 1] | (d[off + 2] << 8) | (d[off + 3] << 16) | (d[off + 4] << 24)) >>> 0
      if (off + 13 + l > d.length) break
      const p = d.subarray(off + 13, off + 13 + l)
      if (t === 0x6f) { parts.push(p); len += l }
      else if (t === 0x72 && l >= 4) {
        await flush()
        const c = p[0] | (p[1] << 8), r = p[2] | (p[3] << 8)
        if (c > 1 && r > 0 && (c !== this.term.cols || r !== this.term.rows)) this.term.resize(c, r)
      }
      off += 13 + l
    }
    await flush()
  }

  /** Shows a finished run's saved output. The view stays inert. */
  async showHistory(runId: string): Promise<boolean> {
    // A long run takes a moment to read and play: it says so, instead of leaving an empty pane.
    const slow = window.setTimeout(() => this.showVeil(tr('Loading…')), 250)
    this.cover(true)
    try {
      const hist = await rpc<any>('run.history', { id: runId, max: 4 << 20, host: sess(this.sid)?.host }).catch(() => null)
      // A run attached while this was read (a teammate started the session again): its screen stays.
      if (!hist || hist.none || this.live) return false
      this.replaying = true
      this.last = undefined
      this.term.reset()
      await this.play(hist.cols, hist.rows, b64(hist.b64))
      // leave alternate screen so the history reads as a transcript
      if (this.term.buffer.active.type === 'alternate') await new Promise<void>(r => this.term.write('\x1b[?1049l\x1b[?25h', r))
      this.replaying = false
      this.doFit()
      return true
    } finally {
      this.replaying = false
      clearTimeout(slow)
      this.hideVeil()
      this.cover(false)
    }
  }

  writeNote(text: string): void {
    const cols = Math.max(20, this.term.cols)
    const label = ` ${text} `
    const side = Math.max(2, Math.floor((cols - label.length) / 2) - 1)
    this.term.write(enc.encode(`\r\n\x1b[0m\x1b[2m${'─'.repeat(side)}${label}${'─'.repeat(side)}\x1b[0m\r\n`))
  }

  writeError(text: string): void {
    this.term.write(enc.encode(`\r\n\x1b[0m\x1b[31m${text}\x1b[0m\r\n`))
  }

  // ---------------------------------------------------------- chrome

  showVeil(text: string): void {
    this.veil?.remove()
    this.veil = h('div', { class: 'veil' }, h('span', null, text))
    this.el.append(this.veil)
  }

  hideVeil(): void {
    const v = this.veil
    if (!v) return
    this.veil = undefined
    v.classList.add('gone')
    setTimeout(() => v.remove(), 140)
  }

  /** Shows a card over the terminal: ended, not started, or still stopping. This is asked on every redraw, so a card
   *  that says the same stays as it is: a new one would lose a press on its buttons. It rises into place only when
   *  `rise` says something just happened, never because a view was opened or drawn again. */
  showEnd(card: HTMLElement, rise = false): void {
    if (this.endbar?.outerHTML === card.outerHTML) return
    this.clearEnd()
    this.endbar = card
    this.el.append(card)
    if (rise && !calm()) card.animate([{ opacity: 0, transform: 'translate(-50%, 6px)' }], { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' })
  }

  clearEnd(): void {
    this.endbar?.remove()
    this.endbar = undefined
  }

  private jumpTimer = 0
  private updateJumpSoon(): void {
    if (this.jumpTimer) return
    this.jumpTimer = window.setTimeout(() => { this.jumpTimer = 0; this.updateJump() }, 150)
  }

  private updateJump(): void {
    const b = this.term.buffer.active
    const away = b.viewportY < b.baseY - 1
    this.el.classList.toggle('away', away)
    if (away && !this.jump) {
      this.jump = h('button', { class: 'live-jump', onclick: () => { this.term.scrollToBottom(); this.focus() } }, icon('arrowDown'), tr('Jump to live'))
      this.el.append(this.jump)
    } else if (!away && this.jump) {
      this.jump.remove()
      this.jump = undefined
    }
  }

  openFind(): void {
    if (this.front?.on) { this.front.openFind(); return }
    if (this.findbar) { this.findbar.querySelector('input')!.select(); return }
    const input = h('input', { type: 'text', placeholder: tr('Find'), spellcheck: 'false' }) as HTMLInputElement
    const cnt = h('span', { class: 'cnt' })
    const deco = {
      matchBackground: isDark() ? '#5a4a1f' : '#f5e3a8', activeMatchBackground: isDark() ? '#8a6a1f' : '#f0c75e',
      matchOverviewRuler: '#e3c27a', activeMatchColorOverviewRuler: '#e3a02a',
    }
    const go = (back = false) => {
      const q = input.value
      if (!q) { this.search.clearDecorations(); cnt.textContent = ''; return }
      back ? this.search.findPrevious(q, { decorations: deco }) : this.search.findNext(q, { decorations: deco, incremental: !back })
    }
    this.findCount = this.search.onDidChangeResults(r => { cnt.textContent = r.resultCount ? tr('{i} of {n}', { i: r.resultIndex + 1, n: r.resultCount }) : input.value ? tr('No results') : '' })
    input.addEventListener('input', () => go())
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey) }
      if (e.key === 'Escape') { e.preventDefault(); this.closeFind() }
    })
    this.findbar = h('div', { class: 'findbar' }, input, cnt,
      h('button', { class: 'ibtn', title: tr('Previous'), onclick: () => go(true) }, icon('back')),
      h('button', { class: 'ibtn', title: tr('Close'), onclick: () => this.closeFind() }, icon('close')))
    this.el.append(this.findbar)
    const sel = this.term.getSelection()
    if (sel && !sel.includes('\n')) input.value = sel
    input.focus()
    input.select()
    if (input.value) go()
  }

  closeFind(): void {
    this.search.clearDecorations()
    this.findCount?.dispose()
    this.findbar?.remove()
    this.findbar = undefined
    this.focus()
  }
}

export const terms = new Map<string, TermView>()

export function termFor(sid: string): TermView {
  let t = terms.get(sid)
  if (!t) terms.set(sid, (t = new TermView(sid)))
  return t
}

export function refreshTermThemes(): void { for (const t of terms.values()) t.colors() }
system.addEventListener('change', refreshTermThemes)
