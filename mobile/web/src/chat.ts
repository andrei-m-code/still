// An agent's conversation as a phone reads it: text that fits the screen and scrolls as any page does. A
// terminal has one width for everyone who looks, so this is read from the conversation itself.

import { rpc } from '../../../ui/src/bridge'
import { sess } from '../../../ui/src/store'
import { terms } from '../../../ui/src/term'
import { h, icon, setKids } from '../../../ui/src/ui'
import { type ChatEntry } from '../../../ui/src/views'
import { doing } from './glance'
import { markdown, task } from './markdown'
import { locale } from '../../../ui/src/lang'
import { tr } from './words'

/** With when it was written, and for a call that changes a file what it took out and put in, or what it
 *  asks: questions, a plan, a list of tasks. */
type Entry = ChatEntry & {
  at?: number; was?: string; is?: string; id?: string
  q?: { question: string; header?: string; options?: { label: string; description?: string }[] }[]
  answers?: Record<string, string>
  plan?: string
  todos?: { content: string; status: string }[]
  task?: { id?: string; subject?: string; status?: string }
}
interface Reply { entries?: Entry[]; next?: number; reset?: boolean; more?: boolean; model?: string; error?: string }

/** A pause long enough to say when it went on. */
const PAUSE = 10 * 60_000

/** How much of a long conversation's end is read at first, and the most a server reads back: asked for more, it
 *  answers with the end alone. */
const FIRST = 384 << 10, MOST = 8 << 20
/** How often what is new is asked for: while the agent's screen has moved in the last few seconds, and now and
 *  then while it rests. An agent that writes to its conversation draws on its screen too. */
const EVERY = 1200, MOVED = 3000, RESTING = 6000

export interface Chat {
  el: HTMLElement
  /** Reads and follows while it shows. */
  start(): void
  stop(): void
  /** What was just sent from here, shown until the conversation has it. */
  sent(text: string): void
  /** Puts what stands under the conversation: working, waiting for you, ended. */
  foot(...nodes: Node[]): void
  /** What the agent is at while a call of its runs, such as "Running npm test". */
  at(): string
  /** The model that answered last. */
  model(): string
}

function when(t: number): string {
  const d = new Date(t), time = d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' })}, ${time}`
}

/** The lines a call takes out of a file and puts in, the first few in sight. */
function diff(was = '', is = ''): HTMLElement | null {
  const a = was ? was.replace(/\n$/, '').split('\n') : [], b = is ? is.replace(/\n$/, '').split('\n') : []
  // What both have at their ends says nothing about the change.
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift() }
  while (a.length && b.length && a[a.length - 1] === b[b.length - 1]) { a.pop(); b.pop() }
  if (!a.length && !b.length) return null
  const lines = (from: string[], cls: string) => from.map((t, i) => h('div', { class: i < 4 ? cls : cls + ' far' }, t || ' '))
  const far = Math.max(0, a.length - 4) + Math.max(0, b.length - 4)
  return h('div', { class: 'm-diff' }, ...lines(a, 'out'), ...lines(b, 'in'), far ? h('small', null, tr('{n} more {n#line|lines}', { n: far })) : null)
}

export function chat(sid: string, failed: (why: string) => void): Chat {
  let next = 0, tail = FIRST, conversation = '', timer = 0, busy = false, on = false, readAt = -Infinity
  let stick = true, keep = 0 // at the bottom; or how far from it to stay while earlier messages come in
  let last = 0, model = '' // when the last entry was written, and who answered
  const calls = new Map<string, (result: Entry) => void>() // what a call's result changes, by the call's id
  const tasks = new Map<string, { subject: string; status: string }>()
  let board: HTMLElement | null = null // the checklist, which stands where it last changed

  const earlier = h('button', { class: 'm-earlier', hidden: true, onclick: () => { keep = el.scrollHeight - el.scrollTop; tail = Math.min(tail * 4, MOST); clear(); void read() } }, tr('Show earlier messages'))
  const list = h('div', { class: 'm-talk' })
  const waiting = h('div', { class: 'm-pending' })
  const now = h('div', { class: 'm-now' })
  const empty = h('p', { class: 'm-note', hidden: true }, tr('The conversation shows here once the agent has been sent a message.'))
  const loading = h('div', { class: 'm-loading', 'aria-label': tr('Reading the conversation') }, h('i'), h('i'), h('i'), h('i'))
  const el = h('div', { class: 'm-chat' }, earlier, empty, loading, list, waiting, now)
  const bottom = () => { el.scrollTop = el.scrollHeight }
  el.addEventListener('scroll', () => { stick = el.scrollHeight - el.scrollTop - el.clientHeight < 48 }, { passive: true })
  new ResizeObserver(() => { if (stick) bottom() }).observe(el) // the keyboard came or went

  const clear = () => { next = 0; last = 0; calls.clear(); tasks.clear(); board = null; list.replaceChildren() }
  const at = (): string => {
    const running = list.lastElementChild?.classList.contains('m-steps') ? [...list.lastElementChild.querySelectorAll<HTMLElement>('.m-did:not(.done)')] : []
    return running[running.length - 1]?.dataset.now ?? ''
  }

  async function read(): Promise<void> {
    const s = sess(sid)
    if (busy || !s) return
    if ((s.claudeId ?? '') !== conversation) { conversation = s.claudeId ?? ''; clear(); waiting.replaceChildren() }
    busy = true
    const from = next, asked = conversation, size = tail
    try {
      const r = await rpc<Reply>('session.chat', { host: s.host, session: sid, from, tail: size })
      if (from !== next || asked !== conversation || size !== tail) return // started over while reading
      if (!r.error) {
        if (r.reset) clear()
        if (!from) earlier.hidden = !r.more || tail >= MOST
        next = r.next ?? 0
        if (r.model) model = r.model
        add(r.entries ?? [])
      }
      loading.hidden = true
      empty.hidden = !!(list.childElementCount || waiting.childElementCount)
    } catch (e) {
      loading.hidden = true
      failed(String((e as { said?: string }).said))
    } finally {
      busy = false
    }
  }

  function add(entries: Entry[]): void {
    if (!entries.length) return
    const follow = stick
    for (const e of entries) {
      // What a tool was given is the agent's own writing: one that isn't as expected is left out, not the rest.
      try { entry(e) } catch (x) { console.error(x) }
    }
    const what = now.querySelector('.m-what')
    if (what) what.textContent = at() || tr('Working')
    if (keep) { el.scrollTop = el.scrollHeight - keep; keep = 0 } else if (follow) bottom()
  }

  function entry(e: Entry): void {
    if (e.at && e.r !== 'res') {
      if (!last || (e.r === 'u' && e.at - last > PAUSE)) list.append(h('div', { class: 'm-mark' }, when(e.at)))
      last = e.at
    }
    if (e.r === 'res') { calls.get(e.id ?? '')?.(e); calls.delete(e.id ?? '') }
    else if (e.r === 'tool') call(e)
    else if (e.r === 'mark') list.append(h('div', { class: 'm-mark' }, e.t ?? ''))
    else if (e.r === 'u') { list.append(h('div', { class: 'm-say' }, e.t ?? '')); heard(e.t ?? '') }
    else list.append(h('div', { class: 'm-reply' }, ...markdown(e.t ?? '')))
  }

  /** A call of a tool: questions, a plan and tasks each have a card; the rest are lines of work. */
  function call(e: Entry): void {
    if (e.q?.length) return questions(e)
    if (e.plan) return plan(e)
    if (e.todos || e.task) return checklist(e)
    step(e)
  }

  function questions(e: Entry): void {
    const card = h('div', { class: 'm-asked' }, ...e.q!.map(q => h('div', { class: 'm-q', 'data-q': q.question },
      q.header ? h('small', null, q.header) : null,
      h('b', null, q.question),
      ...(q.options ?? []).map(o => h('span', { 'data-label': o.label }, o.label)),
      h('em', null, tr('Waiting for an answer')))))
    list.append(card)
    calls.set(e.id ?? '', r => {
      card.classList.add('done')
      for (const [i, q] of [...card.querySelectorAll<HTMLElement>('.m-q')].entries()) {
        const answer = r.answers?.[q.dataset.q!] ?? r.answers?.[i + 1] ?? '' // Antigravity numbers them
        const chosen = [...q.querySelectorAll<HTMLElement>('span')].filter(o => answer === o.dataset.label || answer.split(', ').includes(o.dataset.label!))
        for (const o of chosen) o.classList.add('on')
        // An answer in your own words is none of the options.
        q.querySelector('em')!.textContent = !answer ? tr('Not answered') : chosen.length ? '' : answer
      }
    })
  }

  function plan(e: Entry): void {
    const state = h('em', null, tr('Waiting for your approval'))
    const card: HTMLElement = h('div', { class: 'm-plan' }, h('small', null, tr('Plan')), h('div', { class: 'm-reply', onclick: () => card.classList.add('all') }, ...markdown(e.plan!)), state)
    list.append(card)
    calls.set(e.id ?? '', r => { state.textContent = r.err ? tr('Not approved') : tr('Approved'); card.classList.toggle('done', !r.err) })
  }

  function checklist(e: Entry): void {
    if (e.todos) {
      tasks.clear()
      e.todos.forEach((t, i) => tasks.set(String(i + 1), { subject: t.content, status: t.status }))
    } else if (e.n === 'TaskCreate') {
      const made = { subject: e.task!.subject ?? '', status: 'pending' }, at = `new ${e.id}`
      tasks.set(at, made)
      // Its number comes with the result, which later changes go by.
      calls.set(e.id ?? '', r => { const n = r.t?.match(/#(\d+)/)?.[1]; if (n) { tasks.delete(at); tasks.set(n, made) } })
    } else {
      const id = e.task!.id ?? '', was = tasks.get(id)
      if (e.task!.status === 'deleted') tasks.delete(id)
      else tasks.set(id, { subject: e.task!.subject || was?.subject || tr('Task {id}', { id }), status: e.task!.status || was?.status || 'pending' })
    }
    const all = [...tasks.values()], done = all.filter(t => t.status === 'completed').length
    const next = h('div', { class: 'm-board' }, h('small', null, tr('Tasks'), h('span', null, tr('{i} of {n}', { i: done, n: all.length }))), ...all.map(t => task(t.status, [t.subject])))
    board?.remove()
    list.append(board = next)
  }

  /** Tool calls that follow one another read as one block, with the latest few in sight. */
  function step(e: Entry): void {
    let group = list.lastElementChild as HTMLElement | null
    if (!group?.classList.contains('m-steps')) {
      const made = h('div', { class: 'm-steps' }, h('button', { class: 'm-more', hidden: true, onclick: () => made.classList.add('all') }))
      list.append(group = made)
    }
    const said = doing(e.n ?? tr('Tool'), e.a ?? '')
    const row: HTMLElement = h('div', { class: 'm-did', 'data-now': `${said.now} ${said.what}`.trim(), onclick: () => row.classList.toggle('open') },
      h('div', { class: 'm-did-line' }, icon(said.icon), h('b', null, said.now), h('span', null, said.what), h('i')),
      diff(e.was, e.is))
    group.append(row)
    calls.set(e.id ?? '', r => {
      row.classList.add('done')
      if (r.err) row.classList.add('err')
      row.querySelector('b')!.textContent = said.did
      row.append(h('pre', null, r.t || tr('(no output)')))
    })
    const rows = [...group.querySelectorAll('.m-did')], more = group.firstElementChild as HTMLButtonElement
    const hidden = rows.length > 4 ? rows.length - 3 : 0
    more.hidden = !hidden
    more.textContent = tr('{n} earlier {n#step|steps}', { n: hidden })
    rows.forEach((r, i) => r.classList.toggle('old', i < hidden))
  }

  const plain = (t: string) => t.replace(/\s+/g, ' ').trim()
  function heard(text: string): void {
    const found = [...waiting.children].find(x => plain(x.firstChild!.textContent ?? '') === plain(text))
    found?.remove()
  }

  const tick = () => {
    clearTimeout(timer)
    if (!on) return
    const t = performance.now()
    if (!document.hidden && (t - readAt >= RESTING || t - (terms.get(sid)?.outAt ?? 0) < MOVED)) { readAt = t; void read() }
    timer = window.setTimeout(tick, EVERY)
  }

  return {
    el,
    start: () => { if (!on) { on = true; readAt = -Infinity; tick() } },
    stop: () => { on = false; clearTimeout(timer) },
    sent: text => {
      if (text.length < 3) return // an answer to a menu, not a message
      const note = h('small', null, tr('Sending…'))
      const bubble = h('div', { class: 'm-say queued' }, h('span', null, text), note)
      waiting.append(bubble)
      setTimeout(() => { note.textContent = tr('Queued: read when the agent is ready') }, 5000)
      empty.hidden = true
      stick = true
      bottom()
    },
    foot: (...nodes) => { setKids(now, nodes); if (stick) bottom() },
    at,
    model: () => model,
  }
}
