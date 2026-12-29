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
  body: string[]
  options: { n: number; label: string; note: string; checked?: boolean }[]
  /** The option the terminal's cursor is on. */
  at: number
  /** Several questions in a row: each by name, and whether it is answered. */
  steps: { name: string; done: boolean }[]
  /** The key that goes on from a question with several answers: → in Claude, Return in Antigravity. */
  next: string
  /** Its choices have no numbers: the arrows go to one, and Return takes it. */
  arrows?: boolean
}

const RULE = /^\s*[─━]{20,}\s*$/, DASHES = /^\s*[╌┄]{10,}\s*$/
const OPTION = /^\s{0,4}([❯›>]\s+)?(\d{1,2})\.\s+(\[[ xX✔✓]\]\s*)?(\S.*?)\s*$/
/** The line of keys a dialog ends with: without it, numbered lines are only a list. */
const KEYS = /esc to (cancel|reject|exit|go back)|enter to (select|confirm|submit)|↑\/↓/i

export function readMenu(term: Terminal): Menu | null {
  const b = term.buffer.active, lines: string[] = []
  for (let i = b.baseY; i < b.baseY + term.rows; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
  // A dialog stands under the last rule across the screen. Codex draws none: what it wrote before goes on into it.
  let from = lines.length - 1
  while (from >= 0 && !RULE.test(lines[from])) from--
  const block = lines.slice(from + 1)
  const options: Menu['options'] = []
  let at = 0, first = -1, keys = false, next = '\x1b[C'
  for (let i = 0; i < block.length; i++) {
    const line = block[i], m = line.match(OPTION)
    if (m && Number(m[2]) === options.length + 1) {
      if (first < 0) first = i
      options.push({ n: Number(m[2]), label: m[4].replace(/^✓ /, ''), note: '', checked: m[3] ? /[xX✔✓]/.test(m[3]) : undefined })
      if (m[1]) { at = options.length; if (m[1][0] === '>') next = '\r' }
    } else if (options.length) {
      const t = line.trim()
      if (KEYS.test(t)) { keys = true; break }
      if (/^\s{5,}/.test(line) && t && t !== 'Next' && t !== 'Submit') { const o = options[options.length - 1]; o.note = o.note ? `${o.note} ${t}` : t }
    }
  }
  if (!options.length) return plainMenu(block)
  // A tenth choice has no key of its own: such a dialog is answered in the terminal.
  if (options.length < 2 || options.length > 9 || !at || !keys) return null
  if (from < 0) return codexMenu(block.slice(0, first), { options, at, next })

  const above = block.slice(0, first).filter(l => !DASHES.test(l)).map(l => l.trim()).filter(Boolean)
  let head = '', steps: Menu['steps'] = []
  if (above.length && /\bSubmit\b/.test(above[0]) && /^(←\s*)?(Ask\b|[☐☒✔])/.test(above[0])) {
    steps = above.shift()!.split(/\s{2,}/).map(s => s.replace(/^[←☐☒]\s*/, '').trim()).filter(s => s && !/^(Ask|Submit|←|→)$/.test(s))
      .map(s => ({ name: s.replace(/\s*[✔☒]$/, ''), done: /[✔☒]$/.test(s) }))
  } else if (above.length > 1) {
    head = above.shift()!.replace(/^Ask\s*·\s*/, '').replace(/^[☐☒]\s*/, '')
  }
  let title = /^Submit answers/.test(options[0].label) ? 'Send these answers?' : above.pop() ?? ''
  // Antigravity counts its questions in the line that asks them, and ends its heading with a colon.
  const counted = /^(Question \d+\/\d+): (.+)$/.exec(title)
  if (counted) { title = counted[2]; head ||= counted[1].replace(/ 1\/1$/, '') }
  head = head.replace(/:$/, '')
  return { head, title, body: above, options, at, steps, next }
}

/** Antigravity's plainer dialogs, such as whether it may work in a folder: a choice a line, without numbers. */
function plainMenu(block: string[]): Menu | null {
  let end = block.findLastIndex(l => /↑\/↓ Navigate.*enter (confirm|select)/i.test(l))
  if (end < 0) return null
  while (end && !block[end - 1].trim()) end--
  let first = end
  while (first && /^(> | {2})\S/.test(block[first - 1])) first--
  const lines = block.slice(first, end), at = lines.findIndex(l => l[0] === '>') + 1
  if (lines.length < 2 || lines.length > 9 || !at) return null
  const above = block.slice(0, first).map(l => l.trim()).filter(Boolean), ask = above.findLastIndex(l => l.endsWith('?'))
  const title = ask < 0 ? above.pop() ?? '' : above.splice(ask, 1)[0]
  return { head: '', title, body: above, options: lines.map((l, i) => ({ n: i + 1, label: l.slice(2).trim(), note: '' })), at, steps: [], next: '\r', arrows: true }
}

/** The keys that take a choice. */
const keysOf = (m: Menu, n: number): string => (m.arrows ? (n > m.at ? '\x1b[B' : '\x1b[A').repeat(Math.abs(n - m.at)) + '\r' : String(n))

/** Codex asks first and says what about under it. The keys it names behind a choice, and what it says of one in a column
 *  beside it, are no part of the choice. */
function codexMenu(above: string[], m: Pick<Menu, 'options' | 'at' | 'next'>): Menu {
  const lines = above.map(l => l.trim())
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  let ask = lines.findLastIndex(l => /\?$/.test(l) && !/^(Reason|\$)/.test(l))
  if (ask < 0) ask = lines.length - 1
  for (const o of m.options) {
    const [label, ...note] = o.label.replace(/ \((?:[a-z]|esc)\)$/, '').split(/\s{2,}/)
    o.label = label
    if (note.length) o.note = [...note, o.note].filter(Boolean).join(' ')
  }
  return { ...m, head: '', title: lines[ask] ?? '', body: lines.slice(ask + 1).filter(l => l && !/^Environment: local$/.test(l)), steps: [] }
}

export interface Answer {
  /** Presses keys in the terminal. `closes` when the dialog goes with them. */
  press(keys: string, closes: boolean): void
  /** The choice wants words with it: the field below takes them. */
  words(): void
}

const FREE = /^type something|tell claude|^other\b|^write-in/i

export const takesWords = (m: Menu): boolean => FREE.test(m.options[m.at - 1]?.label ?? '')

/** Whether two readings are of one dialog: what it asks and offers, whatever is ticked or under the cursor. */
export function sameMenu(a: Menu | null, b: Menu | null): boolean {
  const said = (m: Menu) => JSON.stringify([m.head, m.title, m.body, m.options.map(o => [o.n, o.label])])
  return !!a && !!b && said(a) === said(b)
}

/** The dialog as a card with a button a choice. With no \`answer\`, it is somebody else's to give; \`sent\`,
 *  it was answered and waits for the terminal to move on. */
export function menuCard(m: Menu, answer?: Answer, sent = false): HTMLElement {
  const multi = m.options.some(o => o.checked !== undefined)
  const option = (o: Menu['options'][number]) => {
    const free = FREE.test(o.label)
    return h('button', {
      class: ['m-option', o.checked ? 'on' : '', /^no\b|^cancel/i.test(o.label) ? 'no' : ''].filter(Boolean).join(' '),
      disabled: !answer,
      onclick: () => {
        // A tick leaves the dialog open, and so does a choice that wants words with it.
        answer!.press(keysOf(m, o.n), !multi && !free)
        if (free) answer!.words()
      },
    },
      h('i', { class: multi && !free ? 'box' : 'num' }, multi && !free ? (o.checked ? icon('check') : null) : String(o.n)),
      h('span', null, h('b', null, o.label), o.note ? h('small', null, o.note) : null))
  }
  return h('div', { class: sent ? 'm-ask sent' : 'm-ask' },
    m.steps.length > 1 ? h('div', { class: 'm-steps-bar' }, ...m.steps.map(s => h('span', { class: s.done ? 'done' : '' }, s.done ? icon('check') : null, s.name))) : null,
    m.head ? h('small', { class: 'm-ask-head' }, m.head) : null,
    ...m.body.map(line => h('p', null, line)),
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
  constructor(private readonly sid: string, private readonly type: (keys: string) => boolean, private readonly watch: () => void) {}

  look(): void {
    const t = terms.get(this.sid)
    this.menu = t && isLive(this.sid) && t.live && !t.replaying ? readMenu(t.term) : null
  }

  waits(): boolean { return !!this.pressed && sameMenu(this.menu, this.pressed.menu) && Date.now() - this.pressed.at < 3000 }

  /** Whether the agent says it waits for an answer, which it may do in a dialog that can't be read off the screen. */
  unread(): boolean {
    const s = sess(this.sid), r = rt(this.sid)
    return !!s && !this.menu && (!!(r.attn && !r.attn.acked && r.attn.kind !== 'failed' && mine(s)) || r.agent === 'needs')
  }

  /** A choice of the card: its keys go to the dialog the card shows, and to no other. The card says what the
   *  screen held a moment ago; answered since, by somebody else, the same keys would answer what the agent asks
   *  next, unseen. `closes` when the dialog goes with them. */
  press = (keys: string, closes: boolean): void => {
    const shown = this.menu
    this.watch()
    if (!shown || !sameMenu(this.menu, shown)) { toast(tr('The terminal has moved on. Look again.')); return }
    if (this.waits() || !this.type(keys) || !closes) return
    this.pressed = { menu: shown, at: Date.now() }
    this.watch()
  }
}
