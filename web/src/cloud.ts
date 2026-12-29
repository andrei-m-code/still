// Still in a browser, through Still Cloud. The account's computers each run a server of their own, and Still
// Cloud passes a connection through to each. This opens one to every computer that is on, is let in on the
// account's word, then loads the desktop's own page (app.js) with each computer as one of its servers.

import { boot, deviceName, type Env, frame, kept, languages, leave, local, outgoing, workspace } from './browser'
import { deviceKey, forgetKey } from './device'
import { gate } from './gate'
import { Link, type Listener } from './link'
import { hear, speak } from '../../ui/src/lang'
import { tr, type Constant } from './words'

interface Computer { id: string; name: string; os?: string; online: boolean; summary: string }
interface Account { id: string; name: string; email: string; standing: string; may: boolean; left: string }
interface Listing { account: Account; computers: Computer[]; at?: string }

/** A computer of the account, and the connection to it while there is one. `why`: what kept the last try out,
 *  after `fails` of them in a row; it isn't tried again before `after`. */
interface Peer { c: Computer; link?: Link; trying: boolean; why: string; fails: number; after: number; person: string; device: string; os: string; version: string }

const w = window as any
const peers = new Map<string, Peer>()
let account: Account
let started = false

/** Asks Still Cloud which computers the account has, and which of them are on. */
async function listing(): Promise<Listing | null> {
  const res = await fetch('computers', { headers: { Accept: 'application/json' }, cache: 'no-store' })
  if (res.status === 401) { leave('/signin?next=/app/'); return null }
  if (!res.ok) throw new Error('Still Cloud can’t be reached.')
  return res.json()
}

const describe = (p: Peer) => ({ id: p.c.id, name: p.c.name, os: p.os, version: p.version, addrs: [location.host], device: p.device, person: p.person, cloud: true })

/** What arrives before the page listens waits for it. */
let queue: (() => void)[] | null = []
const tell = (f: () => void): void => { if (queue) queue.push(f); else f() }

async function connect(p: Peer): Promise<void> {
  if (p.link || p.trying || Date.now() < p.after) return
  p.trying = true
  const link = new Link()
  const listener: Listener = {
    event: (name, data) => tell(() => w.__still.remote(p.c.id, name, data)),
    frame: (run, type, payload) => tell(() => frame(run, type, payload)),
    down: reason => {
      if (p.link !== link) return
      p.link = undefined
      if (started) tell(() => w.__still.remote(p.c.id, 'down', { reason }))
      foot()
      window.setTimeout(lookAgain, 800)
    },
  }
  try {
    const hello = await link.open(`/app/c/${encodeURIComponent(p.c.id)}/`)
    if (!hello.cloud) throw new Error('The server on that computer is older than Still Cloud. Update it.')
    link.listener = listener
    const r = await link.enter('cloud', { device: deviceName() }, await deviceKey())
    p.link = link
    p.person = r.person
    p.device = r.device
    p.os = hello.os
    p.version = hello.version
    p.why = ''
    p.fails = 0
    // Once the page listens it is told here; before that, it hears of every computer at once.
    if (started && !queue) w.__still.remote(p.c.id, 'up', describe(p))
  } catch (e) {
    link.close('The computer can’t be reached.')
    // Still Cloud goes on saying it is on, every five seconds: it is tried again after 5 s, then 10, up to a
    // minute, and the row says what is in the way (a server too old for Still Cloud never gets in).
    p.why = String((e as Error).message)
    p.after = Date.now() + Math.min(60_000, 2500 * 2 ** ++p.fails)
  } finally {
    p.trying = false
    foot()
  }
}

const again = (p: Peer): void => { p.why = ''; p.fails = 0; p.after = 0 }

/** Follows the account: a computer that came on is connected to, and a change of what there is starts over. The page
 *  asks for the list as well, whenever Still Cloud has news of it (`hearNews`). */
async function look(): Promise<Listing | null> {
  const now = await listing()
  if (!now) return null
  if (!now.account.may || !now.computers.length) { leave('/account'); return null }
  if (now.computers.length !== peers.size || now.computers.some(c => !peers.has(c.id))) { leave(); return null }
  account = now.account
  for (const c of now.computers) {
    const p = peers.get(c.id)!
    if (c.online !== p.c.online) again(p) // it went off, or came back: a new start
    p.c = c
    if (c.online) void connect(p)
  }
  foot()
  return now
}
const lookAgain = (): void => { void look().catch(() => {}) } // out of reach, it is asked again in a while

// ------------------------------------------------------------ what the page asks

const workspaceKey = () => `still.ws.cloud.${account.id}`
let env: Env = { name: '', os: '', home: '', shell: '' }
const links = (): Link[] => [...peers.values()].flatMap(p => p.link ? [p.link] : [])

async function signOut(): Promise<void> {
  await Promise.allSettled(links().map(l => l.call('account.signout')))
  kept.drop(workspaceKey())
  await forgetKey()
  try { await fetch('/signout', { method: 'POST', redirect: 'manual' }) } catch { /* then the account page says so */ }
  leave('/')
}

/** Account changes go to Still Cloud itself, including while the named computer is offline. */
async function cloudRequest(path: string, body?: object): Promise<any> {
  const res = await fetch('/app/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
  const got = await res.json()
  if (!res.ok) throw new Error(got.error || 'Still Cloud can’t be reached.')
  return got
}

async function answer(m: string, a: any): Promise<unknown> {
  switch (m) {
    case 'connect.open': {
      const p = peers.get(a.host)
      if (!p) throw new Error('That computer isn’t linked to this account.')
      // The page listens from here on. It hears "up" of each computer that is on, then what came meanwhile.
      if (queue) window.setTimeout(() => {
        if (!queue) return
        const waited = queue
        queue = null
        for (const x of peers.values()) if (x.link) w.__still.remote(x.c.id, 'up', describe(x))
        for (const f of waited) f()
      })
      return describe(p)
    }
    case 'cloud.computers': {
      const now = await look()
      if (!now) throw new Error('Still Cloud can’t be reached.')
      return { ...now, url: location.origin }
    }
    case 'cloud.changes': {
      const res = await fetch('changes?since=' + encodeURIComponent(a.since), { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(35_000) })
      if (!res.ok) throw new Error('Still Cloud can’t be reached.')
      return res.json()
    }
    case 'cloud.contacts': return cloudRequest(a.email ? 'contacts/remove' : 'contacts', a.email ? { email: a.email } : undefined)
    case 'cloud.unlink': {
      const result = await cloudRequest(`computers/${encodeURIComponent(a.id)}/remove`, {})
      lookAgain()
      return result
    }
    case 'cloud.people': {
      if (!['invite', 'rename', 'pause', 'remove'].includes(a.act)) throw new Error('Bad request')
      const computer = a.act === 'invite' || a.act === 'rename'
      return cloudRequest(`${computer ? 'computers' : 'people'}/${encodeURIComponent(a.id)}/${a.act}`, a.act === 'invite' ? { email: a.email } : a.act === 'rename' ? { name: a.name } : { on: a.on })
    }
    case 'connect.forget': return true
    case 'connect.join': throw new Error('Link a computer on your Still Cloud account page.')
    case 'web.signout': await signOut(); return true
  }
  if (a.host) {
    const p = peers.get(a.host)
    if (!p?.link) throw new Error(`${p?.c.name ?? 'That computer'} is offline.`)
    const { host: _, ...args } = a
    if (m === 'run.attach') return p.link.attach(args.id)
    return p.link.call(m, args)
  }
  switch (m) {
    case 'ws.save': kept.set(workspaceKey(), a.json); return true
    case 'env': return env
    case 'run.detachAll': for (const l of links()) l.detachAll(); return true
  }
  const r = await local(m, a)
  if (r !== undefined) return r
  throw new Error('That isn’t something a browser can do.')
}

function send(m: string, a: any): void {
  // A run is on one computer, and the others have never heard of it: each connection passes on only its own.
  const out = outgoing(m, a)
  if (out) for (const l of links()) l.send(a.id, ...out)
  else if (m === 'detach') for (const l of links()) l.detach(a.id)
  else if (m === 'badge') document.title = a.n ? `(${a.n}) Still` : 'Still'
}

// ------------------------------------------------------------ the foot of the sidebar

const STANDING: Record<string, Constant> = { active: 'Subscribed', past_due: 'Payment failed', comp: 'Free' }
const el = (tag: string, cls: string, ...kids: (Node | string)[]): HTMLElement => {
  const node = document.createElement(tag)
  node.className = cls
  node.append(...kids)
  return node
}

/** Where an app shows its usage limits, a browser on Still Cloud shows the account's computers, which of them
 *  are on, and how the account stands. */
let drawn = ''
function foot(): void {
  const side = document.getElementById('sidebar'), under = side?.querySelector('.sb-foot')
  if (!started || !side || !under) return
  let box = side.querySelector<HTMLElement>('.cloud-foot')
  const state = [...peers.values()].map(p => [p.c.id, p.c.name, p.link ? 'on' : p.c.online ? 'wait' : 'off', p.c.summary, p.link ? '' : p.why])
  const plan = account.standing === 'trial' ? tr('Trial · {left}', { left: hear(account.left) }) : STANDING[account.standing] ? tr(STANDING[account.standing]) : ''
  const now = JSON.stringify([state, plan])
  if (box && now === drawn) return
  drawn = now
  if (!box) side.insertBefore(box = el('div', 'cloud-foot'), under)
  const rows = state.map(([, name, how, summary, why]) => {
    const row = el('div', `cloud-comp ${how}`, el('i', 'cloud-dot'), el('span', 'cloud-name', name), el('small', '', how === 'on' ? tr('Online') : how !== 'wait' ? tr('Offline') : why ? tr('Can’t connect') : tr('Connecting…')))
    row.title = how !== 'wait' ? hear(summary) : why ? tr('{name} is on, but Still couldn’t connect to it: {why}', { name, why: hear(why) }) : tr('{name} is on. Connecting to it…', { name })
    return row
  })
  const acct = el('a', 'cloud-acct', el('span', '', 'Still Cloud'), el('small', '', plan))
  acct.setAttribute('href', '/account')
  acct.title = tr('Your Still Cloud account: computers, plan and billing')
  box.replaceChildren(...rows, acct)
}

// ------------------------------------------------------------ the page itself

async function start(): Promise<void> {
  let first: Listing | null
  try {
    first = await listing()
  } catch (e) {
    gate({ title: 'Still Cloud', note: hear(e), ok: tr('Try Again'), submit: async () => location.reload() })
    return
  }
  if (!first) return
  if (!first.account.may || !first.computers.length) return leave('/account')
  account = first.account
  const saved = workspace(workspaceKey())
  for (const c of first.computers) {
    const was = saved.hosts?.[c.id]
    peers.set(c.id, { c, trying: false, why: '', fails: 0, after: 0, person: was?.person ?? '', device: was?.device ?? '', os: was?.os ?? c.os ?? '', version: was?.version ?? '' })
  }
  // Those that are on are connected to first, so the page opens with them there. One that is slow comes later.
  const on = [...peers.values()].filter(p => p.c.online).map(connect)
  await Promise.race([Promise.allSettled(on), new Promise(done => setTimeout(done, 6000))])
  const up = [...peers.values()].find(p => p.link)
  if (up?.link) env = await up.link.call<Env>('env').catch(() => env)
  // Only the account's computers are servers here: one that was unlinked goes, with its projects.
  saved.hosts = Object.fromEntries([...peers.values()].map(p => [p.c.id, { ...saved.hosts?.[p.c.id], ...describe(p), off: undefined }]))
  saved.projects = (saved.projects ?? []).filter((x: any) => !x.shared || peers.has(x.shared.host))
  started = true
  await boot(saved, env, up?.version ?? '', answer, send)

  // Back at the page: whatever couldn't be reached is tried now.
  const wake = (): void => { for (const l of links()) l.check(); for (const p of peers.values()) p.after = 0; lookAgain() }
  addEventListener('focus', wake)
  addEventListener('online', wake)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake() })
  window.setInterval(() => { if (!document.hidden) lookAgain() }, 5000)
  // The sidebar is the page's to redraw: what was put under it is put back.
  const side = document.getElementById('sidebar')
  if (side) new MutationObserver(() => { if (!side.querySelector('.cloud-foot')) { drawn = ''; foot() } }).observe(side, { childList: true })
  foot()
}

speak(languages()[0])
void start()
