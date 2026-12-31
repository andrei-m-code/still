// The account at the foot of the sidebar: a button with your picture, and the panel it opens. Signed out, that one says what
// Still Cloud is, what it costs and what for, and signs in. Signed in, it has who that is, the way to the account, a word
// of thanks with a way to support Still, and which version this is, and nothing about computers. In a browser on Still Cloud (web/src/cloud.ts) somebody always is signed in.
// What there is of a computer is in a card at its row in the Sessions list, and nowhere else (the user's wish: what is
// managed is managed where it is): linking and unlinking it, what is shared from it, and with whom.

import { openFolder } from './actions'
import { narrowActivity } from './activity'
import { addProjectHere } from './admin'
import { boot, rpc } from './bridge'
import { managing, says } from './computers'
import { CLOUD, type CloudAccount, type CloudComputer, type Guest, cloudBrowser, cloudCallOff, cloudHere, cloudMine, cloudNow, cloudPlan, cloudShared, cloudSignIn, cloudSignOut, deviceSays, deviceState, hereName, invite, isOnline, linkHere, pauseGuest, pauseProject, removeComputer, removeGuest, renameComputer, renameHere, setServer, shareHere, shareThis, stopSharing, unlinkHere } from './connect'
import { bubble, face } from './faces'
import { showSidebar, sidebarShows } from './fit'
import { button, field } from './form'
import { hear } from './lang'
import { openSettings } from './settings'
import { setMode } from './sidebar'
import { isWorkspace, type Project, afterRender, invalidate, reachedTwice, isAdmin, save, setShown, shown, ws } from './store'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup, setKids, toast } from './ui'
import { versionLine, versionShown } from './update'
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
let askEl: HTMLElement
let pop: HTMLElement | null = null
/** Whether the panel in front is an account's, or the one that signs in. */
let popFor = ''
/** The computer whose card is in front, by what its row goes by ('' is this one). Null while it is the account's panel. */
let about: string | null = null
let tries = 0
/** How someone is signing in: in the browser, which Still waits for, or here with a password. */
let signing: 'browser' | 'password' | '' = ''
/** An account's panel has how Still Cloud works under it. Signed out, that is always there. */
let telling = false
/** This browser can put Still among the computer's apps. */
let installs = false

/** Your picture and name, for the sidebar's foot: Still Cloud's, or those of a server's own page. */
export const accountButton = (pic: HTMLElement, name: string, title: string, run: () => void, cls = ''): HTMLElement =>
  h('button', { class: 'acct' + cls, title, 'aria-label': `${tr('Account')}: ${name}`, 'aria-haspopup': 'dialog', onclick: run }, pic, h('span', { class: 'acct-name' }, name))

/** Where the account's button stands, which the sidebar puts in its foot, and who invites you, over it. */
export function cloudLine(): HTMLElement[] {
  line = h('div', { class: 'sb-acct' })
  askEl = h('div', { class: 'sb-asks' })
  if (!boot.web) line.addEventListener('contextmenu', e => { // a browser has no other way to the account
    e.preventDefault()
    void popup([{ label: tr('Hide Account'), run: () => { closeCloud(); setShown('cloud', false); save(); invalidate('sidebar') } }], e.clientX, e.clientY)
  })
  renderCloud()
  return [askEl, line]
}

/** An account that can't reach its computers until something is paid. */
const stopped = (a: CloudAccount): boolean => !a.may

/** The account's face: the picture it has at Still Cloud, or in an app the one that its computers show of you. */
const you = (a: CloudAccount, cls = 'big'): HTMLElement => {
  if (boot.web) return h('img', { class: `face ${cls} pic`, src: `/account/picture?v=${encodeURIComponent(a.picture ?? '')}`, alt: '' })
  const at = Object.values(ws.hosts ?? {}).filter(x => x.cloud && x.people?.[x.person]), x = at.find(x => x.people![x.person].avatar) ?? at[0]
  return x ? face(x.id, x.person, '', cls) : bubble(a.name || a.email, a.id, undefined, '', cls)
}

/** Somebody lets you in to a computer of theirs. The apps leave this to the account page. */
const asks = (): HTMLElement[] => !boot.web ? [] : cloudNow().invites.map(x => h('div', { class: 'cl-ask', 'data-is': x.id },
  h('span', null, tr('{owner} invites you to “{name}”', { owner: x.owner, name: x.name })),
  button(tr('Accept'), () => void rpc('cloud.accept', { id: x.id }).catch(e => toast(String((e as Error).message), true)), true)))

export function renderCloud(): void {
  if (!line) return
  const { account: a, down } = cloudNow(), lost = !a && down // signed in, but Still opened without a connection
  const came = !!a && !!signing // the sign-in that was waited for
  if (a) signing = ''
  line.hidden = boot.web ? !a : !shown('cloud') // a server's own page has no account at Still Cloud
  if (about !== null) { if (about && !ws.hosts?.[about]) closeCloud(); else if (!editing?.isConnected) fill(false) }
  setKids(askEl, line.hidden ? [] : asks())
  if (line.hidden) line.replaceChildren() // the foot is a frame only around an account
  if (line.hidden) { if (about === null) closeCloud(); return }
  // Only a picture and a name (the user's wish: nothing of Still Cloud here, and not a bare word either). How the account stands is in the tooltip,
  // and a plan that has ended puts a dot on the picture. Signed out it is nobody's, and the panel has the way in.
  const pic = h('span', { class: 'acct-pic' + (a ? stopped(a) ? ' you warn' : ' you' : lost ? ' lost' : '') }, a ? you(a) : icon('person'))
  setKids(line, [accountButton(pic, a ? a.name || a.email : lost ? tr('Account') : tr('Sign In'), a ? [a.name || a.email, cloudPlan(a)].filter(Boolean).join(' · ') : lost ? tr('Offline') : tr('Sign in to Still Cloud'),
    () => (pop && about === null ? closeCloud() : showCloud()), pop && about === null ? ' open' : '')])
  if (!pop || about !== null) return
  // Whoever has just signed in here links this computer next, which is done at its row.
  if (came && a.may && !boot.web && !cloudHere()) { manage(''); return }
  const now = a?.id ?? (lost ? 'lost' : '')
  if (popFor !== now) { signing = ''; telling = false; popFor = now; fill(true) }
  else if (a) fill(false)
}

/** What the page draws over the panel, asked for from it: a sheet, or where the page draws them (shim.js) a menu or a dialog. */
const OVER = '#overlay > *, .pf-layer'
/** What opened it, which closes it too: the account's button, or the button on the computer's row. */
const opener = (t: Element): boolean => about !== null ? !!t.closest(`.row.dev[data-dev="${about}"] .dev-info`) : line.contains(t)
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
  if (about !== null) { about = null; invalidate('sidebar') } // its row lets go
  renaming = false
  editing = null
  endEdit = null
  line.firstElementChild?.classList.remove('open')
  document.removeEventListener('mousedown', outside, true)
  document.removeEventListener('keydown', escape, true)
}

/** Opens the account's panel over its button. It stays while another app is in front: a password may have to come from
 *  there. */
export function showCloud(): void {
  if (about !== null) closeCloud()
  if (pop) return
  if (!boot.web && !shown('cloud')) { setShown('cloud', true); save(); renderCloud() }
  if (!sidebarShows()) showSidebar(true)
  telling = false
  popFor = cloudNow().account?.id ?? (cloudNow().down ? 'lost' : '') // as `renderCloud` names it, which draws it anew when that changes
  const r = line.parentElement!.getBoundingClientRect() // the foot's frame
  pop = h('div', { class: 'upop cl-pop', role: 'dialog', 'aria-label': tr('Account'), style: { left: '8px', bottom: `${innerHeight - r.top + 6}px`, maxHeight: `${Math.max(240, Math.round(r.top - 16))}px` } })
  line.firstElementChild?.classList.add('open')
  rise()
}

function rise(): void {
  if (signing !== 'browser') signing = '' // one that waits for the browser goes on while the panel is closed
  if (!cloudNow().account) void learnTerms()
  fill(true)
  document.body.append(pop!)
  if (about === null && cloudNow().account) {
    versionShown()
    if (boot.web) void rpc<string>('web.install').catch(() => '').then(how => { if (installs !== (how === 'ask')) { installs = how === 'ask'; if (about === null) fill(false) } })
  }
  document.addEventListener('mousedown', outside, true)
  document.addEventListener('keydown', escape, true)
}

/** A computer of your own account, by its id, and so one whose people and workspaces are yours to look after. */
const yours = (id: string): CloudComputer | undefined => { const { account: a, computer } = cloudNow(), c = a && id ? computer(id) : undefined; return c?.guest ? undefined : c }
/** What a computer's row goes by in the Sessions list: '' for this one, and for one that is reached twice the server
 *  that was joined by link. */
const rowOf = (id: string): string => { const x = ws.hosts?.[id]; return id === cloudHere() ? '' : x && reachedTwice(x) ? x.pin! : id }
/** The computer of your own account that a row stands for. */
const compOf = (host: string): CloudComputer | undefined => yours(host || cloudHere()) ?? (host ? yours(cloudNow().computers.find(c => rowOf(c.id) === host)?.id ?? '') : undefined)
const nameOf = (host: string): string => host ? ws.hosts?.[host]?.name || tr('Server') : hereName() || tr('This {computer}')

/** Whether a computer's card is in front, by the name its row goes by. */
export const cardOpen = (host: string): boolean => about === host

/** Opens the card of a computer at its row in the Sessions list, or closes it. Every computer has one, also this one
 *  before it is linked, or before anyone has signed in, which it then asks for. */
export function showComputer(host: string, row: Element): void {
  if (about === host) { closeCloud(); return }
  closeCloud()
  about = host
  // Under the row, or over it where there is more room.
  const r = row.getBoundingClientRect(), under = innerHeight - r.bottom - 14, over = r.top - 14, down = under >= 340 || under >= over
  pop = h('div', { class: 'upop cl-pop one' + (down ? ' down' : ''), role: 'dialog', 'aria-label': nameOf(host), style: {
    left: `${Math.max(8, Math.min(r.left, innerWidth - 312))}px`, maxHeight: `${Math.round(Math.max(200, down ? under : over))}px`, ...(down ? { top: `${r.bottom + 5}px` } : { bottom: `${innerHeight - r.top + 5}px` }) } })
  rise()
  invalidate('sidebar')
}

/** The same from anywhere else, by the computer's id, or '' for this one. The list comes to the front for it. */
export function manage(id: string): void {
  document.getElementById('overlay')!.replaceChildren()
  if (ws.sidebar.mode !== 'sessions') setMode('sessions')
  else if (!sidebarShows()) showSidebar(true)
  const host = rowOf(id)
  invalidate('sidebar')
  afterRender(() => {
    const row = document.querySelector<HTMLElement>(`.sess-list .row.dev[data-dev="${host}"]`)
    if (!row || about === host) return
    row.scrollIntoView({ block: 'nearest' })
    showComputer(host, row)
  })
}

function fill(fresh: boolean): void {
  if (!pop) return
  const a = cloudNow().account
  if (about !== null) {
    // A password that is being typed isn't drawn over.
    if (fresh || a || !signing) setKids(pop, [cardOf(about)])
    return
  }
  const kids = a ? account(a) : fresh ? offer() : null
  if (!kids) return
  pop.classList.toggle('wide', a ? telling : !signing && !cloudNow().down)
  setKids(pop, kids)
}

const point = (glyph: string, title: string, text: string, more?: HTMLElement) => h('div', { class: 'cl-point' }, icon(glyph), h('span', null, h('b', null, title), h('small', null, text), more))

function offer(): HTMLElement[] {
  // Signed in, with no answer from Still Cloud since Still opened: nothing of the account is known, but for the way out.
  if (cloudNow().down) return [h('div', { class: 'upop-head' }, h('span', null, 'Still Cloud')), h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.')), foot()]
  if (signing === 'browser') return waiting()
  if (signing) return [h('div', { class: 'cl-title' }, h('b', null, tr('Sign in to Still Cloud')), h('span', null, tr('Your computers show in the list, with their workspaces and sessions.'))), form()]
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
      point('disk', tr('Your work stays on your computer'), tr('Your agents run there, and only the workspaces you share show up elsewhere.'),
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

/** Before this computer is linked, its card links it, and says what that does and costs. */
function linkThis(a: CloudAccount): HTMLElement[] {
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
    fill(false) // what to share from it comes next, in the same place
  }, true)
  go.disabled = linking
  return [h('div', { class: 'cl-title' }, h('b', null, tr('Not linked yet')), h('span', null, `${tr('Open its sessions from anywhere, and invite others into them.')} ${cost}`.trim())), h('div', { class: 'cl-acts' }, go)]
}

/** What this computer needs an account for, while nobody is signed in, and that the rest needs none. */
function signFirst(): HTMLElement[] {
  if (cloudNow().down) return [h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.'))]
  if (signing === 'browser') return waiting()
  return [
    h('div', { class: 'cl-title' }, h('b', null, tr('Sign in to share this {computer}')), h('span', null, tr('Open its sessions from your other devices and invite others into them. Everything on this {computer} works without an account.'))),
    ...(signing ? [form()] : [
      h('div', { class: 'cl-acts' }, button(terms.free ? tr('Create Account') : tr('Start Free Trial'), web('/signup')), button(tr('Sign In'), browser, true)),
      h('div', { class: 'cl-links' }, h('button', { class: 'cl-link', onclick: () => showCloud() }, tr('How It Works'))),
    ]),
  ]
}

/** What stands between a computer of your own and its use, once the plan has ended. */
const payFirst = (): HTMLElement[] => [h('span', { class: 'cl-none warn' }, tr('Subscribe to reach your computers again. Their sessions keep running.')), h('div', { class: 'cl-acts' }, button(tr('Subscribe…'), web('/account#plan'), true))]

/** A part of a card that says something, and has a button for it. */
const asksFor = (kids: HTMLElement[]): HTMLElement => h('div', { class: 'cl-band cl-first' }, ...kids)

/** The name in the card is being edited, in place. */
let renaming = false
let editing: HTMLInputElement | null = null
let endEdit: ((commit: boolean) => void) | null = null

function startRename(): void {
  endEdit?.(true)
  renaming = true
  fill(false)
}

/** An inline name field in a computer's card: Return or clicking away saves, Escape cancels without closing the panel. */
function renameField(c: CloudComputer | undefined): HTMLInputElement {
  const i = h('input', { class: 'cl-rename', value: c?.name ?? ws.computer ?? '', placeholder: tr('This {computer}'), spellcheck: 'false', 'aria-label': tr('Rename computer') }) as HTMLInputElement
  let done = false
  const finish = (name: string | null) => {
    if (done) return
    done = true
    if (editing === i) { editing = null; endEdit = null }
    renaming = false
    window.removeEventListener('focus', back)
    if (name != null) void (c ? renameComputer(c, name) : renameHere(name))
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

/** Takes a computer out of the lists here, until it is switched on again in Settings › Connect. */
export const hides = (host: string, name: string): MenuItem => ({ label: tr('Hide Its Workspaces'), icon: 'eye.slash', run: () => {
  closeCloud()
  setServer(host, false)
  toast(tr('“{name}” is hidden here. Settings › Connect shows it again.', { name }))
} })

/** What of a computer is seldom wanted. */
const seldom = (c: CloudComputer, host: string): MenuItem[] => [
  ...(isOnline(host || c.id) ? [{ label: tr('Activity…'), icon: 'clock.arrow.circlepath', run: () => { closeCloud(); narrowActivity(host || c.id); openSettings('activity') } }] : []),
  ...(host ? [hides(host, c.name)] : []),
]

/** The last button in the head of a computer's own card. */
const moreOf = (c: CloudComputer, host: string): HTMLElement | null => seldom(c, host).length ? ibtn('more', tr('More'), e => void menuAt(e.currentTarget as Element, seldom(c, host)), 'cl-more') : null

/** The last line of a part, which adds to it. */
const adds = (label: string, run: () => void): HTMLElement => h('button', { class: 'cl-add', onclick: run }, h('span', { class: 'cl-add-ic' }, icon('plus')), label)

/** The last line of a card, which takes the computer out of it all. */
const ends = (label: string, run: () => void): HTMLElement => h('div', { class: 'cl-band cl-card-foot' }, h('button', { class: 'cl-danger', onclick: run }, icon('trash'), label))

/** What a computer is drawn as: one with a screen, or a server. */
export const compIcon = (host: string): SVGSVGElement => { const os = ws.hosts?.[host]?.os ?? cloudNow().computer(host)?.os; return icon(!host || !os || os === 'darwin' || os === 'windows' ? 'computer' : 'server') as SVGSVGElement }

/** Keeps a shared project from the others, or lets them have it again. You have it either way. */
const hold = (p: Project, up: boolean): HTMLElement => h('span', { class: 'cl-hold' }, p.paused ? h('span', { class: 'cl-pill' }, tr('Paused')) : null,
  up ? ibtn(p.paused ? 'play' : 'pause', p.paused ? tr('Share {name} with others again', { name: p.name }) : tr('Pause {name} for others', { name: p.name }), e => { e.preventDefault(); void pauseProject(p) }) : null)

/** How it stands with a computer, in a word: whether this one is shared, and whether another is on. */
export function standing(host: string): string {
  const st = deviceState(host), c = compOf(host)
  return st === 'wait' ? tr('Connecting…') : st === 'on' ? host ? tr('Online') : tr('Shared') : !st ? tr('Not shared')
    : host && c && !c.online && !/^Offline/.test(c.summary) ? hear(c.summary) : tr('Offline')
}

/** The switch that shares this computer, for the app that linked it. */
function sharing(): HTMLElement | null {
  if (!cloudNow().account?.may) return null
  const on = cloudShared()
  return cloudMine() ? h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': tr('Share this {computer}'), title: on ? tr('Stop sharing. Nobody can open it until you turn it on again.') : tr('Share this {computer}'),
    onclick: (e: Event) => { e.stopPropagation(); void shareThis(!on) } }) : null
}

/** The head of a computer's card: its name, which you change in place where it is yours, and how it stands. */
function compHead(host: string, c: CloudComputer | undefined, ...after: (HTMLElement | null)[]): HTMLElement {
  const own = !host || !!c, name = nameOf(host)
  return h('div', { class: `cl-comp ${deviceState(host)}` }, compIcon(host),
    own && renaming ? renameField(c) : h('span', { class: 'cl-name' }, h('span', { class: 'name', ...(own ? { ondblclick: startRename } : {}) }, name), own ? ibtn('pencil', tr('Rename'), startRename, 'cl-edit') : null),
    own && renaming ? null : h('span', { class: 'cl-state', title: deviceSays(host) }, h('i'), standing(host)), ...after)
}

/** A computer's card. One of your own says what you share from it and with whom; this one is linked there first. */
function cardOf(host: string): HTMLElement {
  const c = compOf(host)
  return !host ? thisOne(c, cloudNow().down) : c ? otherOne(c, host) : theirs(host)
}

/** The card of another computer of yours: what you share from it, and with whom. That is yours to change from any
 *  device you are signed in on. Who may come in is kept at Still Cloud, so it holds while the computer is off too. */
function otherOne(c: CloudComputer, host: string): HTMLElement {
  const projects = ws.projects.filter(p => isWorkspace(p) && p.shared?.host === host && !p.own), up = isOnline(host), may = up && isAdmin(host)
  return h('div', { class: 'cl-card' },
    compHead(host, c, moreOf(c, host)),
    cloudNow().account!.may ? null : asksFor(payFirst()),
    projects.length || may ? h('div', { class: 'cl-band' },
      projects.length ? h('div', { class: 'cl-shares' }, ...projects.map(p => h('div', { class: 'cl-share' + (p.paused ? ' out' : ''), 'data-is': p.id },
        h('span', { class: 'cl-slot' }, icon('folder', 'cl-folder')), h('span', { class: 'name' }, p.name), hold(p, up)))) : null,
      may ? adds(tr('Open Workspace…'), () => void addProjectHere(host)) : null) : null,
    h('div', { class: 'cl-band cl-guests' }, ...guests(c)),
    ends(tr('Remove from Account…'), () => void removeComputer(c)))
}

/** The card of a computer that isn't of your account: somebody let you in, or you joined its server. */
function theirs(host: string): HTMLElement {
  const x = ws.hosts![host]
  const items = [...(isAdmin(host) && isOnline(host) ? [{ label: tr('Open Workspace…'), run: () => void addProjectHere(host) }] : []), ...managing(host), ...(boot.web && !x.cloud ? [] : [hides(host, nameOf(host))])].filter((m: MenuItem) => !!m.label)
  return h('div', { class: 'cl-card' },
    compHead(host, undefined),
    says(x) ? h('div', { class: 'cl-band' }, h('span', { class: 'cl-hint' }, says(x))) : null,
    h('div', { class: 'cl-band' }, ...items.map((m: MenuItem) => h('button', { class: 'cl-add', onclick: (e: Event) => { if (m.sub) void menuAt(e.currentTarget as Element, m.sub); else { closeCloud(); m.run?.() } } }, m.label!))))
}

/** This computer: the switch that shares it, its shared workspaces, and who is invited. Before that, the way there. */
function thisOne(c: CloudComputer | undefined, down: boolean): HTMLElement {
  const a = cloudNow().account
  if (!a || !c) return h('div', { class: 'cl-card cl-this' },
    compHead('', c), asksFor(!a ? signFirst() : a.may ? linkThis(a) : payFirst()),
    h('div', { class: 'cl-band' }, adds(tr('Open Workspace…'), () => { closeCloud(); void openFolder() })))
  const on = cloudShared(), up = c.online && !down, projects = ws.projects.filter(p => isWorkspace(p) && (!p.shared || p.own))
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
    compHead('', c, sharing(), moreOf(c, '')),
    a.may ? null : asksFor(payFirst()),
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
  const plan = cloudPlan(a) // nothing while it costs nothing: then there are no plans (the user's choice)
  return [
    h('div', { class: 'cl-me' }, you(a, 'huge'), h('b', null, a.name || a.email), a.name ? h('small', { title: a.email }, a.email) : null),
    plan ? h('div', { class: 'cl-plan' }, h('span', null, tr('Plan~cloud')), h('b', { class: stopped(a) ? 'warn' : '' }, plan),
      paying(a) ? button(tr('Billing…'), web('/account/billing')) : button(tr('Subscribe…'), web('/account#plan'), stopped(a))) : null,
    h('button', { class: 'btn cl-open', onclick: web('/account') }, tr('Account'), icon('open')),
    // Whoever uses it and pays nothing may give something (the user's wish), when Still Cloud says so.
    a.give ? h('div', { class: 'cl-thanks' }, h('span', null, tr('I hope you enjoy it, Still.. ;)')), h('button', { class: 'btn', onclick: web('/support') }, icon('heart'), tr('Support'))) : null,
    ...(cloudNow().down ? [h('span', { class: 'cl-none' }, tr('Still Cloud can’t be reached. Still keeps trying.'))] : []),
    ...(telling ? howItWorks() : []),
    versionLine(),
    foot(true),
  ].filter(x => x !== null)
}

/** The way out, at the foot of the panel, in sight (the user's wish: as the last item of a menu nobody found it), and
 *  there as well while Still Cloud can't be reached and nothing else of the account shows. */
function foot(known = false): HTMLElement {
  const link = (label: string, run: () => void) => h('button', { class: 'cl-link', onclick: run }, label)
  return h('div', { class: 'cl-out' },
    known ? link(tr('How It Works'), () => { telling = !telling; fill(true) }) : null,
    known && installs ? link(tr('Install Still…'), () => void rpc('web.install', { go: true }).catch(() => {})) : null,
    link(tr('Sign Out'), () => void cloudSignOut()))
}
