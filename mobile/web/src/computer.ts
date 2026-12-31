// A computer: whether its workspaces show here, and of one of your account's who may open it, what others see of it and
// what it is called. The way here is its heading in the list, and nothing of it is in the settings (the user's wish).
// The desktop has this in a card at the computer's row (ui/src/cloudpanel.ts).

import { addProject } from '../../../ui/src/admin'
import { newAutomation } from '../../../ui/src/autopage'
import { tells } from '../../../ui/src/autos'
import { type CloudComputer, type Guest, cloudNow, cloudState, forgetServer, invite, isOnline, pauseGuest, pauseProject, removeComputer, removeGuest, renameComputer, setServer } from '../../../ui/src/connect'
import { boot } from '../../../ui/src/bridge'
import { bubble } from '../../../ui/src/faces'
import { type Project, isAdmin, isWorkspace, ws } from '../../../ui/src/store'
import { h, icon, setKids } from '../../../ui/src/ui'
import { type Screen, bar, barButton, pop, push, screen } from './nav'
import { projectScreen } from './project'
import { tr } from './words'

/** A computer of your own account, whose people and projects are yours to look after. */
export const ownComputer = (host: string): CloudComputer | undefined => { const c = cloudNow().computer(host); return c?.guest ? undefined : c }

const line = (title: string, small: string) => h('span', { class: 'm-text' }, h('b', null, title), small ? h('small', null, small) : null)

function guest(g: Guest): HTMLElement {
  const name = g.name || g.email, state = g.paused ? tr('Paused') : g.in ? '' : g.late ? tr('Expired') : tr('Invited')
  return h('div', { class: 'm-row plain tight' + (g.paused || !g.in ? ' m-out' : ''), 'data-id': g.id, 'data-is': String(!!g.paused) }, bubble(name, g.id, undefined, '', 'big'),
    line(name, [g.name ? g.email : '', state].filter(Boolean).join(' · ')),
    g.in ? barButton(g.paused ? 'play' : 'pause', g.paused ? tr('Let {name} back in', { name }) : tr('Pause {name}', { name }), () => void pauseGuest(g)) : null,
    barButton('close', tr('Remove {name}…', { name }), () => void removeGuest(g)))
}

/** A project, with a switch for whether the others have it. You do either way. */
function shared(p: Project, up: boolean): HTMLElement {
  const on = !p.paused
  const flip = h('button', { class: 'm-switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': on ? tr('Pause {name} for others', { name: p.name }) : tr('Share {name} with others again', { name: p.name }), onclick: () => void pauseProject(p) })
  flip.disabled = !up // its computer keeps this
  return h('div', { class: 'm-row plain', 'data-id': p.id }, line(p.name, on ? '' : tr('Paused')), flip)
}

/** Whether you may open a workspace on a computer now: it is yours, and it answers. */
export const mayOpen = (host: string): boolean => isOnline(host) && isAdmin(host)

/** Opens a workspace there: a folder of that computer, picked from its own list, and then in front. */
export async function openWorkspace(host: string): Promise<void> {
  const id = await addProject(host)
  if (!id) return
  const its = () => ws.projects.find(p => p.shared?.host === host && p.shared.id === id)
  for (let i = 0; i < 30 && !its(); i++) await new Promise(done => setTimeout(done, 100)) // the server tells of it in a moment
  const p = its()
  if (p) push(projectScreen(p.id))
}

export function computerScreen(id: string): Screen {
  const head = h('div'), list = h('div', { class: 'm-scroll' }), el = screen(head, list)
  el.classList.add('m-grouped')
  const draw = (): void => {
    const c = ownComputer(id), host = ws.hosts?.[id]
    if (!host) { pop(); return } // gone from the account, or forgotten
    const projects = ws.projects.filter(p => isWorkspace(p) && p.shared?.host === id), may = mayOpen(id), adds = (label: string, run: () => void) =>
      h('button', { class: 'm-row', onclick: run }, h('span', { class: 'glyph' }, icon('plus')), line(label, ''))
    const me = host.people?.[host.person]?.name, on = !host.off
    const flip = h('button', { class: 'm-switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': tr('Use {name}', { name: host.name }), onclick: () => setServer(id, !on) })
    setKids(head, [bar(c?.name || host.name || tr('Server'), host.cloud ? cloudState(host).text : [host.addrs[0], me ? tr('as {name}', { name: me }) : ''].filter(Boolean).join(' · '))])
    setKids(list, [
      ...(c && (projects.length || may) ? [
        h('h3', { class: 'm-head' }, tr('Workspaces')),
        h('div', { class: 'm-card m-set', 'data-id': 'projects' }, ...projects.map(p => shared(p, isOnline(id))), may ? adds(tr('Open Workspace…'), () => void openWorkspace(id)) : null, may && tells(id) ? adds(tr('New Automation…'), () => newAutomation('', { host: id })) : null),
        projects.length ? h('p', { class: 'm-note' }, tr('Others see the workspaces that are on. You keep them all, and what runs in them runs on.')) : null,
      ].filter(x => x !== null) : []),
      ...(c ? [
        h('h3', { class: 'm-head' }, tr('People')),
        h('div', { class: 'm-card m-set', 'data-id': 'people' }, ...(c.people ?? []).map(guest), adds(tr('Invite Someone…'), () => void invite(id))),
      ] : []),
      h('h3', { class: 'm-head' }, tr('This computer')),
      h('div', { class: 'm-card m-set', 'data-id': 'own' },
        h('div', { class: 'm-row plain', 'data-id': 'shows' }, line(tr('Show its workspaces here'), ''), flip),
        c ? h('button', { class: 'm-row', onclick: () => void renameComputer(c) }, line(tr('Rename…'), '')) : null,
        c ? h('button', { class: 'm-row danger', onclick: () => void removeComputer(c) }, line(tr('Remove from Account…'), '')) : null,
        host.cloud || boot.web ? null : h('button', { class: 'm-row danger', onclick: () => void forgetServer(id) }, line(tr('Forget This Server…'), ''))),
    ])
  }
  return { el, draw, at: 'c:' + id }
}
