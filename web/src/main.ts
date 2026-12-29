// Still in a browser. This signs in to the server that served the page, then loads the desktop's own page
// (app.js) and stands where an app's native side does: requests that name the server go to it, and the few that
// are about "this computer" are answered by the browser.

import { boot, deviceName, type Env, frame, kept, languages, leave, local, outgoing, workspace } from './browser'
import { deviceKey, forgetKey } from './device'
import { closeGate, gate } from './gate'
import { type Hello, Link, type Listener, turnedAway } from './link'
import { hear, speak } from '../../ui/src/lang'
import { tr } from './words'

interface Known { device: string; person: string }

const w = window as any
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
  leave()
}

async function start(): Promise<void> {
  let hello: Hello
  try {
    hello = await link.open()
  } catch (e) {
    gate({ title: 'Still', note: hear(e), ok: tr('Try Again'), submit: async () => location.reload() })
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
        gate({ title: hello.name || 'Still', note: hear(e), ok: tr('Try Again'), submit: async () => location.reload() })
        return
      }
      kept.drop('still.device.' + pin)
      return over(String((e as Error).message))
    }
  }
  const cloud = /^https?:\/\//.test(hello.linked ?? '') ? hello.linked!.replace(/\/+$/, '') : ''
  if (hello.accounts) signIn(hear(said()))
  // A computer linked to Still Cloud is opened there, by whoever's account it is on.
  else if (cloud) gate({
    title: hello.name || 'Still', error: hear(said()),
    note: tr('This computer is linked to Still Cloud. Its projects and sessions open there, for the account it is linked to.'),
    ok: tr('Open Still Cloud'), submit: async () => { location.href = cloud + '/app/' },
    other: { label: tr('I have an invite link'), go: () => join() },
  })
  else if (hello.setup) setup()
  else gate({
    title: hello.name || 'Still', error: hear(said()),
    note: tr('Nobody has a login here yet. Someone who has joined this server from Still can set a password for themselves, under Settings › Account.'),
    other: { label: tr('I have an invite link'), go: () => join() },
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
    title: tr('Set up Still'),
    note: tr('Make the super admin of this server. It can add people and projects, and see everything.'),
    ok: tr('Create Account'),
    fields: [
      { name: 'name', label: tr('Your name'), autocomplete: 'name' },
      { name: 'login', label: tr('Login'), autocomplete: 'username', value: 'admin' },
      { name: 'password', label: tr('Password'), type: 'password', autocomplete: 'new-password', placeholder: tr('At least 8 characters') },
      { name: 'again', label: tr('Password again'), type: 'password', autocomplete: 'new-password' },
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
    title: link.hello.name || 'Still', note: tr('Sign in to your team’s projects.'), ok: tr('Sign In'), error,
    fields: [
      { name: 'login', label: tr('Login'), autocomplete: 'username' },
      { name: 'password', label: tr('Password'), type: 'password', autocomplete: 'current-password' },
    ],
    submit: async v => {
      const r = await link.enter('signin', { login: v.login, password: v.password, device: deviceName() }, await deviceKey())
      await enter({ device: r.device, person: r.person })
    },
    other: { label: tr('I have an invite link'), go: () => join() },
  })
}

function join(): void {
  gate({
    title: tr('Join with a link'), note: tr('Paste the invite link you were given. It works once.'), ok: tr('Join'),
    fields: [
      { name: 'link', label: tr('Invite link'), placeholder: 'still://join/…' },
      { name: 'name', label: tr('Your name'), autocomplete: 'name' },
      { name: 'email', label: tr('Email'), type: 'email', autocomplete: 'email', placeholder: tr('For your commits') },
    ],
    submit: async v => {
      const m = v.link.trim().match(/still:\/\/join\/[^/#]+\/([A-Za-z0-9_-]{43})#([A-Za-z0-9_-]{16,128})/)
      if (!m) throw new Error('That isn’t an invite link. It starts with still://join/')
      if (m[1] !== pin) throw new Error('That link is for another server.')
      const r = await link.enter('join', { secret: m[2], name: v.name, email: v.email, device: deviceName() }, await deviceKey())
      await enter({ device: r.device, person: r.person })
    },
    other: link.hello.accounts ? { label: tr('Sign in with a login instead'), go: () => signIn() } : undefined,
  })
}

// ------------------------------------------------------------ what a server sends

/** What arrives before the page listens waits for it. */
let queue: (() => void)[] | null = []
const tell = (f: () => void): void => { if (queue) queue.push(f); else f() }

const listener: Listener = {
  event: (name, data) => tell(() => w.__still.remote(pin, name, data)),
  frame: (run, type, p) => tell(() => frame(run, type, p)),
  down: (reason, signedIn) => {
    if (!started || !signedIn) return
    tell(() => w.__still.remote(pin, 'down', { reason }))
    reconnect(0)
  },
}

let retry = 0
// An attempt is on its way. Waking up doesn't start another beside it: both would get in, and the page would
// hear everything twice from then on.
let trying = false
function reconnect(failures: number): void {
  clearTimeout(retry)
  retry = window.setTimeout(async () => {
    const next = new Link()
    trying = true
    try {
      const hello = await next.open()
      if (hello.pin !== pin) return over(tr('A different server answers here now.'))
      next.listener = listener
      await next.enter('auth', {}, await deviceKey(), me.device)
    } catch (e) {
      next.close('')
      if (!turnedAway(e)) return reconnect(failures + 1)
      // Signed out, or the password was changed.
      kept.drop('still.device.' + pin)
      return over(link.lastWord || String((e as Error).message))
    } finally {
      trying = false
    }
    link = next
    tell(() => w.__still.remote(pin, 'up', describe()))
  }, failures ? Math.min(15_000, 1000 * 2 ** Math.min(failures, 4)) : 500)
}
const wake = (): void => {
  if (!started || link.up) link.check()
  else if (!trying) reconnect(0)
}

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
  leave()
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
    case 'ws.save': kept.set(workspaceKey(), a.json); return true
    case 'env': return env
    case 'run.detachAll': link.detachAll(); return true
  }
  const r = await local(m, a)
  if (r !== undefined) return r
  throw new Error('That isn’t something a browser can do.')
}

function send(m: string, a: any): void {
  const out = outgoing(m, a)
  if (out) link.send(a.id, ...out)
  else if (m === 'detach') link.detach(a.id)
  else if (m === 'badge') document.title = a.n ? `(${a.n}) Still` : 'Still'
}

// ------------------------------------------------------------ the page itself

async function run(): Promise<void> {
  env = await link.call<Env>('env')
  const saved = workspace(workspaceKey())
  saved.hosts = { [pin]: { ...saved.hosts?.[pin], ...describe(), off: undefined } }
  started = true
  await boot(saved, env, link.hello.version, answer, send)
  addEventListener('focus', wake)
  addEventListener('online', wake)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake() })
}

speak(languages()[0])
void start()
