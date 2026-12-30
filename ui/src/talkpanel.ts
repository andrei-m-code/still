// Chat, at the right of the window: a room for everyone on a server and one for each of its projects. talk.ts
// holds the messages and what is unread; this draws them, takes what you write, and says when you are called.

import { activate, focusActive, openView } from './actions'
import { dayName } from './activity'
import { native, rpc } from './bridge'
import { openPreview } from './explorer'
import { talkers, writeRoom } from './connect'
import { bubble, typingLine } from './faces'
import { keyLabel } from './keymap'
import { currentView } from './layout'
import { calm } from './motion'
import { basename, cv, invalidate, on, proj, rootById, save, sess, ws } from './store'
import { type Msg, type Ref, type Room, canUnsay, hasOlder, loadOlder, markRead, mentioned, mentions, messages, onTalk, parts, rooms, say, talkHosts, unread, unsay } from './talk'
import { type MenuItem, alert, h, ibtn, icon, kindIcon, menuAt, popup, setKids, toast } from './ui'
import { locale } from './lang'
import { tr } from './words'

interface Draft { text: string; ref?: Ref }

/** The server and room shown. */
let host = '', room = ''
let panel: HTMLElement | undefined
let head: HTMLElement, tabs: HTMLElement, about: HTMLElement, list: HTMLElement, attached: HTMLElement, complete: HTMLElement, input: HTMLTextAreaElement
let shape: HTMLElement, go: HTMLElement, latest: HTMLElement, company: HTMLElement
/** What is half written in each room stays there. */
const drafts = new Map<string, Draft>()
const draft = (): Draft => drafts.get(`${host}\n${room}`) ?? { text: '' }
const keep = (d: Draft): void => { drafts.set(`${host}\n${room}`, d) }
/** Whether the window is in front: what is read there is read, and nothing needs to call. */
let front = true
let stick = true, loading = false, firstShown = 0, lastShown = 0, picked = 0

const me = (at = host): string | undefined => ws.hosts?.[at]?.person
const clamp = (w: number): number => Math.round(Math.max(260, Math.min(w, 560, window.innerWidth - 80)))
const time = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })

// ------------------------------------------------------------ opening and closing

export function openTalk(at?: string, to?: string, start?: string): void {
  const hosts = talkHosts()
  if (!hosts.length) { toast(tr('Chat is with the people you share workspaces with. Set up sharing in Settings › Connect.')); return }
  // With nothing asked for, the room of the project in front.
  const sh = proj(cv()?.project ?? '')?.shared
  const next = [at, sh?.host, host].find(x => hosts.some(y => y.id === x)) ?? hosts[0].id
  const where = to ?? (sh?.host === next ? sh.id : next === host ? room : '')
  if (!panel) build()
  show(next, where)
  if (start) {
    const d = draft()
    keep({ ...d, text: d.text.includes(start.trim()) ? d.text : d.text ? `${d.text.replace(/\s*$/, ' ')}${start}` : start })
    write(draft().text)
  }
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
  invalidate('toolbar')
}

function closeTalk(): void {
  if (!panel) return
  const had = panel.contains(document.activeElement)
  panel.remove()
  panel = undefined
  invalidate('toolbar')
  if (had) focusActive()
}

/** The shortcut: opens it, or takes the keyboard there, or, with the keyboard there already, closes it. */
export function talkShortcut(): void {
  if (!panel) openTalk()
  else if (!panel.contains(document.activeElement)) input.focus()
  else closeTalk()
}

/** The toolbar's button, with how much is unread. Nothing without a server that is on. */
export function talkButton(): HTMLElement | '' {
  const hosts = talkHosts()
  if (!hosts.length) return ''
  const n = hosts.reduce((a, x) => a + unread(x.id), 0), at = hosts.reduce((a, x) => a + mentioned(x.id), 0)
  const b = ibtn('chat', `${tr('Chat')}  ${keyLabel('toggleTalk')}`, () => (panel ? closeTalk() : openTalk()))
  b.classList.add('talk-btn')
  if (panel) b.classList.add('on')
  if (n) b.append(h('span', { class: 'talk-badge' + (at ? ' at' : '') }, n > 99 ? '99+' : String(n)))
  return b
}

function build(): void {
  head = h('header', { class: 'talk-head' })
  tabs = h('div', { class: 'talk-rooms', role: 'tablist' })
  about = h('div', { class: 'talk-about' })
  list = h('div', { class: 'talk-list', 'aria-live': 'polite' })
  list.addEventListener('scroll', () => {
    stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40
    if (stick) seen()
    else if (list.scrollTop < 60) void older()
    below()
  })
  attached = h('div', { class: 'talk-attached' })
  complete = h('div', { class: 'talk-complete', role: 'listbox', hidden: true })
  input = h('textarea', { rows: '1', maxlength: '4000', 'aria-label': tr('Message'), autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off' }) as HTMLTextAreaElement
  shape = h('div', { class: 'reader-shape', 'aria-hidden': 'true' })
  go = h('button', { class: 'reader-go', title: tr('Send'), 'aria-label': tr('Send'), onclick: () => { void submit(); input.focus() } }, icon('arrowUp'))
  latest = h('button', { class: 'reader-latest', onclick: () => list.scrollTo({ top: list.scrollHeight, behavior: calm() ? 'auto' : 'smooth' }) }, icon('arrowDown'), h('span', null, tr('New messages')))
  company = h('div', { class: 'reader-with' })
  input.addEventListener('input', () => { keep({ ...draft(), text: input.value }); grow(); suggest(); writeRoom(host, room, !!input.value) })
  input.addEventListener('click', suggest)
  input.addEventListener('blur', () => { complete.hidden = true })
  input.addEventListener('keydown', typed)
  panel = h('aside', { id: 'talk', class: 'talk-panel', 'aria-label': tr('Chat') }, grip(),
    h('div', { class: 'talk-in' }, head, tabs, about, list,
      h('div', { class: 'talk-compose' }, latest, complete,
        h('div', { class: 'reader-box', onclick: (e: Event) => { if (!(e.target as Element).closest('button')) input.focus() } }, attached,
          h('div', { class: 'reader-text' }, shape, input),
          h('div', { class: 'reader-tools' }, ibtn('paperclip', tr('Attach the session or file in front'), attach), go)),
        company)))
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); focusActive() } })
  // The window's drag regions are measured again once the slide has ended.
  panel.addEventListener('animationend', () => invalidate('toolbar'))
  panel.style.width = clamp(ws.talkWidth ?? 320) + 'px'
  document.body.append(panel)
}

/** The left edge, dragged: how wide it is stays. */
function grip(): HTMLElement {
  const g = h('div', { class: 'talk-grip' })
  g.addEventListener('pointerdown', e => {
    e.preventDefault()
    g.setPointerCapture(e.pointerId)
    g.classList.add('on')
    document.body.classList.add('resizing-x')
    const move = (ev: PointerEvent) => { if (panel) panel.style.width = clamp(window.innerWidth - ev.clientX) + 'px' }
    g.addEventListener('pointermove', move)
    g.addEventListener('lostpointercapture', () => {
      g.removeEventListener('pointermove', move)
      g.classList.remove('on')
      document.body.classList.remove('resizing-x')
      if (panel) { ws.talkWidth = panel.offsetWidth; save() }
      invalidate('toolbar') // the window's drag regions follow
    }, { once: true })
  })
  return g
}

// ------------------------------------------------------------ drawing

function show(at: string, to: string): void {
  host = at
  room = to
  stick = true
  lastShown = 0
  complete.hidden = true
  write(draft().text)
  chip()
  render()
}

let due = 0
function redraw(): void {
  if (panel && !due) due = requestAnimationFrame(() => { due = 0; render() })
}

function render(): void {
  if (!panel) return
  const hosts = talkHosts()
  if (!hosts.length) { closeTalk(); return }
  if (!hosts.some(x => x.id === host)) { show(hosts[0].id, ''); return }
  const all = rooms(host)
  if (!all.some(r => r.id === room)) { show(host, ''); return }
  const name = ws.hosts![host].name || tr('Server')
  setKids(head, [
    hosts.length > 1
      ? h('button', { class: 'tbtn talk-server', 'data-host': host, onclick: (e: Event) => void menuAt(e.currentTarget as Element,
        talkHosts().map(x => ({ label: x.name || tr('Server'), checked: x.id === host, run: () => show(x.id, '') }))) }, name, icon('chev'))
      : h('b', null, tr('Chat')),
    h('span', { class: 'talk-drag', 'data-drag': '1' }),
    ibtn('close', `${tr('Close')}  ${keyLabel('toggleTalk')}`, closeTalk),
  ])
  setKids(tabs, all.map(tab))
  setKids(about, what(all.find(r => r.id === room)!, name))
  const current = tabs.querySelector<HTMLElement>('.on')
  if (current) {
    const left = current.offsetLeft - tabs.offsetLeft
    if (left < tabs.scrollLeft || left + current.offsetWidth > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = left - 10
  }
  input.placeholder = tr('Message {name}', { name: all.find(r => r.id === room)!.name })
  setKids(company, typingLine(host, talkers(host, room)) as HTMLElement[])
  lines()
}

/** What a room is for, which computer it is on, and who reads it: everyone there reads every room, but that of a
 *  workspace that is paused for the others. */
function what(r: Room, where: string): HTMLElement[] {
  const all = Object.entries(ws.hosts![host].people ?? {}), closed = !!r.project?.paused
  const names = all.filter(([id, p]) => id !== me() && (!closed || p.admin)).map(([, p]) => p.name).sort((a, b) => a.localeCompare(b, locale()))
  const who = new Intl.ListFormat(document.documentElement.lang).format([tr('you'), ...names])
  return [
    h('span', null, r.project ? tr('About the workspace {name}, on {where}', { name: r.name, where }) : tr('About anything, on {where}', { where })),
    h('span', { title: tr('Whoever joins later can read back what was said before.') }, closed ? tr('Paused for others. Can be read by {who}', { who }) : names.length ? tr('Can be read by {who}', { who }) : tr('Nobody else is here yet.')),
  ]
}

const tab = (r: Room): HTMLElement => h('button', {
  class: 'talk-room' + (r.id === room ? ' on' : ''), role: 'tab', 'aria-selected': String(r.id === room), 'data-room': r.id, 'data-host': host,
  onclick: () => { show(host, r.id); input.focus() },
}, r.project ? icon('folder') : null, r.name, r.id !== room && unread(host, r.id) ? h('span', { class: 'talk-dot' + (mentioned(host, r.id) ? ' at' : '') }) : null)

function lines(): void {
  const all = messages(host, room)
  const height = list.scrollHeight, top = list.scrollTop
  const out: HTMLElement[] = []
  let day = '', before: Msg | undefined, body: HTMLElement | undefined
  for (const m of all) {
    const d = dayName(m.at)
    if (d !== day) { out.push(h('div', { class: 'talk-day' }, d)); day = d; before = undefined }
    if (!before || before.person !== m.person || m.at - before.at > 5 * 60_000) {
      const who = ws.hosts?.[host]?.people?.[m.person]
      body = h('div', { class: 'talk-body' }, h('div', { class: 'talk-meta' }, h('b', null, who?.name || m.name), h('time', { class: 'num' }, time(m.at))))
      out.push(h('div', { class: 'talk-group' }, bubble(who?.name || m.name, m.person, who?.avatar, '', 'big'), body))
    }
    const el = line(m)
    if (lastShown && m.id > lastShown) el.classList.add('new') // it rises into place
    body!.append(el)
    before = m
  }
  const more = hasOlder(host, room)
  if (more) out.unshift(h('button', { class: 'talk-older', onclick: () => void older() }, tr('Earlier messages')))
  else if (!all.length) out.push(h('div', { class: 'talk-empty' }, h('b', null, tr('Nothing said here yet.')), h('span', null, tr('Type @ to call someone.'))))
  setKids(list, out)
  // At the end it stays at the end; further up, what is being read stays where it is as older ones arrive above.
  if (stick) list.scrollTop = list.scrollHeight
  else list.scrollTop = all[0] && all[0].id < firstShown ? top + list.scrollHeight - height : top
  firstShown = all[0]?.id ?? 0
  lastShown = all[all.length - 1]?.id ?? 1
  if (stick) seen()
  below()
  if (more && list.scrollHeight <= list.clientHeight) void older() // too little to scroll for more
}

/** The way back to the end, for whoever reads further up, and whether something new is there. */
function below(): void {
  latest.classList.toggle('on', !stick)
  latest.classList.toggle('news', !stick && !!unread(host, room))
}

async function older(): Promise<void> {
  if (loading || !hasOlder(host, room)) return
  loading = true
  await loadOlder(host, room)
  loading = false
}

/** What is at the end of the room in front of you is read. */
function seen(): void {
  if (panel && front && !document.hidden && unread(host, room)) markRead(host, room)
}

function line(m: Msg): HTMLElement {
  return h('div', { class: 'talk-line', 'data-id': String(m.id), title: time(m.at), oncontextmenu: (e: MouseEvent) => lineMenu(e, m) },
    ...rich(m.text), m.ref ? refChip(m.ref) : null)
}

function lineMenu(e: MouseEvent, m: Msg): void {
  e.preventDefault()
  const at = host, sel = String(getSelection() ?? '')
  const other = m.person !== me(at) ? ws.hosts?.[at]?.people?.[m.person] : undefined
  const items: MenuItem[] = [{ label: sel ? tr('Copy') : tr('Copy Message'), run: () => void rpc('clip.write', { text: sel || m.text }) }]
  if (other) items.push({ label: tr('Message {name}', { name: other.name }), icon: 'bubble.left', run: () => openTalk(at, room, `@${other.name} `) })
  if (canUnsay(at, m)) items.push({ sep: true }, { label: tr('Delete…'), icon: 'trash', run: async () => {
    if (await alert(tr('Delete this message?'), tr('It goes for everyone.'), [tr('Delete'), tr('Cancel')], 0) === 0) await unsay(at, m.id)
  } })
  void popup(items, e.clientX, e.clientY)
}

/** A message's words: addresses open, `code` is set as code, and a name after an @ stands out. */
function rich(text: string): (Node | string)[] {
  return parts(host, text).map(p => {
    if (typeof p === 'string') return p
    if ('code' in p) return h('code', null, p.code)
    if ('at' in p) return h('span', { class: 'talk-at' + (p.person === me() ? ' me' : '') }, p.at)
    return h('a', { class: 'talk-link', href: p.url, onclick: (e: Event) => { e.preventDefault(); void rpc('open.url', { url: p.url }) } }, p.url)
  })
}

// ------------------------------------------------------------ what a message points at

function named(ref: Ref): [string, string] {
  if (ref.session) { const s = sess(ref.session); return s ? [kindIcon(s.kind), s.name] : ['shell', tr('A session that is gone')] }
  if (ref.file) return [ref.diff ? 'diff' : 'file', basename(ref.file) + (ref.diff ? ` · ${tr('changes')}` : '')]
  return ['folder', tr('A project')]
}

function refChip(ref: Ref): HTMLElement {
  const at = host, [glyph, label] = named(ref)
  return h('button', { class: 'talk-ref', title: ref.file ?? label, 'data-ref': JSON.stringify(ref), 'data-host': at, onclick: () => follow(at, ref) }, icon(glyph), h('span', null, label))
}

function follow(at: string, ref: Ref): void {
  if (ref.session) {
    const s = sess(ref.session), p = proj(s?.project ?? '')
    if (!s || !p) { toast(tr('That session is gone.')); return }
    if (cv()?.id !== p.canvas) activate(p.canvas)
    openView({ t: 's', sid: s.id })
    return
  }
  const p = ws.projects.find(x => x.shared?.host === at && x.shared.id === ref.project)
  if (!p) { toast(tr('That project isn’t here any more.')); return }
  if (cv()?.id !== p.canvas) activate(p.canvas)
  if (!ref.file) return
  const root = p.roots[0].id
  if (ref.diff) openView({ t: 'd', root, path: ref.file, kind: 'unstaged' })
  else openPreview({ t: 'f', root, path: ref.file }, true)
}

/** The session or file in front, if it is of a project on the server shown. */
function inFront(): Ref | undefined {
  const c = cv(), v = c && currentView(c)
  if (!v) return
  if (v.t === 's') {
    const s = sess(v.sid), sh = proj(s?.project ?? '')?.shared
    return s && sh?.host === host ? { project: sh.id, session: s.id } : undefined
  }
  const r = rootById(v.root), sh = r?.project.shared
  // Others know a project by its first folder.
  return r && sh?.host === host && v.root === r.project.roots[0].id ? { project: sh.id, file: v.path, diff: v.t === 'd' || undefined } : undefined
}

function attach(): void {
  const ref = inFront()
  if (!ref) { toast(tr('Open a session or a file of a project on this server, then attach it.')); return }
  keep({ ...draft(), ref })
  chip()
  input.focus()
}

function chip(): void {
  const ref = draft().ref
  go.classList.toggle('ready', !!ref || !!input.value.trim())
  if (!ref) { attached.replaceChildren(); return }
  const [glyph, label] = named(ref)
  attached.replaceChildren(h('span', { class: 'talk-ref' }, icon(glyph), h('span', null, label),
    ibtn('close', tr('Don’t attach'), () => { keep({ text: input.value }); chip(); input.focus() })))
}

// ------------------------------------------------------------ writing

function write(text: string): void {
  input.value = text
  grow()
}

function grow(): void {
  // A copy of the words gives the box its height: measured by shrinking it, it would pull the messages along.
  shape.replaceChildren(h('span', null, input.value + '\u200b'))
  if (input.selectionEnd === input.value.length) input.scrollTop = input.scrollHeight
  go.classList.toggle('ready', !!input.value.trim() || !!draft().ref)
  if (stick) list.scrollTop = list.scrollHeight
}

async function submit(): Promise<void> {
  const at = host, to = room, d = draft(), text = input.value.trim()
  if (!text && !d.ref) return
  writeRoom(at, to, false)
  keep({ text: '' })
  write('')
  chip()
  complete.hidden = true
  stick = true
  if (await say(at, to, text, d.ref)) return
  // It didn't go: it comes back, over anything written since.
  const key = `${at}\n${to}`, since = drafts.get(key)?.text ?? ''
  drafts.set(key, { text: since ? `${text}\n${since}` : text, ref: d.ref })
  if (at === host && to === room && panel) { write(draft().text); chip() }
}

function typed(e: KeyboardEvent): void {
  e.stopPropagation()
  if (!complete.hidden) {
    const all = complete.querySelectorAll<HTMLElement>('.talk-pick')
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      picked = (picked + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
      all.forEach((x, i) => x.classList.toggle('on', i === picked))
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); take(all[picked]?.dataset.name ?? ''); return }
    if (e.key === 'Escape') { e.preventDefault(); complete.hidden = true; return }
  }
  if (e.key === 'Escape') { e.preventDefault(); focusActive(); if (document.activeElement === input) input.blur() }
  else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); void submit() }
}

/** The @ and what is typed of a name after it, just before the caret. */
function calling(): { from: number; part: string } | undefined {
  const upto = input.value.slice(0, input.selectionStart)
  const m = /(^|[\s(])@([^\s@]*)$/.exec(upto)
  return m ? { from: upto.length - m[2].length - 1, part: m[2].toLowerCase() } : undefined
}

function suggest(): void {
  const c = calling()
  const found = !c ? [] : Object.entries(ws.hosts?.[host]?.people ?? {})
    .filter(([id, p]) => id !== me() && (p.name.toLowerCase().startsWith(c.part) || p.name.toLowerCase().split(/\s+/).some(w => w.startsWith(c.part))))
    .sort((a, b) => a[1].name.localeCompare(b[1].name)).slice(0, 6)
  complete.hidden = !found.length
  picked = 0
  complete.replaceChildren(...found.map(([id, p], i) => h('button', {
    class: 'talk-pick' + (i === 0 ? ' on' : ''), role: 'option', 'data-name': p.name,
    onpointerdown: (e: Event) => { e.preventDefault(); take(p.name) }, // the keyboard stays in the message
  }, bubble(p.name, id, p.avatar, ''), p.name)))
}

function take(name: string): void {
  const c = calling()
  if (!c || !name) return
  input.setRangeText(`@${name} `, c.from, input.selectionStart, 'end')
  keep({ ...draft(), text: input.value })
  complete.hidden = true
  grow()
}

// ------------------------------------------------------------ people and news

/** "Message" for a person, wherever they are shown. */
export function messageItem(at: string, id: string): MenuItem | undefined {
  const name = id === me(at) ? undefined : ws.hosts?.[at]?.people?.[id]?.name
  return name ? { label: tr('Message {name}', { name }), icon: 'bubble.left', run: () => openTalk(at, '', `@${name} `) } : undefined
}

/** A right click on anyone's bubble, in a list, a tab or a title bar. */
function onBubble(e: MouseEvent): void {
  const face = (e.target as Element).closest?.<HTMLElement>('.face[data-who]')
  const id = face?.dataset.who
  if (!face || !id) return
  const at = talkHosts().find(x => x.people?.[id])?.id
  const item = at && messageItem(at, id)
  if (!item) return
  e.preventDefault()
  e.stopPropagation()
  void popup([{ ...item, run: () => { if (face.closest('#overlay')) document.getElementById('overlay')!.replaceChildren(); item.run!() } }], e.clientX, e.clientY)
}

/** Someone named you while Still wasn't in front. */
function called(at: string, m: Msg): void {
  const id = me(at)
  if (!ws.settings.notifications || (front && !document.hidden) || !id || !mentions(at, m.text).includes(id)) return
  const where = rooms(at).find(r => r.id === m.room)?.name ?? tr('Chat')
  void rpc('notify', { title: `${m.name} · ${where}`, body: m.text.slice(0, 240), sid: `talk:${at}:${m.room}` }).catch(() => {})
}

/** Once, as the page starts: chat keeps up, and a click on its notification opens the room. */
export function startTalk(): void {
  onTalk((at, m) => {
    if (m) called(at, m)
    invalidate('toolbar')
    redraw()
  })
  const opened = native.open
  native.open = sid => {
    const [kind, at, to] = sid.split(':')
    if (kind === 'talk') openTalk(at, to ?? '')
    else opened(sid)
  }
  const focused = native.focus
  native.focus = now => {
    focused(now)
    front = now
    if (now) redraw()
  }
  on('presence', redraw) // rooms, names and pictures come and go with the server
  document.addEventListener('contextmenu', onBubble, true)
}
