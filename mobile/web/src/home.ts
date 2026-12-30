// The first screen, which is the desktop's sidebar at a phone's size (what needs you, then each project over its
// sessions), signing in to Still Cloud, joining a server by link, and settings.

import { settle } from '../../../ui/src/actions'
import { boot, rpc, send } from '../../../ui/src/bridge'
import { CLOUD, cloudNow, cloudPlan, cloudSignIn, cloudSignOut, cloudState, forgetServer, isOnline, isSynced, join, known, present, setServer, whereabouts } from '../../../ui/src/connect'
import { LANGS, type Lang, speak } from '../../../ui/src/lang'
import { type Host, type Project, attention, invalidate, isAgent, proj, save, sess, ws } from '../../../ui/src/store'
import { terms } from '../../../ui/src/term'
import { h, icon, popup, setKids } from '../../../ui/src/ui'
import { computerRow, computerScreen, mayOpen, openWorkspace, ownComputer } from './computer'
import { refreshLook, usageFoot } from './look'
import { followGlances } from './glance'
import { type Screen, bar, barButton, depth, face, glyph, home, push, redraw, screen, sessionRow, setRows, state } from './nav'
import { addSession, listed, projectScreen, sessionRows } from './project'
import { openSession, sessionMenu } from './session'
import { alert, toast } from '../../../ui/src/ui'
import { tr } from './words'

const WARNING = 'M8 2.5 14.25 13H1.75L8 2.5ZM8 6.5v3M8 11.4v.1'

/** You, as the way to your account and the settings: in a browser there is an account behind every page. */
function meButton(): HTMLElement {
  const host = Object.values(ws.hosts ?? {}).find(x => x.people?.[x.person])
  return h('button', { class: 'm-act m-me', 'aria-label': tr('Account and settings'), onclick: () => push(settingsScreen()) },
    cloudNow().account ? picture() : host ? face(host.id, host.person, 'big', true) : icon('gear'))
}
/** Your picture at Still Cloud, or your initials as it draws them. */
const picture = (): HTMLElement => h('img', { class: 'm-pic', src: `/account/picture?v=${encodeURIComponent(cloudNow().account?.picture ?? '')}`, alt: '' })

/** How Still gets onto the Home Screen of this phone: '' where it is already, or can't. */
let installs: 'ask' | 'share' | '' = ''
async function lookInstall(): Promise<void> {
  const was = installs
  installs = boot.web ? await rpc<typeof installs>('web.install').catch(() => '' as const) : ''
  if (installs !== was) redraw()
}
async function installHere(): Promise<void> {
  if (installs === 'ask') await rpc('web.install', { go: true }).catch(() => {})
  else await alert(tr('Add Still to your Home Screen'), tr('1. Tap Share. It may be in the menu beside the address.\n2. Choose Add to Home Screen.\n\nStill then opens like an app, and keeps itself up to date.'))
  await lookInstall()
}

/** Said once, under the sessions, until it is put away. */
const installCard = (): HTMLElement => h('div', { class: 'm-card m-hint', 'data-id': 'install' },
  h('img', { src: 'touch-icon.png', alt: '', width: '40', height: '40' }),
  h('button', { class: 'm-text', onclick: () => void installHere() }, h('b', null, tr('Keep Still on your Home Screen')), h('small', null, tr('It opens like an app, full screen.'))),
  h('button', { class: 'm-act', 'aria-label': tr('Dismiss'), onclick: () => { ws.settings.noInstall = true; save(); redraw() } }, icon('close')))

/** Somebody lets you in to a computer of theirs. */
const invited = (): HTMLElement[] => !boot.web ? [] : cloudNow().invites.map(x => h('div', { class: 'm-card m-hint', 'data-id': 'invite:' + x.id },
  h('span', { class: 'm-text' }, h('b', null, tr('{owner} invites you to “{name}”', { owner: x.owner, name: x.name })), h('small', null, tr('Open its coding sessions in Still. It’s free for you.'))),
  h('button', { class: 'btn', onclick: () => void rpc('cloud.accept', { id: x.id }).catch(e => toast(String((e as Error).message), true)) }, tr('Accept'))))

export function homeScreen(): Screen {
  const head = h('div')
  const list = h('div', { class: 'm-scroll' })
  const usage = h('div')
  const el = screen(head, list, usage)
  el.classList.add('m-grouped')
  let timer = 0
  /** Stops asking where each listed session is, which goes on while this screen is in front. */
  let unfollow = () => {}

  /** The line under the name: which server, and how much is going on there. */
  const summary = (hosts: Host[], calls: number): string => {
    const on = hosts.filter(h => !h.off)
    const busy = ws.projects.flatMap(p => p.shared ? listed(p) : []).filter(s => state(s).mood === 'working').length
    // The only one of an account is named by its heading below.
    const where = hosts.length === 1 && !hosts[0].cloud ? hosts[0].name || tr('Server') : hosts.every(h => h.cloud) ? tr('{n} {n#computer|computers}', { n: hosts.length }) : tr('{n} {n#server|servers}', { n: hosts.length })
    // A computer of the account that is off isn't being connected to: Still Cloud says when it is back.
    const out = on.filter(h => !isOnline(h.id))
    if (out.some(h => !h.cloud || cloudState(h).wait)) return tr('{where} · Connecting…', { where })
    if (out.length && out.length === on.length) return tr('{where} · Offline', { where })
    return [where, busy ? tr('{n} working', { n: busy }) : '', calls ? tr('{n} {n#needs|need} you', { n: calls }) : '', !busy && !calls && on.length ? tr('All quiet') : ''].filter(Boolean).join(' · ')
  }

  /** Who else is on, and what each of them is at: a tap goes where they are. */
  const company = (): HTMLElement | null => {
    const there = ws.projects.flatMap(p => p.shared && isOnline(p.shared.host) ? whereabouts(p).map(w => ({ p, w })) : [])
    if (!there.length) return null
    return h('div', { class: 'm-people' }, ...there.map(({ p, w }) => {
      const sid = isAgent(sess(w.sid ?? '')?.kind) ? w.sid! : ''
      return h('button', { class: 'm-person', 'data-id': p.id + w.id, 'data-at': sid, onclick: () => sid ? openSession(sid) : push(projectScreen(p.id)) },
        face(p.shared!.host, w.id, 'big'), h('span', null, h('b', null, w.name), h('small', null, w.what)))
    }))
  }

  const needs = (calls: ReturnType<typeof attention>): HTMLElement =>
    h('div', { class: 'm-needs' },
      h('h3', null, glyph(WARNING), tr('{n} {n#needs|need} you', { n: calls.length })),
      ...calls.map(x => {
        const s = sess(x.sid)!
        return sessionRow(s, () => openSession(s.id), () => void sessionMenu(s.id), x.a.msg, proj(s.project)?.name)
      }))

  const project = (p: Project): HTMLElement => {
    const rows = sessionRows(p)
    return h('div', { class: 'm-group' },
      h('div', { class: 'm-proj' },
        h('button', { class: 'm-open', 'data-id': p.id, onclick: () => push(projectScreen(p.id)) },
          h('span', null, p.name), icon('chev'), ...present(p).slice(0, 3).map(id => face(p.shared!.host, id))),
        h('button', { class: 'm-act m-add', 'data-id': p.id, 'aria-label': tr('New session in {name}', { name: p.name }), onclick: () => void addSession(p.id) }, icon('plus'))),
      h('div', { class: 'm-card' }, ...(rows.length ? rows : [h('p', { class: 'm-note' }, tr('No sessions yet.'))])))
  }

  const server = (host: Host, only: boolean): HTMLElement[] => {
    const up = isOnline(host.id)
    const projects = ws.projects.filter(p => p.shared?.host === host.id)
    const through = host.cloud && !up ? cloudState(host) : null
    // Over projects the heading says in a word why they are out of reach; with none, the line under it says it whole.
    const word = host.off ? tr('Off') : up ? '' : through ? (projects.length ? (through.wait ? tr('Connecting…') : tr('Offline')) : '') : tr('Connecting…')
    // One of your own opens from its heading: who may come in, and what they see.
    const led = h('span', { class: 'm-led' + (host.off ? '' : up ? ' on' : through && !through.wait ? '' : ' wait') }), name = host.name || tr('Server')
    const title = ownComputer(host.id) ? h('h3', { class: 'm-head' }, h('button', { class: 'm-comp', 'data-id': 'comp:' + host.id, onclick: () => push(computerScreen(host.id)) }, led, h('span', null, name), word ? h('small', null, word) : null, icon('chev')))
      : h('h3', { class: 'm-head' }, led, name, h('small', null, word))
    if (host.off) return [title, h('button', { class: 'm-row', 'data-id': 'off:' + host.id, onclick: () => setServer(host.id, true) }, h('span', { class: 'm-text' }, h('small', null, tr('Switched off. Tap to connect again.'))))]
    if (!projects.length && isSynced(host.id) && mayOpen(host.id)) return [title, h('div', { class: 'm-card' }, h('button', { class: 'm-row tight', 'data-id': 'open:' + host.id, onclick: () => void openWorkspace(host.id) },
      h('span', { class: 'glyph' }, icon('plus')), h('span', { class: 'm-text' }, h('b', null, tr('Open Workspace…')))))]
    if (!projects.length) return [title, h('p', { class: 'm-note' }, up ? isSynced(host.id) ? tr('No projects yet. The owner adds them, from a computer.') : tr('Connecting…') : through ? through.text : tr('Still keeps trying.'))]
    // The only server needs no heading over its projects, out of reach either: the line under the name says so, and a
    // heading that came and went with the connection would push the list from under a finger. A computer of the
    // account has one always, which is the way to what there is to look after of it.
    return [...(only && !host.cloud ? [] : [title]), ...projects.map(project)]
  }

  const draw = () => {
    // On this screen no project is in front, and the servers are told so.
    if (ws.active && depth() < 2) { ws.active = null; invalidate('canvas') }
    const hosts = Object.values(ws.hosts ?? {}).sort((a, b) => a.name.localeCompare(b.name))
    const calls = attention().filter(x => isAgent(sess(x.sid)!.kind))
    const account = cloudNow().account
    // The welcome says the name itself.
    setKids(head, hosts.length || account ? [bar('Still', hosts.length ? summary(hosts, calls.length) : account!.email, boot.web ? [meButton()] : [barButton('people', tr('Join a server'), () => push(joinScreen())), barButton('gear', tr('Settings'), () => push(settingsScreen()))], false)] : [])
    if (!hosts.length) {
      setKids(usage, [])
      setKids(list, [h('div', { class: 'm-welcome' + (account ? ' in' : '') },
        h('img', { src: 'icon.png', alt: '', width: '76', height: '76' }),
        ...(account ? [
          h('h1', null, tr('No computers yet')),
          h('p', null, tr('Link a computer to your Still Cloud account, and its projects and sessions come here. Your account page says how.')),
          h('button', { class: 'm-choice', onclick: () => void rpc('open.url', { url: `${cloudNow().url}/account` }) }, tr('Open Your Account')),
        ] : [
          h('h1', null, 'Still'),
          h('p', null, tr('The projects and sessions on your computers, from your phone.')),
          h('button', { class: 'm-choice', onclick: () => push(cloudScreen()) }, tr('Sign In to Still Cloud')),
          h('button', { class: 'm-choice quiet', onclick: () => push(joinScreen()) }, tr('Join with an Invite Link')),
        ]))])
      return
    }
    void refreshLook()
    const limits = usageFoot()
    setKids(usage, limits ? [limits] : [])
    const people = company()
    setRows(list, [...invited(), ...(people ? [people] : []), ...(calls.length ? [needs(calls)] : []), ...hosts.flatMap(host => server(host, hosts.length === 1)),
      ...(installs && !ws.settings.noInstall && hosts.some(host => isSynced(host.id)) ? [installCard()] : [])])
  }

  /** What isn't streamed is asked about: a run that ended says so to nobody who doesn't listen. */
  const check = () => {
    if (document.hidden) return
    for (const host of Object.values(ws.hosts ?? {})) {
      if (!host.off && isOnline(host.id)) void settle(Object.values(ws.sessions).filter(s => s.host === host.id && !s.archived), host.id)
    }
  }
  return {
    el, draw,
    shown: () => {
      check()
      void lookInstall()
      clearInterval(timer); timer = window.setInterval(check, 15_000)
      unfollow(); unfollow = followGlances(() => ws.projects.flatMap(p => p.shared ? listed(p) : []), redraw)
    },
    covered: () => { clearInterval(timer); unfollow() },
  }
}

export function joinScreen(offered = ''): Screen {
  const me = known()
  const input = (placeholder: string, value = '', extra: Record<string, string> = {}) => h('input', { class: 'm-input', placeholder, value, autocorrect: 'off', spellcheck: 'false', ...extra }) as HTMLInputElement
  const link = h('textarea', { class: 'm-input mono', rows: '4', placeholder: 'still://join/…', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }) as HTMLTextAreaElement
  link.value = offered
  const name = input(tr('As your team will see you'), me.name, { autocapitalize: 'words' })
  const email = input(tr('Optional'), me.email, { type: 'email', autocapitalize: 'off' })
  const go = h('button', { class: 'm-choice' }, tr('Join')) as HTMLButtonElement
  const paste = h('button', { class: 'm-link', onclick: async () => { link.value = (await navigator.clipboard.readText().catch(() => '')) || link.value } }, tr('Paste'))
  go.addEventListener('click', async () => {
    go.disabled = true
    go.textContent = tr('Joining…')
    const ok = await join(link.value, name.value, email.value)
    go.disabled = false
    go.textContent = tr('Join')
    if (!ok) return
    // read before going home, which leaves no project in front
    const p = proj(ws.active ? ws.canvases[ws.active]?.project : null)
    home()
    if (p) push(projectScreen(p.id))
  })
  const el = screen(bar(tr('Join a server'), ''), h('div', { class: 'm-scroll m-form' },
    h('label', null, h('span', { class: 'm-label' }, tr('Invite link'), paste), link),
    h('p', { class: 'm-note' }, tr('From whoever shares their projects with you. It works once.')),
    h('label', null, tr('Your name'), name),
    h('label', null, tr('Email'), email),
    h('p', { class: 'm-note' }, tr('Your email goes on the commits you make there. This {computer} gets a key of its own for the server. With a login there, you get your link in a browser, on your profile page.')),
    go))
  return { el, draw: () => {} }
}

/** Signing in to Still Cloud: the account's computers come as servers, each while it is on. */
export function cloudScreen(): Screen {
  const input = (placeholder: string, extra: Record<string, string> = {}) => h('input', { class: 'm-input', placeholder, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', ...extra }) as HTMLInputElement
  const addr = input('cloud.example.com', { inputmode: 'url' })
  const email = input('you@example.com', { type: 'email', autocomplete: 'username' })
  const password = input(tr('Password'), { type: 'password', autocomplete: 'current-password' })
  const go = h('button', { class: 'm-choice' }, tr('Sign In')) as HTMLButtonElement
  go.addEventListener('click', async () => {
    go.disabled = true
    go.textContent = tr('Signing In…')
    const ok = await cloudSignIn(addr.value, email.value, password.value)
    go.disabled = false
    go.textContent = tr('Sign In')
    if (!ok) return
    password.value = ''
    home()
  })
  password.addEventListener('keydown', e => { if (e.key === 'Enter') go.click() })
  const el = screen(bar('Still Cloud', ''), h('div', { class: 'm-scroll m-form' },
    ...(CLOUD ? [] : [h('label', null, tr('Address'), addr)]),
    h('label', null, tr('Email'), email),
    h('label', null, tr('Password'), password),
    h('p', { class: 'm-note' }, tr('The computers linked to your account come here, each with its projects and sessions, while it is on.')),
    go))
  return { el, draw: () => {} }
}

export function settingsScreen(): Screen {
  const list = h('div', { class: 'm-scroll' })
  const head = h('div'), el = screen(head, list)
  const language = (id: Lang | undefined) => { ws.settings.language = id; save(); if (boot.web) send('language', { language: id }); speak(id); draw() }
  // In a browser the computers come with the account: there is no other sign-in.
  const web = !!boot.web
  el.classList.add('m-grouped')
  const step = (label: string, name: string, by: number) => h('button', { class: 'm-step', 'aria-label': label, onclick: () => {
    ws.settings.fontSize = Math.max(8, Math.min(20, ws.settings.fontSize + by))
    save()
    for (const t of terms.values()) t.applySettings()
    draw()
  } }, icon(name))
  const draw = () => {
    const hosts = Object.values(ws.hosts ?? {}).sort((a, b) => a.name.localeCompare(b.name))
    const now = cloudNow(), a = now.account
    setKids(head, [bar(web ? tr('Account and settings') : tr('Settings'), '')])
    const own = web && !a ? hosts[0] : undefined // a server's own page: the login is there
    setKids(list, [
      ...(web ? [] : [h('h3', { class: 'm-head' }, 'Still Cloud')]),
      own ? h('div', { class: 'm-card m-set', 'data-id': 'own' },
        h('div', { class: 'm-row plain m-you' }, face(own.id, own.person, 'big', true), h('span', { class: 'm-text' }, h('b', null, own.people?.[own.person]?.name || own.name), h('small', null, own.name))),
        h('button', { class: 'm-row danger', onclick: () => void rpc('web.signout').catch(() => {}) }, h('span', { class: 'm-text' }, h('b', null, tr('Sign Out')))))
      : a && web ? h('div', { class: 'm-card m-set', 'data-id': 'cloud:' + a.id },
        h('div', { class: 'm-row plain m-you' }, picture(), h('span', { class: 'm-text' }, h('b', null, a.name || a.email), h('small', null, [a.name ? a.email : '', cloudPlan(a)].filter(Boolean).join(' · ')))),
        h('button', { class: 'm-row', onclick: () => void rpc('open.url', { url: `${now.url}/account` }) }, h('span', { class: 'm-text' }, h('b', null, a.standing === 'comp' ? tr('Account') : tr('Account and Billing')), h('small', null, a.standing === 'comp' ? tr('Your computers, and who may open them.') : tr('Your plan, your computers, and who may open them.'))), icon('chev')),
        h('button', { class: 'm-row danger', onclick: () => void cloudSignOut() }, h('span', { class: 'm-text' }, h('b', null, tr('Sign Out…')))))
      : a ? h('div', { class: 'm-card m-set', 'data-id': 'cloud:' + a.id },
        h('div', { class: 'm-row plain' }, h('span', { class: 'm-text' }, h('b', null, a.email), h('small', null, [a.name, cloudPlan(a)].filter(Boolean).join(' · ')))),
        h('button', { class: 'm-row', onclick: () => void rpc('open.url', { url: `${now.url}/account` }) }, h('span', { class: 'm-text' }, h('b', null, tr('Account'))), icon('chev')),
        h('button', { class: 'm-row danger', onclick: () => void cloudSignOut() }, h('span', { class: 'm-text' }, h('b', null, tr('Sign Out…')))))
      : h('div', { class: 'm-card m-set', 'data-id': 'cloud' },
        h('button', { class: 'm-row', onclick: () => push(cloudScreen()) }, h('span', { class: 'm-text' }, h('b', null, tr('Sign In')), h('small', null, tr('Your computers, wherever you are.'))), icon('chev'))),
      ...(hosts.length ? [h('h3', { class: 'm-head' }, hosts.every(h => h.cloud) ? tr('Computers') : tr('Servers'))] : []),
      ...hosts.map(host => {
        const me = host.people?.[host.person]?.name
        const computer = ownComputer(host.id)
        const sw = h('button', { class: 'm-switch' + (host.off ? '' : ' on'), role: 'switch', 'aria-checked': String(!host.off), 'aria-label': tr('Use {name}', { name: host.name }), onclick: () => setServer(host.id, !!host.off) })
        const what = host.cloud ? cloudState(host).text : [host.addrs[0], me ? tr('as {name}', { name: me }) : ''].filter(Boolean).join(' · ')
        return h('div', { class: 'm-card m-set', 'data-id': host.id },
          h('div', { class: 'm-row plain' }, h('span', { class: 'm-text' }, h('b', null, host.name || tr('Server')), h('small', null, what)), web && !host.cloud ? null : sw),
          computer ? computerRow(computer, () => push(computerScreen(host.id))) : null,
          host.cloud || web ? null : h('button', { class: 'm-row danger', onclick: () => void forgetServer(host.id) }, h('span', { class: 'm-text' }, h('b', null, tr('Forget This Server…')))))
      }),
      h('h3', { class: 'm-head' }, tr('Language')),
      h('div', { class: 'm-card m-set', 'data-id': 'language' }, h('button', { class: 'm-row', onclick: () => void popup([
        { label: tr('Auto'), checked: !ws.settings.language, run: () => language(undefined) },
        ...LANGS.map(([id, label]) => ({ label, checked: ws.settings.language === id, run: () => language(id) })),
      ], 0, 0) }, h('span', { class: 'm-text' }, h('b', null, LANGS.find(([id]) => id === ws.settings.language)?.[1] ?? tr('Auto'))), icon('chev'))),
      h('h3', { class: 'm-head' }, tr('Terminal')),
      h('div', { class: 'm-card m-set', 'data-id': 'text' }, h('div', { class: 'm-row plain' },
        h('span', { class: 'm-text' }, h('b', null, tr('Text size'))),
        step(tr('Smaller text'), 'minus', -1), h('span', { class: 'm-num' }, String(ws.settings.fontSize)), step(tr('Larger text'), 'plus', 1))),
      ...(web ? [
        h('h3', { class: 'm-head' }, tr('This page')),
        h('div', { class: 'm-card m-set', 'data-id': 'page:' + installs },
          installs ? h('button', { class: 'm-row', onclick: () => void installHere() }, h('span', { class: 'm-text' }, h('b', null, tr('Add Still to your Home Screen')), h('small', null, tr('It opens like an app, full screen.'))), icon('chev')) : null,
          h('button', { class: 'm-row', onclick: () => void rpc('web.view', { to: 'desktop' }) }, h('span', { class: 'm-text' }, h('b', null, tr('Desktop Layout')), h('small', null, tr('Panes, shells and processes. Made for a mouse and a keyboard.'))), icon('chev'))),
      ] : [h('p', { class: 'm-note' }, tr('Still {version}', { version: boot.version }))]),
    ])
  }
  return { el, draw, at: 'o', shown: () => void lookInstall() }
}
