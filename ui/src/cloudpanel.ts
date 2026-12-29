// Still Cloud in the sidebar: a small panel under Open Folder and the one it opens. Signed out, that one says what
// Still Cloud is, what it costs and what for, and signs in. Signed in, it has the account, its plan and its computers.

import { rpc } from './bridge'
import { CLOUD, type CloudAccount, cloudBrowser, cloudCallOff, cloudNow, cloudPlan, cloudSignIn, cloudSignOut } from './connect'
import { bubble } from './faces'
import { button, field } from './form'
import { hear } from './lang'
import { invalidate, save, setShown, shown, ws } from './store'
import { h, ibtn, icon, popup, setKids } from './ui'
import { tr } from './words'

/** What it costs, for someone who has no account yet. Still Cloud says the same on its website. */
const PRICE = '$10'

const web = (path: string) => () => { void rpc('open.url', { url: (cloudNow().url || CLOUD) + path }) }

let line: HTMLElement
let pop: HTMLElement | null = null
/** Whether the panel in front is an account's, or the one that signs in. */
let popFor = ''
let tries = 0
/** How someone is signing in: in the browser, which Still waits for, or here with a password. */
let signing: 'browser' | 'password' | '' = ''
/** An account's panel has how Still Cloud works under it. Signed out, that is always there. */
let telling = false

/** The line itself, which the sidebar puts under its foot. */
export function cloudLine(): HTMLElement {
  line = h('div', { class: 'sb-cloud' })
  line.addEventListener('contextmenu', e => {
    e.preventDefault()
    void popup([{ label: tr('Hide Still Cloud'), run: () => { closeCloud(); setShown('cloud', false); save(); invalidate('sidebar') } }], e.clientX, e.clientY)
  })
  renderCloud()
  return line
}

/** An account that can't reach its computers until something is paid. */
const stopped = (a: CloudAccount): boolean => !a.may

export function renderCloud(): void {
  if (!line) return
  line.hidden = !shown('cloud')
  if (line.hidden) { closeCloud(); return }
  const a = cloudNow().account
  // A press anywhere on it opens the one panel over it, How It Works too: an i in a circle says that there is more
  // to read. Sign In goes to the browser at once, and the panel says that Still waits.
  setKids(line, [h('div', { class: 'cl-row' + (pop ? ' open' : ''), onclick: () => (pop ? closeCloud() : showCloud()) },
    h('button', { class: 'cl-main', 'aria-haspopup': 'dialog' },
      a ? bubble(a.name || a.email, a.id, undefined, '', 'big') : icon('cloud'),
      h('span', { class: 'cl-text' }, h('b', null, a ? a.name || a.email : 'Still Cloud'),
        h('small', { class: a && stopped(a) ? 'warn' : '' }, a ? `Still Cloud · ${cloudPlan(a)}` : tr('Work anywhere, with anyone')))),
    a ? null : h('div', { class: 'cl-ways' }, h('button', { class: 'cl-way', 'aria-haspopup': 'dialog' }, icon('info'), tr('How It Works')), h('button', { class: 'cl-way in', onclick: (e: Event) => { e.stopPropagation(); showCloud(); browser() } }, tr('Sign In'))))])
  if (!pop) return
  if (popFor !== (a?.id ?? '')) { signing = ''; telling = false; popFor = a?.id ?? ''; fill(true) } else if (a) fill(false)
}

const outside = (e: MouseEvent) => { if (!pop?.contains(e.target as Node) && !line.contains(e.target as Node)) closeCloud() }
const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCloud() } }

function closeCloud(): void {
  if (!pop) return
  pop.remove()
  pop = null
  line.querySelector('.cl-row')?.classList.remove('open')
  document.removeEventListener('mousedown', outside, true)
  document.removeEventListener('keydown', escape, true)
}

/** Opens the panel over the line. It stays while another app is in front: a password may have to come from there. */
export function showCloud(): void {
  if (pop) return
  if (!shown('cloud')) { setShown('cloud', true); save(); renderCloud() }
  if (ws.sidebar.hidden) { ws.sidebar.hidden = false; document.body.classList.remove('sb-hidden'); save(); invalidate('toolbar', 'explorer') }
  if (signing !== 'browser') signing = '' // one that waits for the browser goes on while the panel is closed
  telling = false
  popFor = cloudNow().account?.id ?? ''
  const r = line.getBoundingClientRect()
  pop = h('div', { class: 'upop cl-pop', role: 'dialog', 'aria-label': 'Still Cloud', style: { left: '8px', bottom: `${innerHeight - r.top + 6}px`, maxHeight: `${Math.max(240, Math.round(r.top - 16))}px` } })
  fill(true)
  document.body.append(pop)
  line.querySelector('.cl-row')?.classList.add('open')
  document.addEventListener('mousedown', outside, true)
  document.addEventListener('keydown', escape, true)
}

function fill(fresh: boolean): void {
  const a = cloudNow().account
  const kids = a ? account(a) : fresh ? offer() : null
  if (!pop || !kids) return
  pop.classList.toggle('wide', a ? telling : !signing)
  setKids(pop, kids)
}

const point = (glyph: string, title: string, text: string, more?: HTMLElement) => h('div', { class: 'cl-point' }, icon(glyph), h('span', null, h('b', null, title), h('small', null, text), more))

function offer(): HTMLElement[] {
  if (signing === 'browser') return waiting()
  if (signing) return [h('div', { class: 'cl-title' }, h('b', null, tr('Sign in to Still Cloud')), h('span', null, tr('The computers linked to your account show here, with their projects and sessions.'))), form()]
  const start = button(tr('Start Free Trial'), web('/signup'), true)
  const have = button(tr('Sign In'), browser)
  return [
    h('div', { class: 'upop-head' }, h('span', null, tr('Your sessions, anywhere, with anyone')), ibtn('close', tr('Close'), closeCloud)),
    ...howItWorks(),
    h('div', { class: 'cl-cost' }, h('b', null, tr('Free for 3 days, no card needed')), h('small', null, tr('Then {price} a month for each computer you link.', { price: PRICE }))),
    h('div', { class: 'cl-acts foot' }, start, have),
  ]
}

/** What Still Cloud does with someone's work, drawn and in a few words. What it can't promise yet is in the privacy
 *  policy, a link away: nothing here may say more than that does. */
function howItWorks(): HTMLElement[] {
  const place = (glyph: string, title: string, text: string, cls = '') => h('div', { class: 'ci-place ' + cls }, h('span', { class: 'ci-tile' }, icon(glyph)), h('b', null, title), h('small', null, text))
  const way = () => h('div', { class: 'ci-way' }, h('span', null, icon('lock'), tr('Encrypted')))
  return [
    h('div', { class: 'ci-map' },
      place('computer', tr('Your computer'), tr('Agents, files and terminals')), way(),
      place('cloud', 'Still Cloud', tr('Passes it on, saves none of it'), 'mid'), way(),
      place('people', tr('You and others'), tr('A browser, or Still'))),
    h('div', { class: 'cl-points' },
      point('computer', tr('Open them on any computer'), tr('Live terminals, files and Git, in a browser or in Still.')),
      point('people', tr('Work with others'), tr('Invite someone into the same sessions, and remove them at any time.')),
      point('disk', tr('Your work stays on your computer'), tr('Your agents run there, and only the projects you share show up elsewhere.'),
        h('button', { class: 'cl-link', onclick: web('/privacy') }, tr('Privacy Policy')))),
  ]
}

const how = (s: typeof signing) => () => { signing = s; fill(true); pop?.querySelector('input')?.focus() }

/** Signs in through the browser, or opens its page once more. */
function browser(): void {
  how('browser')()
  const mine = ++tries // opening the page again calls off the wait before it
  void cloudBrowser().then(ok => { if (!ok && signing === 'browser' && mine === tries) how('')() })
}

function waiting(): HTMLElement[] {
  return [
    h('div', { class: 'cl-title' }, h('b', null, tr('Continue in your browser')), h('span', null, tr('Sign in there and Still signs in too. It’s waiting.'))),
    h('div', { class: 'cl-acts' }, button(tr('Open the Page Again'), browser), button(tr('Cancel'), () => { how('')(); cloudCallOff() })),
    h('div', { class: 'cl-links' }, h('button', { class: 'cl-link', onclick: () => { how('password')(); cloudCallOff() } }, tr('Use email and password'))),
  ]
}

function form(): HTMLElement {
  const email = field(tr('Email'), '', false, 'email'), password = field(tr('Password'), '', false, 'password')
  email.autocomplete = 'username'
  password.autocomplete = 'current-password'
  const go = button(tr('Sign In'), () => { void enter() }, true)
  const enter = async (): Promise<void> => {
    if (go.disabled) return
    go.disabled = true
    if (await cloudSignIn('', email.value, password.value)) password.value = ''
    go.disabled = false
  }
  for (const x of [email, password]) {
    x.setAttribute('aria-label', x.placeholder)
    x.addEventListener('keydown', e => { if (e.key === 'Enter') void enter() })
  }
  const link = (text: string, path: string) => h('button', { class: 'cl-link', onclick: web(path) }, text)
  return h('div', { class: 'cl-form' }, email, password, go,
    h('div', { class: 'cl-links' }, link(tr('Forgot password?'), '/forgot'), h('button', { class: 'cl-link', onclick: browser }, tr('Use the browser'))))
}

function account(a: CloudAccount): HTMLElement[] {
  const { computers, down } = cloudNow()
  const paid = a.standing === 'active' || a.standing === 'past_due' || a.standing === 'comp'
  return [
    h('div', { class: 'cl-who' }, bubble(a.name || a.email, a.id, undefined, '', 'big'), h('span', null, h('b', null, a.name || a.email), a.name ? h('small', null, a.email) : null)),
    h('div', { class: 'cl-price' + (stopped(a) ? ' warn' : '') },
      h('div', { class: 'cl-plan' }, h('b', null, cloudPlan(a)), a.standing === 'comp' ? null : button(paid ? tr('Manage…') : tr('Subscribe…'), web(paid ? '/account/billing' : '/account#plan'), !paid)),
      paid ? null : h('span', null, stopped(a) ? tr('Subscribe to reach your computers again. Their sessions keep running.') : tr('Then {price} a month for each computer you link.', { price: PRICE }))),
    h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, tr('Computers'))),
      ...(computers.length ? computers.map(c => h('div', { class: 'cl-comp' + (c.online ? ' on' : '') }, icon('computer'), h('span', { class: 'name' }, c.name), h('small', null, c.online ? tr('Online') : hear(c.summary) || tr('Offline.'))))
        : [h('span', { class: 'cl-none' }, tr('Link the computer your agents run on, and its sessions open here and in any browser.'))]),
      h('div', { class: 'cl-acts' }, button(tr('Link a Computer…'), web('/account#computers'), !computers.length))),
    ...(down ? [h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.'))] : []),
    h('div', { class: 'cl-links' }, h('button', { class: 'cl-link', onclick: web('/account') }, tr('Account…')), h('button', { class: 'cl-link info', 'aria-expanded': String(telling), onclick: () => { telling = !telling; fill(true) } }, icon('info'), tr('How It Works')), h('button', { class: 'cl-link', onclick: () => void cloudSignOut() }, tr('Sign Out'))),
    ...(telling ? howItWorks() : []),
  ]
}
