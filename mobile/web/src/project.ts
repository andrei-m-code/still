// A shared project: its sessions, its files, what has changed in it, and who is in it.

import { REMOVE_MS, cancelRemove, envInfo, newSession, removingSince, settle } from '../../../ui/src/actions'
import { rpc } from '../../../ui/src/bridge'
import { invite as byEmail, isOnline, pauseProject, present, stopSharing, whereabouts } from '../../../ui/src/connect'
import { type Kind, type Project, type Session, invalidate, isAdmin, isAgent, isLive, lastRun, person, proj, rt, save, sess, ws } from '../../../ui/src/store'
import { h, icon, kindIcon, popup, prompt, setKids, toast } from '../../../ui/src/ui'
import { computerScreen, ownComputer } from './computer'
import { type Pane, filesPane } from './files'
import { changesPane } from './git'
import { followGlances } from './glance'
import { type Screen, bar, barButton, face, hostName, pop, push, redraw, screen, sessionRow, setRows, unasked } from './nav'
import { openSession, sessionMenu } from './session'
import { sheet } from './shim'
import { tr } from './words'

/** A link that lets one more person into the server, handed to the share sheet. */
async function invite(host: string): Promise<void> {
  if (ws.hosts?.[host]?.cloud) return byEmail(host) // a computer of the account: Still Cloud lets people in to it
  try {
    const { link } = await rpc<{ link: string }>('invite.create', { host })
    await rpc('share', { text: link })
  } catch (e) { toast(String((e as Error).message), true) }
}

async function create(pid: string, kind: Kind): Promise<void> {
  const p = proj(pid)
  if (!p) return
  const before = p.sessions.length
  const made = newSession(kind, { rootId: p.roots[0].id })
  // The session is in the project at once, and its screen opens before the program starts: it starts at the
  // size this screen gives a terminal.
  const sid = p.sessions[before]
  if (sid) openSession(sid)
  await made
}

// A phone starts agents only: no shells and no processes.
const AGENTS = [
  { kind: 'claude', name: 'Claude', note: 'Claude Code' },
  { kind: 'codex', name: 'Codex', note: 'OpenAI Codex' },
  { kind: 'agy', name: 'Antigravity', note: 'Google Antigravity' },
] as const

/** Those a server has installed: asked once, and the screens are drawn again when it answers. */
const installed = new Map<string, (typeof AGENTS)[number][]>()
async function ask(host: string): Promise<(typeof AGENTS)[number][]> {
  const env = await envInfo(host)
  const have = AGENTS.filter(a => env[a.kind])
  installed.set(host, have)
  return have
}

/** What can be started in a project, each with a picture of its own. */
function picker(p: Project, have: (typeof AGENTS)[number][], pick: (kind: Kind) => void): HTMLElement {
  if (!have.length) return h('p', { class: 'm-note' }, tr('No agent is installed on {name}.', { name: hostName(p.shared!.host) }))
  return h('div', { class: 'm-new' }, ...have.map(({ kind, name, note }) =>
    h('button', { class: 'm-tile ' + kind, onclick: () => pick(kind) },
      h('span', { class: 'm-art' }, icon(kindIcon(kind))),
      h('b', null, name),
      h('small', null, note))))
}

export async function addSession(pid: string): Promise<void> {
  const p = proj(pid)
  if (!p) return
  let have: (typeof AGENTS)[number][]
  try { have = await ask(p.shared!.host) } catch (e) { toast(String((e as Error).message), true); return }
  const kind = await sheet<Kind | null>(null, done => [
    h('h2', null, tr('New session')),
    h('p', null, `${p.name} · ${hostName(p.shared!.host)}`),
    picker(p, have, done),
  ])
  if (kind) await create(pid, kind)
}

/** A project's sessions as the desktop's sidebar lists them: what runs, waits or was never started, and the
 *  ended ones folded into History. */
const agents = (p: Project): Session[] => p.sessions.map(sess).filter((s): s is Session => !!s && !s.archived && isAgent(s.kind))
const current = (s: Session) => { const r = rt(s.id); return isLive(s.id) || r.state === 'unreachable' || unasked(s) || !lastRun(s) || !!s.pinned || !!r.unseen || (!!r.attn && !r.attn.acked) || !!removingSince(s.id) }

/** Those a list of the project has rows for. */
export const listed = (p: Project): Session[] => agents(p).filter(s => !!p.historyOpen || current(s))

export function sessionRows(p: Project): HTMLElement[] {
  const all = agents(p)
  const row = (s: Session): HTMLElement => removingSince(s.id)
    ? h('div', { class: 'm-row plain', 'data-id': s.id },
      h('span', { class: 'm-text' }, h('b', null, s.name), h('small', null, tr('Removing in {n} {n#second|seconds}', { n: Math.ceil(REMOVE_MS / 1000) }))),
      h('button', { class: 'btn', onclick: () => cancelRemove(s.id) }, tr('Undo')))
    : sessionRow(s, () => openSession(s.id), () => void sessionMenu(s.id))
  const old = all.filter(s => !current(s)).sort((a, b) => (lastRun(b)?.ended ?? 0) - (lastRun(a)?.ended ?? 0))
  const history = h('button', { class: 'm-row m-history', 'data-id': 'history:' + p.id, 'aria-expanded': String(!!p.historyOpen), onclick: () => { p.historyOpen = !p.historyOpen; save(); redraw() } },
    h('span', { class: 'glyph' }, icon(p.historyOpen ? 'down' : 'chev')), h('span', { class: 'm-text' }, h('b', null, tr('History'))), h('span', { class: 'meta' }, String(old.length)))
  return [...all.filter(current).map(row), ...(old.length ? [history, ...(p.historyOpen ? old.map(row) : [])] : [])]
}

export function projectScreen(pid: string): Screen {
  type Tab = 'sessions' | 'files' | 'changes'
  let tab: Tab = 'sessions'
  const head = h('div'), seg = h('div', { class: 'seg m-seg', role: 'tablist' }), body = h('div', { class: 'm-body' })
  const el = screen(head, seg, body)
  el.classList.add('m-grouped')
  const list = h('div', { class: 'm-scroll' })
  const panes = new Map<Tab, Pane>()
  let timer = 0
  let unfollow = () => {}

  const more = () => {
    const p = proj(pid)
    if (!p) return
    const { host, id } = p.shared!, admin = isAdmin(host)
    void popup([
      { header: true, label: p.name },
      admin && { label: tr('Invite Someone…'), run: () => void invite(host) },
      { label: tr('People'), run: () => push(ownComputer(host) ? computerScreen(host) : peopleScreen(pid)) },
      admin && isOnline(host) && { label: tr('Pause for Others'), checked: !!p.paused, run: () => void pauseProject(p) },
      admin && { label: tr('Rename…'), run: async () => {
        const v = await prompt(tr('Rename project'), '', [{ value: p.name }], tr('Rename'))
        if (v?.[0].trim()) await rpc('project.update', { host, id, name: v[0].trim() }).catch(e => toast(String((e as Error).message), true))
      } },
      admin && { label: tr('Stop Sharing…'), run: () => void stopSharing(host, id, p.name) },
    ], 0, 0)
  }

  /** Who else is here, and what each of them is doing. A tap goes to the agent they are looking at. */
  const who = (p: Project): HTMLElement[] => whereabouts(p).map(w => {
    const sid = isAgent(sess(w.sid ?? '')?.kind) ? w.sid! : '' // a phone shows no shells to go to
    return h(sid ? 'button' : 'div', { class: 'm-row tight' + (sid ? '' : ' plain'), 'data-id': 'who:' + w.id, 'data-at': sid, onclick: sid ? () => openSession(sid) : undefined },
      face(p.shared!.host, w.id, 'big'), h('span', { class: 'm-text' }, h('b', null, w.name), h('small', null, w.what)))
  })

  const sessions = (p: Project): Node[] => {
    const rows = sessionRows(p), people = who(p)
    const card = (kids: HTMLElement[]) => h('div', { class: 'm-card' }, ...kids)
    if (rows.length) return people.length ? [h('h3', { class: 'm-head' }, tr('Here now')), card(people), h('h3', { class: 'm-head' }, tr('Sessions')), card(rows)] : [card(rows)]
    const have = installed.get(p.shared!.host)
    if (!have) {
      if (isOnline(p.shared!.host)) void ask(p.shared!.host).then(redraw, () => {})
      return [h('p', { class: 'm-note' }, tr('No sessions yet.'))]
    }
    // With nothing to list, what + would offer is on the screen already.
    return [h('h3', { class: 'm-head' }, tr('Start a session')), picker(p, have, kind => void create(pid, kind))]
  }

  /** What isn't streamed is asked about: a run that ended says so to nobody who doesn't listen. */
  const check = () => {
    const p = proj(pid)
    if (p && !document.hidden && isOnline(p.shared?.host)) void settle(p.sessions.map(sess).filter(s => !!s).map(s => s!), p.shared!.host)
  }

  const draw = () => {
    const p = proj(pid)
    if (!p) { pop(); return }
    const sh = p.shared!, here = present(p)
    const sub = [hostName(sh.host), isOnline(sh.host) ? '' : tr('unreachable'), here.length === 1 ? tr('{name} is here', { name: person(sh.host, here[0]) }) : here.length ? tr('{n} {n#person|people} here', { n: here.length }) : ''].filter(Boolean).join(' · ')
    setKids(head, [bar(p.name, sub, [
      barButton('plus', tr('New session'), () => void addSession(pid), 'm-add'),
      barButton('more', tr('Project actions'), more),
    ])])
    setKids(seg, ([['sessions', tr('Sessions')], ['files', tr('Files')], ['changes', tr('Changes')]] as const).map(([id, label]) =>
      h('button', { class: tab === id ? 'on' : '', role: 'tab', 'aria-selected': String(tab === id), 'data-id': id, onclick: () => show(id) }, label)))
    if (tab === 'sessions') setRows(list, sessions(p))
    else panes.get(tab)?.draw()
  }

  function show(next: Tab): void {
    if (next === tab && body.firstChild) return
    panes.get(tab)?.covered()
    tab = next
    const p = proj(pid)
    if (!p) return
    if (tab !== 'sessions' && !panes.has(tab)) panes.set(tab, tab === 'files' ? filesPane(p.roots[0].id) : changesPane(pid))
    body.replaceChildren(panes.get(tab)?.el ?? list)
    draw()
    panes.get(tab)?.shown()
  }

  return {
    el,
    at: 'p:' + pid,
    draw,
    shown: () => {
      const p = proj(pid)
      if (!p) return
      if (ws.active !== p.canvas) { ws.active = p.canvas; invalidate('canvas') }
      if (!body.firstChild) show(tab)
      else panes.get(tab)?.shown()
      check()
      clearInterval(timer); timer = window.setInterval(check, 15_000)
      unfollow(); unfollow = followGlances(() => { const p = proj(pid); return p && tab === 'sessions' ? listed(p) : [] }, redraw)
    },
    covered: () => { clearInterval(timer); unfollow(); panes.get(tab)?.covered() },
  }
}

/** Everyone on the project's server: all of them are in every project. */
function peopleScreen(pid: string): Screen {
  const list = h('div', { class: 'm-scroll' })
  const el = screen(bar(tr('People'), proj(pid)?.name ?? ''), list)
  const draw = () => {
    const p = proj(pid)
    if (!p) { pop(); return }
    const sh = p.shared!, host = ws.hosts?.[sh.host], there = new Set(present(p))
    const rows = Object.keys(host?.people ?? {}).sort((a, b) => person(sh.host, a).localeCompare(person(sh.host, b))).map(id =>
      h('div', { class: 'm-row plain', 'data-id': id },
        face(sh.host, id, 'big', true),
        h('span', { class: 'm-text' }, h('b', null, id === host?.person ? tr('{name} (you)', { name: person(sh.host, id) }) : person(sh.host, id)), h('small', null, [host?.people?.[id]?.email, there.has(id) ? tr('here now') : ''].filter(Boolean).join(' · ')))))
    setKids(list, [
      ...rows,
      ...(isAdmin(sh.host) ? [h('button', { class: 'm-choice m-wide', onclick: () => void invite(sh.host) }, tr('Invite Someone…'))] : []),
    ])
  }
  return { el, draw }
}
