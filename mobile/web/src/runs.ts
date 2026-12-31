// What an agent's session has running behind it: a line under its title, and the list that the line leads to.

import { type BgTask, type Session, agentName, isAgent, sess } from '../../../ui/src/store'
import { locale } from '../../../ui/src/lang'
import { inOrder, makerOf, nowOf, outputOf, talkOf, talks, whyNot } from '../../../ui/src/tasks'
import { h, icon, kindIcon, popup, setKids, toast } from '../../../ui/src/ui'
import { docScreen } from './files'
import { type Screen, bar, hold, push, screen } from './nav'
import { tr } from './words'

const mark = (s: Session, t: BgTask): string => { const by = makerOf(s, t); return by ? kindIcon(by) : 'shell' }

/** The line: whose they are, and the name of the one there is or how many. */
export function runsLine(s: Session): Node[] {
  const all = isAgent(s.kind) ? inOrder(s) : []
  if (!all.length) return []
  return [h('button', { class: 'm-runs', onclick: () => push(runsScreen(s.id)) },
    all.some(x => x.t.kind === 'agent') ? h('span', { class: 'spinner' }) : null,
    ...[...new Set(all.map(x => mark(s, x.t)))].map(i => icon(i)),
    h('span', null, all.length === 1 ? all[0].t.label || tr('Background shell') : tr('{n} running in the background', { n: all.length })), icon('chev', 'dim'))]
}

function runsScreen(sid: string): Screen {
  const list = h('div', { class: 'm-scroll' }), el = screen(bar(tr('Running in the background'), sess(sid)?.name ?? ''), list)
  const row = (s: Session, t: BgTask, deep: number): HTMLElement => {
    const by = makerOf(s, t), started = new Date(t.started).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
    const showOutput = () => { const v = outputOf(s, nowOf(s, t)); if (v) push(docScreen(v)) }
    const showTalk = async () => { const v = await talkOf(s, nowOf(s, t)); if (v) push(docScreen(v)); else toast(whyNot(s, t) || tr('This conversation isn’t on disk yet. It appears once the subagent starts writing.')) }
    const b = h('button', { class: 'm-row', style: deep ? `padding-left: ${14 + Math.min(deep, 4) * 22}px` : undefined, onclick: () => { const x = nowOf(s, t); if (talks(x)) void showTalk(); else if (x.out) showOutput(); else toast(whyNot(s, t) || t.detail || t.label) } },
      h('span', { class: 'glyph' }, icon(mark(s, t))),
      h('span', { class: 'm-text' }, h('b', null, t.label || (by ? agentName(by) : '')),
        h('small', null, [by && agentName(by), t.by ? '' : t.kind === 'agent' ? tr('Subagent') : tr('Background shell'), tr('started {when}', { when: started })].filter(Boolean).join(' · '))),
      t.kind === 'agent' ? h('span', { class: 'spinner' }) : null, icon('chev', 'dim'))
    if (t.by) hold(b, () => { const x = nowOf(s, t); if (talks(x) && x.out) void popup([{ label: tr('Show Conversation'), run: () => void showTalk() }, { label: tr('Show Output'), run: showOutput }], 0, 0) })
    return b
  }
  el.classList.add('m-grouped')
  const draw = () => {
    const s = sess(sid), all = s ? inOrder(s) : []
    setKids(list, all.length ? [h('div', { class: 'm-card' }, ...all.map(({ t, deep }) => row(s!, t, deep)))] : [h('p', { class: 'm-note' }, tr('Nothing is running in the background now.'))])
  }
  return { el, draw }
}
