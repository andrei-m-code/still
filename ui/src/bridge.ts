// The only door to the native side. Requests return promises; fire-and-forget messages carry input.

export interface Boot { ws: string; home: string; worker: string; runs: string; shell: string; version: string; debug?: boolean }

const w = window as any
export const boot: Boot = w.__STILL_BOOT__ ?? { ws: '', home: '/', worker: '', runs: '', shell: '/bin/zsh', version: 'dev' }
const handlers = w.webkit?.messageHandlers

export function rpc<T = any>(m: string, a: Record<string, unknown> = {}): Promise<T> {
  if (!handlers?.rpc) return Promise.reject(new Error('Native bridge unavailable'))
  return handlers.rpc.postMessage({ m, a }).then((r: string | null) => (r == null ? null : JSON.parse(r)))
}

export function send(m: string, a: Record<string, unknown> = {}): void {
  handlers?.still?.postMessage({ m, a })
}

/** Events the native side calls into. Modules assign their handlers. */
export interface NativeEvents {
  d(id: string, b64: string): void
  info(id: string, json: string): void
  replay(id: string, b64: string): void
  ev(id: string, json: string): void
  exit(id: string, s: string): void
  closed(id: string): void
  menu(cmd: string): void
  open(sid: string): void
  focus(on: boolean): void
  fullscreen(on: boolean): void
  drop(items: { path: string; dir: boolean }[], x: number, y: number): void
}
const noop = () => {}
export const native: NativeEvents = {
  d: noop, info: noop, replay: noop, ev: noop, exit: noop, closed: noop, menu: noop, open: noop, focus: noop, fullscreen: noop, drop: noop,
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
