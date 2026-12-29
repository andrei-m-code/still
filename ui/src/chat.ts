// An agent's conversation as text that fits the window and scrolls as any page does, on a phone and in a pane
// (reader.ts). A terminal has one width for everyone who looks, so this is read from the conversation itself.

import { mobile, rpc } from './bridge'
import { face } from './faces'
import { through } from './connect'
import { type Session, isAgent, person, sess, ws } from './store'
import { terms } from './term'
import { h, icon, setKids } from './ui'
import { type ChatEntry } from './views'
import { copy, markdown, task } from './markdown'
import { locale } from './lang'
import { tr } from './words'

/** With when it was written, and for a call that changes a file what it took out and put in, or what it
 *  asks: questions, a plan, a list of tasks. */
type Entry = ChatEntry & {
  at?: number; was?: string; is?: string; id?: string
  /** Who sent it, where the server knows: a message written under a conversation. */
  by?: string
  q?: { question: string; header?: string; options?: { label: string; description?: string }[] }[]
  answers?: Record<string, string>
  plan?: string
  todos?: { content: string; status: string }[]
  task?: { id?: string; subject?: string; status?: string }
}
interface Reply { entries?: Entry[]; next?: number; reset?: boolean; more?: boolean; model?: string; error?: string }

/** Whether a session has a conversation to read: an agent's. A shell and a process have what they print (lines.ts). */
export const told = (s: Session | undefined): boolean => isAgent(s?.kind)

/** Whether a session shows here as text of one's own rather than as its terminal. That is each person's to choose, for
 *  each session (`turn` in reader.ts), and until they do it goes by Settings › Terminal, but for an agent on
 *  another computer: that one is its conversation, since its terminal has one size and one place to scroll for everyone. */
export function asText(s: Session | undefined): boolean {
  const st = ws.settings
  return !!s && (s.asTerminal !== undefined ? !s.asTerminal : told(s) ? !!s.host || st.agentView !== 'terminal' : st.shellView === 'text')
}

/** A pause long enough to say when it went on. */
const PAUSE = 10 * 60_000

/** How much of a long conversation's end is read at first, and the most a server reads back: asked for more, it
 *  answers with the end alone. */
const FIRST = 384 << 10, MOST = 8 << 20
/** How often what is new is asked for: while the agent's screen has moved in the last few seconds, and now and
 *  then while it rests. An agent that writes to its conversation draws on its screen too. */
const EVERY = 1200, MOVED = 3000, RESTING = 6000

/** A message on its way. */
export interface Sent {
  /** Says under it what it waits for; with nothing, that it is being sent. */
  say(...what: (Node | string)[]): void
  drop(): void
}

export interface Chat {
  el: HTMLElement
  /** Reads and follows while it shows. */
  start(): void
  stop(): void
  /** What was just sent from here, shown until the conversation has it. */
  sent(text: string, pictures?: HTMLElement[]): Sent
  /** Puts what stands under the conversation: working, waiting for you, ended. */
  foot(...nodes: Node[]): void
  /** What the agent is at while a call of its runs, such as "Running npm test". */
  at(): string
  /** The model that answered last. */
  model(): string
  /** Goes to the newest, and stays with it. */
  toEnd(): void
}

/** What the screen around a conversation has of its own. */
export interface Around {
  /** Stands there while nothing has been said. */
  empty?: HTMLElement
  /** Whether what is newest is out of sight, and whether any of it came meanwhile. */
  away?(on: boolean, news: boolean): void
}

function when(t: number): string {
  const d = new Date(t), time = d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' })}, ${time}`
}

/** What a call takes out of a file and puts in, without what both have at their ends, which says nothing about it. */
function change(was = '', is = ''): [string[], string[]] {
  const a = was ? was.replace(/\n$/, '').split('\n') : [], b = is ? is.replace(/\n$/, '').split('\n') : []
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift() }
  while (a.length && b.length && a[a.length - 1] === b[b.length - 1]) { a.pop(); b.pop() }
  return [a, b]
}

/** The lines of a change, the first few in sight. */
function diff([a, b]: [string[], string[]]): HTMLElement | null {
  if (!a.length && !b.length) return null
  const lines = (from: string[], cls: string) => from.map((t, i) => h('div', { class: i < 4 ? cls : cls + ' far' }, t || ' '))
  const far = Math.max(0, a.length - 4) + Math.max(0, b.length - 4)
  return h('div', { class: 'm-diff' }, ...lines(a, 'out'), ...lines(b, 'in'), far ? h('small', null, tr('{n} more {n#line|lines}', { n: far })) : null)
}

/** How an agent writes down a picture that came with a message. */
const PICTURE = /\[Image(?: #\d+)?\]/g
/** Without what Codex writes around one. */
const untagged = (t: string) => t.includes('<image name=[Image') ? t.replace(/<image name=\[Image[^\n]*?>|<\/image>/g, '') : t
const bare = (t: string) => untagged(t).replace(PICTURE, '').trim()

/** Keeps a page that grows at its end with its newest, until you scroll up from it. */
export function follow(el: HTMLElement, away?: Around['away']) {
  let stick = true, news = false, said = ''
  let stood = 0 // where it was scrolled to: taken out of the page and put back, it starts at the top
  const tell = () => { if (stick) news = false; const now = `${!stick}${news}`; if (now !== said) { said = now; away?.(!stick, news) } }
  /** To the end: gliding there when it is near, and at once from afar. */
  const bottom = (glide = false) => {
    const far = el.scrollHeight - el.scrollTop - el.clientHeight
    if (glide && !mobile && far < el.clientHeight) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    else el.scrollTop = el.scrollHeight
  }
  el.addEventListener('scroll', () => {
    if (!el.clientHeight) return
    // On its way to the end it is still with it: only going up leaves it.
    stick = el.scrollHeight - el.scrollTop - el.clientHeight < 48 || (stick && el.scrollTop >= stood)
    stood = el.scrollTop
    tell()
  }, { passive: true })
  const settle = () => { if (stick) bottom() }
  new ResizeObserver(settle).observe(el) // the keyboard came or went
  return {
    stuck: () => stick,
    /** Stays with the end, if it was there. */
    settle,
    /** Something came at the end, `fresh` when it is worth saying to who is elsewhere. */
    grew: (glide: boolean, fresh: boolean) => { if (stick) bottom(glide); else if (fresh) news = true; tell() },
    toEnd: () => { stick = true; bottom(true); tell() },
    back: () => { if (stick) bottom(); else el.scrollTop = stood },
  }
}

export function chat(sid: string, failed: (why: string) => void, around: Around = {}): Chat {
  let next = 0, tail = FIRST, conversation = '', timer = 0, busy = false, on = false, readAt = -Infinity
  let keep = 0 // how far from the end to stay while earlier messages come in
  let last = 0, model = '' // when the last entry was written, and who answered
  const calls = new Map<string, (result: Entry) => void>() // what a call's result changes, by the call's id
  const tasks = new Map<string, { subject: string; status: string }>()
  let board: HTMLElement | null = null // the checklist, which stands where it last changed
  let begun = false // the first of it is drawn

  const earlier = h('button', { class: 'm-earlier', hidden: true, onclick: () => { keep = el.scrollHeight - el.scrollTop; tail = Math.min(tail * 4, MOST); clear(); void read() } }, tr('Show earlier messages'))
  const list = h('div', { class: 'm-talk' })
  const waiting = h('div', { class: 'm-pending' })
  const now = h('div', { class: 'm-now' })
  const empty = around.empty ?? h('p', { class: 'm-note' }, tr('The conversation shows here once the agent has been sent a message.'))
  empty.hidden = true
  const loading = h('div', { class: 'm-loading', 'aria-label': tr('Reading the conversation') }, h('i'), h('i'), h('i'), h('i'))
  const el = h('div', { class: 'm-chat' }, earlier, empty, loading, list, waiting, now)
  const end = follow(el, around.away)

  const clear = () => { next = 0; last = 0; begun = false; calls.clear(); tasks.clear(); board = null; list.replaceChildren() }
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
    let wider = false
    try {
      const ask = (host?: string) => rpc<Reply>('session.chat', { host, session: sid, kind: s.kind, id: s.claudeId, from, tail: size })
      const server = through(s)
      let r = await ask(server).catch(e => { if (s.host) throw e; return { error: 'missing' } as Reply })
      if (r.error && server && !s.host) r = await ask() // this computer's own, which it can read by itself
      // A server from before it could read Codex's says of each that it isn't there. A newer one says there is none yet.
      if (r.error === 'missing' && s.host && s.kind === 'codex') failed('doesn’t know')
      if (from !== next || asked !== conversation || size !== tail) return // started over while reading
      // One picture can fill all that a first look reads: it reaches back until it has what a person said last.
      if (!from && r.more && size < MOST && !r.entries?.some(e => e.r === 'u')) { tail = Math.min(size * 4, MOST); wider = true; return }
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
      if (wider) void read()
    }
  }

  function add(entries: Entry[]): void {
    if (!entries.length) return
    const before = list.childElementCount
    for (const e of entries) {
      // What a tool was given is the agent's own writing: one that isn't as expected is left out, not the rest.
      try { entry(e) } catch (x) { console.error(x) }
    }
    const what = now.querySelector('.m-what')
    if (what) what.textContent = at() || tr('Working')
    if (keep) { el.scrollTop = el.scrollHeight - keep; keep = 0 } else end.grew(begun, entries.some(e => e.r !== 'res'))
    // What comes while you look rises into place; a conversation just opened is simply there.
    if (begun) for (const e of [...list.children].slice(before)) e.classList.add('new')
    begun = true
  }

  function entry(e: Entry): void {
    if (e.at && e.r !== 'res') {
      if (!last || (e.r === 'u' && e.at - last > PAUSE)) list.append(h('div', { class: 'm-mark' }, when(e.at)))
      last = e.at
    }
    // The work is over once something is said after it: it folds into a line.
    if (e.r === 'a' || e.r === 'u') { const g = list.lastElementChild; if (g?.classList.contains('m-steps')) g.classList.add('past') }
    if (e.r === 'res') { calls.get(e.id ?? '')?.(e); calls.delete(e.id ?? '') }
    else if (e.r === 'tool') call(e)
    else if (e.r === 'mark') list.append(h('div', { class: 'm-mark' }, e.t ?? ''))
    else if (e.r === 'u') { const was = heard(e.t ?? ''); list.append(prompt(e, !!was, was?.querySelector('.m-pics'))) }
    else list.append(h('div', { class: 'm-reply' }, ...markdown(e.t ?? ''), h('button', { class: 'm-copy', title: tr('Copy'), 'aria-label': tr('Copy'), onclick: () => copy(e.t ?? '') }, icon('copy'))))
  }

  /** What a person said, and who, when that is somebody else. One typed into the terminal has no name: it isn't
   *  known whose it is, only that a session of somebody else's was hardly you. `own` was sent from here just now. */
  function prompt(e: Entry, own: boolean, pics?: Element | null): HTMLElement {
    const s = sess(sid), host = s?.host, me = ws.hosts?.[host ?? '']?.person
    // Pictures that were sent from here show; of others only the agent's word for them is known.
    const text = bare(e.t ?? ''), n = pics ? 1 : untagged(e.t ?? '').match(PICTURE)?.length ?? 0
    const what = n ? [pics ?? h('span', { class: 'm-pics' }, h('span', { class: 'm-pic' }, tr('{n} {n#picture|pictures}', { n }))), text] : [text]
    const said = n ? { 'data-said': text } : {}
    if (!host || (e.by ? e.by === me : own || s.owner === me)) return h('div', { class: 'm-say', ...said }, ...what)
    const words = h('div', { class: 'm-say other', ...said }, ...what)
    return e.by ? h('div', { class: 'm-from' }, h('small', { class: 'm-by' }, face(host, e.by, ''), person(host, e.by)), words) : words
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
      const made = h('div', { class: 'm-steps' }, h('button', { class: 'm-more', hidden: true, onclick: () => made.classList.add('all') }),
        h('button', { class: 'm-sum', onclick: () => made.classList.toggle('all') }))
      list.append(group = made)
    }
    const said = doing(e.n ?? tr('Tool'), e.a ?? ''), changed = change(e.was, e.is), [out, put] = changed
    const row: HTMLElement = h('div', { class: 'm-did', 'data-now': `${said.now} ${said.what}`.trim(), onclick: () => row.classList.toggle('open') },
      h('div', { class: 'm-did-line' }, icon(said.icon), h('b', null, said.now), h('span', null, said.what),
        put.length ? h('em', { class: 'put' }, `+${put.length}`) : null, out.length ? h('em', { class: 'out' }, `−${out.length}`) : null, h('i')),
      diff(changed))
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
    const kinds = [...new Set([...group.querySelectorAll('.m-did-line > svg')].map(x => x.outerHTML))].slice(0, 5)
    const sum = group.querySelector('.m-sum')!
    sum.innerHTML = kinds.join('') // icons of our own
    sum.append(tr('{n} {n#step|steps}', { n: rows.length }), icon('chev'))
  }

  const plain = (t: string) => t.replace(/\s+/g, ' ').trim()
  /** The agent has read it: it no longer waits here. Says whether it did. */
  function heard(text: string): Element | undefined {
    const found = [...waiting.children].find(x => plain((x as HTMLElement).dataset.said ?? '') === plain(bare(text)))
    found?.remove()
    return found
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
    start: () => {
      end.back()
      if (!on) { on = true; readAt = -Infinity; tick() }
    },
    stop: () => { on = false; clearTimeout(timer) },
    sent: (text, pictures) => {
      const note = h('small')
      let late = 0
      const say = (...what: (Node | string)[]) => {
        clearTimeout(late)
        note.replaceChildren(...(what.length ? what : [tr('Sending…')]))
        if (!what.length) late = window.setTimeout(() => { note.textContent = tr('Queued: read when the agent is ready') }, 5000)
      }
      const bubble = h('div', { class: 'm-say queued', 'data-said': text }, pictures?.length ? h('span', { class: 'm-pics' }, ...pictures) : null, h('span', null, text), note)
      waiting.append(bubble)
      say()
      empty.hidden = true
      end.toEnd()
      return { say, drop: () => { clearTimeout(late); bubble.remove() } }
    },
    foot: (...nodes) => { setKids(now, nodes); end.settle() },
    at,
    toEnd: end.toEnd,
    model: () => model,
  }
}

const short = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')

/** A tool call in words: its icon, what is being done, what was done, and to what. */
export function doing(tool: string, arg: string): { icon: string; now: string; did: string; what: string } {
  const say = (icon: string, now: string, did: string, what = arg) => ({ icon, now, did, what })
  switch (tool) {
    // A command that came with a description ("Run the tests") is said in those words alone.
    case 'Bash': case 'PowerShell': return /^[A-Z][a-z]+ /.test(arg) ? say('shell', arg, arg, '') : say('shell', tr('Running~do'), tr('Ran'))
    case 'Read': return say('file', tr('Reading'), tr('Read~done'), short(arg))
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return say('pencil', tr('Editing'), tr('Edited~done'), short(arg))
    case 'Write': return say('pencil', tr('Writing'), tr('Wrote'), short(arg))
    case 'Grep': case 'Glob': return say('search', tr('Searching for'), tr('Searched for'))
    case 'WebFetch': case 'WebSearch': return say('open', tr('Looking up'), tr('Looked up'))
    case 'Task': case 'Agent': return say('agent', tr('Delegating'), tr('Delegated'))
    case 'AskUserQuestion': return say('people', tr('Asking:'), tr('Asked:'))
    case 'ExitPlanMode': return say('file', tr('Proposing a plan'), tr('Proposed a plan'), '')
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return say('check', tr('Planning'), tr('Updated the tasks'), '')
    default: return say('gear', tool.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' '), tool.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' '))
  }
}
