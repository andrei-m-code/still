// A chat with Spotlight as it shows, on a desktop and on a phone: what was asked, what is being done about it, a card for
// what has to be agreed to, and the answer.

import { answer, isAsking, undoOf, waits } from './ask'
import { hear, locale } from './lang'
import { markdown } from './markdown'
import { calm, pop } from './motion'
import { type AskChat, type AskStep, type AskTurn, ws } from './store'
import { h, icon, setKids } from './ui'
import { SESSION, WEEK, usageRow } from './usage'
import { tr } from './words'

/** Each agent's limits, as its details have them. */
function limits(): HTMLElement {
  const now = Date.now(), one = (glyph: string, name: string, u?: { session?: { pct: number; resets: number }; week?: { pct: number; resets: number } }) =>
    u?.session || u?.week ? h('div', { class: 'sp-limit' }, h('div', { class: 'sp-limit-h' }, icon(glyph), name), u.session ? usageRow(tr('Session'), u.session, now, SESSION) : null, u.week ? usageRow(tr('Week'), u.week, now, WEEK) : null) : null
  const all = [one('agent', 'Claude', ws.usage), one('codex', 'Codex', ws.codexUsage), one('agy', 'Antigravity', ws.agyUsage?.gemini ?? ws.agyUsage?.other)].filter(x => !!x)
  return h('div', { class: 'sp-limits' }, ...(all.length ? all : [h('small', null, tr('No limits are known yet.'))]))
}

function step(s: AskStep): HTMLElement | null {
  if (!s.says && !s.why) return null
  const undo = s.state === 'done' ? undoOf(s) : undefined
  return h('div', { class: `sp-step ${s.state}` }, h('i', { class: s.state === 'run' ? 'spinner' : 'sp-mark' }, s.state === 'done' ? icon('check') : s.state === 'failed' ? icon('close') : null),
    h('span', null, s.says || tr('That can’t be done'), s.why && s.why !== 'undone' ? h('small', null, hear(s.why)) : s.why === 'undone' ? h('small', null, tr('Undone')) : s.state === 'left' ? h('small', null, tr('Not done')) : null),
    undo ? h('button', { class: 'btn', onclick: undo }, tr('Undo')) : null)
}

function turn(c: AskChat, t: AskTurn, again: (q: string) => void): HTMLElement {
  const busy = !t.done && isAsking(c), card = busy ? waits(c) : undefined, steps = t.steps.filter(s => s.state !== 'wait' || !card).map(step).filter(x => !!x)
  return h('div', { class: 'sp-turn', 'data-at': t.at },
    h('div', { class: 'sp-q' }, t.q),
    steps.length ? h('div', { class: 'sp-steps' }, ...steps) : null,
    t.steps.some(s => s.show === 'usage') ? limits() : null,
    t.say ? h('div', { class: 'sp-a m-reply', 'data-key': `${t.at}` }, ...markdown(t.say)) : null,
    card ? h('div', { class: 'sp-card', 'data-key': `${t.at}:${card.since}` },
      ...card.all.map(a => h('div', { class: 'sp-want' }, h('b', null, a.title), a.quote ? h('blockquote', null, a.quote) : null,
        a.lines?.length ? h('ul', null, ...a.lines.slice(0, 12).map(l => h('li', null, l)), a.lines.length > 12 ? h('li', null, tr('and {n} more', { n: a.lines.length - 12 })) : null) : null)),
      h('div', { class: 'sp-yes' }, h('button', { class: 'btn', onclick: () => answer(c, false) }, tr('Cancel')),
        h('button', { class: 'btn primary', onclick: () => answer(c, true) }, card.all.length > 1 ? tr('Do All') : card.all[0].ok))) : null,
    busy && !card && !t.steps.some(s => s.state === 'run') ? h('div', { class: 'sp-step run' }, h('i', { class: 'spinner' }), h('span', null, tr('Thinking…'))) : null,
    t.error ? h('div', { class: 'sp-step failed' }, h('i', { class: 'sp-mark' }, icon('close')), h('span', null, hear(t.error)), h('button', { class: 'btn', onclick: () => again(t.q) }, tr('Try Again'))) : null,
    t.done && !t.say && !t.error && !t.steps.length ? h('div', { class: 'sp-step left' }, h('i', { class: 'sp-mark' }), h('span', null, tr('Stopped'))) : null)
}

/** Draws a chat into `el`, again and again: what is the same stays as it is, and what is new comes in. */
export function chatView(el: HTMLElement, again: (q: string) => void): { draw(c: AskChat): void } {
  let of = ''
  const there = new Set<string>()
  return {
    draw(c) {
      const first = of !== c.id, end = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      if (first) { of = c.id; there.clear(); el.replaceChildren() }
      el.lang = locale() ?? ''
      setKids(el, c.turns.map(t => turn(c, t, again)), n => n.matches('.sp-turn, .sp-steps') )
      // What has just come: an answer line by line, a card as one, a check with a small pop.
      for (const x of el.querySelectorAll<HTMLElement>('[data-key]')) {
        const key = x.dataset.key!
        if (there.has(key)) continue
        there.add(key)
        if (first || calm()) continue
        const parts = x.matches('.sp-a') ? [...x.children] : [x]
        parts.forEach((p, i) => p.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: Math.min(i, 8) * 45, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' }))
      }
      el.querySelectorAll('.sp-step.done').forEach((x, i) => {
        const key = `${x.closest<HTMLElement>('.sp-turn')!.dataset.at}:done:${i}`
        if (there.has(key)) return
        there.add(key)
        if (!first) pop(x.querySelector('svg'))
      })
      if (first || end) el.scrollTop = el.scrollHeight
    },
  }
}
