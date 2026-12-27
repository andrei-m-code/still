// The first screen, which is the desktop's sidebar at a phone's size (what needs you, then each project over its
// sessions), joining a server, and settings.

import { settle } from '../../../ui/src/actions'
import { boot, computer } from '../../../ui/src/bridge'
import { forgetServer, isOnline, join, known, present, setServer, whereabouts } from '../../../ui/src/connect'
import { type Host, type Project, attention, invalidate, isAgent, proj, save, sess, ws } from '../../../ui/src/store'
import { terms } from '../../../ui/src/term'
import { h, icon, setKids } from '../../../ui/src/ui'
import { refreshLook, usageFoot } from './look'
import { readGlances } from './glance'
import { type Screen, bar, barButton, face, glyph, home, push, redraw, screen, sessionRow, state } from './nav'
import { addSession, listed, projectScreen, sessionRows } from './project'
import { openSession, sessionMenu } from './session'
import { talkButton } from './talk'

const WARNING = 'M8 2.5 14.25 13H1.75L8 2.5ZM8 6.5v3M8 11.4v.1'

export function homeScreen(): Screen {
  const head = h('div')
  const list = h('div', { class: 'm-scroll' })
  const usage = h('div')
  const el = screen(head, list, usage)
  el.classList.add('m-grouped')
  let timer = 0, glancing = 0
  /** Where each listed session is, asked while this screen is in front. */
  const glances = () => {
    if (!document.hidden) void readGlances(ws.projects.flatMap(p => p.shared ? listed(p) : [])).then(news => { if (news) redraw() })
  }

  /** The line under the name: which server, and how much is going on there. */
  const summary = (hosts: Host[], calls: number): string => {
    const on = hosts.filter(h => !h.off)
    const busy = ws.projects.flatMap(p => p.shared ? listed(p) : []).filter(s => state(s).mood === 'working').length
    const where = hosts.length === 1 ? hosts[0].name || 'Server' : `${hosts.length} servers`
    if (on.some(h => !isOnline(h.id))) return `${where} · Connecting…`
    return [where, busy ? `${busy} working` : '', calls ? `${calls} ${calls === 1 ? 'needs' : 'need'} you` : '', !busy && !calls && on.length ? 'All quiet' : ''].filter(Boolean).join(' · ')
  }

  /** Who else is on, and what each of them is at: a tap goes where they are. */
  const company = (): HTMLElement | null => {
    const there = ws.projects.flatMap(p => p.shared && isOnline(p.shared.host) ? whereabouts(p).map(w => ({ p, w })) : [])
    if (!there.length) return null
    return h('div', { class: 'm-people' }, ...there.map(({ p, w }) => {
      const sid = isAgent(sess(w.sid ?? '')?.kind) ? w.sid! : ''
      return h('button', { class: 'm-person', 'data-id': p.id + w.id, onclick: () => sid ? openSession(sid) : push(projectScreen(p.id)) },
        face(p.shared!.host, w.id, 'big'), h('span', null, h('b', null, w.name), h('small', null, w.what)))
    }))
  }

  const needs = (calls: ReturnType<typeof attention>): HTMLElement =>
    h('div', { class: 'm-needs' },
      h('h3', null, glyph(WARNING), `${calls.length} ${calls.length === 1 ? 'needs' : 'need'} you`),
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
        h('button', { class: 'm-act m-add', 'data-id': p.id, 'aria-label': `New session in ${p.name}`, onclick: () => void addSession(p.id) }, icon('plus'))),
      h('div', { class: 'm-card' }, ...(rows.length ? rows : [h('p', { class: 'm-note' }, 'No sessions yet.')])))
  }

  const server = (host: Host, only: boolean): HTMLElement[] => {
    const up = isOnline(host.id)
    const projects = ws.projects.filter(p => p.shared?.host === host.id)
    const title = h('h3', { class: 'm-head' }, h('span', { class: 'm-led' + (host.off ? '' : up ? ' on' : ' wait') }), host.name || 'Server',
      h('small', null, host.off ? 'Off' : up ? '' : 'Connecting…'))
    if (host.off) return [title, h('button', { class: 'm-row', 'data-id': 'off:' + host.id, onclick: () => setServer(host.id, true) }, h('span', { class: 'm-text' }, h('small', null, 'Switched off. Tap to connect again.')))]
    if (!projects.length) return [title, h('p', { class: 'm-note' }, up ? 'No projects yet. Share a folder on the server with “still-server project add <folder>”.' : 'Still keeps trying.')]
    // The one server that answers needs no heading of its own over its projects.
    return [...(only && up ? [] : [title]), ...projects.map(project)]
  }

  const draw = () => {
    // On this screen no project is in front, and the servers are told so.
    if (ws.active) { ws.active = null; invalidate('canvas') }
    const hosts = Object.values(ws.hosts ?? {}).sort((a, b) => a.name.localeCompare(b.name))
    const calls = attention().filter(x => isAgent(sess(x.sid)!.kind))
    // The welcome says the name itself.
    setKids(head, hosts.length ? [bar('Still', summary(hosts, calls.length), [talkButton(), barButton('people', 'Join a server', () => push(joinScreen())), barButton('gear', 'Settings', () => push(settingsScreen()))], false)] : [])
    if (!hosts.length) {
      setKids(list, [h('div', { class: 'm-welcome' },
        h('img', { src: 'icon.png', alt: '', width: '76', height: '76' }),
        h('h1', null, 'Still Connect'),
        h('p', null, 'Your team’s projects and sessions, from your phone.'),
        h('button', { class: 'm-choice', onclick: () => push(joinScreen()) }, 'Join a Server'))])
      return
    }
    void refreshLook()
    const limits = usageFoot()
    setKids(usage, limits ? [limits] : [])
    const people = company()
    setKids(list, [...(people ? [people] : []), ...(calls.length ? [needs(calls)] : []), ...hosts.flatMap(host => server(host, hosts.length === 1))],
      n => ['m-group', 'm-card', 'm-session'].some(c => n.classList.contains(c))) // only its like: a container that is kept keeps its class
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
      check(); glances()
      clearInterval(timer); timer = window.setInterval(check, 15_000)
      clearInterval(glancing); glancing = window.setInterval(glances, 3000)
    },
    covered: () => { clearInterval(timer); clearInterval(glancing) },
  }
}

export function joinScreen(offered = ''): Screen {
  const me = known()
  const input = (placeholder: string, value = '', extra: Record<string, string> = {}) => h('input', { class: 'm-input', placeholder, value, autocorrect: 'off', spellcheck: 'false', ...extra }) as HTMLInputElement
  const link = h('textarea', { class: 'm-input mono', rows: '4', placeholder: 'still://join/…', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }) as HTMLTextAreaElement
  link.value = offered
  const name = input('As your team will see you', me.name, { autocapitalize: 'words' })
  const email = input('Optional', me.email, { type: 'email', autocapitalize: 'off' })
  const go = h('button', { class: 'm-choice' }, 'Join') as HTMLButtonElement
  const paste = h('button', { class: 'm-link', onclick: async () => { link.value = (await navigator.clipboard.readText().catch(() => '')) || link.value } }, 'Paste')
  go.addEventListener('click', async () => {
    go.disabled = true
    go.textContent = 'Joining…'
    const ok = await join(link.value, name.value, email.value)
    go.disabled = false
    go.textContent = 'Join'
    if (!ok) return
    // read before going home, which leaves no project in front
    const p = proj(ws.active ? ws.canvases[ws.active]?.project : null)
    home()
    if (p) push(projectScreen(p.id))
  })
  const el = screen(bar('Join a Server', ''), h('div', { class: 'm-scroll m-form' },
    h('label', null, h('span', { class: 'm-label' }, 'Invite link', paste), link),
    h('p', { class: 'm-note' }, 'From whoever runs the server, or printed by still-server the first time. It works once.'),
    h('label', null, 'Your name', name),
    h('label', null, 'Email', email),
    h('p', { class: 'm-note' }, `Your email goes on the commits you make there. This ${computer} gets a key of its own for the server. With a login there, you get your link in a browser, on your profile page.`),
    go))
  return { el, draw: () => {} }
}

export function settingsScreen(): Screen {
  const list = h('div', { class: 'm-scroll' })
  const el = screen(bar('Settings', ''), list)
  el.classList.add('m-grouped')
  const step = (label: string, name: string, by: number) => h('button', { class: 'm-step', 'aria-label': label, onclick: () => {
    ws.settings.fontSize = Math.max(8, Math.min(20, ws.settings.fontSize + by))
    save()
    for (const t of terms.values()) t.applySettings()
    draw()
  } }, icon(name))
  const draw = () => {
    const hosts = Object.values(ws.hosts ?? {}).sort((a, b) => a.name.localeCompare(b.name))
    setKids(list, [
      h('h3', { class: 'm-head' }, 'Servers'),
      ...hosts.map(host => {
        const me = host.people?.[host.person]?.name
        const sw = h('button', { class: 'm-switch' + (host.off ? '' : ' on'), role: 'switch', 'aria-checked': String(!host.off), 'aria-label': `Use ${host.name}`, onclick: () => setServer(host.id, !!host.off) })
        return h('div', { class: 'm-card m-set', 'data-id': host.id },
          h('div', { class: 'm-row plain' }, h('span', { class: 'm-text' }, h('b', null, host.name || 'Server'), h('small', null, [host.addrs[0], me ? `as ${me}` : ''].filter(Boolean).join(' · '))), sw),
          h('button', { class: 'm-row danger', onclick: () => void forgetServer(host.id) }, h('span', { class: 'm-text' }, h('b', null, 'Forget This Server…'))))
      }),
      h('h3', { class: 'm-head' }, 'Terminal'),
      h('div', { class: 'm-card m-set', 'data-id': 'text' }, h('div', { class: 'm-row plain' },
        h('span', { class: 'm-text' }, h('b', null, 'Text size')),
        step('Smaller text', 'minus', -1), h('span', { class: 'm-num' }, String(ws.settings.fontSize)), step('Larger text', 'plus', 1))),
      h('p', { class: 'm-note' }, `Still ${boot.version}`),
    ])
  }
  return { el, draw }
}
