// What was done on a server, and by whom: a quiet list, a day at a time. Everyone there sees all of it.

import { chooseHost, failed } from './account'
import { rpc } from './bridge'
import { bubble } from './faces'
import { button, card, note, picker, row } from './form'
import { ws } from './store'
import { h, setKids } from './ui'

interface Entry { at: number; person: string; name: string; action: string; project?: string; projectName?: string; session?: string; sessionName?: string; detail?: string }
interface Answer { entries: Entry[] | null; more: boolean }

const PAGE = 100

/** What the next showing is narrowed to: a project's id on the server. */
let asked = ''
export function narrowActivity(host: string, project = ''): void {
  chooseHost(host)
  asked = project
}

/** What an entry says happened: the words, and the thing they are about. */
function said(e: Entry): [string, string] {
  const session = e.sessionName || 'a session', project = e.projectName || 'a project', detail = e.detail ?? ''
  switch (e.action) {
    case 'signin': return ['signed in', '']
    case 'join': return ['joined with an invite link', '']
    case 'user.add': return ['added the account', detail]
    case 'user.update': return ['changed the account', detail]
    case 'user.remove': return ['removed the account', detail]
    case 'project.add': return ['added the project', project]
    case 'project.rename': return ['renamed a project to', project]
    case 'project.remove': return ['stopped sharing', project]
    case 'session.start': return ['started', session]
    case 'session.stop': return ['stopped', session]
    case 'session.rename': return ['renamed a session to', session]
    case 'session.remove': return ['removed', session]
    case 'type': return ['typed in', session]
    case 'file.save': return ['saved', detail || 'a file']
    case 'git': return ['used Git:', detail]
    default: return [e.action, detail]
  }
}
/** The actions whose sentence doesn't say which project they were in. */
const INSIDE = /^(session\.|type$|file\.|git$)/

/** The day something happened, as one would say it. */
export function dayName(at: number): string {
  const d = new Date(at), now = new Date()
  const ago = Math.round((Date.parse(now.toDateString()) - Date.parse(d.toDateString())) / 864e5)
  if (ago === 0) return 'Today'
  if (ago === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

export function activityPage(host: string): HTMLElement {
  let project = asked
  asked = ''
  let entries: Entry[] = [], more = false
  const head = h('div'), list = h('div', { class: 'activity' }, note('Loading…'))
  const ask = async (before?: number) => {
    const r = await rpc<Answer>('activity.list', { host, project: project || undefined, before, limit: PAGE })
    return { entries: r.entries ?? [], more: r.more }
  }

  const line = (e: Entry): HTMLElement => {
    const [words, about] = said(e)
    const who = ws.hosts?.[host]?.people?.[e.person]
    const name = e.name || who?.name || 'Someone'
    return h('div', { class: 'log-row' }, bubble(name, e.person, who?.avatar, '', 'big'),
      h('span', { class: 'log-what' }, h('b', null, name), ` ${words} `, about ? h('em', null, about) : null,
        !project && e.projectName && INSIDE.test(e.action) ? h('span', { class: 'log-in' }, ` in ${e.projectName}`) : null),
      h('time', { class: 'log-at num' }, new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })))
  }
  const paint = () => {
    const days = new Map<string, Entry[]>()
    for (const e of entries) {
      const d = dayName(e.at)
      days.get(d)?.push(e) ?? days.set(d, [e])
    }
    setKids(list, [
      ...[...days].map(([d, of]) => card(d, ...of.map(line))),
      ...(entries.length ? [] : [note('Nothing yet. What people do here shows up as they do it.')]),
      ...(more ? [h('p', null, button('Show Older', () => void older()))] : []),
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
    const all = ws.projects.filter(p => p.shared?.host === host)
    const named = all.find(p => p.shared!.id === project)?.name ?? 'All projects'
    const pick = (id: string) => () => {
      project = id
      entries = []
      more = false
      list.replaceChildren(note('Loading…'))
      filter()
      void load()
    }
    head.replaceChildren(card(null, row('Show', null, picker(named, () => [
      { label: 'All projects', checked: !project, run: pick('') },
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
