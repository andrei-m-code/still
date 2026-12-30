// The Still Connect protocol over a browser's WebSocket, as native/Connect.swift and desktop/connect.go speak it:
// one connection to the server that served the page, and on it a channel for each open terminal. Each message
// holds frames, `channel:u32le type:u8 len:u32le payload`. Channel 0 is JSON.

import { type Device, sign } from './device'

export const SPEAKS = 1
const REPLAY_TAIL = 256 << 10
const QUIET = 12_000

/** `cloud`: the connection came through Still Cloud, which says who this is. */
export interface Hello { v: number; name: string; pin: string; nonce: string; version: string; os: string; accounts?: boolean; setup?: boolean; cloud?: string; linked?: string }

/** What the connection tells whoever holds it. */
export interface Listener {
  event(name: string, data: unknown): void
  frame(run: string, type: string, payload: Uint8Array): void
  /** The connection went. `signedIn`: it had been let in. */
  down(reason: string, signedIn: boolean): void
}

interface Waiting { ok(result: any): void; fail(e: Error): void }

/** The server turned this device away. Anything else that went wrong, a lost connection say, is no reason to
 *  forget who it is: it may have joined by a link, and have no password to come back with. */
export const turnedAway = (e: unknown): boolean => (e as { code?: string }).code === 'sign_in'

const joined = (parts: Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all
}

const utf8 = new TextEncoder()
const text = new TextDecoder()

export class Link {
  hello!: Hello
  up = false
  /** Why the server ended things, in its words. */
  lastWord = ''
  private ws!: WebSocket
  private ids = 0
  private last = 0
  private pending = new Map<number, Waiting>()
  private channels = new Map<number, string>()
  private runs = new Map<string, number>()
  /** What came of a long frame so far, by channel. */
  private pieces = new Map<number, Uint8Array[]>()
  private dead = false
  private heard = 0
  private asked = false
  private watch = 0
  listener: Listener = { event: () => {}, frame: () => {}, down: () => {} }

  /** Connects to the server that served this page, or to a path there that leads to one. Resolves once it
   *  has said hello. */
  open(path = '/'): Promise<Hello> {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`))
      ws.binaryType = 'arraybuffer'
      const give = window.setTimeout(() => this.close('The server can’t be reached.'), 10_000)
      this.greet = h => { clearTimeout(give); resolve(h) }
      this.lost = why => { clearTimeout(give); reject(new Error(why)) }
      ws.onmessage = e => { this.heard = Date.now(); this.read(new Uint8Array(e.data as ArrayBuffer)) }
      ws.onclose = () => this.close(this.lastWord || (this.up ? 'The connection to the server was lost.' : 'The server can’t be reached.'))
    })
  }

  private greet?: (h: Hello) => void
  private lost?: (why: string) => void

  close(why: string): void {
    if (this.dead) return
    this.dead = true
    clearInterval(this.watch)
    const was = this.up
    this.up = false
    try { this.ws.close() } catch { /* it is gone already */ }
    for (const w of this.pending.values()) w.fail(new Error(why))
    this.pending.clear()
    for (const run of this.runs.keys()) this.listener.frame(run, 'c', utf8.encode('offline'))
    this.runs.clear()
    this.channels.clear()
    this.lost?.(why)
    this.lost = undefined
    this.listener.down(why, was)
  }

  /** A browser doesn't show pings, so a connection that has said nothing for a while is asked something. It has
   *  `patience` to answer: less when somebody is back at a phone, which drops what it had open while it slept. */
  check(patience = 8_000): void {
    if (this.dead || !this.up || Date.now() - this.heard < QUIET) return
    if (this.asked) return
    this.asked = true
    const before = this.heard
    // No server knows this request. That it says so, in a few bytes, is all there is to hear.
    void this.call('ping').catch(() => {})
    window.setTimeout(() => { this.asked = false; if (this.heard === before) this.close('The connection to the server was lost.') }, patience)
  }

  private read(msg: Uint8Array): void {
    const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength)
    for (let at = 0; at + 9 <= msg.length && !this.dead;) {
      const channel = view.getUint32(at, true), type = String.fromCharCode(msg[at + 4]), length = view.getUint32(at + 5, true)
      at += 9
      if (length > msg.length - at) return
      let payload = msg.subarray(at, at + length)
      at += length
      const run = this.channels.get(channel)
      if (channel && run === undefined) continue // on its way when the channel closed
      // A long frame comes in pieces, `+`, up to one of its own type. Among those of an answer there may be events.
      const some = this.pieces.get(channel)
      if (type === '+') { if (some) some.push(payload); else this.pieces.set(channel, [payload]); continue }
      if (some && (channel || type === 'p')) {
        this.pieces.delete(channel)
        if (type !== 'c') payload = joined([...some, payload])
      }
      if (run === undefined) { this.control(type, payload); continue }
      if (type === 'c') { this.channels.delete(channel); if (this.runs.get(run) === channel) this.runs.delete(run) }
      this.listener.frame(run, type, payload)
    }
  }

  private control(type: string, payload: Uint8Array): void {
    let o: any
    try { o = JSON.parse(text.decode(payload)) } catch { return }
    if (type === 'p') {
      const w = this.pending.get(o.id)
      if (!w) return
      this.pending.delete(o.id)
      if (o.e) w.fail(Object.assign(new Error(o.e.message || 'The server refused.'), { code: o.e.code }))
      else w.ok(o.r)
    } else if (type === 'v') {
      if (o.e === 'hello') {
        if (o.d.v > SPEAKS) { this.close('This server is newer than this page. Reload it.'); return }
        this.hello = o.d
        this.watch = window.setInterval(() => this.check(), 4_000)
        this.greet?.(o.d)
        this.greet = undefined
      } else if (o.e === 'bye') this.lastWord = o.d?.reason ?? ''
      else this.listener.event(o.e, o.d)
    }
  }

  private write(channel: number, type: string, payload: Uint8Array): void {
    if (this.dead || this.ws.readyState !== WebSocket.OPEN) return
    const f = new Uint8Array(9 + payload.length), view = new DataView(f.buffer)
    view.setUint32(0, channel, true)
    f[4] = type.charCodeAt(0)
    view.setUint32(5, payload.length, true)
    f.set(payload, 9)
    this.ws.send(f)
  }

  call<T = any>(m: string, a: object = {}): Promise<T> {
    if (this.dead) return Promise.reject(new Error(`Not connected to ${this.hello?.name || 'the server'}.`))
    const id = ++this.ids
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail })
      this.write(0, 'q', utf8.encode(JSON.stringify({ id, m, a })))
    })
  }

  /** Signs in: `auth` for a device the server knows, `cloud` for one Still Cloud vouches for, the others with
   *  what a person typed. */
  async enter(method: 'auth' | 'signin' | 'setup' | 'join' | 'cloud', args: object, dev: Device, device = ''): Promise<{ person: string; device: string; project?: string }> {
    const purpose = method === 'auth' || method === 'join' ? method : 'signin'
    const sig = await sign(dev, purpose, this.hello.nonce, this.hello.pin)
    const give = setTimeout(() => this.close('The server can’t be reached.'), 15_000)
    const r = await this.call(method, { ...(method === 'auth' ? { device, sig } : { ...args, key: dev.publicKey, sig }), parts: true }).finally(() => clearTimeout(give)) // long frames may come in pieces
    this.up = true
    return r
  }

  // ------------------------------------------------------------ terminals

  /** `after`: the last of what the page has of this run, in base64. It is told only what came since, where that is found. */
  async attach(run: string, after?: string): Promise<boolean> {
    this.detach(run)
    const ch = ++this.last
    this.channels.set(ch, run)
    this.runs.set(run, ch)
    try {
      await this.call('run.open', { run, channel: ch, tail: REPLAY_TAIL, after })
    } catch {
      if (this.runs.get(run) === ch) { this.runs.delete(run); this.channels.delete(ch) }
      return false
    }
    if (this.runs.get(run) !== ch) return false
    this.write(ch, 'H', new Uint8Array(0))
    return true
  }

  send(run: string, type: string, payload: Uint8Array): void {
    const ch = this.runs.get(run)
    if (ch !== undefined) this.write(ch, type, payload)
  }

  detach(run: string): void {
    const ch = this.runs.get(run)
    if (ch === undefined) return
    this.runs.delete(run)
    this.channels.delete(ch)
    this.pieces.delete(ch)
    if (this.up) void this.call('run.close', { channel: ch }).catch(() => {})
  }

  detachAll(): void {
    for (const run of [...this.runs.keys()]) this.detach(run)
  }
}
