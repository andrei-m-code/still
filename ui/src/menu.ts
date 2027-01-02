// A dialog an agent's terminal holds open (a permission, a question, a plan to approve), read off the screen so
// a conversation can offer its choices as buttons. A button sends the key a person would press.

import { type Terminal } from '@xterm/xterm'
import { h, icon, toast } from './ui'
import { isLive, mine, rt, sess } from './store'
import { terms } from './term'
import { tr } from './words'

export interface Menu {
  /** What kind of thing it is, as its own heading says: "Database", "Bash command". */
  head: string
  /** The question itself. */
  title: string
  body: Said[]
  options: { n: number; label: string; note: string; checked?: boolean }[]
  /** The option the terminal's cursor is on. */
  at: number
  /** Several questions in a row: each by name, and whether it is answered. */
  steps: { name: string; done: boolean }[]
  /** The key that goes on from a question with several answers: → in Claude, Return in Antigravity. */
  next: string
  /** The keys that take each choice, where that isn't its number. */
  keys?: string[]
  /** Antigravity asks for a subagent in a block over its prompt, which goes on taking messages, and in full in a
   *  view of its own. A key approves from the block; to deny, the view has to be opened. */
  place?: 'block' | 'view'
}

/** What a dialog says before it asks: words, or a command or a change as it is. */
interface Said { t: string; code?: boolean }

const RULE = /^\s*[─━]{20,}\s*$/, DASHES = /^\s*[╌┄]{10,}\s*$/
const OPTION = /^\s{0,4}([❯›>]\s+)?(\d{1,2})\.\s+(\[[ xX✔✓]\]\s*)?(\S.*?)\s*$/
/** The line of keys a dialog ends with: without it, numbered lines are only a list. */
const KEYS = /\besc (to )?(cancel|reject|exit|go back|back|skip)|\benter (to )?(select|confirm|submit|continue)|↑\/↓/i
/** A key and what it does, said beside what a dialog is about. */
const HINT = /(^|\s+)(ctrl|alt|shift)\+\S+ .*$/

/** Whether `next` stands on a line of its own only because it had no room behind `line`. */
const broken = (line: string, next: string, cols: number) => line.length + 1 + next.split(' ')[0].length > cols - 6
const joined = (a: string, b: string) => (a.endsWith('/') ? a + b : `${a} ${b}`)

export function readMenu(term: Terminal, kind: string): Menu | null {
  const b = term.buffer.active, lines: string[] = []
  for (let i = b.baseY; i < b.baseY + term.rows; i++) lines.push(b.getLine(i)?.translateToString(true).trimEnd() ?? '')
  return menuIn(lines, kind, term.cols)
}

/** The same, of a screen's lines (`scripts/check-menus.mjs` has some of each agent's). */
export const menuIn = (lines: string[], kind: string, cols: number): Menu | null =>
  dialog(lines, kind, cols) ?? (kind === 'agy' ? blockMenu(lines) ?? viewMenu(lines) : null)

/** The keys that say yes, where an agent asks whether it may work in a folder at all. */
export function trustKeys(m: Menu | null): string | undefined {
  const n = m && /^(Trust this folder|Do you trust the contents of this \w+)\?/.test(m.title) ? m.options.findIndex(o => /^(Yes, I trust this folder|Trust and continue)$/.test(o.label)) : -1
  return n < 0 ? undefined : m!.keys?.[n] ?? String(n + 1)
}

/** Whether these keys say no to what Claude wants to do, or leave its question: either ends its turn. */
export function declines(term: Terminal, keys: string): boolean {
  const m = readMenu(term, 'claude'), n = keys === '\r' ? m?.at : Number(keys)
  return !!m && (keys === '\x1b' || (n === m.options.length && /^No\b/.test(m.options[n - 1].label)))
}

function dialog(lines: string[], kind: string, cols: number): Menu | null {
  // A dialog stands under the last rule across the screen. Codex draws none: what it wrote before goes on into it.
  const codex = kind === 'codex', block = codex ? lines : lines.slice(lines.findLastIndex(l => RULE.test(l)) + 1)
  let options: Menu['options'] = []
  let at = 0, first = -1, keys = false, next = '\x1b[C', column = 0
  for (let i = 0; i < block.length; i++) {
    const line = block[i], m = line.match(OPTION), n = Number(m?.[2])
    if (m && (n === 1 || n === options.length + 1)) {
      if (n === 1) { options = []; at = 0; first = i } // what looked like choices before was a list
      // Codex says more of a choice in a column beside it, and behind it the key that takes it.
      const [label, ...note] = codex ? m[4].split(/\s{2,}/) : [m[4].replace(/^✓ /, '')]
      options.push({ n, label, note: note.join(' '), checked: m[3] ? /[xX✔✓]/.test(m[3]) : undefined })
      column = line.indexOf(m[4])
      if (m[1]) { at = n; if (m[1][0] === '>') next = '\r' }
    } else if (options.length) {
      const t = line.trim(), o = options[options.length - 1], from = line.search(/\S/)
      if (KEYS.test(t)) { keys = true; break }
      if (t && !o.note && (from === column || (kind === 'agy' && !from)) && broken(block[i - 1], t, cols)) o.label = joined(o.label, t)
      else if (from >= 5 && t !== 'Next' && t !== 'Submit') o.note = o.note ? joined(o.note, t) : t
    }
  }
  if (!options.length) return plainMenu(block, cols)
  // A tenth choice has no key of its own: such a dialog is answered in the terminal.
  if (options.length < 2 || options.length > 9 || !at || !keys) return null
  if (codex) for (const o of options) o.label = o.label.replace(/ \((?:[a-z]|esc)\)$/, '')

  const above = block.slice(0, first)
  let head = '', steps: Menu['steps'] = []
  const top = above.findIndex(l => l.trim()), names = above[top]?.trim() ?? ''
  if (/\bSubmit\b/.test(names) && /^(←\s*)?(Ask\b|[☐☒✔])/.test(names)) {
    above.splice(0, top + 1)
    steps = names.split(/\s{2,}/).map(s => s.replace(/^[←☐☒]\s*/, '').trim()).filter(s => s && !/^(Ask|Submit|←|→)$/.test(s))
      .map(s => ({ name: s.replace(/\s*[✔☒]$/, ''), done: /[✔☒]$/.test(s) }))
  }
  let body = said(above, kind, cols), title = ''
  if (codex) {
    // It asks first and says what about under it. What it wrote before stands over both.
    let ask = body.findLastIndex(p => !p.code && p.t.endsWith('?') && !p.t.startsWith('Reason: '))
    if (ask < 0) ask = body.length - 1
    const [, asked, more] = /^(.+?\?) (.+)$/.exec(body[ask]?.t ?? '') ?? [, body[ask]?.t ?? ''] // or in the same breath
    title = asked!
    body = [...(more ? [{ t: more }] : []), ...body.slice(ask + 1)].filter(p => p.t !== 'Environment: local').map(p => ({ ...p, t: p.t.replace(/^Reason: /, '') }))
  } else {
    // Antigravity says first why it asks, when it does.
    const why = body[0]?.t.startsWith('Reason: ') ? body.shift()!.t.slice(8) : ''
    if (body.length > 1 && !steps.length && !body[0].code) head = body.shift()!.t.replace(/^Ask\s*·\s*/, '').replace(/^[☐☒]\s*/, '')
    if (/^Submit answers/.test(options[0].label)) title = 'Send these answers?'
    else if (body.length && !body[body.length - 1].code) title = body.pop()!.t
    if (why) body.unshift({ t: why })
  }
  // Antigravity counts its questions in the line that asks them, and ends its heading with a colon.
  const counted = /^(Question \d+\/\d+): (.+)$/.exec(title)
  if (counted) { title = counted[2]; head ||= counted[1].replace(/ 1\/1$/, '') }
  return { head: head.replace(/:$/, '').replace(/^\/.*?([^/]+\/[^/]+)$/, '$1'), title, body, options, at, steps, next }
}

/** Lines of a dialog as they were before the terminal's width broke them, commands and changes apart from words.
 *  Claude puts those between dashed lines, Antigravity indents them, and Codex starts one with a dollar sign. */
function said(lines: string[], kind: string, cols: number): Said[] {
  const out: Said[] = []
  let before = '', within = lines.filter(l => DASHES.test(l)).length % 2 > 0 // its first dashes are above the screen
  for (const l of lines) {
    if (DASHES.test(l)) { within = !within; before = ''; continue }
    const last = out[out.length - 1], code = kind === 'codex' ? /^\s*\$ /.test(l) || (!!before && !!last?.code) : kind === 'agy' ? /^ {2}/.test(l) : within
    const line = code && !/^\s*(ctrl|alt|shift)\+/.test(l) ? l : l.replace(HINT, ''), t = line.trim()
    if (!t) { before = ''; continue }
    if (before && broken(before, t, cols)) last.t = joined(last.t, t)
    else if (code && last?.code) last.t += '\n' + line
    else out.push({ t: code ? line : t, ...(code && { code }) })
    before = line.trimEnd()
  }
  for (const p of out) if (p.code) {
    const rows = p.t.split('\n'), indent = Math.min(...rows.map(r => r.search(/\S/)))
    p.t = rows.map(r => r.slice(indent)).join('\n')
  }
  return out
}

/** The plainer dialogs, such as whether an agent may work in a folder: a choice a line, without numbers. The arrows go
 *  to one, and Return takes it, or Space ticks it, with a line under them that goes on. Antigravity marks the line it is
 *  on with >, Claude with ❯. */
function plainMenu(block: string[], cols: number): Menu | null {
  let end = block.findLastIndex(l => /↑\/↓ Navigate.*enter (confirm|select)|^\s*(enter to confirm|space to select)\b.*\besc\b/i.test(l))
  if (end < 0) return null
  while (end && !block[end - 1].trim()) end--
  const on = block.slice(0, end).findLastIndex(l => /^ {0,3}[>❯] +\S/.test(l)), from = on < 0 ? 0 : block[on].search(/\S/)
  let first = end
  while (first && /^[>❯ ] {1,4}\S/.test(block[first - 1].slice(from)) && !block[first - 1].slice(0, from).trim()) first--
  const lines = block.slice(first, end).map(l => l.slice(from + 1).trim()), at = on - first + 1
  if (lines.length < 2 || lines.length > 9 || at < 1) return null
  const go = (n: number, key: string) => (n > at ? '\x1b[B' : '\x1b[A').repeat(Math.abs(n - at)) + key
  const ticks = lines.map(l => /^\[([ xX✔✓])\]\s*(.+)$/.exec(l)), multi = ticks.some(Boolean)
  if (multi && (ticks[lines.length - 1] || !ticks.slice(0, -1).every(Boolean))) return null
  const options = multi ? ticks.slice(0, -1).map((m, i) => ({ n: i + 1, label: m![2], note: '', checked: m![1] !== ' ' })) : lines.map((label, i) => ({ n: i + 1, label, note: '' }))

  // Where it is narrow, Claude has a bar beside a long path, and breaks it wherever the line ends.
  const above: string[] = []
  let full = false
  block.slice(0, first).forEach((l, i) => {
    const t = /^\s*│ (.*)$/.exec(l)?.[1]
    if (t !== undefined && /^\s*│ /.test(block[i - 1] ?? '')) above[above.length - 1] += (full ? '' : ' ') + t
    else above.push(t ?? l)
    full = l.length >= cols - 2
  })
  const body = said(above, '', cols), ask = body.findLastIndex(p => p.t.endsWith('?'))
  const title = ask < 0 ? '' : body.splice(ask, 1)[0].t, head = ask < 0 ? body.shift()?.t ?? '' : ''
  return { head, title, body, options, at, steps: [], next: go(lines.length, '\r'), keys: options.map(o => go(o.n, multi ? ' ' : '\r')) }
}

/** What a tool of a subagent's is called, in words: McpChromeDevtoolsNewPage. */
const toolName = (s: string) => s.replace(/^Mcp(?=[A-Z])/, '').replace(/([a-z\d])(?=[A-Z])/g, '$1 ')
const forSubagent = (who: string, tool: string, what: string[], rest: Pick<Menu, 'keys' | 'place' | 'at'>): Menu => ({
  head: who.replace(/^[\w-]+: /, ''), title: `Needs approval for ${toolName(tool)}`, body: what.length ? [{ t: what.join('\n'), code: true }] : [],
  options: ['Yes, approve', 'No, deny'].map((label, i) => ({ n: i + 1, label, note: '' })), steps: [], next: '\r', ...rest,
})

/** The block by which a subagent asks, with a bar down its side: who wants what, a rule, what exactly, the keys. */
function blockMenu(lines: string[]): Menu | null {
  const end = lines.findLastIndex(l => /^\s*┃.*\S+ approve\b.*\S+ manage\b/.test(l))
  let from = end
  while (from > 0 && /^\s*┃/.test(lines[from - 1])) from--
  const block = lines.slice(from, end + 1).map(l => l.replace(/^\s*┃ ?/, '')), rule = block.findLastIndex(l => RULE.test(l))
  if (end < 0 || rule < 1) return null
  let top = rule
  while (top && block[top - 1].trim()) top--
  const who = /^(.+) needs approval for (\S+)$/.exec(block.slice(top, rule).map(l => l.trim()).join(' '))
  const key = (does: string) => {
    const [, mod, k] = new RegExp(`(ctrl|alt)\\+([a-z]) ${does}`).exec(block[block.length - 1]) ?? []
    return k && (mod === 'alt' ? '\x1b' + k : String.fromCharCode(k.charCodeAt(0) - 96))
  }
  const keys = [key('approve'), key('manage')]
  return who && keys[0] && keys[1] ? forSubagent(who[1], who[2], block.slice(rule + 1, -1).map(l => l.trim()).filter(Boolean), { keys: keys as string[], place: 'block', at: 1 }) : null
}

const VIEW = /^\s*Trajectory — (.+?)(?: \(\d+ steps?\))?$/
/** The view of a subagent that waits, with the request under the cursor and its two choices. */
function viewMenu(lines: string[]): Menu | null {
  const who = lines.map(l => VIEW.exec(l)?.[1]).find(Boolean), end = lines.findIndex(l => /^\s+(> )?2\. No, deny$/.test(l))
  const from = lines.slice(0, Math.max(end, 0)).findLastIndex(l => /^\s+> \D/.test(l))
  if (!who || from < 0) return null
  return forSubagent(who, lines[from].trim().slice(2), lines.slice(from + 1, end - 1).map(l => l.trim()).filter(Boolean), { place: 'view', at: /> 2/.test(lines[end]) ? 2 : 1 })
}

export interface Answer {
  /** Presses keys in the terminal. `closes` when the dialog goes with them, `n` the choice they take. */
  press(keys: string, closes: boolean, n?: number): void
  /** The choice wants words with it: the field below takes them. */
  words(): void
}

const FREE = /^type something|tell claude|^other\b|^write-in/i
/** A no that ends the turn and leaves the prompt to say what instead. */
const INSTEAD = /what to do differently$/i

export const takesWords = (m: Menu): boolean => !m.keys && FREE.test(m.options[m.at - 1]?.label ?? '')

/** Whether two readings are of one dialog: what it asks and offers, whatever is ticked or under the cursor. */
export function sameMenu(a: Menu | null, b: Menu | null): boolean {
  const said = (m: Menu) => JSON.stringify([m.head, m.title, m.body, m.options.map(o => [o.n, o.label])])
  return !!a && !!b && said(a) === said(b)
}

const same = (a: Menu | null, b: Menu | null): boolean => a === b || sameMenu(a, b)

/** A command as it is; of a change, whose every line has its number, what goes and what comes in their colors. */
function code(t: string): (Node | string)[] {
  const rows = t.split('\n').map(r => ({ r, m: /^\s*\d+\s*(?:([-+])|\s|$)/.exec(r) }))
  return rows.every(x => x.m) ? rows.map(({ r, m }) => h('span', { class: m![1] === '+' ? 'add' : m![1] === '-' ? 'del' : '' }, r)) : [t]
}

/** Whether a subagent's view asks what its block did. */
const about = (view: Menu, block: Menu): boolean => {
  const bare = (m: Menu) => m.body.map(p => p.t).join('').replace(/\s+/g, '')
  return view.head === block.head && bare(view).includes(bare(block))
}

/** The dialog as a card with a button a choice. With no \`answer\`, it is somebody else's to give; \`sent\`,
 *  it was answered and waits for the terminal to move on. */
export function menuCard(m: Menu, answer?: Answer, sent = false): HTMLElement {
  const multi = m.options.some(o => o.checked !== undefined)
  const option = (o: Menu['options'][number]) => {
    const free = !m.keys && FREE.test(o.label)
    return h('button', {
      class: ['m-option', o.checked ? 'on' : '', /^no\b|^cancel/i.test(o.label) ? 'no' : ''].filter(Boolean).join(' '),
      disabled: !answer,
      onclick: () => {
        // A tick leaves the dialog open, and so does a choice that wants words with it.
        answer!.press(String(o.n), !multi && !free, o.n)
        if (free || INSTEAD.test(o.label)) answer!.words()
      },
    },
      h('i', { class: multi && !free ? 'box' : 'num' }, multi && !free ? (o.checked ? icon('check') : null) : String(o.n)),
      h('span', null, h('b', null, o.label), o.note ? h('small', null, o.note) : null))
  }
  return h('div', { class: sent ? 'm-ask sent' : 'm-ask' },
    m.steps.length > 1 ? h('div', { class: 'm-steps-bar' }, ...m.steps.map(s => h('span', { class: s.done ? 'done' : '' }, s.done ? icon('check') : null, s.name))) : null,
    m.head ? h('small', { class: 'm-ask-head' }, m.head) : null,
    ...m.body.map(p => (p.code ? h('pre', null, ...code(p.t)) : h('p', null, p.t))),
    m.title ? h('b', null, m.title) : null,
    ...m.options.map(option),
    !answer ? null : h('div', { class: 'm-ask-foot' },
      m.options.some(o => /^(no\b|cancel)/i.test(o.label)) ? null : h('button', { onclick: () => answer.press('\x1b', true) }, tr('Cancel')),
      multi ? h('button', { class: 'm-next', onclick: () => answer.press(m.next, true) }, tr('Continue')) : null))
}

/** The dialog a session's terminal holds open, looked at again and again, and answered once from its card.
 *  `type` presses keys in the terminal, and says whether they went; `watch` looks and draws anew. */
export class Asking {
  menu: Menu | null = null
  /** What was answered from the card, and when: the card waits until the terminal has moved on, or for a few
   *  seconds with the dialog still there, when the key didn't take. */
  private pressed: { menu: Menu; at: number } | null = null
  /** A choice for a subagent that is taken in its view: opened for it, and left again after. */
  private going: { menu: Menu; n: number; at: number; taken: boolean } | null = null
  private soon = 0
  /** What the screen says this moment, and since when it has said other than the card. */
  private read: Menu | null = null
  private other: { menu: Menu | null; at: number } | null = null
  constructor(private readonly sid: string, private readonly type: (keys: string) => boolean, private readonly watch: () => void) {}

  look(): void {
    const t = terms.get(this.sid)
    const there = !!t && isLive(this.sid) && t.live && !t.replaying
    this.read = there ? readMenu(t.term, sess(this.sid)?.kind ?? '') : null
    // An agent may be in the middle of drawing: a card goes, or says something else, once the screen has said so twice.
    if (there && this.menu && !this.going && !this.waits() && !same(this.menu, this.read)) {
      if (!this.other || !same(this.other.menu, this.read)) this.other = { menu: this.read, at: Date.now() }
      if (Date.now() - this.other.at < 150) { clearTimeout(this.soon); this.soon = window.setTimeout(this.watch, 160); return }
    }
    this.other = null
    this.menu = this.read
    const g = this.going, b = t?.term.buffer.active
    if (!g || !b) return
    let inside = false
    for (let i = b.baseY; i < b.baseY + t.term.rows; i++) inside ||= VIEW.test(b.getLine(i)?.translateToString(true) ?? '')
    if (!g.taken) { if (this.menu?.place === 'view' && about(this.menu, g.menu)) g.taken = this.type(String(g.n)) }
    else if (!inside || (!this.menu && this.type('\x1b'))) this.going = null
    // Not as expected: what stands there is asked anew.
    if (Date.now() - g.at > 4000) this.going = null
    clearTimeout(this.soon)
    if (this.going) { this.menu = g.menu; this.soon = window.setTimeout(this.watch, 120) }
  }

  /** The dialog that holds the agent's prompt. A subagent's block only stands over it. */
  get holds(): Menu | null { return this.menu?.place === 'block' ? null : this.menu }

  waits(): boolean { return !!this.going || !!this.pressed && sameMenu(this.menu, this.pressed.menu) && Date.now() - this.pressed.at < 3000 }

  /** Whether the agent says it waits for an answer, which it may do in a dialog that can't be read off the screen. */
  unread(): boolean {
    const s = sess(this.sid), r = rt(this.sid)
    return !!s && !this.menu && (!!(r.attn && !r.attn.acked && r.attn.kind !== 'failed' && mine(s)) || r.agent === 'needs')
  }

  /** A choice of the card: its keys go to the dialog the card shows, and to no other. The card says what the
   *  screen held a moment ago; answered since, by somebody else, the same keys would answer what the agent asks
   *  next, unseen. `closes` when the dialog goes with them. */
  press = (keys: string, closes: boolean, n = 0): void => {
    const shown = this.menu
    this.watch()
    const m = this.menu
    if (!shown || !m || !sameMenu(m, shown) || !this.going && !sameMenu(m, this.read)) { toast(tr('The terminal has moved on. Look again.')); return }
    // The keys of a choice are those that take it now: a card that looks the same stays as it was drawn.
    if (this.waits() || !this.type(n ? m.keys?.[n - 1] ?? keys : keys === '\x1b' ? keys : m.next) || !closes) return
    this.pressed = { menu: m, at: Date.now() }
    if (m.place === 'view' || (m.place && n === 2)) this.going = { menu: m, n, at: Date.now(), taken: m.place === 'view' }
    this.watch()
  }
}
