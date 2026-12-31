// What was done on a server, and by whom: a quiet list, a day at a time. Everyone there sees all of it.

import { chooseHost, failed } from './account'
import { rpc } from './bridge'
import { bubble } from './faces'
import { button, card, note, picker, row } from './form'
import { isWorkspace, ws } from './store'
import { h, setKids } from './ui'
import { locale } from './lang'
import { tr } from './words'

interface Entry { at: number; person: string; name: string; action: string; project?: string; projectName?: string; session?: string; sessionName?: string; detail?: string }
interface Answer { entries: Entry[] | null; more: boolean }

const PAGE = 100

/** What the next showing is narrowed to: a project's id on the server. */
let asked = ''
export function narrowActivity(host: string, project = ''): void {
  chooseHost(host)
  asked = project
}

/** What an entry says happened, as a sentence with `who` and the thing it is about in their places. */
function said(e: Entry, who: Node): (Node | string)[] {
  const session = e.sessionName || tr('a session'), project = e.projectName || tr('a workspace'), detail = e.detail ?? ''
  const v = { who: '\u0001', what: '\u0002' }
  const [text, what] = ((): [string, string] => {
    switch (e.action) {
      case 'signin': return [tr('{who} signed in', v), '']
      case 'join': return [tr('{who} joined with an invite link', v), '']
      case 'user.add': return [tr('{who} added the account {what}', v), detail]
      case 'user.update': return [tr('{who} changed the account {what}', v), detail]
      case 'user.remove': return [tr('{who} removed the account {what}', v), detail]
      case 'project.add': return [tr('{who} added the workspace {what}', v), project]
      case 'project.rename': return [tr('{who} renamed a workspace to {what}', v), project]
      case 'project.pause': return [tr('{who} paused {what} for others', v), project]
      case 'project.resume': return [tr('{who} shared {what} with others again', v), project]
      case 'project.remove': return [tr('{who} stopped sharing {what}', v), project]
      case 'session.start': return [tr('{who} started {what}', v), session]
      case 'session.stop': return [tr('{who} stopped {what}', v), session]
      case 'session.rename': return [tr('{who} renamed a session to {what}', v), session]
      case 'session.remove': return [tr('{who} removed {what}', v), session]
      case 'type': return [tr('{who} typed in {what}', v), session]
      case 'file.save': return [tr('{who} saved {what}', v), detail || tr('a file')]
      case 'git': return [tr('{who} used Git: {what}', v), detail]
      default: return [`${v.who} ${e.action} ${v.what}`, detail]
    }
  })()
  return text.split(/([\u0001\u0002])/).map(p => (p === v.who ? who : p === v.what ? h('em', null, what) : p))
}
/** The actions whose sentence doesn't say which project they were in. */
const INSIDE = /^(session\.|type$|file\.|git$)/

/** The day something happened, as one would say it. */
export function dayName(at: number): string {
  const d = new Date(at), now = new Date()
  const ago = Math.round((Date.parse(now.toDateString()) - Date.parse(d.toDateString())) / 864e5)
  if (ago === 0) return tr('Today')
  if (ago === 1) return tr('Yesterday')
  return d.toLocaleDateString(locale(), { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

export function activityPage(host: string): HTMLElement {
  let project = asked
  asked = ''
  let entries: Entry[] = [], more = false
  const head = h('div'), list = h('div', { class: 'activity' }, note(tr('Loading…')))
  const ask = async (before?: number) => {
    const r = await rpc<Answer>('activity.list', { host, project: project || undefined, before, limit: PAGE })
    return { entries: r.entries ?? [], more: r.more }
  }

  const line = (e: Entry): HTMLElement => {
    const who = ws.hosts?.[host]?.people?.[e.person]
    const name = e.name || who?.name || tr('Someone')
    return h('div', { class: 'log-row' }, bubble(name, e.person, who?.avatar, '', 'big'),
      h('span', { class: 'log-what' }, ...said(e, h('b', null, name)),
        !project && e.projectName && INSIDE.test(e.action) ? h('span', { class: 'log-in' }, ` ${tr('in {project}', { project: e.projectName })}`) : null),
      h('time', { class: 'log-at num' }, new Date(e.at).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })))
  }
  const paint = () => {
    const days = new Map<string, Entry[]>()
    for (const e of entries) {
      const d = dayName(e.at)
      days.get(d)?.push(e) ?? days.set(d, [e])
    }
    setKids(list, [
      ...[...days].map(([d, of]) => card(d, ...of.map(line))),
      ...(entries.length ? [] : [note(tr('Nothing yet. What people do here shows up as they do it.'))]),
      ...(more ? [h('p', null, button(tr('Show Older'), () => void older()))] : []),
    ])
  }

  const load = async () => {
    const of = project
    let r: { entries: Entry[]; more: boolean }
    try { r = await ask() } catch (e) { if (!entries.length) list.replaceChildren(note(String((e as Error).message))); return }
    if (of !== project) return // another was picked meanwhile
    // The newest replace what was at the top; what was asked for further back stays under them.
    const end = r.entries[r.entries.length - 1]?.at
    const back = r.more ? entries.filter(e => e.at < end) : []
    if (!back.length) more = r.more
    entries = [...r.entries, ...back]
    paint()
  }
  const older = async () => {
    const of = project
    try {
      const r = await ask(entries[entries.length - 1]?.at)
      if (of !== project) return
      entries = [...entries, ...r.entries]
      more = r.more
    } catch (e) { failed(e) }
    paint()
  }

  const filter = () => {
    const all = ws.projects.filter(p => isWorkspace(p) && p.shared?.host === host)
    const named = all.find(p => p.shared!.id === project)?.name ?? tr('All workspaces')
    const pick = (id: string) => () => {
      project = id
      entries = []
      more = false
      list.replaceChildren(note(tr('Loading…')))
      filter()
      void load()
    }
    head.replaceChildren(card(null, row(tr('Show~filter'), null, picker(named, () => [
      { label: tr('All workspaces'), checked: !project, run: pick('') },
      { sep: true },
      ...all.map(p => ({ label: p.name, checked: p.shared!.id === project, run: pick(p.shared!.id) })),
    ]))))
  }

  filter()
  void load()
  // It keeps up while it is open.
  const timer = setInterval(() => {
    if (!list.isConnected) clearInterval(timer)
    else if (!document.hidden) void load()
  }, 5000)
  return h('div', null, head, list)
}
