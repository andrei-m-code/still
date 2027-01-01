// Still in a browser, through Still Cloud. The account's computers each run a server of their own, and Still
// Cloud passes a connection through to each. This opens one to every computer that is on, is let in on the
// account's word, then loads the desktop's own page (app.js) with each computer as one of its servers.

import { badge, boot, deviceName, dropWorkspace, type Env, frame, kept, languages, leave, local, outgoing, splash, workspace, wsKey } from './browser'
import { deviceKey, forgetKey } from './device'
import { asked, heard, keep, opened, startOver } from './fresh'
import { closeGate, el, gate } from './gate'
import { Link, type Listener } from './link'
import { speak } from '../../ui/src/lang'
import { tr } from './words'

interface Computer { id: string; name: string; os?: string; online: boolean; summary: string }
interface Account { id: string; name: string; email: string; standing: string; may: boolean; left: string; picture?: string; pay?: boolean }
/** Somebody lets this account in to a computer of theirs, once it is accepted. */
interface Invite { id: string; owner: string; name: string }
/** `build`: which build of this page the service has (fresh.ts). */
interface Listing { account: Account; computers: Computer[]; invites?: Invite[]; build?: string; at?: string }

/** A computer of the account, and the connection to it while there is one. `why`: what kept the last try out,
 *  after `fails` of them in a row; it isn't tried again before `after`. */
interface Peer { c: Computer; link?: Link; trying: boolean; /** Switched off here, in Settings. */ off: boolean; why: string; fails: number; after: number; person: string; device: string; os: string; version: string }

const w = window as any
const peers = new Map<string, Peer>()
let account: Account
/** The list this began with, which answers the page's first question at once. */
let known: Listing | undefined
let started = false

/** Asks Still Cloud which computers the account has, and which of them are on. */
async function listing(): Promise<Listing | null> {
  const res = await fetch('computers', { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(15_000) })
  if (res.status === 401) { leave('/signin?next=/app/'); return null }
  if (!res.ok) throw new Error('Still Cloud can’t be reached.')
  return res.json()
}

const describe = (p: Peer) => ({ id: p.c.id, name: p.c.name, os: p.os, version: p.version, addrs: [location.host], device: p.device, person: p.person, cloud: true })

/** What arrives before the page listens waits for it. */
let queue: (() => void)[] | null = []
const tell = (f: () => void): void => { if (queue) queue.push(f); else f() }

async function connect(p: Peer): Promise<void> {
  if (p.off || p.link || p.trying || Date.now() < p.after) return
  p.trying = true
  const link = new Link()
  const listener: Listener = {
    event: (name, data) => tell(() => w.__still.remote(p.c.id, name, data)),
    frame: (run, type, payload) => tell(() => frame(run, type, payload)),
    down: reason => {
      if (p.link !== link) return
      p.link = undefined
      if (started) tell(() => w.__still.remote(p.c.id, 'down', { reason }))
      window.setTimeout(lookAgain, 800)
    },
  }
  try {
    const hello = await link.open(`/app/c/${encodeURIComponent(p.c.id)}/`)
    if (!hello.cloud) throw new Error('The server on that computer is older than Still Cloud. Update it.')
    link.listener = listener
    const r = await link.enter('cloud', { device: deviceName() }, await deviceKey())
    if (p.off) return link.close('Switched off.') // meanwhile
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
    // minute, and the page says what is in the way (a server too old for Still Cloud never gets in).
    p.why = String((e as Error).message)
    p.after = Date.now() + Math.min(60_000, 2500 * 2 ** ++p.fails)
    if (started && !queue) w.__still.remote(p.c.id, 'tried', { why: p.why })
  } finally {
    p.trying = false
  }
}

const again = (p: Peer): void => { p.why = ''; p.fails = 0; p.after = 0 }

/** Follows the account: a computer that came on is connected to, and a change of what there is starts over. The page
 *  asks for the list as well, whenever Still Cloud has news of it (`hearNews`). */
async function look(): Promise<Listing | null> {
  const now = await listing()
  if (!now) return null
  // With nothing left to open, starting over says what to do (`door`).
  if (!now.account.may || now.computers.length !== peers.size || now.computers.some(c => !peers.has(c.id))) { leave(); return null }
  void heard(now.build)
  for (const c of now.computers) {
    const p = peers.get(c.id)!
    if (c.online !== p.c.online) again(p) // it went off, or came back: a new start
    p.c = c
    if (c.online) void connect(p)
  }
  return now
}
const lookAgain = (): void => { void look().catch(() => {}) } // out of reach, it is asked again in a while

// ------------------------------------------------------------ what the page asks

const workspaceKey = () => `still.ws.cloud.${account.id}`
let env: Env = { name: '', os: '', home: '', shell: '' }
const links = (): Link[] => [...peers.values()].flatMap(p => p.link ? [p.link] : [])

async function signOut(): Promise<void> {
  await Promise.allSettled(links().map(l => l.call('account.signout')))
  dropWorkspace(workspaceKey())
  badge(0)
  await forgetKey()
  try { await fetch('/signout', { method: 'POST', redirect: 'manual' }) } catch { /* then the account page says so */ }
  leave('/')
}

/** Account changes go to Still Cloud itself, including while the named computer is offline. */
async function cloudRequest(path: string, body?: object): Promise<any> {
  const res = await fetch('/app/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: AbortSignal.timeout(20_000) })
  const got = await res.json()
  if (!res.ok) throw new Error(got.error || 'Still Cloud can’t be reached.')
  return got
}

async function answer(m: string, a: any): Promise<unknown> {
  switch (m) {
    case 'connect.open': {
      const p = peers.get(a.host)
      if (!p) throw new Error('That computer isn’t linked to this account.')
      if (p.off) { p.off = false; again(p); if (p.c.online) void connect(p) }
      // The page listens from here on. It hears "up" of each computer that is on, then what came meanwhile.
      if (queue) window.setTimeout(() => {
        if (!queue) return
        const waited = queue
        queue = null
        for (const x of peers.values()) if (x.link) w.__still.remote(x.c.id, 'up', describe(x)); else if (x.why) w.__still.remote(x.c.id, 'tried', { why: x.why })
        for (const f of waited) f()
      })
      return describe(p)
    }
    case 'cloud.here': return cloudRequest('here', { id: a.id, os: a.os, version: a.version })
    case 'cloud.computers': {
      const now = known ?? await look()
      known = undefined
      if (!now) throw new Error('Still Cloud can’t be reached.')
      return { ...now, url: location.origin }
    }
    case 'cloud.changes': {
      const res = await fetch('changes?since=' + encodeURIComponent(a.since), { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(35_000) })
      if (!res.ok) throw new Error('Still Cloud can’t be reached.')
      return res.json()
    }
    // A build has no version to name: it is newer than this page's, and here, or there is none.
    case 'update.check': {
      const now = await listing()
      if (!now) throw new Error('Still Cloud can’t be reached.')
      return await asked(now.build) ? { version: '' } : null
    }
    case 'update.install': if (!await startOver()) leave(); return true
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
    case 'cloud.accept': return accept(a.id)
    case 'connect.forget': { // switched off, or gone from the list, which starts the page over
      const p = peers.get(a.host), link = p?.link
      if (p) { p.off = true; p.link = undefined }
      link?.close('Switched off.')
      return true
    }
    case 'connect.join': throw new Error('Link a computer on your Still Cloud account page.')
    case 'web.signout': await signOut(); return true
  }
  if (a.host) {
    const p = peers.get(a.host)
    if (!p?.link) throw new Error(`${p?.c.name ?? 'That computer'} is offline.`)
    const { host: _, ...args } = a
    if (m === 'run.attach') return p.link.attach(args.id, args.after)
    return p.link.call(m, args)
  }
  switch (m) {
    case 'ws.save': kept.set(wsKey(workspaceKey()), a.json); return true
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
}

/** Takes an invitation: that computer is among the account's from then on. */
async function accept(id: string): Promise<boolean> {
  await cloudRequest(`people/${encodeURIComponent(id)}/accept`, {})
  leave()
  return true
}

// ------------------------------------------------------------ before there is anything to open

const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

/** The account's picture, which is its initials until there is one. */
const picture = (): HTMLElement => el('img', { src: `/account/picture?v=${encodeURIComponent(account.picture ?? '')}`, alt: '' })
const button = (cls: string, run: (e: MouseEvent) => void, ...kids: (Node | string)[]): HTMLElement => {
  const b = el('button', { class: cls, type: 'button' }, ...kids)
  b.addEventListener('click', run)
  return b
}

/** The account, asked for until it answers. A phone that was just picked up has no network for a moment, so the first
 *  try that fails isn't said. */
async function reached(): Promise<Listing | null> {
  for (let tries = 0; ; tries++) {
    try {
      const got = await listing()
      closeGate()
      return got
    } catch (e) {
      await new Promise<void>(done => {
        if (tries) gate({ title: 'Still Cloud', note: tr('Still Cloud can’t be reached. Still keeps trying.'), ok: tr('Try Again'), submit: async () => done() })
        addEventListener('online', () => done(), { once: true })
        window.setTimeout(done, tries ? 4000 : 700)
      })
    }
  }
}

/** Sends one of the site's own forms, which leads to another page. */
function post(to: string): void {
  const form = document.body.appendChild(el('form', { method: 'post', action: to }))
  form.submit()
}

/** What the page is for an account with nothing to open yet, or not any more: how a computer gets here, or that the
 *  plan has ended. Once there is something it opens by itself. */
async function door(first: Listing): Promise<void> {
  let shown = ''
  for (let now: Listing | null = first; now; ) {
    account = now.account
    const ended = !now.account.may, asks = now.invites ?? []
    if (!ended && now.computers.length) return leave()
    const state = JSON.stringify([account, asks])
    if (state !== shown) {
      shown = state
      gate({
        top: el('a', { class: 'gate-me', href: '/account' }, picture(), tr('Account')),
        more: [
          ...asks.map(x => el('div', { class: 'gate-ask' }, el('p', {}, tr('{owner} invites you to “{name}”', { owner: x.owner, name: x.name })), button('gate-ok', () => void accept(x.id).catch(() => leave('/account')), tr('Accept')))),
          ...(ended || asks.length ? [] : [
            el('ol', { class: 'gate-steps' },
              el('li', {}, el('span', {}, tr('Get Still on that computer.'), ' ', el('a', { href: '/#install' }, location.host))),
              el('li', {}, el('span', {}, tr('In Still, click the i beside the computer’s name, sign in and link it.')))),
            el('p', { class: 'gate-wait' }, tr('It opens here by itself.')),
          ]),
        ],
        ...(!ended ? {
          title: asks.length ? tr('You’re invited') : tr('Link your computer'),
          note: asks.length ? tr('Open somebody’s coding sessions here. It’s free for you.') : tr('Your agents run on your computer. Link it once, and its sessions are here, on every device.'),
          other: asks.length ? undefined : { label: tr('It has no screen? Use a command'), go: () => leave('/account#computers') },
        } : account.standing === 'suspended' ? {
          title: tr('This account is suspended'), note: tr('Your computers can’t be reached through Still Cloud.'),
        } : {
          title: account.standing === 'canceled' ? tr('Your subscription has ended') : tr('Your free trial has ended'),
          note: tr('Subscribe to reach your computers again. They stay linked, and their sessions keep running.'),
          ...(account.pay ? { ok: tr('Subscribe'), submit: async () => post('/account/subscribe') } : {}),
        }),
      })
    }
    await pause(3000)
    while (document.hidden) await pause(1000)
    now = await listing().catch(() => now)
  }
}

// ------------------------------------------------------------ the page itself

async function start(): Promise<void> {
  const first = await reached()
  if (!first || await opened(first.build)) return
  if (!first.account.may || !first.computers.length) { keep(); return door(first) }
  account = first.account
  known = first
  const saved = workspace(workspaceKey()), back = !!kept.get(wsKey(workspaceKey()))
  for (const c of first.computers) {
    const was = saved.hosts?.[c.id]
    peers.set(c.id, { c, trying: false, off: !!was?.off, why: '', fails: 0, after: 0, person: was?.person ?? '', device: was?.device ?? '', os: was?.os ?? c.os ?? '', version: was?.version ?? '' })
  }
  // Those that are on are connected to first, so the page opens with them there. One that is slow comes later, and
  // soon when there is something kept to show meanwhile.
  const on = [...peers.values()].filter(p => p.c.online).map(connect)
  await Promise.race([Promise.allSettled(on), pause(back ? 1500 : 6000)])
  const up = [...peers.values()].find(p => p.link)
  if (up?.link) env = await up.link.call<Env>('env').catch(() => env)
  // Only the account's computers are servers here: one that was unlinked goes, with its projects and all that was in them.
  saved.hosts = Object.fromEntries([...peers.values()].map(p => [p.c.id, { ...saved.hosts?.[p.c.id], ...describe(p) }]))
  saved.projects = (saved.projects ?? []).filter((x: any) => !x.shared || peers.has(x.shared.host))
  const there = new Set(saved.projects.map((x: any) => x.id))
  for (const of of [saved.canvases ?? {}, saved.sessions ?? {}]) for (const [id, x] of Object.entries<any>(of)) if (x.project && !there.has(x.project)) delete of[id]
  started = true
  await boot(saved, env, answer, send)
  keep()

  // Back at the page: whatever couldn't be reached is tried now. A phone that slept has lost what it had open, often
  // without a word, so it doesn't wait long to find out.
  const wake = (): void => { for (const l of links()) l.check(6000); for (const p of peers.values()) p.after = 0; lookAgain() }
  addEventListener('focus', wake)
  addEventListener('online', wake)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake() })
  window.setInterval(() => { if (!document.hidden) lookAgain() }, 5000)
}

splash()
speak(languages()[0])
void start()
