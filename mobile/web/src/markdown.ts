// Markdown as far as an agent's replies use it, built as nodes: nothing of the text is ever read as HTML.

import { rpc } from '../../../ui/src/bridge'
import { h, icon, toast } from '../../../ui/src/ui'
import { tr } from './words'

const TOKEN = /`([^`\n]+)`|\*\*([^\n]+?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>()"'`]*[^\s<>()"'`.,;:!?])/g

/** A block of code under its language, with a button that copies it whole. */
const block = (lang: string, code: string) => h('div', { class: 'm-code' },
  h('div', null, h('span', null, lang || 'code'), h('button', { onclick: () => void navigator.clipboard.writeText(code).then(() => toast(tr('Copied'))) }, tr('Copy'))),
  h('pre', null, code))

/** A line of a checklist: to do, under way, or done. The status is a conversation's own word, and only one of
 *  those three becomes a class. */
export const task = (status: string, words: (Node | string)[], attrs: Record<string, string> = {}): HTMLElement =>
  h('div', { class: /^(pending|in_progress|completed)$/.test(status) ? `m-task ${status}` : 'm-task', ...attrs }, h('i', null, status === 'completed' ? icon('check') : null), h('p', null, ...words))

const link = (url: string, label: string) => h('a', { onclick: () => void rpc('open.url', { url }) }, label)

function inline(s: string): (Node | string)[] {
  const out: (Node | string)[] = []
  let at = 0
  for (const m of s.matchAll(TOKEN)) {
    out.push(s.slice(at, m.index))
    at = m.index + m[0].length
    if (m[1] !== undefined) out.push(h('code', null, m[1]))
    else if (m[2] !== undefined) out.push(h('strong', null, ...inline(m[2])))
    else if (m[3] !== undefined) out.push(link(m[4], m[3]))
    else out.push(link(m[5], m[5]))
  }
  out.push(s.slice(at))
  return out
}

const FENCE = /^\s*(```|~~~)/, HEAD = /^(#{1,6})\s+(.*)/, ITEM = /^(\s*)([-*•]|\d{1,3}[.)])\s+(.*)/
const CHECK = /^\[([ xX~-])\]\s+(.*)/
const QUOTE = /^>\s?(.*)/, ROW = /^\s*\|(.*)\|\s*$/, RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const starts = (l: string) => FENCE.test(l) || HEAD.test(l) || ITEM.test(l) || QUOTE.test(l) || ROW.test(l) || RULE.test(l)
const cells = (l: string) => l.match(ROW)![1].split('|').map(c => c.trim())

export function markdown(text: string): Node[] {
  const lines = text.replace(/\r/g, '').split('\n'), out: Node[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    let m: RegExpMatchArray | null
    if (!line.trim()) i++
    else if ((m = line.match(FENCE))) {
      const code: string[] = [], lang = line.trim().slice(m[1].length).trim().split(/\s+/)[0]
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) code.push(lines[i])
      i++
      out.push(block(lang, code.join('\n')))
    } else if ((m = line.match(HEAD))) {
      out.push(h(m[1].length < 3 ? 'h3' : 'h4', null, ...inline(m[2])))
      i++
    } else if (RULE.test(line)) {
      out.push(h('hr'))
      i++
    } else if (ROW.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line), rows: string[][] = []
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) rows.push(cells(lines[i]))
      out.push(h('div', { class: 'm-table' }, h('table', null,
        h('thead', null, h('tr', null, head.map(c => h('th', null, ...inline(c))))),
        h('tbody', null, rows.map(r => h('tr', null, r.map(c => h('td', null, ...inline(c)))))))))
    } else if ((m = line.match(ITEM))) {
      const text = [m[3]] // a list item, with the lines that hang under it
      for (i++; i < lines.length && /^\s+\S/.test(lines[i]) && !ITEM.test(lines[i]) && !FENCE.test(lines[i]); i++) text.push(lines[i].trim())
      const depth = { style: `--depth:${Math.min(3, m[1].length >> 1)}` }, check = text[0].match(CHECK)
      if (check) {
        text[0] = check[2]
        out.push(task(/x/i.test(check[1]) ? 'completed' : check[1] === ' ' ? 'pending' : 'in_progress', inline(text.join(' ')), depth))
      } else out.push(h('div', { class: 'm-li', ...depth }, h('span', null, /\d/.test(m[2]) ? m[2] : '•'), h('p', null, ...inline(text.join(' ')))))
    } else if (QUOTE.test(line)) {
      const text: string[] = []
      for (; i < lines.length && (m = lines[i].match(QUOTE)); i++) text.push(m[1])
      out.push(h('blockquote', null, ...inline(text.join('\n'))))
    } else {
      const text = [line]
      for (i++; i < lines.length && lines[i].trim() && !starts(lines[i]); i++) text.push(lines[i])
      out.push(h('p', null, ...inline(text.join('\n'))))
    }
  }
  return out
}
