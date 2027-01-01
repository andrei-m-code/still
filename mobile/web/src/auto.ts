// The automations of a computer of your own, on a phone: their rows in the list, and a screen for each. What they do is
// the desktop's (ui/src/autos.ts), and so is the page, which a screen holds as it is (ui/src/autopage.ts).

import { AutoPage, autoMenu, newAutomation, says, whenSaid } from '../../../ui/src/autopage'
import { type Automation, automation, farAutos, shows, tells } from '../../../ui/src/autos'
import { isOnline } from '../../../ui/src/connect'
import { h, icon, popup } from '../../../ui/src/ui'
import { type Screen, bar, beside, hold, hostName, push, screen, top } from './nav'
import { projectScreen } from './project'
import { openSession } from './session'
import { tr } from './words'

shows.page = a => push(autoScreen(a.id))
shows.talk = sid => openSession(sid)
shows.workspace = p => push(projectScreen(p.id))

function row(a: Automation): HTMLElement {
  const s = says(a), now = () => automation(a.id) ?? a
  const el = h('button', { class: 'm-row m-session m-auto' + (beside() && top()?.at === 'u:' + a.id ? ' on' : ''), 'data-id': 'a:' + a.id, onclick: () => push(autoScreen(a.id)) },
    h('span', { class: 'glyph m-emoji' }, a.about?.icon || icon('clock')),
    h('span', { class: 'm-text' }, h('span', { class: 'm-top' }, h('b', null, a.project.name)),
      h('span', { class: 'm-under' }, h('small', { class: s.cls ?? (s.ring ? 'working' : '') }, [s.text, whenSaid(a.about?.when)].filter(Boolean).join(' · ')))))
  hold(el, () => void popup(autoMenu(now()), 0, 0))
  return el
}

/** The automations under a computer's workspaces. None shows for one that tells of none: it isn't yours, or is too old. */
export function autoGroup(host: string): HTMLElement[] {
  if (!tells(host)) return []
  const all = farAutos(host), up = isOnline(host)
  if (!all.length) return []
  return [h('div', { class: 'm-group' },
    h('div', { class: 'm-proj' }, h('span', { class: 'm-open' }, h('span', null, tr('Automations'))),
      up ? h('button', { class: 'm-act m-add', 'data-id': 'auto+' + host, 'aria-label': tr('New Automation'), onclick: () => newAutomation('', { host }) }, icon('plus')) : null),
    h('div', { class: 'm-card' }, ...all.map(row)))]
}

export function autoScreen(id: string): Screen {
  const head = h('div'), body = h('div', { class: 'm-scroll' }), page = new AutoPage(id, 'a:' + id)
  let on = false
  return {
    el: screen(head, body), at: 'u:' + id,
    draw: () => {
      head.replaceChildren(bar(hostName(id.slice(0, id.lastIndexOf('/'))), tr('Automation')))
      if (on) page.draw()
    },
    shown: () => { on = true; page.mount(body) },
    covered: () => { on = false },
    closed: () => page.dispose(),
  }
}
