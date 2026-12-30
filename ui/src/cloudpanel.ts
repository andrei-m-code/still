// Still Cloud in the sidebar: a small panel under Open Workspace and the one it opens. Signed out, that one says what
// Still Cloud is, what it costs and what for, and signs in. Signed in, it has the account, its plan and its computers.
// In a browser on Still Cloud (web/src/cloud.ts) somebody always is, and none of the computers is this one.
// What there is of a computer (what is shared from it, and with whom) is in a card of its own, at its row in the
// Sessions list, or in the panel's place where the list has no row for it.

import { openFolder } from './actions'
import { narrowActivity } from './activity'
import { addProjectHere } from './admin'
import { boot, rpc } from './bridge'
import { CLOUD, type CloudAccount, type CloudComputer, type Guest, cloudBrowser, cloudCallOff, cloudHere, cloudMine, cloudNow, cloudPlan, cloudShared, cloudSignIn, cloudSignOut, hereName, invite, isOnline, linkHere, pauseGuest, pauseProject, removeComputer, removeGuest, renameComputer, setServer, shareHere, shareThis, stopSharing, unlinkHere } from './connect'
import { bubble } from './faces'
import { showSidebar, sidebarShows } from './fit'
import { button, field } from './form'
import { hear } from './lang'
import { openSettings } from './settings'
import { type Project, invalidate, isAdmin, save, setShown, shown, ws } from './store'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup, setKids, toast } from './ui'
import { tr } from './words'

/** What Still Cloud offers someone who has no account yet, as it says itself: how long it is free ('7 days') and what
 *  a computer costs then ('$2 a month'). Neither is written here, so a change there needs no new version of Still. */
let terms: { trial?: string; price?: string; free?: boolean } = {}
async function learnTerms(): Promise<void> {
  const t = await rpc<typeof terms>('cloud.offer', { url: cloudNow().url || CLOUD }).catch(() => undefined)
  if (!t || JSON.stringify(t) === JSON.stringify(terms)) return
  terms = t
  if (pop && !signing && !cloudNow().account) fill(true)
}

/** A page of Still Cloud's, in the browser. */
export const web = (path: string) => () => { void rpc('open.url', { url: (cloudNow().url || CLOUD) + path }) }

let line: HTMLElement
let pop: HTMLElement | null = null
/** Whether the panel in front is an account's, or the one that signs in. */
let popFor = ''
/** The computer whose card is in front, while it isn't the account's panel that is open. */
let about = ''
/** That card is in the panel's place, over the line, and not at a row. */
let overLine = false
let tries = 0
/** How someone is signing in: in the browser, which Still waits for, or here with a password. */
let signing: 'browser' | 'password' | '' = ''
/** An account's panel has how Still Cloud works under it. Signed out, that is always there. */
let telling = false

/** The line itself, which the sidebar puts under its foot. */
export function cloudLine(): HTMLElement {
  line = h('div', { class: 'sb-cloud' })
  if (!boot.web) line.addEventListener('contextmenu', e => { // a browser has no other way to the account
    e.preventDefault()
    void popup([{ label: tr('Hide Still Cloud'), run: () => { closeCloud(); setShown('cloud', false); save(); invalidate('sidebar') } }], e.clientX, e.clientY)
  })
  renderCloud()
  return line
}

/** An account that can't reach its computers until something is paid. */
const stopped = (a: CloudAccount): boolean => !a.may

/** The account's face: its initials, or in a browser the picture it has at Still Cloud. */
const you = (a: CloudAccount): HTMLElement => boot.web ? h('img', { class: 'face big pic', src: `/account/picture?v=${encodeURIComponent(a.picture ?? '')}`, alt: '' })
  : bubble(a.name || a.email, a.id, undefined, '', 'big')

/** Somebody lets you in to a computer of theirs. The apps leave this to the account page. */
const asks = (): HTMLElement[] => !boot.web ? [] : cloudNow().invites.map(x => h('div', { class: 'cl-ask', 'data-is': x.id },
  h('span', null, tr('{owner} invites you to “{name}”', { owner: x.owner, name: x.name })),
  button(tr('Accept'), () => void rpc('cloud.accept', { id: x.id }).catch(e => toast(String((e as Error).message), true)), true)))

export function renderCloud(): void {
  if (!line) return
  const { account: a, down } = cloudNow(), lost = !a && down // signed in, but Still opened without a connection
  line.hidden = boot.web ? !a : !shown('cloud') // a server's own page has no account at Still Cloud
  if (about) { if (!yours(about)) closeCloud(); else if (!editing?.isConnected) fill(false) }
  if (line.hidden) { if (!about) closeCloud(); return }
  // A press anywhere on it opens the one panel over it, How It Works too: an i in a circle says that there is more
  // to read. Sign In goes to the browser at once, and the panel says that Still waits.
  setKids(line, [...asks(), h('div', { class: 'cl-row' + (pop && (!about || overLine) ? ' open' : ''), onclick: () => (pop ? closeCloud() : showCloud()) },
    h('button', { class: 'cl-main', 'aria-haspopup': 'dialog' },
      a ? you(a) : icon('cloud'),
      h('span', { class: 'cl-text' }, h('b', null, a ? a.name || a.email : 'Still Cloud'),
        h('small', { class: a && stopped(a) ? 'warn' : '' }, a ? `Still Cloud · ${cloudHere() && !cloudShared() ? tr('Sharing is off') : cloudPlan(a)}` : lost ? tr('Offline') : tr('Work anywhere, with anyone')))),
    a || lost ? null : h('div', { class: 'cl-ways' }, h('button', { class: 'cl-way', 'aria-haspopup': 'dialog' }, icon('info'), tr('How It Works')), h('button', { class: 'cl-way in', onclick: (e: Event) => { e.stopPropagation(); showCloud(); browser() } }, tr('Sign In'))))])
  if (!pop || about) return
  const now = a?.id ?? (lost ? 'lost' : '')
  if (popFor !== now) { signing = ''; telling = false; popFor = now; fill(true) }
  else if (a) fill(false)
}

/** What the page draws over the panel, asked for from it: a sheet, or where the page draws them (shim.js) a menu or a dialog. */
const OVER = '#overlay > *, .pf-layer'
/** What opened it, which closes it too: the line, or the button on the computer's row. */
const opener = (t: Element): boolean => about && !overLine ? !!t.closest(`.row.dev[data-dev="${rowOf(about)}"] .dev-more`) : line.contains(t)
const outside = (e: MouseEvent) => { const t = e.target as Element; if (!pop?.contains(t) && !opener(t) && !t.closest?.(OVER)) closeCloud() }
const escape = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || document.querySelector(OVER)) return
  e.preventDefault(); e.stopPropagation()
  if (endEdit) { endEdit(false); return }
  closeCloud()
}

function closeCloud(): void {
  if (!pop) return
  endEdit?.(true)
  pop.remove()
  pop = null
  if (about) { about = ''; overLine = false; invalidate('sidebar') } // its row lets go
  renaming = ''
  editing = null
  endEdit = null
  line.querySelector('.cl-row')?.classList.remove('open')
  document.removeEventListener('mousedown', outside, true)
  document.removeEventListener('keydown', escape, true)
}

/** Opens the panel over the line, or in its place the card of a computer. It stays while another app is in front: a
 *  password may have to come from there. */
export function showCloud(computer = ''): void {
  if (about || computer) closeCloud()
  if (pop) return
  if (!boot.web && !shown('cloud')) { setShown('cloud', true); save(); renderCloud() }
  if (!sidebarShows()) showSidebar(true)
  if (signing !== 'browser') signing = '' // one that waits for the browser goes on while the panel is closed
  telling = false
  popFor = cloudNow().account?.id ?? (cloudNow().down ? 'lost' : '') // as `renderCloud` names it, which draws it anew when that changes
  about = computer
  overLine = !!computer
  const r = line.getBoundingClientRect()
  pop = h('div', { class: 'upop cl-pop' + (computer ? ' one' : ''), role: 'dialog', 'aria-label': yours(computer)?.name ?? 'Still Cloud', style: { left: '8px', bottom: `${innerHeight - r.top + 6}px`, maxHeight: `${Math.max(240, Math.round(r.top - 16))}px` } })
  if (!cloudNow().account) void learnTerms()
  line.querySelector('.cl-row')?.classList.add('open')
  rise()
}

function rise(): void {
  fill(true)
  document.body.append(pop!)
  document.addEventListener('mousedown', outside, true)
  document.addEventListener('keydown', escape, true)
}

/** A computer of your own account, by its id, and so one whose people and workspaces are yours to look after. */
const yours = (id: string): CloudComputer | undefined => { const { account: a, computer } = cloudNow(), c = a && id ? computer(id) : undefined; return c?.guest ? undefined : c }
/** The name a computer's row goes by in the Sessions list, where this one has none. */
const rowOf = (id: string): string => id === cloudHere() ? '' : id

/** Whether a computer's card is in front, by the name its row goes by. */
export const cardOpen = (host: string): boolean => !!about && !overLine && rowOf(about) === host

/** Opens what there is to look after of a computer, at its row in the Sessions list (the user's wish: it is looked for
 *  where the computer is). Says whether there is anything: of somebody else's, and of one that isn't of the account,
 *  there isn't. */
export function showComputer(host: string, row: Element): boolean {
  const id = host || cloudHere()
  if (!yours(id)) return false
  if (cardOpen(host)) { closeCloud(); return true }
  closeCloud()
  about = id
  // Under the row, or over it where there is more room.
  const r = row.getBoundingClientRect(), under = innerHeight - r.bottom - 14, over = r.top - 14, down = under >= 340 || under >= over
  pop = h('div', { class: 'upop cl-pop one' + (down ? ' down' : ''), role: 'dialog', 'aria-label': yours(id)!.name, style: {
    left: `${Math.max(8, Math.min(r.left, innerWidth - 312))}px`, maxHeight: `${Math.round(Math.max(200, down ? under : over))}px`, ...(down ? { top: `${r.bottom + 5}px` } : { bottom: `${innerHeight - r.top + 5}px` }) } })
  rise()
  invalidate('sidebar')
  return true
}

/** The same from anywhere else: at the computer's row where the list shows it, else over the line. */
export function manage(id: string): void {
  document.getElementById('overlay')!.replaceChildren()
  const row = document.querySelector<HTMLElement>(`.sess-list .row.dev[data-dev="${rowOf(id)}"]`)
  if (!row?.offsetParent) { showCloud(id); return }
  row.scrollIntoView({ block: 'nearest' })
  if (!cardOpen(rowOf(id))) showComputer(rowOf(id), row)
}

function fill(fresh: boolean): void {
  if (about) {
    const c = yours(about)
    if (pop && c) setKids(pop, [...(overLine ? [h('button', { class: 'cl-back', onclick: () => showCloud() }, icon('chev'), 'Still Cloud')] : []),
      c.id === cloudHere() ? thisOne(c, cloudNow().down) : otherOne(c, cloudNow().down)])
    return
  }
  const a = cloudNow().account
  const kids = a ? account(a) : fresh ? offer() : null
  if (!pop || !kids) return
  pop.classList.toggle('wide', a ? telling : !signing && !cloudNow().down)
  setKids(pop, kids)
}

const point = (glyph: string, title: string, text: string, more?: HTMLElement) => h('div', { class: 'cl-point' }, icon(glyph), h('span', null, h('b', null, title), h('small', null, text), more))

function offer(): HTMLElement[] {
  // Signed in, with no answer from Still Cloud since Still opened: nothing of the account is known, but for the way out.
  if (cloudNow().down) return [h('div', { class: 'upop-head' }, h('span', null, 'Still Cloud')), h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.')), foot()]
  if (signing === 'browser') return waiting()
  if (signing) return [h('div', { class: 'cl-title' }, h('b', null, tr('Sign in to Still Cloud')), h('span', null, tr('The computers linked to your account show here, with their projects and sessions.'))), form()]
  const start = button(terms.free ? tr('Create Account') : tr('Start Free Trial'), web('/signup'), true)
  const have = button(tr('Sign In'), browser)
  return [
    h('div', { class: 'upop-head' }, h('span', null, tr('Your sessions, anywhere, with anyone')), ibtn('close', tr('Close'), closeCloud)),
    ...howItWorks(),
    // While Still Cloud is free the panel says nothing of what it costs (the user's choice).
    ...(terms.free ? [] : [h('div', { class: 'cl-cost' }, h('b', null, terms.trial ? tr('Free for {trial}, no card needed', { trial: hear(terms.trial) }) : tr('Free trial, no card needed')),
      terms.price ? h('small', null, tr('Then {price} for each computer you link.', { price: hear(terms.price) })) : null)]),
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

const paying = (a: CloudAccount): boolean => a.standing === 'active' || a.standing === 'past_due' || a.standing === 'comp'

/** This computer is being linked: the program that connects it is on its way. */
let linking = false

/** The card that links this computer, over what that does and costs. */
function linkThis(a: CloudAccount): HTMLElement {
  const price = hear(a.price)
  const cost = a.standing === 'comp' ? '' : paying(a) ? price ? tr('It adds {price} to your plan.', { price }) : tr('It’s added to your plan.')
    : price ? tr('Free during your trial, then {price}.', { price }) : tr('Free during your trial.')
  const go = button(linking ? tr('Linking…') : boot.os === 'linux' ? tr('Link This Computer') : tr('Link This {computer}'), async () => {
    // It goes on the bill of someone who pays already, so they are asked first.
    if (linking || paying(a) && cost && await alert(tr('Link this {computer} to Still Cloud?'), cost, [tr('Link'), tr('Cancel')]) !== 0) return
    linking = true
    fill(false)
    await linkHere()
    linking = false
    if (!pop || about) return
    if (yours(cloudHere())) manage(cloudHere()) // what to share from it comes next
    else fill(false)
  }, true)
  go.disabled = linking
  return h('div', { class: 'cl-card cl-link-card' },
    h('div', { class: 'cl-link-head' },
      h('span', { class: 'cl-link-tile' }, icon('computer')),
      h('span', { class: 'cl-link-text' },
        h('b', null, hereName() || tr('This {computer}')),
        h('small', null, `${tr('Open its sessions from anywhere.')} ${cost}`.trim()))),
    h('div', { class: 'cl-acts' }, go))
}

/** The computer whose name is being edited inline in its card. */
let renaming = ''
let editing: HTMLInputElement | null = null
let endEdit: ((commit: boolean) => void) | null = null

function startRename(c: CloudComputer): void {
  endEdit?.(true)
  renaming = c.id
  fill(false)
}

/** An inline name field in a computer's card: Return or clicking away saves, Escape cancels without closing the panel. */
function renameField(c: CloudComputer): HTMLInputElement {
  const i = h('input', { class: 'cl-rename', value: c.name, spellcheck: 'false', 'aria-label': tr('Rename computer') }) as HTMLInputElement
  let done = false
  const finish = (name: string | null) => {
    if (done) return
    done = true
    if (editing === i) { editing = null; endEdit = null }
    if (renaming === c.id) renaming = ''
    window.removeEventListener('focus', back)
    if (name != null) void renameComputer(c, name)
    if (pop) fill(false)
  }
  const away = () => { if (!done && document.hasFocus() && document.activeElement !== i) finish(i.value) }
  const back = () => setTimeout(away, 0)
  editing = i
  endEdit = commit => finish(commit ? i.value : null)
  window.addEventListener('focus', back)
  i.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Enter') { e.preventDefault(); finish(i.value) }
    if (e.key === 'Escape') { e.preventDefault(); finish(null) }
  })
  i.addEventListener('blur', () => setTimeout(away, 0))
  for (const ev of ['pointerdown', 'click', 'dblclick']) i.addEventListener(ev, e => e.stopPropagation())
  requestAnimationFrame(() => { i.focus(); i.select() })
  return i
}

/** A computer's name, with an inline rename button beside it. */
function compName(c: CloudComputer): HTMLElement {
  if (renaming === c.id) return renameField(c)
  return h('span', { class: 'cl-name', 'data-comp': c.id },
    h('span', { class: 'name', ondblclick: () => startRename(c) }, c.name),
    ibtn('pencil', tr('Rename'), () => startRename(c), 'cl-edit'))
}

/** Takes a computer out of the lists here, until it is switched on again in Settings › Connect. */
export const hides = (host: string, name: string): MenuItem => ({ label: tr('Hide Its Workspaces'), icon: 'eye.slash', run: () => {
  closeCloud()
  setServer(host, false)
  toast(tr('“{name}” is hidden here. Settings › Connect shows it again.', { name }))
} })

/** What of a computer is seldom wanted. */
const seldom = (c: CloudComputer): MenuItem[] => [
  ...(isOnline(c.id) ? [{ label: tr('Activity…'), icon: 'clock.arrow.circlepath', run: () => { closeCloud(); narrowActivity(c.id); openSettings('activity') } }] : []),
  ...(c.id === cloudHere() ? [] : [hides(c.id, c.name)]),
]

/** The last button in the head of a computer's own card. */
const moreOf = (c: CloudComputer): HTMLElement => ibtn('more', tr('More'), e => void menuAt(e.currentTarget as Element, seldom(c)), 'cl-more')

/** The last line of a part, which adds to it. */
const adds = (label: string, run: () => void): HTMLElement => h('button', { class: 'cl-add', onclick: run }, h('span', { class: 'cl-add-ic' }, icon('plus')), label)

/** The last line of a card, which takes the computer out of it all. */
const ends = (label: string, run: () => void): HTMLElement => h('div', { class: 'cl-band cl-card-foot' }, h('button', { class: 'cl-danger', onclick: run }, icon('trash'), label))

const compIcon = (c: CloudComputer) => icon(!c.os || c.os === 'darwin' || c.os === 'windows' ? 'computer' : 'server')

/** Keeps a shared project from the others, or lets them have it again. You have it either way. */
const hold = (p: Project, up: boolean): HTMLElement => h('span', { class: 'cl-hold' }, p.paused ? h('span', { class: 'cl-pill' }, tr('Paused')) : null,
  up ? ibtn(p.paused ? 'play' : 'pause', p.paused ? tr('Share {name} with others again', { name: p.name }) : tr('Pause {name} for others', { name: p.name }), e => { e.preventDefault(); void pauseProject(p) }) : null)

/** How it stands with a computer, after its name. This one says so only while it can't be reached. */
function standing(c: CloudComputer, down: boolean): HTMLElement | null {
  const up = c.online && !down, here = c.id === cloudHere()
  const text = here ? (up || !cloudShared() || !cloudNow().account?.may ? '' : down ? tr('Offline') : tr('Connecting…'))
    : down ? '' : c.online ? tr('Online') : /^Offline/.test(c.summary) ? tr('Offline') : hear(c.summary)
  return text ? h('span', { class: 'cl-state' + (up ? ' on' : '') }, h('i'), text) : null
}

/** The switch that shares this computer, for the app that linked it. */
function sharing(): HTMLElement | null {
  const on = cloudShared()
  return cloudMine() ? h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': tr('Share this {computer}'), title: on ? tr('Stop sharing. Nobody can open it until you turn it on again.') : tr('Share this {computer}'),
    onclick: (e: Event) => { e.stopPropagation(); void shareThis(!on) } }) : null
}

/** A computer in the account's panel: a line that says how it stands, and for one of your own leads to its card. */
function compLine(c: CloudComputer, down: boolean): HTMLElement {
  const here = c.id === cloudHere(), open = (e: Event) => { e.preventDefault(); manage(c.id) }
  return h('div', { class: 'cl-card' + (here ? ' cl-this' + (cloudShared() ? '' : ' off') : '') },
    h('div', { class: 'cl-comp' + (c.online && !down ? ' on' : '') + (c.guest ? '' : ' leads'), 'data-comp': c.id, title: here ? null : hear(c.summary), ...(c.guest ? {} : { onclick: open, oncontextmenu: open }) },
      compIcon(c), h('span', { class: 'name' }, c.name), standing(c, down), here && cloudNow().account?.may ? sharing() : null, c.guest ? null : icon('chev')))
}

/** The head of a computer's card. */
const compHead = (c: CloudComputer, down: boolean, ...after: (HTMLElement | null)[]): HTMLElement =>
  h('div', { class: 'cl-comp' + (c.online && !down ? ' on' : '') + (renaming === c.id ? ' editing' : ''), 'data-comp': c.id }, compIcon(c), compName(c), renaming === c.id ? null : standing(c, down), ...after)

/** The card of another computer of yours: what you share from it, and with whom. That is yours to change from any
 *  device you are signed in on. Who may come in is kept at Still Cloud, so it holds while the computer is off too. */
function otherOne(c: CloudComputer, down: boolean): HTMLElement {
  const projects = ws.projects.filter(p => p.shared?.host === c.id && !p.own), may = isOnline(c.id) && isAdmin(c.id)
  return h('div', { class: 'cl-card' },
    compHead(c, down, moreOf(c)),
    projects.length || may ? h('div', { class: 'cl-band' },
      projects.length ? h('div', { class: 'cl-shares' }, ...projects.map(p => h('div', { class: 'cl-share' + (p.paused ? ' out' : ''), 'data-is': p.id },
        h('span', { class: 'cl-slot' }, icon('folder', 'cl-folder')), h('span', { class: 'name' }, p.name), hold(p, isOnline(c.id))))) : null,
      may ? adds(tr('Open Workspace…'), () => void addProjectHere(c.id)) : null) : null,
    h('div', { class: 'cl-band cl-guests' }, ...guests(c)),
    ends(tr('Remove from Account…'), () => void removeComputer(c)))
}

/** This computer: the switch that shares it, its shared workspaces, and who is invited. */
function thisOne(c: CloudComputer, down: boolean): HTMLElement {
  const on = cloudShared(), up = c.online && !down, projects = ws.projects.filter(p => !p.shared || p.own)
  const tick = (p: Project) => {
    const box = h('input', { type: 'checkbox' }) as HTMLInputElement
    box.checked = !!p.own
    box.disabled = !up
    box.addEventListener('change', () => {
      box.disabled = true
      void (box.checked ? shareHere(p) : stopSharing(p.shared!.host, p.shared!.id, p.name)).then(() => {
        box.disabled = false
        window.setTimeout(() => { box.checked = !!p.own }, 400) // the server says so a moment later, or it was called off
      })
    })
    return h('label', { class: 'cl-share' + (p.paused ? ' out' : ''), 'data-is': `${p.id} ${!!p.own} ${up}` },
      h('span', { class: 'cl-slot' }, box), h('span', { class: 'name' }, p.name), p.own && c.people?.length ? hold(p, up) : null)
  }
  const hint = on && up && !projects.some(p => p.own) ? h('span', { class: 'cl-hint' }, projects.length ? tr('Tick a workspace to share it.') : tr('Open a workspace to share it.')) : null
  return h('div', { class: 'cl-card cl-this' + (on ? '' : ' off') },
    compHead(c, down, sharing(), seldom(c).length ? moreOf(c) : null),
    h('div', { class: 'cl-band' },
      projects.length ? h('div', { class: 'cl-shares' }, ...projects.map(tick)) : null, hint, adds(tr('Open Workspace…'), () => void openFolder())),
    h('div', { class: 'cl-band cl-guests' }, ...guests(c)),
    cloudMine() ? ends(tr('Unlink This {computer}…'), () => void unlinkHere()) : ends(tr('Remove from Account…'), () => void removeComputer(c)))
}

/** Whoever was invited to this computer: each can be kept out for a while, or removed. */
function guests(c: CloudComputer): HTMLElement[] {
  const one = (g: Guest) => {
    const name = g.name || g.email, state = g.paused ? tr('Paused') : g.in ? '' : g.late ? tr('Expired') : tr('Invited')
    return h('div', { class: 'cl-guest' + (g.paused || !g.in ? ' out' : ''), 'data-is': g.id, title: g.email }, bubble(name, g.id, undefined, ''),
      h('span', { class: 'name' }, name), state ? h('span', { class: 'cl-pill' }, state) : null,
      h('span', { class: 'cl-guest-acts' },
        g.in ? ibtn(g.paused ? 'play' : 'pause', g.paused ? tr('Let {name} back in', { name }) : tr('Pause {name}', { name }), () => void pauseGuest(g)) : null,
        ibtn('close', tr('Remove {name}…', { name }), () => void removeGuest(g))))
  }
  return [...(c.people ?? []).map(one), adds(tr('Invite Someone…'), () => void invite(c.id))]
}

function account(a: CloudAccount): HTMLElement[] {
  const { computers, down } = cloudNow()
  const paid = paying(a), here = computers.find(c => c.id === cloudHere()), listed = here ? [here, ...computers.filter(c => c !== here)] : computers
  const more = async (e: MouseEvent) => {
    const at = e.currentTarget as Element, installs = !!boot.web && await rpc<string>('web.install').catch(() => '') === 'ask'
    void menuAt(at, [
      { label: tr('Account…'), run: web('/account') },
      paid && a.standing !== 'comp' && { label: tr('Billing…'), run: web('/account/billing') },
      { sep: true },
      { label: tr('Link Another Computer…'), run: web('/account#computers') },
      { sep: true },
      installs && { label: tr('Install Still…'), run: () => void rpc('web.install', { go: true }).catch(() => {}) },
      { label: tr('How It Works'), checked: telling, run: () => { telling = !telling; fill(true) } },
    ])
  }
  return [
    // Whoever uses it and pays nothing is asked whether they'd give something (the user's wish), when Still Cloud says so.
    h('div', { class: 'upop-head' }, h('span', null, 'Still Cloud'),
      a.give ? button(tr('Donate…'), web('/donate')) : paid ? null : button(tr('Subscribe…'), web('/account#plan'), stopped(a)), ibtn('more', tr('More'), more)),
    ...(stopped(a) ? [h('span', { class: 'cl-none warn' }, tr('Subscribe to reach your computers again. Their sessions keep running.'))]
      : here || boot.web ? [] : [linkThis(a)]),
    ...(listed.length ? [h('div', { class: 'cl-list' }, ...listed.map(c => compLine(c, down)))] : []),
    ...(down && !here ? [h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.'))] : []),
    ...(telling ? howItWorks() : []),
    foot(a.email),
  ]
}

/** Who is signed in, and the way out: at the foot of the panel, in sight (the user's wish: as the last item of the
 *  menu nobody found it), and there as well while Still Cloud can't be reached and nothing else of the account shows. */
function foot(who = ''): HTMLElement {
  return h('div', { class: 'cl-out' }, h('small', { title: who }, who), h('button', { class: 'cl-link', onclick: () => void cloudSignOut() }, tr('Sign Out')))
}
