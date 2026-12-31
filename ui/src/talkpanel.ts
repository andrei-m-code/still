// Chat about the session in front, at the right of the window: it follows you from one session to the next. talk.ts
// holds the messages and what is unread; this draws them, takes what you write, and says when you are called.

import { activate, focusActive, openView } from './actions'
import { dayName } from './activity'
import { TALK, native, rpc } from './bridge'
import { openPreview } from './explorer'
import { places, sharedOn, talkers, writeRoom } from './connect'
import { bubble, typingLine } from './faces'
import { keyLabel } from './keymap'
import { currentView } from './layout'
import { calm } from './motion'
import { type Session, basename, cv, invalidate, mine, on, proj, rootById, save, sess, ws } from './store'
import { type Msg, type Ref, canUnsay, hasOlder, loadOlder, markRead, mentions, messages, news, onTalk, parts, say, talkHosts, unsay } from './talk'
import { type MenuItem, alert, h, ibtn, icon, kindIcon, popup, setKids, toast } from './ui'
import { locale } from './lang'
import { tr } from './words'

interface Draft { text: string; ref?: Ref }

/** The session whose chat shows, and the server that keeps it. Without a server the session is this person's alone. */
let host = '', room = ''
let panel: HTMLElement | undefined
let head: HTMLElement, about: HTMLElement, list: HTMLElement, attached: HTMLElement, complete: HTMLElement, input: HTMLTextAreaElement
let compose: HTMLElement, shape: HTMLElement, go: HTMLElement, latest: HTMLElement, company: HTMLElement
/** What is half written about each session stays there. */
const drafts = new Map<string, Draft>()
const draft = (): Draft => drafts.get(room) ?? { text: '' }
const keep = (d: Draft): void => { drafts.set(room, d) }
/** Whether the window is in front: what is read there is read, and nothing needs to call. */
let front = true
let stick = true, loading = false, firstShown = 0, lastShown = 0, picked = 0

const me = (at = host): string | undefined => ws.hosts?.[at]?.person
const clamp = (w: number): number => Math.round(Math.max(260, Math.min(w, 560, window.innerWidth - 80)))
const time = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })

// ------------------------------------------------------------ opening and closing

/** Opens it for the session in front, or for another, which comes to the front with it. `start` is written already. */
export function openTalk(sid?: string, start?: string): void {
  if (!TALK) return
  if (!talkHosts().length) { toast(tr('Chat is with the people you share workspaces with. Set up sharing in Settings › Connect.')); return }
  if (sid) {
    const p = proj(sess(sid)?.project)
    if (!p) { toast(tr('That session is gone.')); return }
    if (cv()?.id !== p.canvas) activate(p.canvas)
    openView({ t: 's', sid })
  }
  if (!panel) build()
  show(sid ?? inFront())
  if (start && host) {
    const d = draft()
    keep({ ...d, text: d.text.includes(start.trim()) ? d.text : d.text ? `${d.text.replace(/\s*$/, ' ')}${start}` : start })
    write(draft().text)
  }
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
  invalidate('toolbar')
}

/** The session in front. With a file in front it is the one shown so far, if that is of the same project. */
function inFront(): string {
  const c = cv(), v = c && currentView(c)
  if (v?.t === 's') return v.sid
  return c?.project && sess(room)?.project === c.project ? room : ''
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

/** The toolbar's button, with how much is unread about the session in front. Nothing without a server that is on. */
export function talkButton(): HTMLElement | '' {
  if (!talkHosts().length) return ''
  const s = sess(inFront()), { n, named } = news(sharedOn(s) ?? '', s?.id ?? '')
  const b = ibtn('chat', `${tr('Chat About This Session')}  ${keyLabel('toggleTalk')}`, () => (panel ? closeTalk() : openTalk()))
  b.classList.add('talk-btn')
  if (panel) b.classList.add('on')
  if (n) b.append(h('span', { class: 'talk-badge' + (named ? ' at' : '') }, n > 99 ? '99+' : String(n)))
  return b
}

/** What is unread about sessions, for a row of the Sessions list: a click goes to the newest, with its chat. */
export function talkMark(list: Session[]): HTMLElement | null {
  let n = 0, named = 0, last = 0, to = ''
  for (const s of list) {
    const c = news(sharedOn(s) ?? '', s.id)
    n += c.n
    named += c.named
    if (c.last > last) [last, to] = [c.last, s.id]
  }
  return n ? h('span', { class: 'tmark' + (named ? ' at' : ''), 'data-to': to, title: tr('{n} new {n#message|messages} in its chat', { n }), onclick: (e: Event) => { e.stopPropagation(); openTalk(to) } }, icon('chat'), n > 99 ? '99+' : String(n)) : null
}

/** "Chat" for a session's menu, where others see the session. */
export const talkItem = (s: Session): MenuItem | undefined =>
  TALK && sharedOn(s) ? { label: tr('Chat About This Session'), icon: 'bubble.left', run: () => openTalk(s.id) } : undefined

function build(): void {
  head = h('header', { class: 'talk-head' })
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
    h('div', { class: 'talk-in' }, head, about, list,
      compose = h('div', { class: 'talk-compose' }, latest, complete,
        h('div', { class: 'reader-box', onclick: (e: Event) => { if (!(e.target as Element).closest('button')) input.focus() } }, attached,
          h('div', { class: 'reader-text' }, shape, input),
          h('div', { class: 'reader-tools' }, ibtn('paperclip', tr('Attach the file in front'), attach), go)),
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

function show(sid: string): void {
  room = sid
  host = sharedOn(sess(sid)) ?? ''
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

/** Draws the head when the session in front, its name or who sees it has changed, and what is said when that has. */
let drawn = ''
function follow(): void {
  if (!panel) return
  const to = inFront(), s = sess(to), at = sharedOn(s) ?? ''
  if (!talkHosts().length || to !== room || at !== host) redraw()
  else if (drawn !== JSON.stringify([s?.name, s?.kind, ws.hosts?.[at]?.name, readers()])) redraw()
}

function render(): void {
  if (!panel) return
  if (!talkHosts().length) { closeTalk(); return }
  const to = inFront(), s = sess(to)
  if (to !== room || (sharedOn(s) ?? '') !== host) { show(to); return }
  drawn = JSON.stringify([s?.name, s?.kind, ws.hosts?.[host]?.name, readers()])
  setKids(head, [
    ...(s ? [icon(kindIcon(s.kind), 'kind'), h('b', { title: s.name }, s.name)] : [h('b', null, tr('Chat'))]),
    h('span', { class: 'talk-drag', 'data-drag': '1' }),
    ibtn('close', `${tr('Close')}  ${keyLabel('toggleTalk')}`, closeTalk),
  ])
  setKids(about, host ? [h('span', { title: tr('Whoever joins later can read back what was said before.') }, readers())] : [])
  compose.hidden = !host
  input.placeholder = tr('Write about this session')
  setKids(company, host ? typingLine(host, talkers(host, room)) as HTMLElement[] : [])
  if (host) lines()
  else setKids(list, [h('div', { class: 'talk-empty' }, h('b', null, s ? tr('Only you have this session.') : tr('No session is in front.')), h('span', null, s ? tr('Share its workspace to chat about it.') : tr('Open one to chat about it.')))])
}

/** Where the chat is kept, and who reads it: everyone who sees the session, which is everyone on that computer, but for a
 *  project that is paused for the others. */
function readers(): string {
  const h = ws.hosts?.[host]
  if (!h) return ''
  const closed = !!proj(sess(room)?.project)?.paused, where = h.name || tr('Server')
  const names = Object.entries(h.people ?? {}).filter(([id, p]) => id !== me() && (!closed || p.admin)).map(([, p]) => p.name).sort((a, b) => a.localeCompare(b, locale()))
  const who = new Intl.ListFormat(document.documentElement.lang).format([tr('you'), ...names])
  return closed ? tr('On {where}, paused for others. Can be read by {who}', { where, who })
    : names.length ? tr('On {where}. Can be read by {who}', { where, who }) : tr('On {where}. Nobody else is here yet.', { where })
}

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
  latest.classList.toggle('news', !stick && !!news(host, room).n)
}

async function older(): Promise<void> {
  if (loading || !hasOlder(host, room)) return
  loading = true
  await loadOlder(host, room)
  loading = false
}

/** What is at the end of the chat in front of you is read. */
function seen(): void {
  if (panel && front && !document.hidden && host && news(host, room).n) markRead(host, room)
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
  if (other) items.push({ label: tr('Message {name}', { name: other.name }), icon: 'bubble.left', run: () => openTalk(m.room, `@${other.name} `) })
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

const named = (ref: Ref): [string, string] => [ref.diff ? 'diff' : 'file', basename(ref.file) + (ref.diff ? ` · ${tr('changes')}` : '')]

function refChip(ref: Ref): HTMLElement {
  const at = host, [glyph, label] = named(ref)
  return h('button', { class: 'talk-ref', title: ref.file, 'data-ref': JSON.stringify(ref), 'data-host': at, onclick: () => goTo(at, ref) }, icon(glyph), h('span', null, label))
}

function goTo(at: string, ref: Ref): void {
  const p = ws.projects.find(x => x.shared?.host === at && x.shared.id === ref.project)
  if (!p) { toast(tr('That workspace isn’t here any more.')); return }
  if (cv()?.id !== p.canvas) activate(p.canvas)
  const root = p.roots[0].id
  if (ref.diff) openView({ t: 'd', root, path: ref.file, kind: 'unstaged' })
  else openPreview({ t: 'f', root, path: ref.file }, true)
}

/** Takes the file in front along, if it is of the session's project. */
function attach(): void {
  const c = cv(), v = c && currentView(c), r = v && v.t !== 's' ? rootById(v.root) : undefined, sh = r?.project.shared
  // Others know a project by its first folder.
  if (!v || v.t === 's' || !r || sh?.host !== host || v.root !== r.project.roots[0].id) { toast(tr('Open a file or its changes beside the session, then attach it.')); return }
  keep({ ...draft(), ref: { project: sh.id, file: v.path, diff: v.t === 'd' || undefined } })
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
  if (!host || !text && !d.ref) return
  writeRoom(at, to, false)
  keep({ text: '' })
  write('')
  chip()
  complete.hidden = true
  stick = true
  if (await say(at, to, text, d.ref)) return
  // It didn't go: it comes back, over anything written since.
  const since = drafts.get(to)?.text ?? ''
  drafts.set(to, { text: since ? `${text}\n${since}` : text, ref: d.ref })
  if (to === room && panel) { write(draft().text); chip() }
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

/** "Message" for a person, wherever they are shown: in the chat of the session they have in front, else of yours. */
export function messageItem(at: string, id: string): MenuItem | undefined {
  const name = id === me(at) ? undefined : ws.hosts?.[at]?.people?.[id]?.name
  const theirs = places(at).find(t => t.person === id && t.session && sess(t.session))?.session, sid = theirs ?? inFront()
  return TALK && name && sharedOn(sess(sid)) === at ? { label: tr('Message {name}', { name }), icon: 'bubble.left', run: () => openTalk(sid, `@${name} `) } : undefined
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

/** Someone named you, or wrote about a session of yours, while Still wasn't in front. */
function called(at: string, m: Msg): void {
  const id = me(at), s = sess(m.room)
  if (!s || !ws.settings.notifications || (front && !document.hidden) || !id || !(mentions(at, m.text).includes(id) || mine(s) && !s.muted)) return
  void rpc('notify', { title: `${m.name} · ${s.name}`, body: m.text.slice(0, 240), sid: `talk:${s.id}` }).catch(() => {})
}

/** Once, as the page starts: chat keeps up, and a click on its notification opens it. */
export function startTalk(): void {
  onTalk((at, m) => {
    if (m) called(at, m)
    invalidate('toolbar', 'sidebar')
    redraw()
  })
  const opened = native.open
  native.open = sid => {
    const [kind, about] = sid.split(':')
    if (kind === 'talk') openTalk(about)
    else opened(sid)
  }
  const focused = native.focus
  native.focus = now => {
    focused(now)
    front = now
    if (now) redraw()
  }
  on('presence', redraw) // names and pictures come and go with the server
  for (const t of ['canvas', 'headers', 'toolbar', 'sidebar'] as const) on(t, follow)
  document.addEventListener('contextmenu', onBubble, true)
}
