// Team chat on a phone: the rooms of each server (everyone's, and one a project), and a room's messages with a
// place to write. What is said and unread is ui/src/talk.ts's, as on the desktop.

import { rpc } from '../../../ui/src/bridge'
import { clock, h, icon, kindIcon, popup, setKids, toast } from '../../../ui/src/ui'
import { type Kind, basename, invalidate, isAgent, person, proj, sess, ws } from '../../../ui/src/store'
import {
  type Msg, type Ref, type Room, canUnsay, hasOlder, loadOlder, markRead, mentioned, messages, parts, rooms, say, talkHosts, unread, unsay,
} from '../../../ui/src/talk'
import { docScreen } from './files'
import { type Screen, bar, barButton, face, glyph, hold, hostName, push, screen, serverUp, top } from './nav'
import { openSession } from './session'
import { tr } from './words'

const BUBBLE = 'M8 2.75c-3.2 0-5.75 2.05-5.75 4.6 0 1.45.82 2.74 2.1 3.58L3.9 13.25l2.75-1.5c.43.08.89.12 1.35.12 3.2 0 5.75-2.05 5.75-4.52S11.2 2.75 8 2.75Z'
const UP = 'M8 13V3.5M4.25 7 8 3.25 11.75 7'
const GROUPED = 5 * 60_000 // messages of one person this close together share their name

/** The count on a button or a row: how many are new, and amber where one names you. */
function badge(n: number, named: number): HTMLElement | null {
  return n ? h('i', { class: 'm-unread' + (named ? ' named' : '') }, n > 99 ? '99+' : String(n)) : null
}

/** The button that leads to the messages, for a title bar. `room` goes straight into one. */
export function talkButton(at?: { host: string; room: string }): HTMLElement {
  const hosts = at ? [at.host] : talkHosts().map(x => x.id)
  const n = hosts.reduce((sum, id) => sum + unread(id, at?.room), 0)
  const named = hosts.reduce((sum, id) => sum + mentioned(id, at?.room), 0)
  const b = barButton('', tr('Team chat'), () => push(at ? roomScreen(at.host, at.room) : roomsScreen()), 'm-talk-btn')
  b.replaceChildren(glyph(BUBBLE), ...[badge(n, named)].filter(x => !!x))
  return b
}

const preview = (host: string, m: Msg): string =>
  `${m.person === ws.hosts?.[host]?.person ? tr('You') : person(host, m.person).split(' ')[0]}: ${m.text || shared(host, m.ref!).label}`

export function roomsScreen(): Screen {
  const list = h('div', { class: 'm-scroll' })
  const el = screen(bar(tr('Chat'), ''), list)
  const row = (host: string, r: Room): HTMLElement => {
    const all = messages(host, r.id), last = all[all.length - 1]
    return h('button', { class: 'm-row', 'data-id': host + ':' + r.id, onclick: () => push(roomScreen(host, r.id)) },
      h('span', { class: 'm-room' + (r.id ? '' : ' team') }, r.id ? r.name.slice(0, 1).toUpperCase() : icon('people')),
      h('span', { class: 'm-text' }, h('b', null, r.name), h('small', null, last ? preview(host, last) : tr('Nothing said yet'))),
      last ? h('span', { class: 'meta' }, clock(last.at)) : null,
      badge(unread(host, r.id), mentioned(host, r.id)))
  }
  const draw = () => {
    const hosts = talkHosts()
    setKids(list, hosts.flatMap(x => [
      ...(hosts.length > 1 ? [h('h3', { class: 'm-head' }, hostName(x.id))] : []),
      ...rooms(x.id).map(r => row(x.id, r)),
    ]))
  }
  return { el, draw }
}

/** What a message points at: how it reads, and where a tap goes. */
function shared(host: string, ref: Ref): { label: string; icon: string; open?: () => void } {
  if (ref.session) {
    const s = sess(ref.session)
    if (!s || s.host !== host) return { label: tr('A session that is gone'), icon: 'shell' }
    return { label: s.name, icon: kindIcon(s.kind), open: isAgent(s.kind) ? () => openSession(s.id) : () => toast(tr('Open shells and processes on a computer.')) }
  }
  const p = ws.projects.find(x => x.shared?.host === host && x.shared.id === ref.project)
  if (!ref.file || !p) return { label: tr('A file that is gone'), icon: 'file' }
  const root = p.roots[0].id, path = ref.file
  return { label: basename(path), icon: 'file', open: () => push(docScreen(ref.diff ? { t: 'd', root, path, kind: 'unstaged' } : { t: 'f', root, path })) }
}

/** The text of a message, with its links, `code` and the people it names standing out. */
function words(host: string, text: string): (Node | string)[] {
  return parts(host, text).map(p => {
    if (typeof p === 'string') return p
    if ('code' in p) return h('code', null, p.code)
    if ('at' in p) return h('b', { class: 'm-mention' }, p.at)
    return h('a', { onclick: () => void rpc('open.url', { url: p.url }) }, p.url)
  })
}

export function roomScreen(host: string, room: string): Screen {
  const head = h('div'), list = h('div', { class: 'm-scroll m-said' })
  const input = h('textarea', { class: 'm-input', rows: '1', placeholder: tr('Message'), 'aria-label': tr('Message') }) as HTMLTextAreaElement
  const send = h('button', { class: 'm-send idle', 'aria-label': tr('Send') }, glyph(UP))
  const chip = h('div', { class: 'm-attached', hidden: true })
  const attach = h('button', { class: 'm-attach', 'aria-label': tr('Share a session') }, icon('plus'))
  const foot = h('footer', { class: 'm-foot' }, chip, h('div', { class: 'm-write' }, room ? attach : null, input, send))
  const el = screen(head, list, foot)
  let ref: Ref | undefined
  let sending = false, loading = false, shownLast = 0

  const theirs = () => rooms(host).find(r => r.id === room)
  const grow = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 130) + 'px'
    send.classList.toggle('idle', !input.value.trim() && !ref)
  }
  const point = (next: Ref | undefined) => {
    ref = next
    chip.hidden = !ref
    if (ref) {
      const x = shared(host, ref)
      chip.replaceChildren(icon(x.icon), h('span', null, x.label), h('button', { 'aria-label': tr('Don’t share it'), onclick: () => point(undefined) }, icon('close')))
    }
    grow()
  }
  attach.addEventListener('click', () => {
    const p = theirs()?.project
    const list = (p?.sessions ?? []).map(sess).filter(s => !!s && !s.archived && isAgent(s.kind as Kind)).map(s => s!)
    if (!list.length) { toast(tr('There is no session here to share.')); return }
    void popup([{ header: true, label: tr('Share a session') }, ...list.map(s => ({ label: s.name, run: () => point({ project: room, session: s.id }) }))], 0, 0)
  })
  input.addEventListener('input', grow)
  send.addEventListener('pointerdown', e => e.preventDefault()) // the keyboard stays
  send.addEventListener('click', async () => {
    const text = input.value.trim()
    if (sending || (!text && !ref)) return
    sending = true
    if (await say(host, room, text, ref)) { input.value = ''; point(undefined) }
    sending = false
  })
  list.addEventListener('scroll', async () => {
    if (list.scrollTop > 60 || loading || !hasOlder(host, room)) return
    loading = true
    const from = list.scrollHeight
    await loadOlder(host, room)
    requestAnimationFrame(() => { list.scrollTop += list.scrollHeight - from; loading = false })
  })

  const message = (m: Msg, before: Msg | undefined): HTMLElement => {
    const you = m.person === ws.hosts?.[host]?.person
    const grouped = !!before && before.person === m.person && m.at - before.at < GROUPED
    const x = m.ref ? shared(host, m.ref) : null
    const node = h('div', { class: 'm-msg' + (you ? ' you' : '') + (grouped ? ' grouped' : ''), 'data-id': String(m.id) },
      you ? null : grouped ? h('span', { class: 'm-gap' }) : face(host, m.person, 'big', true),
      h('div', { class: 'm-said-body' },
        grouped ? null : h('small', null, you ? clock(m.at) : `${person(host, m.person)} · ${clock(m.at)}`),
        m.text ? h('p', null, ...words(host, m.text)) : null,
        x ? h('button', { class: 'm-shared', onclick: () => x.open?.() }, icon(x.icon), h('span', null, x.label)) : null))
    if (canUnsay(host, m)) hold(node, () => void popup([{ label: tr('Delete Message'), run: () => void unsay(host, m.id) }], 0, 0))
    return node
  }

  const draw = () => {
    const r = theirs()
    setKids(head, [bar(r?.name ?? tr('Chat'), [hostName(host), serverUp(host) ? '' : tr('unreachable')].filter(Boolean).join(' · '))])
    const all = messages(host, room), end = list.scrollHeight - list.scrollTop - list.clientHeight < 90, last = all[all.length - 1]?.id ?? 0
    setKids(list, all.length ? all.map((m, i) => message(m, all[i - 1])) : [h('p', { class: 'm-note' }, room ? tr('Nothing said about {name} yet.', { name: r?.name ?? '' }) : tr('Everyone on the server reads what is said here.'))])
    foot.hidden = !r
    // A new message is scrolled to where the end was in sight, or it is your own.
    if (last !== shownLast && (end || !shownLast || all[all.length - 1]?.person === ws.hosts?.[host]?.person)) requestAnimationFrame(() => { list.scrollTop = list.scrollHeight })
    shownLast = last
    if (top() === self && !document.hidden) markRead(host, room)
  }

  const p = () => proj(theirs()?.project?.id)
  const self: Screen = {
    el, draw,
    shown: () => {
      // Said of the project too, so that the others see you in it.
      const x = p()
      if (x && ws.active !== x.canvas) { ws.active = x.canvas; invalidate('canvas') }
      draw()
    },
  }
  return self
}
