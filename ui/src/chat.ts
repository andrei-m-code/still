// An agent's conversation as text that fits the window and scrolls as any page does, on a phone and in a pane
// (reader.ts). A terminal has one width for everyone who looks, so this is read from the conversation itself.

import { type Held, mobile, rpc } from './bridge'
import { face } from './faces'
import { onSaid, sharedOn, soon, through } from './connect'
import { promptEmpty } from './actions'
import { type Session, isAgent, isInstalling, isLive, isWorking, lastRun, person, rt, sess, ws } from './store'
import { terms } from './term'
import { h, icon, kindIcon, place, setKids, xbtn } from './ui'
import { type ChatEntry } from './views'
import { LOOKS, OPENING } from './connector'
import { startsIn } from './below'
import { copy, markdown, task } from './markdown'
import { type Given, handsBack } from './unsend'
import { calm } from './motion'
import { locale } from './lang'
import { tr } from './words'

/** With when it was written, and for a call that changes a file what it took out and put in, or what it
 *  asks: questions, a plan, a list of tasks. */
export type Entry = ChatEntry & {
  at?: number; was?: string; is?: string; id?: string
  /** Who sent it, where the server knows: a message written under a conversation. */
  by?: string
  q?: { question: string; header?: string; options?: { label: string; description?: string }[] }[]
  answers?: Record<string, string>
  plan?: string
  /** The whole of a command that names an agent: it may start one (`startsIn`). */
  run?: string
  todos?: { content: string; status: string }[]
  task?: { id?: string; subject?: string; status?: string }
  /** On a result: how a subagent is doing. It is known by the call that started it, and from then on by its own id. */
  agent?: { id?: string; state?: Helper['state']; ms?: number }
}
/** A subagent: its row, when it was sent off and how it is doing. */
interface Helper { row: HTMLElement; id?: string; state: 'running' | 'done' | 'failed' | 'stopped'; from: number; ms?: number; shown?: string }
interface Reply { entries?: Entry[]; next?: number; reset?: boolean; more?: boolean; model?: string; error?: string; waiting?: Waits[] }
/** What anybody has sent to a shared session that its agent hasn't read yet, oldest first. */
interface Waits { id: number; by: string; t: string; at: number }

/** Whether a session has a conversation to read: an agent's. A shell and a process have what they print (lines.ts). */
export const told = (s: Session | undefined): boolean => isAgent(s?.kind)

/** Whether a session shows here as text of one's own rather than as its terminal. That is each person's to choose, for
 *  each session (`turn` in reader.ts), and until they do it goes by Settings › Terminal, but for an agent on
 *  another computer: that one is its conversation, since its terminal has one size and one place to scroll for everyone. */
export function asText(s: Session | undefined): boolean {
  const st = ws.settings
  // An installer has no conversation, and an agent that was just installed asks to sign in, in its terminal.
  if (s && told(s) && (isInstalling(s.id) || (rt(s.id).setup === 'fresh' && s.asTerminal === undefined))) return false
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
/** How long a message may stand in the conversation unread before it counts as waiting, and how long an agent has to be
 *  at rest, with nothing on its prompt, for everything it was given to count as read. */
const SOON = 4000, SETTLED = 8000

/** A message on its way. */
export interface Sent {
  /** Says what keeps it from being sent; with nothing, that it is being sent. */
  say(...what: (Node | string)[]): void
  /** The agent has it, and reads it when it is ready to. */
  given(): void
  drop(): void
}

/** A message that isn't in the conversation yet. One sent to an agent at rest stands there already, as it will be
 *  read at once; one that waits for its turn stands in the queue over the box (`up`), where there is one. */
interface Waiting {
  text: string
  by?: string
  own: boolean
  /** The server's number for it: with it everybody's are in the order the agent got them. */
  id?: number
  state: 'held' | 'going' | 'given'
  up: boolean
  pictures?: HTMLElement[]
  /** Where its pictures are, to give them again. */
  files?: Held[]
  why: (Node | string)[]
  el?: HTMLElement
  undo?(): void
  /** Takes it back, wherever it is. */
  cancel?: HTMLElement
}

export interface Chat {
  el: HTMLElement
  /** Reads and follows while it shows. */
  start(): void
  stop(): void
  /** What was just sent from here, shown until the conversation has it. `undo` takes it back while something still keeps
   *  it from being sent. */
  sent(text: string, pictures?: HTMLElement[], files?: Held[], undo?: () => void): Sent
  /** Puts what stands under the conversation: working, waiting for you, ended. */
  foot(...nodes: Node[]): void
  /** What the agent is at while a call of its runs, such as "Running npm test". */
  at(): string
  /** The model that answered last. */
  model(): string
  /** Goes to the newest, and stays with it. */
  toEnd(): void
  /** Whether these words, which stand on the agent's prompt, begin what it was given last: a message that waits, or
   *  one it had just read when it was stopped. `mine` is one of one's own that was the only one. */
  back?(words: string): 'mine' | 'theirs' | undefined
}

/** What the screen around a conversation has of its own. */
export interface Around {
  /** Stands there while nothing has been said. */
  empty?: HTMLElement
  /** Whether what is newest is out of sight, and whether any of it came meanwhile. */
  away?(on: boolean, news: boolean): void
  /** The messages that wait for their turn, and whether the agent has any of them. Without it they stand in the
   *  conversation. */
  queue?(rows: HTMLElement[], given: boolean): void
  /** Takes a message of one's own back from the agent, out of all that it has and hasn't read, and says whether it did. */
  cancel?(one: Given, all: Given[]): Promise<boolean>
  /** The step it is at stands right above the line that says it works, which then names only the subagents. */
  brief?: boolean
  /** Opens a subagent's own conversation, where that can be read. */
  helper?(id: string, name: string): void
}

/** How long something took, in one unit. */
const lasted = (ms: number): string => ms < 59_500 ? tr('{n}s', { n: Math.max(1, Math.round(ms / 1000)) }) : ms < 3_570_000 ? tr('{n}m', { n: Math.round(ms / 60_000) }) : tr('{n}h', { n: Math.round(ms / 3_600_000) })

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
    if (glide && !mobile && !calm() && far < el.clientHeight) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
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
  const helpers = new Map<string, Helper>() // by the call that started each
  let board: HTMLElement | null = null // the checklist, which stands where it last changed
  let begun = false // the first of it is drawn
  const queue: Waiting[] = []
  let asked: { text: string; el: HTMLElement }[] = [] // what was said since the agent last did anything
  let named = false // whether what was read came from the server, which knows who said it
  const back: { id?: number; text: string }[] = [] // what was taken back, which a server may still tell of
  let restAt = 0 // since when the agent is at rest, with nothing on its prompt

  const earlier = h('button', { class: 'm-earlier', hidden: true, onclick: () => { keep = el.scrollHeight - el.scrollTop; tail = Math.min(tail * 4, MOST); clear(); void read() } }, tr('Show earlier messages'))
  const list = h('div', { class: 'm-talk' })
  const waiting = h('div', { class: 'm-pending' })
  const now = h('div', { class: 'm-now' })
  const empty = around.empty ?? h('p', { class: 'm-note' }, tr('The conversation shows here once the agent has been sent a message.'))
  empty.hidden = true
  const loading = h('div', { class: 'm-loading', 'aria-label': tr('Reading the conversation') }, h('i'), h('i'), h('i'), h('i'))
  const el = h('div', { class: 'm-chat' }, earlier, empty, loading, list, waiting, now)
  const end = follow(el, around.away)

  const clear = () => { next = 0; last = 0; asked = []; begun = false; calls.clear(); tasks.clear(); helpers.clear(); board = null; list.replaceChildren() }
  const at = (): string => {
    const running = list.lastElementChild?.classList.contains('m-steps') ? [...list.lastElementChild.querySelectorAll<HTMLElement>('.m-did:not(.done)')] : []
    const busy = [...helpers.values()].filter(a => a.shown === 'running').length
    return (!around.brief && running[running.length - 1]?.dataset.now) || (busy ? tr('{n} {n#subagent|subagents} working', { n: busy }) : '')
  }

  async function read(): Promise<void> {
    const s = sess(sid)
    if (busy || !s) return
    if ((s.claudeId ?? '') !== conversation) {
      // Its first message is what gives a conversation its id: that one still waits to be seen in it.
      if (conversation) queue.length = 0
      conversation = s.claudeId ?? ''
      clear()
      draw()
    }
    busy = true
    // What was read here before the server was there has no names on it: it is read again, from the start.
    const server = through(s), again = !!server && !named && next > 0, begin = next
    const from = again ? 0 : next, asked = conversation, size = tail
    let wider = false
    try {
      const ask = (host?: string) => rpc<Reply>('session.chat', { host, session: sid, kind: s.kind, id: s.claudeId, from, tail: size, rest: settled() || undefined })
      let r = await (server && !s.host ? soon(server, ask(server)) : ask(server)).catch(e => { if (s.host) throw e; return { error: 'missing' } as Reply })
      if (r.error && server && !s.host) r = await ask() // this computer's own, which it can read by itself
      // A server from before it could read Codex's says of each that it isn't there. A newer one says there is none yet.
      if (r.error === 'missing' && s.host && s.kind === 'codex') failed('doesn’t know')
      if (begin !== next || asked !== conversation || size !== tail) return // started over while reading
      named = !!server && !!through(s) // too slow, it was read here
      // One picture can fill all that a first look reads: it reaches back until it has what a person said last.
      if (!from && r.more && size < MOST && !r.entries?.some(e => e.r === 'u')) { tail = Math.min(size * 4, MOST); wider = true; return }
      if (!r.error) {
        if (r.reset || again) {
          if (el.scrollHeight - el.scrollTop - el.clientHeight > 40) keep = el.scrollHeight - el.scrollTop // what is being read stays where it is
          clear()
        }
        if (!from) earlier.hidden = !r.more || tail >= MOST
        next = r.next ?? 0
        if (r.model) model = r.model
        add(r.entries ?? [])
      }
      if (r.waiting) everyones(r.waiting)
      else if (queue.some(w => w.id)) { for (const w of [...queue]) if (w.own) w.id = undefined; else if (w.id) queue.splice(queue.indexOf(w), 1); draw() } // no server says any more
      helped()
      loading.hidden = true
      empty.hidden = !!(list.childElementCount || queue.length)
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
      if (e.t) e.t = e.t.replace(/\r/g, '') // a command's output may end its lines twice
      try { entry(e) } catch (x) { console.error(x) }
    }
    helped()
    if (keep) { el.scrollTop = el.scrollHeight - keep; keep = 0 } else end.grew(begun, entries.some(e => e.r !== 'res'))
    // What comes while you look rises into place; a conversation just opened is simply there.
    if (begun) for (const e of [...list.children].slice(before)) e.classList.toggle('new', !e.classList.contains('there'))
    begun = true
  }

  function entry(e: Entry): void {
    if (e.at && e.r !== 'res') {
      if (!last || (e.r === 'u' && e.at - last > PAUSE)) list.append(h('div', { class: 'm-mark' }, when(e.at)))
      last = e.at
    }
    // The work is over once something is said after it: it folds into a line.
    if (e.r === 'a' || e.r === 'u') { const g = list.lastElementChild; if (g?.classList.contains('m-steps')) g.classList.add('past') }
    if (e.r !== 'u') asked = []
    if (e.r === 'res') { report(e); calls.get(e.id ?? '')?.(e); calls.delete(e.id ?? '') }
    else if (e.r === 'tool') call(e)
    else if (e.r === 'mark') list.append(h('div', { class: 'm-mark' }, e.t ?? ''))
    else if (e.r === 'u') {
      const was = heard(e.t ?? ''), said = prompt(e, was, list.lastElementChild)
      if (was?.el && !was.up) said.classList.add('there') // it stood in its place already
      list.append(said)
      asked.push({ text: bare(e.t ?? ''), el: said })
    }
    else list.append(h('div', { class: 'm-reply' }, ...markdown(e.t ?? ''), h('button', { class: 'm-copy', title: tr('Copy'), 'aria-label': tr('Copy'), onclick: () => copy(e.t ?? '') }, icon('copy'))))
  }

  /** What a person said, and who, when that is somebody else: once over all they said in a row. One typed into the
   *  terminal has no name: it isn't known whose it is, only that a session on another's computer was hardly you.
   *  `was` is how it waited here. */
  function prompt(e: Entry, was?: Waiting, before?: Element | null): HTMLElement {
    const s = sess(sid), host = sharedOn(s), me = ws.hosts?.[host ?? '']?.person, by = e.by ?? was?.by, pics = was?.pictures?.length ? h('span', { class: 'm-pics' }, ...was.pictures) : null
    const own = !host || (by ? by === me : !!was?.own || !s?.host || s.owner === me)
    // Pictures that were sent from here show; of others only the agent's word for them is known.
    const text = bare(e.t ?? '').replace(OPENING, '').replace(LOOKS, () => tr('Review')), n = pics ? 1 : untagged(e.t ?? '').match(PICTURE)?.length ?? 0
    const what = n ? [pics ?? h('span', { class: 'm-pics' }, h('span', { class: 'm-pic' }, tr('{n} {n#picture|pictures}', { n }))), text] : [text]
    const said = n ? { 'data-said': text } : {}, whose = own ? 'me' : by ?? '', next = (before as HTMLElement | null)?.dataset.by === whose ? ' next' : ''
    if (own) return h('div', { class: 'm-say' + next, 'data-by': whose, ...said }, ...what)
    const words = h('div', { class: 'm-say other', ...said }, ...what)
    return h('div', { class: 'm-from' + next, 'data-by': whose }, by && !next ? h('small', { class: 'm-by' }, face(host!, by, ''), person(host, by)) : null, words)
  }

  /** A call of a tool: questions, a plan and tasks each have a card; the rest are lines of work. */
  function call(e: Entry): void {
    if (e.q?.length) return questions(e)
    if (e.plan) return plan(e)
    if (e.todos || e.task) return checklist(e)
    if (e.n === 'Agent' || e.n === 'Task') return delegate(e)
    step(e)
  }

  /** Subagents sent off together share a card: what each is for, how it is doing, and under it what it came back with. */
  function delegate(e: Entry): void {
    const before = list.lastElementChild, card = before?.classList.contains('m-agents') ? before : h('div', { class: 'm-agents' })
    const row: HTMLElement = h('div', { class: 'm-agent' },
      h('button', { onclick: () => { if (row.classList.contains('has')) row.classList.toggle('open') } }, h('i'), icon(kindIcon(sess(sid)?.kind ?? 'claude'), 'kind'), h('b', null, e.a || tr('Subagent')), h('small'), icon('chev')))
    card.append(row)
    if (card !== before) list.append(card)
    helpers.set(e.id ?? '', { row, state: 'running', from: e.at ?? 0 })
  }

  /** What is said of a subagent: by a call's result, by a notice, or by itself. */
  function report(e: Entry): void {
    const a = helpers.get(e.id ?? '') ?? [...helpers.values()].find(a => a.id && a.id === e.agent?.id)
    if (!a) return
    // A server from before it could follow them says of one in the background that it was sent off, and no more.
    const sent = !e.agent && /^Async agent launched/.test(e.t ?? ''), state = e.agent ? e.agent.state : e.err ? 'failed' : 'done'
    a.id = e.agent?.id || a.id
    if (state === 'running' && e.at) a.from = e.at // sent off, or taken up again
    if (state) { a.state = state; a.ms = state === 'running' || sent ? undefined : e.agent?.ms || (e.at && a.from ? e.at - a.from : undefined) }
    const open = !!(a.id && around.helper && e.agent), said = sent || state === 'running' ? '' : e.t ?? ''
    if (!said && !(open && !a.row.classList.contains('has'))) return
    a.row.classList.add('has')
    a.row.querySelector('.m-agent-said')?.remove()
    a.row.append(h('div', { class: 'm-agent-said m-reply' }, ...markdown(said),
      open ? h('button', { class: 'm-agent-open', onclick: () => around.helper!(a.id!, a.row.querySelector('b')!.textContent!) }, tr('Show Conversation')) : null))
  }

  /** Says how the subagents are doing. One in the background ends with the run that sent it off, and nothing says so.
   *  Nor does Antigravity of one that ended with a no: it is only gone from those the session waits for. */
  function helped(): void {
    const s = sess(sid), since = !s || !isLive(sid) ? Infinity : s.kind === 'agy' && rt(sid).agent === 'ready' && !isWorking(sid) ? Date.now() - 5000 : lastRun(s)?.started ?? 0
    for (const a of helpers.values()) {
      const state = a.state === 'running' && a.from && a.from < since ? 'stopped' : a.state, small = a.row.querySelector('small')!
      if (state !== a.shown) {
        a.shown = state
        a.row.dataset.state = state
        a.row.querySelector('i')!.replaceChildren(state === 'running' ? h('span', { class: 'spinner', title: tr('Working') }) : icon(state === 'done' ? 'check' : state === 'failed' ? 'close' : 'minus'))
      }
      const ran = state === 'running' ? Date.now() - a.from : a.ms ?? 0
      const text = state === 'failed' ? tr('Failed') : state === 'stopped' ? tr('Stopped') : ran > (state === 'running' ? 60_000 : 0) && a.from ? lasted(ran) : ''
      if (small.textContent !== text) small.textContent = text
    }
    const what = now.querySelector('.m-what'), is = at() || tr('Working')
    if (what && what.textContent !== is) what.textContent = is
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
    // One that sets other agents to work has their logos.
    const others = e.run ? startsIn(e.run).map(kindIcon) : []
    const row: HTMLElement = h('div', { class: 'm-did', 'data-now': `${said.now} ${said.what}`.trim(), onclick: () => row.classList.toggle('open') },
      h('div', { class: 'm-did-line' }, ...(others.length ? others : [said.icon]).map(i => icon(i)), h('b', null, said.now), h('span', null, said.what),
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
  /** The agent has read it: it no longer waits here. Returns how it did. Several may have been read as one, as
   *  Antigravity does after a stop. */
  function heard(text: string): Waiting | undefined {
    const t = plain(bare(text)), out = queue.filter(w => w.state !== 'held')
    let read = out.filter(w => plain(w.text) === t).slice(0, 1)
    if (!read.length) {
      let rest = t
      for (const w of out) { const p = plain(w.text); if (p && rest.startsWith(p)) { rest = rest.slice(p.length).trim(); read.push(w) } }
      if (rest) read = []
      // Sent on although something stood on the prompt, it is the end of what was read.
      if (!read.length) read = out.filter(w => w.text && bare(text).trimEnd().endsWith('\n' + w.text.trim())).slice(0, 1)
    }
    if (!read.length) return
    for (const w of read) queue.splice(queue.indexOf(w), 1)
    draw()
    return { ...read[0], by: read.every(w => w.by === read[0].by) ? read[0].by : undefined }
  }

  /** What waits, as the server that everyone's messages go through has it. One's own that was sent from here is
   *  there already. */
  function everyones(all: Waits[]): void {
    const me = ws.hosts?.[sharedOn(sess(sid)) ?? '']?.person
    for (const w of [...queue]) if (w.id && !all.some(x => x.id === w.id)) queue.splice(queue.indexOf(w), 1)
    for (const x of all) {
      if (queue.some(w => w.id === x.id)) continue
      const taken = back.find(b => b.id === x.id || (!b.id && x.by === me && plain(b.text) === plain(x.t)))
      if (taken) { if (!taken.id) { taken.id = x.id; forget(x.id) } continue }
      const mine = x.by === me ? queue.find(w => !w.id && w.own && w.state !== 'held' && plain(w.text) === plain(x.t)) : undefined
      if (mine) mine.id = x.id
      else put({ text: x.t, by: x.by, own: x.by === me, id: x.id, state: 'given', up: !!around.queue && isWorking(sid), why: [] })
    }
    const at = (w: Waiting) => w.id ?? 1e15
    queue.sort((a, b) => at(a) - at(b))
    draw()
  }

  /** The others need not see any longer what was taken back. A server from before it knows no better until the agent rests. */
  const forget = (id: number): void => { const host = sharedOn(sess(sid)); if (host) void rpc('session.unsaid', { host, session: sid, id }).catch(() => {}) }

  async function takeBack(w: Waiting): Promise<void> {
    if (w.state === 'held') { w.undo?.(); return }
    if (w.state !== 'given' || !await around.cancel!(w, queue.filter(x => x.state === 'given'))) return
    back.push(w)
    if (w.id) forget(w.id)
    const i = queue.indexOf(w)
    if (i >= 0) queue.splice(i, 1)
    draw()
  }

  /** Somebody waits. In the conversation it doesn't stay for long: soon it is read, or it is one of the queue. */
  function put(w: Waiting): void {
    queue.push(w)
    if (!w.up) setTimeout(() => {
      if (!queue.includes(w) || w.up) return
      if (around.queue) turn(w)
      else if (w.state !== 'held') { w.why = [tr('Queued: read when the agent is ready')]; w.el = undefined }
      draw()
    }, SOON)
  }
  const turn = (w: Waiting): void => { if (around.queue && !w.up) { w.up = true; w.el = undefined } }

  /** Draws what waits: in its place in the conversation, or as a row of the queue. */
  function draw(): void {
    const s = sess(sid), host = sharedOn(s)
    let before = list.lastElementChild
    for (const w of queue) {
      if (w.cancel) w.cancel.hidden = w.state === 'going'
      if (w.el) { if (!w.up) before = w.el; continue } // it stands, with its buttons on it
      const why = w.why.length ? h('small', null, ...w.why) : null
      // In the conversation it comes with the reason: before that the message is about to be read.
      w.cancel = w.own && (w.up || why) && (w.state === 'held' ? w.undo : around.cancel && handsBack(s)) ? xbtn(tr('Cancel'), () => void takeBack(w)) : undefined
      if (w.cancel) w.cancel.hidden = w.state === 'going'
      if (w.up) w.el = h('div', { class: 'q-row' + (w.state === 'held' ? ' held' : ''), title: w.text, onclick: (e: Event) => { if (getSelection()?.isCollapsed && !(e.target as Element).closest('button')) (e.currentTarget as Element).classList.toggle('open') } },
        host ? face(host, w.by, person(host, w.by)) : null, w.pictures?.length ? h('span', { class: 'q-pics' }, ...w.pictures) : null, h('span', { class: 'q-text' }, w.text || tr('{n} {n#picture|pictures}', { n: w.pictures?.length ?? 0 })), why, w.cancel)
      else {
        w.el = prompt({ r: 'u', t: w.text, by: w.by }, w, before)
        w.el.classList.add('queued')
        if (why) (w.el.querySelector('.m-say') ?? w.el).append(why, w.cancel ?? '')
        before = w.el
      }
    }
    place(waiting, queue.filter(w => !w.up).map(w => w.el!))
    around.queue?.(queue.filter(w => w.up).map(w => w.el!), queue.some(w => w.up && w.state === 'given'))
  }

  /** An agent at rest with nothing on its prompt keeps no message back: one that it wrote down in other words than it
   *  was sent in would wait here for good. */
  function settled(): boolean {
    const t = terms.get(sid)
    if (!queue.length || !t?.live || t.replaying || !isLive(sid) || isWorking(sid) || !promptEmpty(t)) { restAt = 0; return false }
    restAt ||= Date.now()
    return Date.now() - restAt > SETTLED
  }

  /** Somebody has sent something: it shows at once, not with the next look. */
  const look = () => { readAt = -Infinity; tick() }
  const tick = () => {
    clearTimeout(timer)
    if (!on) return
    const t = performance.now()
    if (settled()) for (const w of queue.filter(w => w.state === 'given' && !w.id)) { queue.splice(queue.indexOf(w), 1); draw() }
    if (!document.hidden && (t - readAt >= RESTING || queue.length || t - (terms.get(sid)?.outAt ?? 0) < MOVED)) { readAt = t; void read() }
    timer = window.setTimeout(tick, EVERY)
  }

  return {
    el,
    start: () => {
      end.back()
      if (!on) { on = true; readAt = -Infinity; tick() }
      onSaid.set(sid, look)
    },
    stop: () => { on = false; clearTimeout(timer); if (onSaid.get(sid) === look) onSaid.delete(sid) },
    sent: (text, pictures, files, undo) => {
      const host = sharedOn(sess(sid)), w: Waiting = { text, by: ws.hosts?.[host ?? '']?.person, own: true, state: 'going', up: !!around.queue && (isWorking(sid) || queue.some(x => x.up)), pictures, files, undo, why: [] }
      let said: string | undefined
      const gone = () => { const i = queue.indexOf(w); if (i >= 0) { queue.splice(i, 1); draw() } }
      put(w)
      draw()
      empty.hidden = true
      end.toEnd()
      return {
        say: (...what) => {
          const held = what.length > 0, words = what.map(x => typeof x === 'string' ? x : x.textContent).join()
          if (held ? words === said : w.state !== 'held') return
          said = held ? words : undefined
          // It is asked over and over: the row stays, for whoever is about to press a button on it.
          const why = w.up && w.el?.querySelector('small')
          if (held && w.state === 'held' && why) return why.replaceChildren(...what)
          w.state = held ? 'held' : 'going'
          w.why = what.filter(Boolean)
          w.el = undefined
          if (held) turn(w)
          draw()
        },
        given: () => { w.state = 'given'; draw() },
        drop: gone,
      }
    },
    foot: (...nodes) => {
      // A question stays the card it was, whatever changes on it: a new one would rise again under the pointer.
      const isAsk = (n?: Node | null): n is Element => n instanceof Element && n.classList.contains('m-ask'), was = now.firstElementChild
      if (isAsk(was) && isAsk(nodes[0])) was.className = nodes[0].className
      setKids(now, nodes, isAsk)
      end.settle()
    },
    at,
    toEnd: end.toEnd,
    back: words => {
      const begins = (t: string) => !!plain(words) && plain(t).startsWith(plain(words))
      if (queue.some(w => w.state === 'given' && begins(w.text))) return 'theirs'
      if (!asked.some(x => begins(x.text))) return
      if (asked.length > 1 || asked[0].el.dataset.by !== 'me') return 'theirs'
      asked.pop()!.el.remove() // it is in the box again
      return 'mine'
    },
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
    case 'SendMessage': return say('chat', tr('Sending a message'), tr('Sent a message'))
    case 'GenerateImage': return say('pencil', tr('Generating an image'), tr('Generated an image'))
    case 'TaskOutput': return say('shell', tr('Checking on a task'), tr('Checked on a task'), '')
    case 'TaskStop': return say('stop', tr('Stopping a task'), tr('Stopped a task'), '')
    case 'AskUserQuestion': return say('people', tr('Asking:'), tr('Asked:'))
    case 'ExitPlanMode': return say('file', tr('Proposing a plan'), tr('Proposed a plan'), '')
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return say('check', tr('Planning'), tr('Updated the tasks'), '')
    default: {
      // A name for a program is spelled out. One in words stays as it is, the names of files in it too.
      const name = tool.includes(' ') ? tool : tool.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' ')
      return say('gear', name, name)
    }
  }
}
