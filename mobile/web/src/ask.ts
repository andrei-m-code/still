// Asking Still in plain words, from a phone: a screen with the chat and a place to write, over the same tools as the
// desktop's Spotlight (ui/src/ask.ts, does.ts), but for those that lay out a window. One's own computer answers.

import { models } from '../../../ui/src/actions'
import { ASK_EFFORT, ASK_MODEL, answers, ask, askHost, askHosts, asks, cancel, chatById, chats, dropChat, isAsking, lastChat, onAsk, seen, teachTools, waits } from '../../../ui/src/ask'
import { chatView } from '../../../ui/src/askview'
import { projectIn, sessionsIn } from '../../../ui/src/does'
import { type AskChat, isAgent, save, ws } from '../../../ui/src/store'
import { h, icon, popup, setKids, timeAgo } from '../../../ui/src/ui'
import { Mic, canListen } from '../../../ui/src/voice'
import { type Screen, bar, barButton, glyph, push, redraw, screen, top } from './nav'
import { projectScreen } from './project'
import { openSession } from './session'
import { tr } from './words'

const UP = 'M8 13V3.5M4.25 7 8 3.25 11.75 7'
const IDEAS = ['Which of my agents are waiting for me?', 'How much of this week is left?', 'Commit what changed here with a good message'] as const

/** The button on the first screen. There is none while no computer of one's own is on. */
export const askButton = (): HTMLElement[] => asks() && askHosts().length ? [barButton('spark', tr('Ask~verb'), () => push(askScreen()), 'm-ask-btn' + (isAsking() ? ' busy' : chats().some(c => c.news || waits(c)) ? ' news' : ''))] : []

teachTools({
  open: {
    takes: '{"session": id} or {"workspace": id}: goes there. Use it only when the person wants to see it.',
    plan(a) {
      if (a.workspace !== undefined) { const p = projectIn(a.workspace); return { says: tr('Open {name}', { name: p.name }), looks: true, run: async () => { push(projectScreen(p.id)); return { away: true } } } }
      const [s] = sessionsIn(a, true)
      return { says: tr('Open {name}', { name: s.name }), looks: true, run: async () => { if (isAgent(s.kind)) openSession(s.id); else push(projectScreen(s.project)); return { away: true } } }
    },
  },
})

function askScreen(): Screen {
  let chat: AskChat | undefined = chats().find(c => waits(c)) ?? chats().find(c => c.news || isAsking(c)) ?? lastChat()
  const head = h('div'), none = h('div', { class: 'm-scroll m-ask-none' }), said = h('div', { class: 'm-scroll sp-chat' }), drawn = chatView(said, q => put(q))
  const input = h('textarea', { class: 'm-input', rows: '1', placeholder: tr('What should Still do?'), 'aria-label': tr('What should Still do?') }) as HTMLTextAreaElement
  const send = h('button', { class: 'm-send idle' }) as HTMLButtonElement
  const mic = new Mic(input, { changed: () => { input.placeholder = mic.on ? tr('Listening…') : tr('What should Still do?'); grow() }, end: () => put(input.value) })
  const el = screen(head, none, said, h('footer', { class: 'm-foot' }, h('div', { class: 'm-write' }, input, canListen ? mic.el : null, send)))
  el.classList.add('m-asks')

  const busy = () => !!chat && isAsking(chat) && !waits(chat)
  const grow = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 130) + 'px'
    const stops = busy() && !input.value.trim()
    send.classList.toggle('idle', !stops && !input.value.trim())
    send.setAttribute('aria-label', stops ? tr('Stop') : tr('Ask~verb'))
    if (send.dataset.is !== String(stops)) { send.dataset.is = String(stops); send.replaceChildren(stops ? icon('stop') : glyph(UP)) }
  }
  const put = (q: string) => {
    if (!q.trim()) return
    mic.hush()
    input.value = ''
    if (answers(chat, q)) { grow(); return }
    chat = ask(q, chat)
    draw()
  }
  input.addEventListener('input', () => { mic.hush(); grow() })
  send.addEventListener('pointerdown', e => e.preventDefault()) // the keyboard stays
  send.addEventListener('click', () => { if (mic.on) void mic.finish(); else if (busy() && !input.value.trim()) cancel(chat!); else put(input.value) })

  const earlier = () => void popup([
    { label: tr('New Chat'), icon: 'plus', run: () => { mic.hush(); chat = undefined; draw() } }, { sep: true },
    ...chats().map(c => ({ label: c.title, note: timeAgo(c.at), checked: c === chat, run: () => { mic.hush(); chat = c; draw() } })),
    ...(chats().length ? [{ sep: true }, { label: tr('Clear'), run: () => dropChat() }] : []),
  ], 0, 0)

  const draw = () => {
    if (chat && !chatById(chat.id)) chat = undefined
    setKids(head, [bar(tr('Ask~verb'), askHosts().find(x => x.id === askHost())?.name ?? '', [barButton('history', tr('Earlier Chats'), earlier)])])
    said.hidden = !chat
    none.hidden = !!chat
    if (chat) {
      drawn.draw(chat)
      if (top() === self && !document.hidden && !isAsking(chat)) seen(chat)
    } else setKids(none, [h('i', { class: 'sp-star' }), ...IDEAS.map(t => h('button', { class: 'm-idea', onclick: () => put(tr(t)) }, tr(t)))])
    grow()
  }
  let off = () => {}
  const self: Screen = { el, draw, shown: () => { off(); off = onAsk(() => { if (top() === self) draw() }); draw() }, covered: () => { mic.hush(); off() }, closed: () => { mic.hush(); off() } }
  return self
}
// What shows on the first screen changes with it.
onAsk(() => redraw())

/** Its part of the settings: whether one can ask, and who answers. */
export function askSettings(draw: () => void): HTMLElement[] {
  const st = ws.settings, k = st.askAgent ?? 'claude', set = (f: () => void) => { f(); save(); draw() }
  const row = (id: string, label: string, sub: string, value: string, items: Parameters<typeof popup>[0] | (() => Promise<Parameters<typeof popup>[0]>)) =>
    h('button', { class: 'm-row', 'data-id': id + value, onclick: async () => void popup(typeof items === 'function' ? await items() : items, 0, 0) }, h('span', { class: 'm-text' }, h('b', null, label), sub ? h('small', null, sub) : null), h('span', { class: 'meta' }, value), icon('chev'))
  if (!askHosts().length) return []
  return [
    h('h3', { class: 'm-head' }, 'Spotlight'),
    h('div', { class: 'm-card m-set', 'data-id': 'ask' },
      row('who', tr('Who answers'), tr('It runs on your computer, signed in as you are, and uses your limits.'), !asks() ? tr('Off') : k === 'claude' ? 'Claude' : 'Codex', [
        ...(['claude', 'codex'] as const).map(x => ({ label: x === 'claude' ? 'Claude' : 'Codex', checked: asks() && k === x, run: () => set(() => { st.ask = undefined; if (k !== x) { st.askModel = st.askEffort = undefined } st.askAgent = x }) })),
        { label: tr('Off'), checked: !asks(), run: () => set(() => { st.ask = false }) }]),
      ...(!asks() ? [] : [
        row('model', tr('Model'), '', st.askModel ?? (ASK_MODEL[k] || tr('Default')), async () => [{ label: tr('Default'), checked: !st.askModel, run: () => set(() => { st.askModel = undefined }) },
          ...(await models(k, askHost())).map(m => ({ label: m.name, checked: st.askModel === m.id, run: () => set(() => { st.askModel = m.id; st.askEffort = undefined }) }))]),
        row('effort', tr('Effort'), '', st.askEffort ?? ASK_EFFORT, async () => ((await models(k, askHost())).find(m => m.id === (st.askModel ?? ASK_MODEL[k]))?.efforts ?? ['low', 'medium', 'high']).map(x => ({ label: x, checked: (st.askEffort ?? ASK_EFFORT) === x, run: () => set(() => { st.askEffort = x }) }))),
        askHosts().length > 1 ? row('host', tr('Runs on'), '', askHosts().find(x => x.id === askHost())!.name, askHosts().map(x => ({ label: x.name, checked: x.id === askHost(), run: () => set(() => { st.askHost = x.id }) }))) : null,
      ].filter(x => !!x))),
    ...(asks() ? [h('p', { class: 'm-note' }, tr('What you ask goes to that agent, with what Still shows: the names of your workspaces and sessions, how they stand, your settings, your limits, and the names and addresses of the people you invited. Nothing goes before you press Return.'))] : []),
  ]
}
