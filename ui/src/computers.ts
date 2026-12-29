// The computers Still reaches: what there is to manage of each, Settings › Connect, and joining one by link or login.

import { chooseHost } from './account'
import { narrowActivity } from './activity'
import { boot, pc } from './bridge'
import { showCloud, web } from './cloudpanel'
import { cloudHere, cloudNow, cloudShared, cloudState, forgetServer, invite, isOnline, join, known, present, removeComputer, renameComputer, setServer, signIn, watch } from './connect'
import { button, card, field, formSheet, note, picker, row } from './form'
import { openSettings } from './settings'
import { type Host, isAdmin, ws } from './store'
import { type MenuItem, h, ibtn, menuAt, setKids } from './ui'
import { tr } from './words'

// ------------------------------------------------------------ what there is to manage

/** Takes you to the Still Cloud panel, out of whatever stands over it. */
const panel = (computer?: string) => () => { document.getElementById('overlay')!.replaceChildren(); showCloud(computer) }

/** Where the people of a computer are looked after. One of your account's has them in the Still Cloud panel, and a
 *  server has a page for them where the app has one. The Mac has none, and names them. */
export function peopleOf(host: string): MenuItem[] {
  const x = ws.hosts?.[host], c = cloudNow().computer(host)
  if (!x) return []
  if (x.cloud) return !boot.web && c && !c.guest ? [{ label: tr('People…'), run: panel(host) }] : []
  if (boot.web || pc) return isAdmin(host) ? [{ label: tr('People…'), run: () => { chooseHost(host); openSettings('users') } }] : []
  const there = new Set(ws.projects.filter(p => p.shared?.host === host).flatMap(p => present(p)))
  const people = Object.entries(x.people ?? {}).sort((a, b) => a[1].name.localeCompare(b[1].name))
  return people.length ? [{ label: tr('People'), sub: people.map(([id, who]) => ({
    label: id === x.person ? tr('{name} (you)', { name: who.name }) : who.name,
    note: [who.admin ? tr('Super admin') : '', who.email, there.has(id) ? tr('here now') : ''].filter(Boolean).join(' · '),
  })) }] : []
}

/** What there is to manage of another computer: the same from its row in the Sessions list and in Settings. */
export function managing(host: string): MenuItem[] {
  const x = ws.hosts?.[host], c = cloudNow().computer(host), up = isOnline(host), admin = isAdmin(host), yours = !!c && !c.guest
  if (!x) return []
  const to = (section: 'account' | 'projects') => () => { chooseHost(host); openSettings(section) }
  const pages = pc && !boot.web // the pages the Mac app lacks; a browser on Windows or Linux is `pc` as well
  const out: MenuItem[] = [
    ...(up ? [{ label: tr('Activity…'), icon: 'clock.arrow.circlepath', run: () => { narrowActivity(host); openSettings('activity') } }] : []),
    ...(admin || yours ? [{ label: tr('Invite Someone…'), icon: 'person.2', run: () => void invite(host) }] : []),
    ...peopleOf(host),
    ...(pages && up && admin ? [{ label: tr('Projects…'), run: to('projects') }] : []),
    ...(pages && up && !x.cloud ? [{ label: tr('Account…'), run: to('account') }] : []),
  ]
  const own: MenuItem[] = yours ? [
    { label: tr('Rename…'), icon: 'pencil', run: () => void renameComputer(c) },
    { label: tr('Remove from Account…'), icon: 'trash', run: () => void removeComputer(c) },
  ] : !x.cloud && !boot.web ? [{ label: tr('Forget…'), icon: 'trash', run: () => void forgetServer(host) }] : []
  return out.length && own.length ? [...out, { sep: true }, ...own] : [...out, ...own]
}

// ------------------------------------------------------------ Settings › Connect

/** What others can open of this computer. All of it is kept in the Still Cloud panel, a button away. */
function here(): HTMLElement {
  const { account: a, computers, down } = cloudNow(), id = cloudHere()
  const shared = ws.projects.filter(p => p.own && p.shared?.host === id).length, people = computers.find(c => c.id === id)?.people?.length
  const says = !a ? (down ? tr('Still Cloud can’t be reached. Still keeps trying.') : tr('Open its sessions from anywhere, and invite others into them.'))
    : !a.may ? tr('Subscribe to reach your computers again. Their sessions keep running.')
    : !id ? tr('Not linked yet, so nobody can open it from elsewhere.')
    : !cloudShared() ? tr('Sharing is off. Nobody can open it from elsewhere.')
    : [shared ? tr('{n} {n#workspace|workspaces} shared', { n: shared }) : tr('No workspace is shared yet'), people ? tr('{n} {n#person|people} invited', { n: people }) : ''].filter(Boolean).join(' · ')
  return card(tr('This {computer}'), row('Still Cloud', says, button(a && id || down ? tr('Manage…') : tr('Set Up…'), panel()), 'cloud'))
}

/** How it stands with a computer, in a line after its light. */
function state(x: Host): string {
  if (x.off) return tr('Its workspaces don’t show here.')
  if (!isOnline(x.id)) {
    const { account: a } = cloudNow()
    if (!x.cloud) return tr('Can’t reach {where}. Still keeps trying.', { where: x.addrs[0] ?? x.name })
    return a && !a.may ? tr('Offline') : cloudState(x).text // why, for an account that has to pay first, is said once above
  }
  const n = ws.projects.filter(p => p.shared?.host === x.id).length
  return [tr('Online'), cloudNow().computer(x.id)?.guest ? tr('shared with you') : x.cloud ? '' : x.addrs[0],
    n ? tr('{n} {n#workspace|workspaces}', { n }) : tr('no workspaces yet')].filter(Boolean).join(' · ')
}

function computer(x: Host): HTMLElement {
  const id = x.id, on = !x.off
  // A row stays while it looks the same, and with it what its buttons do: they name their computer.
  const flip = h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': tr('Show {name}', { name: x.name }), 'data-host': id, onclick: () => {
    const show = !!ws.hosts?.[id]?.off
    flip.classList.toggle('on', show) // moved here, so that it is the one the page would draw, and slides
    flip.setAttribute('aria-checked', String(show))
    setServer(id, show)
  } })
  const more = ibtn('more', tr('More for {name}', { name: x.name }), e => void menuAt(e.currentTarget as Element, managing(id)))
  more.dataset.host = id
  more.disabled = !managing(id).length // somebody else's, which is off: there is nothing to do with it until it is back
  return row(x.name || tr('Server'), h('span', null, h('i', { class: 'set-light' + (on && isOnline(id) ? ' on' : '') }), state(x)),
    h('span', { class: 'set-acts' }, flip, more), x.os === 'darwin' || x.os === 'windows' ? 'computer' : 'server')
}

/** The ways to another computer: your account, an invite link, and a login where there is no link to paste. */
const ways = (): MenuItem[] => [
  cloudNow().account ? { label: tr('Link Another Computer…'), note: tr('One of yours, to your Still Cloud account'), run: web('/account#computers') }
    : { label: tr('Sign In to Still Cloud…'), note: tr('Shows your computers, and those you’re invited to'), run: panel() },
  { label: tr('Join with an Invite Link…'), note: tr('One that starts with still://join/'), run: () => joinSheet('', false) },
  ...(pc ? [{ label: tr('Sign In with a Login…'), note: tr('With a server’s address and your password there'), run: loginSheet }] : []),
]

/** The page has two halves: what others can open of this computer, and which other computers show here. */
export function computersPage(): HTMLElement {
  const page = h('div')
  const paint = (): void => {
    const all = Object.values(ws.hosts ?? {}), direct = (x: Host) => !!x.cloud && !!x.pin && !!ws.hosts?.[x.pin] && !ws.hosts[x.pin].off
    // This computer is the half above, and one that was joined by link as well shows once, as in the Sessions list.
    const others = all.filter(x => x.id !== cloudHere() && !(x.cloud && x.self) && !direct(x)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    setKids(page, [here(),
      card(tr('Other computers'), ...others.map(computer), row(tr('Add a computer'), tr('One of yours, or one you’re invited to.'), picker(tr('Add'), ways), 'plus')),
      others.length ? note(tr('Switch one off to hide its workspaces here. Nothing stops running there.')) : ''].filter(x => x !== '') as HTMLElement[],
    n => n.matches('section, .set-card, .set, .set-acts'))
  }
  watch(() => { if (page.isConnected) paint() })
  paint()
  return page
}

// ------------------------------------------------------------ joining

/** Joins a server with an invite link: one that was opened is there already, and only the name is asked for. `alone`
 *  puts it in place of what is in front, Settings or a link opened before. */
export function joinSheet(link = '', alone = true): void {
  if (alone) document.getElementById('overlay')!.replaceChildren()
  const me = known()
  const url = field('still://join/…', link, true), name = field(tr('As your team will see you'), me.name), email = field(tr('Optional'), me.email)
  formSheet(tr('Join a server'), tr('Join'), [
    row(tr('Invite link'), tr('From whoever shares their projects with you. It works once.'), url),
    row(tr('Your name'), null, name),
    row(tr('Email'), tr('Goes on the commits you make there.'), email),
  ], () => join(url.value, name.value, email.value))
  if (link) name.focus()
}

/** Signs in to a server with a login, on Windows and Linux. */
function loginSheet(): void {
  const addr = field('still.example.com:7455', '', true), name = field(tr('Your login')), password = field(tr('Password'), '', false, 'password')
  formSheet(tr('Sign in with a login'), tr('Sign In'), [
    row(tr('Server address'), tr('Where you’d open it in a browser.'), addr),
    row(tr('Login'), null, name),
    row(tr('Password'), tr('Still shows the server’s fingerprint first, for you to check.'), password),
  ], () => signIn(addr.value, name.value, password.value))
}
