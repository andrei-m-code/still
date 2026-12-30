// Chat about a session on a phone: what is said beside it, with a place to write. What is said and unread is
// ui/src/talk.ts's, as on the desktop.

import { rpc } from '../../../ui/src/bridge'
import { clock, h, icon, popup, setKids } from '../../../ui/src/ui'
import { basename, person, sess, ws } from '../../../ui/src/store'
import { type Msg, type Ref, canUnsay, hasOlder, loadOlder, markRead, messages, news, parts, say, unsay } from '../../../ui/src/talk'
import { docScreen } from './files'
import { type Screen, bar, barButton, face, glyph, hold, hostName, push, screen, serverUp, top } from './nav'
import { tr } from './words'

const BUBBLE = 'M8 2.75c-3.2 0-5.75 2.05-5.75 4.6 0 1.45.82 2.74 2.1 3.58L3.9 13.25l2.75-1.5c.43.08.89.12 1.35.12 3.2 0 5.75-2.05 5.75-4.52S11.2 2.75 8 2.75Z'
const UP = 'M8 13V3.5M4.25 7 8 3.25 11.75 7'
const GROUPED = 5 * 60_000 // messages of one person this close together share their name

/** How many are new in a session's chat, and amber where one names you. */
export function talkBadge(host: string, sid: string): HTMLElement | null {
  const { n, named } = news(host, sid)
  return n ? h('i', { class: 'm-unread' + (named ? ' named' : '') }, n > 99 ? '99+' : String(n)) : null
}

/** The button that leads to a session's chat, for its title bar. */
export function talkButton(host: string, sid: string): HTMLElement {
  const b = barButton('', tr('Chat About This Session'), () => push(talkScreen(host, sid)), 'm-talk-btn')
  b.replaceChildren(glyph(BUBBLE), ...[talkBadge(host, sid)].filter(x => !!x))
  return b
}

/** What a message points at: how it reads, and where a tap goes. */
function shared(host: string, ref: Ref): { label: string; open?: () => void } {
  const p = ws.projects.find(x => x.shared?.host === host && x.shared.id === ref.project)
  if (!p) return { label: tr('A file that is gone') }
  const root = p.roots[0].id, path = ref.file
  return { label: basename(path), open: () => push(docScreen(ref.diff ? { t: 'd', root, path, kind: 'unstaged' } : { t: 'f', root, path })) }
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

function talkScreen(host: string, room: string): Screen {
  const head = h('div'), list = h('div', { class: 'm-scroll m-said' })
  const input = h('textarea', { class: 'm-input', rows: '1', placeholder: tr('Message'), 'aria-label': tr('Message') }) as HTMLTextAreaElement
  const send = h('button', { class: 'm-send idle', 'aria-label': tr('Send') }, glyph(UP))
  const foot = h('footer', { class: 'm-foot' }, h('div', { class: 'm-write' }, input, send))
  const el = screen(head, list, foot)
  let sending = false, loading = false, shownLast = 0

  const grow = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 130) + 'px'
    send.classList.toggle('idle', !input.value.trim())
  }
  input.addEventListener('input', grow)
  send.addEventListener('pointerdown', e => e.preventDefault()) // the keyboard stays
  send.addEventListener('click', async () => {
    const text = input.value.trim()
    if (sending || !text) return
    sending = true
    if (await say(host, room, text)) { input.value = ''; grow() }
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
        x ? h('button', { class: 'm-shared', onclick: () => x.open?.() }, icon('file'), h('span', null, x.label)) : null))
    if (canUnsay(host, m)) hold(node, () => void popup([{ label: tr('Delete Message'), run: () => void unsay(host, m.id) }], 0, 0))
    return node
  }

  const draw = () => {
    const s = sess(room)
    setKids(head, [bar(s?.name ?? tr('Chat'), [hostName(host), serverUp(host) ? '' : tr('unreachable')].filter(Boolean).join(' · '))])
    const all = messages(host, room), end = list.scrollHeight - list.scrollTop - list.clientHeight < 90, last = all[all.length - 1]?.id ?? 0
    setKids(list, all.length ? all.map((m, i) => message(m, all[i - 1])) : [h('p', { class: 'm-note' }, tr('Nothing said here yet.'))])
    foot.hidden = !s
    // A new message is scrolled to where the end was in sight, or it is your own.
    if (last !== shownLast && (end || !shownLast || all[all.length - 1]?.person === ws.hosts?.[host]?.person)) requestAnimationFrame(() => { list.scrollTop = list.scrollHeight })
    shownLast = last
    if (top() === self && !document.hidden) markRead(host, room)
  }

  const self: Screen = { el, draw, shown: draw }
  return self
}
