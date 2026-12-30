// The only door to the native side. Requests return promises; fire-and-forget messages carry input.

import { hear } from './lang'

export interface Boot {
  ws: string; home: string; worker: string; runs: string; shell: string; version: string; debug?: boolean
  /** Set by the app for Windows and Linux (desktop/): the system, its build number, and where images load from. */
  os?: string; build?: number; img?: string
  /** Set by the page still-cloud-connector serves (web/): there is no computer of one's own behind it, only the server.
   *  `os` then says which system the visitor's keys are of. */
  web?: boolean
  /** The system's languages, the preferred one first, where the page can't tell by itself (lang.ts). */
  langs?: string[]
  /** Whether the app can write down what is said (`voice.start`, voice.ts): the Mac's, from macOS 26 on. */
  voice?: boolean
}

const w = window as any
export const boot: Boot = w.__STILL_BOOT__ ?? { ws: '', home: '/', worker: '', runs: '', shell: '/bin/zsh', version: 'dev' }
/** Whether this is the Windows app (desktop/). */
export const windows = boot.os === 'windows'
/** Windows or Linux, the builds of desktop/: Ctrl is the modifier there, and nothing of the Mac's is. */
export const pc = windows || boot.os === 'linux'
/** Whether this is the phone's page (mobile/), in the app on iOS or Android or in a phone's browser: Still Connect
 *  alone, on a touch screen. */
export const mobile = boot.os === 'ios' || boot.os === 'android'
/** Whether sessions have a chat (talk.ts). Off for now: nothing leads to it, and nothing of it is read. */
export const TALK: boolean = false
/** What this computer is called in a text (`{computer}`, words.ts). */
export const computer = boot.web ? 'browser' : windows ? 'PC' : pc ? 'computer' : mobile ? 'device' : 'Mac'
/** Whether an event holds the system's own modifier: ⌘ on the Mac, Ctrl elsewhere (AltGr reads as Ctrl+Alt). */
export const mod = (e: MouseEvent | KeyboardEvent): boolean => (pc ? e.ctrlKey && !e.altKey : e.metaKey)

const handlers = w.__STILL_HOST__ ?? w.webkit?.messageHandlers

/** Why something failed comes in English, and is given in the language of the moment. `said` is what came. */
export function rpc<T = any>(m: string, a: Record<string, unknown> = {}): Promise<T> {
  if (!handlers?.rpc) return Promise.reject(new Error('Native bridge unavailable'))
  return handlers.rpc.postMessage({ m, a }).then((r: string | null) => {
    const v = r == null ? null : JSON.parse(r)
    if (typeof v?.error === 'string') v.error = hear(v.error)
    return v
  }, (e: Error) => { throw Object.assign(new Error(hear(e)), { said: e.message }) })
}

export function send(m: string, a: Record<string, unknown> = {}): void {
  handlers?.still?.postMessage({ m, a })
}

/** Events the native side calls into. Modules assign their handlers. */
export interface NativeEvents {
  d(id: string, b64: string): void
  info(id: string, json: string): void
  replay(id: string, b64: string, cut?: boolean, since?: boolean): void
  ev(id: string, json: string): void
  exit(id: string, s: string): void
  /** A run's connection closed. For one on a server, `why` says so: ended, behind, denied or offline. */
  closed(id: string, why?: string): void
  /** A run on a server has a new terminal size, which someone's window set. */
  size(id: string, cols: number, rows: number): void
  /** What a server told, or what became of its connection (`up`, `down`, `denied`). */
  remote(host: string, name: string, data: any): void
  /** An invite link was opened, on a phone. */
  join(link: string): void
  menu(cmd: string): void
  open(sid: string): void
  focus(on: boolean): void
  /** The app is about to close: what waits to be saved is saved now. */
  flush(): void
  fullscreen(on: boolean): void
  /** Files let go of over the page: by their paths, or in a browser as they are. */
  drop(items: (Held | File)[], x: number, y: number): void
  /** Files are held over the page, there; out of it again below zero. */
  over(x: number, y: number): void
  /** Where the click fell that brought the window forward (macOS, which gives such a click to nobody). */
  clicked(x: number, y: number): void
  /** All that has been said since `voice.start`, or null once the microphone has gone away. */
  voice(text: string | null): void
  /** Whether a browser's page could start over now with nothing half written lost (web/src/fresh.ts). */
  canReload(): boolean
}
const noop = () => {}
export const native: NativeEvents = {
  d: noop, info: noop, replay: noop, ev: noop, exit: noop, closed: noop, size: noop, remote: noop, join: noop, menu: noop, open: noop, focus: noop, flush: noop, fullscreen: noop, drop: noop, over: noop, clicked: noop, voice: noop, canReload: () => false,
}
w.__still = native

const fromB64: ((s: string) => Uint8Array) | undefined = (Uint8Array as any).fromBase64
export function b64(s: string): Uint8Array {
  if (fromB64) return fromB64(s)
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** A file or folder of this computer, dropped or chosen. */
export interface Held { path: string; dir?: boolean; /** What shows of a picture that has gone to another computer. */ src?: string }
/** A path as one would type it for a shell or an agent. */
export function typed(path: string): string {
  if (!windows) return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`
  const p = path.replace(/\//g, '\\')
  if (/^[\w+=:.\\-]+$/.test(p)) return p
  // PowerShell reads $ and ` inside double quotes, so such a name goes in single ones.
  return /[$`]/.test(p) ? `'${p.replace(/'/g, "''")}'` : `"${p}"`
}
