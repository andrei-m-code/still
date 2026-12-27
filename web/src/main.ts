// Still in a browser. This signs in to the server that served the page, then loads the desktop's own page
// (app.js) and stands where an app's native side does: requests that name the server go to it, and the few that
// are about "this computer" are answered by the browser.

import { deviceKey, forgetKey } from './device'
import { closeGate, gate } from './gate'
import { type Hello, Link, type Listener, turnedAway } from './link'

interface Known { device: string; person: string }
interface Env { name: string; os: string; home: string; shell: string }

const w = window as any
const deviceName = (): string => {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const system = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : 'Linux'
  return `${browser} on ${system}`
}

// What the browser keeps. A private window may keep nothing, and then it asks again next time.
const kept = {
  get(key: string): string { try { return localStorage.getItem(key) ?? '' } catch { return '' } },
  set(key: string, value: string): void { try { localStorage.setItem(key, value) } catch { /* full, or private */ } },
  drop(key: string): void { try { localStorage.removeItem(key) } catch { /* the same */ } },
}
const known = (pin: string): Known | null => { try { return JSON.parse(kept.get('still.device.' + pin)) } catch { return null } }

let link = new Link()
let me: Known
let pin = ''
let started = false

/** Why the page was started over, to say on the way in. */
function said(): string {
  try {
    const s = sessionStorage.getItem('still.why') ?? ''
    sessionStorage.removeItem('still.why')
    return s
  } catch { return '' }
}
function over(why: string): void {
  try { sessionStorage.setItem('still.why', why) } catch { /* it starts over all the same */ }
  location.reload()
}

async function start(): Promise<void> {
  let hello: Hello
  try {
    hello = await link.open()
  } catch (e) {
    gate({ title: 'Still', note: String((e as Error).message), ok: 'Try Again', submit: async () => location.reload() })
    return
  }
  pin = hello.pin
  link.listener = listener
  const device = known(pin)
  if (device) {
    try {
      const r = await link.enter('auth', {}, await deviceKey(), device.device)
      return await enter({ device: r.device, person: r.person })
    } catch (e) {
      if (!turnedAway(e)) {
        gate({ title: hello.name || 'Still', note: String((e as Error).message), ok: 'Try Again', submit: async () => location.reload() })
        return
      }
      kept.drop('still.device.' + pin)
      return over(String((e as Error).message))
    }
  }
  if (hello.setup) setup()
  else if (hello.accounts) signIn(said())
  else gate({
    title: hello.name || 'Still', error: said(),
    note: 'Nobody has a login here yet. On the computer the server runs on, run “still-server user add <login> --admin”. Someone who has joined it from Still can set a password there, under Settings › Account.',
    other: { label: 'I have an invite link', go: () => join() },
  })
}

async function enter(k: Known): Promise<void> {
  me = k
  kept.set('still.device.' + pin, JSON.stringify(k))
  closeGate()
  await run()
}

function setup(): void {
  gate({
    title: 'Set up Still',
    note: 'Make the super admin of this server. It can add people and projects, and see everything.',
    ok: 'Create Account',
    fields: [
      { name: 'name', label: 'Your name', autocomplete: 'name' },
      { name: 'login', label: 'Login', autocomplete: 'username', value: 'admin' },
      { name: 'password', label: 'Password', type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' },
      { name: 'again', label: 'Password again', type: 'password', autocomplete: 'new-password' },
    ],
    submit: async v => {
      if (v.password !== v.again) throw new Error('The two passwords differ.')
      const r = await link.enter('setup', { login: v.login, password: v.password, name: v.name, device: deviceName() }, await deviceKey())
      await enter({ device: r.device, person: r.person })
    },
  })
}

function signIn(error = ''): void {
  gate({
    title: link.hello.name || 'Still', note: 'Sign in to your team’s projects.', ok: 'Sign In', error,
    fields: [
      { name: 'login', label: 'Login', autocomplete: 'username' },
      { name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password' },
    ],
    submit: async v => {
      const r = await link.enter('signin', { login: v.login, password: v.password, device: deviceName() }, await deviceKey())
      await enter({ device: r.device, person: r.person })
    },
    other: { label: 'I have an invite link', go: () => join() },
  })
}

function join(): void {
  gate({
    title: 'Join with a link', note: 'Paste the invite link you were given. It works once.', ok: 'Join',
    fields: [
      { name: 'link', label: 'Invite link', placeholder: 'still://join/…' },
      { name: 'name', label: 'Your name', autocomplete: 'name' },
      { name: 'email', label: 'Email', type: 'email', autocomplete: 'email', placeholder: 'For your commits' },
    ],
    submit: async v => {
      const m = v.link.trim().match(/still:\/\/join\/[^/#]+\/([A-Za-z0-9_-]{43})#([A-Za-z0-9_-]{16,128})/)
      if (!m) throw new Error('That isn’t an invite link. It starts with still://join/')
      if (m[1] !== pin) throw new Error('That link is for another server.')
      const r = await link.enter('join', { secret: m[2], name: v.name, email: v.email, device: deviceName() }, await deviceKey())
      await enter({ device: r.device, person: r.person })
    },
    other: link.hello.accounts ? { label: 'Sign in with a login instead', go: () => signIn() } : undefined,
  })
}

// ------------------------------------------------------------ what a server sends

const utf8 = new TextEncoder()
const text = new TextDecoder()
const encode = (bytes: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** What arrives before the page listens waits for it. */
let queue: (() => void)[] | null = []
const tell = (f: () => void): void => { if (queue) queue.push(f); else f() }

const listener: Listener = {
  event: (name, data) => tell(() => w.__still.remote(pin, name, data)),
  frame: (run, type, p) => tell(() => {
    const still = w.__still
    if (type === 'o') still.d(run, encode(p))
    else if (type === 'I') still.info(run, text.decode(p))
    else if (type === 'R' || type === 'T') still.replay(run, encode(p), type === 'T')
    else if (type === 'r') { if (p.length >= 4) still.size(run, p[0] | (p[1] << 8), p[2] | (p[3] << 8)) }
    else if (type === 'e') still.ev(run, text.decode(p))
    else if (type === 'x') still.exit(run, text.decode(p))
    else if (type === 'c') still.closed(run, text.decode(p))
  }),
  down: (reason, signedIn) => {
    if (!started || !signedIn) return
    tell(() => w.__still.remote(pin, 'down', { reason }))
    reconnect(0)
  },
}

let retry = 0
function reconnect(failures: number): void {
  clearTimeout(retry)
  retry = window.setTimeout(async () => {
    const next = new Link()
    try {
      const hello = await next.open()
      if (hello.pin !== pin) return over('A different server answers here now.')
    } catch {
      return reconnect(failures + 1)
    }
    try {
      next.listener = listener
      await next.enter('auth', {}, await deviceKey(), me.device)
    } catch (e) {
      if (!turnedAway(e)) return reconnect(failures + 1)
      // Signed out, or the password was changed.
      kept.drop('still.device.' + pin)
      return over(link.lastWord || String((e as Error).message))
    }
    link = next
    tell(() => w.__still.remote(pin, 'up', describe()))
  }, failures ? Math.min(15_000, 1000 * 2 ** Math.min(failures, 4)) : 500)
}
const wake = (): void => { if (started && !link.up) reconnect(0); else link.check() }

const describe = () => ({ id: pin, name: link.hello.name, os: link.hello.os, version: link.hello.version, addrs: [location.host], device: me.device, person: me.person })

// ------------------------------------------------------------ what the page asks

const workspaceKey = () => `still.ws.${pin}.${me.person}`
let env: Env

async function signOut(): Promise<void> {
  try { await link.call('account.signout') } catch { /* gone already */ }
  kept.drop('still.device.' + pin)
  kept.drop(workspaceKey())
  await forgetKey()
  started = false
  location.reload()
}

async function copy(s: string): Promise<void> {
  try { await navigator.clipboard.writeText(s); return } catch { /* not allowed here: the old way */ }
  const back = document.activeElement as HTMLElement | null
  const area = document.body.appendChild(document.createElement('textarea'))
  area.value = s
  area.select()
  document.execCommand('copy')
  area.remove()
  back?.focus()
}

function notify(a: { title: string; body: string; sid: string }): void {
  // Permission is asked for in Settings, by a press: a browser turns down a question nobody asked for.
  if (!('Notification' in window) || Notification.permission !== 'granted' || document.hasFocus()) return
  const n = new Notification(a.title, { body: a.body, tag: a.sid, icon: 'icon.png' })
  n.onclick = () => { window.focus(); w.__still.open(a.sid); n.close() }
}

async function answer(m: string, a: any): Promise<unknown> {
  switch (m) {
    case 'connect.open':
      if (a.host !== pin) throw new Error('This page is only for the server that served it.')
      // The page listens from here on. It hears "up" first, then what came meanwhile.
      window.setTimeout(() => {
        const waited = queue ?? []
        queue = null
        w.__still.remote(pin, 'up', describe())
        for (const f of waited) f()
      })
      return describe()
    case 'connect.forget': return true
    case 'connect.join': throw new Error('Open that server’s own page to join it.')
    case 'web.signout': await signOut(); return true
  }
  if (a.host) {
    if (a.host !== pin) throw new Error('This page is only for the server that served it.')
    const { host: _, ...args } = a
    if (m === 'run.attach') return link.attach(args.id)
    return link.call(m, args)
  }
  switch (m) {
    case 'ready': return null
    case 'ws.save': kept.set(workspaceKey(), a.json); return true
    case 'env': return env
    case 'run.status': return {}
    case 'run.detachAll': link.detachAll(); return true
    case 'clip.write': await copy(a.text); return true
    case 'open.url': if (/^(https?|mailto):/i.test(a.url)) window.open(a.url, '_blank', 'noopener,noreferrer'); return true
    case 'notify': notify(a); return true
    case 'appearance': return true
    case 'dialog.folder': return null
  }
  throw new Error('That isn’t something a browser can do.')
}

function send(m: string, a: any): void {
  switch (m) {
    case 'w': link.send(a.id, 'i', utf8.encode(a.d)); break
    case 'wa': link.send(a.id, 'a', utf8.encode(a.d)); break
    case 'wb': link.send(a.id, 'i', Uint8Array.from(a.d as string, c => c.charCodeAt(0))); break
    case 'resize': link.send(a.id, 'r', new Uint8Array([a.cols, a.cols >> 8, a.rows, a.rows >> 8])); break
    case 'nudge': link.send(a.id, 'n', new Uint8Array(0)); break
    case 'detach': link.detach(a.id); break
    case 'badge': document.title = a.n ? `(${a.n}) Still` : 'Still'; break
  }
}

// ------------------------------------------------------------ the page itself

const load = (src: string): Promise<void> => new Promise((resolve, reject) => {
  const s = document.createElement('script')
  s.src = src
  s.onload = () => resolve()
  s.onerror = () => reject(new Error(`${src} could not be loaded.`))
  document.body.append(s)
})

async function run(): Promise<void> {
  env = await link.call<Env>('env')
  let saved: any
  try { saved = JSON.parse(kept.get(workspaceKey())) } catch { saved = null }
  saved ??= { v: 1, projects: [], sessions: {}, canvases: {}, active: null, sidebar: { w: 264, hidden: false, mode: 'sessions' }, explorer: {}, settings: {}, hiddenRecent: [] }
  saved.hosts = { [pin]: { ...saved.hosts?.[pin], ...describe(), off: undefined } }
  const ua = navigator.userAgent
  w.__STILL_BOOT__ = {
    ws: JSON.stringify(saved), home: env.home, worker: '', runs: '', shell: env.shell, version: link.hello.version,
    os: /Windows/.test(ua) ? 'windows' : /Linux|CrOS|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : '', web: true,
    debug: kept.get('still.debug') === '1', // for driving the page in a test
  }
  w.__STILL_NATIVE__ = {
    rpc: async (m: string, a: any) => { const r = await answer(m, a ?? {}); return r === undefined ? null : JSON.stringify(r) },
    send,
  }
  started = true
  await load('shim.js')
  await load('app.js')

  addEventListener('focus', () => { w.__still.focus(true); wake() })
  addEventListener('blur', () => w.__still.focus(false))
  addEventListener('online', wake)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake() })
  // Ctrl+W deletes a word in a terminal, and closes a browser's tab. It asks first then.
  addEventListener('beforeunload', e => { if (started && document.activeElement?.closest('.xterm')) e.preventDefault() })
}

void start()
