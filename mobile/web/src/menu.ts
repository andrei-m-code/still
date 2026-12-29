// A dialog an agent's terminal holds open (a permission, a question, a plan to approve), read off the screen so
// a phone can offer its choices as buttons. A button sends the key a person would press.

import { type Terminal } from '@xterm/xterm'
import { h, icon } from '../../../ui/src/ui'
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
}

const RULE = /^\s*[─━]{20,}\s*$/, DASHES = /^\s*[╌┄]{10,}\s*$/
const OPTION = /^\s{0,4}([❯›>]\s+)?(\d{1,2})\.\s+(\[[ xX✔✓]\]\s*)?(\S.*?)\s*$/
/** The line of keys a dialog ends with: without it, numbered lines are only a list. */
const KEYS = /esc to (cancel|reject|exit|go back)|enter to (select|confirm|submit)|↑\/↓/i

export function readMenu(term: Terminal): Menu | null {
  const b = term.buffer.active, lines: string[] = []
  for (let i = b.baseY; i < b.baseY + term.rows; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
  // A dialog stands under the last rule across the screen.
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
  // A tenth choice has no key of its own: such a dialog is answered in the terminal.
  if (options.length < 2 || options.length > 9 || !at || !keys) return null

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
        answer!.press(String(o.n), !multi && !free)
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
