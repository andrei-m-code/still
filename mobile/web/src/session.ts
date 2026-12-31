// One session, full screen: its terminal, the keys a phone's keyboard hasn't, and a box to write in.

import {
  acknowledge, archive, ensureHistory, follow, hideView, muteItem, openView, installer, isWaking, rename, renderEnd, resume, stop, stopAndRemove, wake,
} from '../../../ui/src/actions'
import { chat, told } from '../../../ui/src/chat'
import { deviceOf, present, typist } from '../../../ui/src/connect'
import { watchBelow } from '../../../ui/src/below'
import { helperOf } from '../../../ui/src/tasks'
import { Asking, menuCard, takesWords } from '../../../ui/src/menu'
import { type Session, agentName, canRun, isInstalling, isLive, mine, person, proj, rt, save, sess, ws } from '../../../ui/src/store'
import { type TermView, termFor, terms } from '../../../ui/src/term'
import { alert, h, icon, kindIcon, popup, prompt, setKids, toast } from '../../../ui/src/ui'
import { docScreen } from './files'
import { type Screen, bar, barButton, face, glyph, pop, push, redraw, say, screen, serverUp, top } from './nav'
import { TALK } from '../../../ui/src/bridge'
import { unsend } from '../../../ui/src/unsend'
import { runsLine } from './runs'
import { talkButton } from './talk'
import { tr } from './words'

// The keys' arrows, drawn: a phone's monospace fonts draw each its own way, if at all.
const UP = 'M8 13V3.5M4.25 7 8 3.25 11.75 7'
const DOWN = 'M8 3v9.5M4.25 9 8 12.75 11.75 9'
const LEFT = 'M13 8H3.5M7 4.25 3.25 8 7 11.75'
const RIGHT = 'M3 8h9.5M9 4.25 12.75 8 9 11.75'
const RETURN = 'M12.75 3.5v3.25a2 2 0 0 1-2 2H3.5M6.25 6 3.5 8.75 6.25 11.5'
const SHIFT = 'M8 2.75 2.75 8H5.5v4.75h5V8h2.75z'

/** The session that is open, whose run is streamed whoever's it is. */
export let current: string | null = null
let showing: Screen | null = null

export function openSession(sid: string, there = false): void {
  if (current === sid && top() === showing) return
  if (!there && serverUp(sess(sid)?.host)) wake(sid) // opening one brings it back, as selecting it does on a computer
  push(sessionScreen(sid), there)
}

export async function sessionMenu(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s) return
  const live = isLive(sid), may = canRun(s), r = rt(sid)
  const gone = () => { if (current === sid) pop() }
  await popup([
    { header: true, label: s.name },
    r.attn && !r.attn.acked && mine(s) && { label: tr('Acknowledge'), run: () => acknowledge(sid) },
    may && { label: tr('Rename…'), run: async () => { const v = await prompt(tr('Rename Session'), '', [{ value: s.name }], tr('Rename')); if (v) rename(sid, v[0]) } },
    mine(s) && muteItem(s),
    current === sid && { label: tr('Copy Screen Text'), run: () => copyScreen(sid) },
    may && live && { label: tr('Stop'), run: async () => { if (await alert(tr('Stop “{name}”?', { name: s.name }), tr('The program running on the server is hung up on.'), [tr('Stop'), tr('Cancel')], 0) === 0) void stop(sid) } },
    may && { label: tr('Archive'), note: tr('Keeps its history, and takes it out of the list'), run: async () => { await archive(sid); if (sess(sid)?.archived) gone() } },
    may && { label: tr('Remove'), run: async () => { await stopAndRemove(sid); if (!isLive(sid)) gone() } },
  ], 0, 0)
}

function copyScreen(sid: string): void {
  const t = terms.get(sid)
  if (!t) return
  const b = t.term.buffer.active
  const lines: string[] = []
  for (let y = b.viewportY; y < b.viewportY + t.term.rows; y++) lines.push(b.getLine(y)?.translateToString(true) ?? '')
  void navigator.clipboard.writeText(lines.join('\n').trimEnd()).then(() => toast(tr('Copied what is on screen')))
}

/** Dragging scrolls: xterm.js has no touch scrolling of its own. The program that reads the mouse gets wheel
 *  reports, as from a desktop (`TermView.wheel`), and one that holds the screen and reads none gets arrow keys. */
function touchScroll(box: HTMLElement, view: () => TermView | undefined): void {
  let x = 0, y = 0, fromX = 0, fromY = 0, axis = '', speed = 0, at = 0, glide = 0, rest = 0
  const by = (dy: number) => {
    const t = view()
    if (!t) return
    // A teammate's terminal taller than the phone moves as a page first, then the program or its history scrolls.
    const page = t.el.querySelector('.xt')!, before = page.scrollTop
    page.scrollTop += dy
    dy -= page.scrollTop - before
    if (Math.abs(dy) < 0.5 || t.wheel({ deltaMode: 0, deltaY: dy, clientX: x, clientY: y } as WheelEvent)) return
    const cell = (t.el.querySelector('.xterm-screen')?.getBoundingClientRect().height ?? 0) / t.term.rows || 16
    rest += dy
    const n = Math.trunc(rest / cell)
    if (!n) return
    rest -= n * cell
    const arrow = (t.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + (n < 0 ? 'A' : 'B')
    t.term.input(arrow.repeat(Math.min(Math.abs(n), 10)), true)
  }
  box.addEventListener('touchstart', e => {
    cancelAnimationFrame(glide)
    const p = e.touches[0]
    ;[x, y, fromX, fromY] = [p.clientX, p.clientY, p.clientX, p.clientY]
    axis = ''
    speed = 0
    at = e.timeStamp
  }, { capture: true, passive: true })
  box.addEventListener('touchmove', e => {
    if (e.touches.length !== 1) return
    const p = e.touches[0]
    if (!axis) {
      if (Math.hypot(p.clientX - fromX, p.clientY - fromY) < 7) return
      axis = Math.abs(p.clientX - fromX) > Math.abs(p.clientY - fromY) ? 'x' : 'y'
    }
    e.preventDefault()
    e.stopPropagation()
    const dx = p.clientX - x, dy = p.clientY - y
    ;[x, y] = [p.clientX, p.clientY]
    if (axis === 'x') { const xt = view()?.el.querySelector('.xt'); if (xt) xt.scrollLeft -= dx; return } // a wider terminal than the phone
    speed = -dy / Math.max(8, e.timeStamp - at)
    at = e.timeStamp
    by(-dy)
  }, { capture: true, passive: false })
  box.addEventListener('touchend', e => {
    if (axis !== 'y' || e.timeStamp - at > 80) return // it came to rest before it was let go
    let last = performance.now()
    const step = (now: number) => {
      const dt = now - last
      last = now
      by(speed * dt)
      speed *= Math.pow(0.995, dt)
      if (Math.abs(speed) > 0.05) glide = requestAnimationFrame(step)
    }
    glide = requestAnimationFrame(step)
  }, { capture: true, passive: true })
}

/** A model's id as its name: "claude-opus-5-6" is Opus 5.6. */
const modelWords = (id: string): string => id.replace(/^(claude|gemini)-/, '').replace(/-(none|low|medium|high|xhigh|max)$/, '').replace(/-\d{8}$/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1').replace(/^./, c => c.toUpperCase())

export function sessionScreen(sid: string): Screen {
  const head = h('div')
  const box = h('div', { class: 'm-term' })
  const compose = h('textarea', { class: 'm-input', rows: '1', autocapitalize: 'off', 'aria-label': tr('Write to the session') }) as HTMLTextAreaElement
  const view = () => terms.get(sid)

  // Claude's and Antigravity's conversations read as text that fits the phone. The terminal is a tap away, for what only it shows:
  // a menu, a permission, a command's screen. Codex, and a server too old to tell a conversation, have it alone.
  let reading = told(sess(sid)) && !ws.settings.phoneTerminal, older = false
  let taking = false // a message back from the agent, for which the prompt is needed
  const talk = chat(sid, why => { if (/doesn.t know/.test(why)) { older = true; read(false) } }, {
    helper: async (id, name) => { const v = await helperOf(sid, id, name); if (v) push(docScreen(v)) },
    cancel: async (one, all) => {
      if (!ready() || taking) return false
      taking = true
      const done = await unsend(sid, one, all, type).finally(() => { taking = false })
      if (done) { compose.value = [one.text, compose.value].filter(Boolean).join('\n'); grow() }
      return done
    },
  })
  const read = (on: boolean) => {
    reading = on && !older
    if (reading) talk.start()
    else talk.stop()
    draw()
  }

  /** The dialog the terminal holds open, while the conversation shows. */
  const asking = new Asking(sid, d => type(d), () => watch())

  /** What stands under the conversation: whether the agent works or waits, as the terminal would show it. */
  const standing = (s: Session): Node[] => {
    const r = rt(sid), line = (...kids: (Node | string)[]) => h('div', { class: 'm-state' }, ...kids)
    if (!serverUp(s.host)) return [line(tr('The server can’t be reached.'))]
    if (asking.menu && isLive(sid)) {
      return [menuCard(asking.menu, { press: asking.press, words: () => compose.focus() }, asking.waits()),
        h('p', { class: 'm-ask-note' }, tr('These press the same keys in the terminal, which everyone watching sees.'))]
    }
    if (asking.unread()) {
      return [h('div', { class: 'm-ask' }, h('b', null, r.attn?.msg || tr('Waiting for your answer')), h('button', { class: 'm-choice', onclick: () => read(false) }, tr('Answer in Terminal')))]
    }
    if (!isLive(sid)) {
      if (isWaking(sid)) return [line(tr('Starting…'))]
      if (r.setup === 'missing') {
        const [says, button] = installer(s, 'm-choice')
        return [line(says), ...(button ? [button] : [])]
      }
      return [line(s.appsOwn && !canRun(s) ? tr('Not running. Start it on your computer.') : tr('Not running')),
        ...(canRun(s) ? [h('button', { class: 'm-choice', onclick: () => void resume(sid) }, tr('Resume'))] : [])]
    }
    if (say(s) !== tr('Working')) return []
    return [line(h('span', { class: 'm-spark' }, icon(kindIcon(s.kind))), h('span', { class: 'm-what' }, talk.at() || tr('Working')),
      h('button', { class: 'm-stop', onclick: () => type('\x1b') }, tr('Interrupt')))]
  }

  /** Whether what is sent now would get there. */
  const ready = (): boolean => {
    const t = view(), other = typist(sid)
    if (other) { toast(tr('{name} is typing. Try again in a moment.', { name: person(sess(sid)?.host, other) })); return false }
    return !!t && isLive(sid) && t.live && !t.replaying
  }
  const type = (d: string): boolean => {
    if (!ready()) return false
    view()!.term.input(d, true)
    return true
  }
  const arrow = (c: string) => () => type((view()?.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + c)

  const grow = () => { compose.style.height = 'auto'; compose.style.height = Math.min(compose.scrollHeight, 130) + 'px'; send.classList.toggle('idle', !compose.value) }
  const submit = () => {
    if (!ready() || taking) return
    const text = compose.value, s = sess(sid)
    // Under the conversation nobody sees the terminal. Return at a dialog takes the choice its cursor is on, and
    // words press whatever keys they happen to hold: so only words for a choice that asks for them go to one.
    if (reading && s) {
      watch()
      const menu = asking.holds
      if ((menu || asking.unread()) && !(text && menu && takesWords(menu))) {
        toast(menu ? tr('Choose one of the answers above first.') : tr('Answer in the terminal first.'))
        return
      }
    }
    compose.value = ''
    grow()
    if (!text) { type('\r'); return }
    view()!.term.paste(text)
    const sent = reading && text.length > 2 ? talk.sent(text) : undefined // shorter is an answer to a menu, not a message
    setTimeout(() => { if (type('\r')) sent?.given() }, 150) // Return on its own, after the paste has landed
  }
  compose.addEventListener('input', grow)

  /** Over a keyboard there is room for some lines only: the last that say something, and the one with the cursor. */
  const low = () => {
    const t = view(), xt = t?.el.querySelector('.xt'), drawn = t?.el.querySelector('.xterm-screen')
    if (!t?.mounted || !xt || !drawn) return
    const { rows, buffer: { active } } = t.term, cell = drawn.getBoundingClientRect().height / rows
    let last = rows - 1
    while (last > active.cursorY && !active.getLine(active.viewportY + last)?.translateToString(true)) last--
    last = Math.min(last, active.cursorY + Math.floor(xt.clientHeight / cell) - 1)
    xt.scrollTop = -(rows - 1 - last) * cell // from the end: it is a column in reverse
  }
  new ResizeObserver(low).observe(box)

  /** Whether the keyboard types straight into the terminal. Otherwise a tap on it raises nothing. */
  let direct = false
  const keyboard = (on: boolean) => {
    direct = on
    keys.firstElementChild!.classList.toggle('on', on)
    const area = view()?.el.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
    if (!area) return
    area.inputMode = on ? 'text' : 'none'
    area.blur()
    if (!on) return
    area.focus({ preventScroll: true })
    // An iPhone still brings the field that has the keyboard into sight, and that one stands on the first line.
    for (const ms of [0, 120, 400, 800]) setTimeout(() => { if (direct) low() }, ms)
  }

  // A key keeps the keyboard where it is: pressing it must not take the focus.
  const key = (name: string, run: () => void, ...label: (Node | string)[]) =>
    h('button', { class: 'm-key', 'aria-label': name, onpointerdown: (e: Event) => e.preventDefault(), onclick: run }, ...label)
  const keys = h('div', { class: 'm-keys' },
    h('button', { class: 'm-key', 'aria-label': tr('Type into the terminal'), onpointerdown: (e: Event) => e.preventDefault(), onclick: () => keyboard(!direct) }, icon('keyboard')),
    key('Escape', () => type('\x1b'), 'esc'), key('Return', () => type('\r'), glyph(RETURN)), key('Up', arrow('A'), glyph(UP)), key('Down', arrow('B'), glyph(DOWN)),
    key('Shift Tab', () => type('\x1b[Z'), glyph(SHIFT), 'tab'), key('Tab', () => type('\t'), 'tab'), key('Control C', () => type('\x03'), '^C'),
    key('1', () => type('1'), '1'), key('2', () => type('2'), '2'), key('3', () => type('3'), '3'),
    key('Left', arrow('D'), glyph(LEFT)), key('Right', arrow('C'), glyph(RIGHT)), key('Slash', () => type('/'), '/'),
    key('Control D', () => type('\x04'), '^D'), key('Control R', () => type('\x12'), '^R'), key('Control Z', () => type('\x1a'), '^Z'), key('Control L', () => type('\x0c'), '^L'))
  const send = h('button', { class: 'm-send idle', 'aria-label': tr('Send'), onpointerdown: (e: Event) => e.preventDefault(), onclick: submit }, glyph(UP))
  const foot = h('footer', { class: 'm-foot' }, keys, h('div', { class: 'm-write' }, compose, send))
  const stage = h('div', { class: 'm-stage' }, box, talk.el)
  const company = h('div', { class: 'm-with', hidden: true })
  const runs = h('div')
  const el = screen(head, company, runs, stage, foot)
  // A flick glides on after the finger has gone: once the terminal is out of sight it scrolls nothing, and the
  // arrow keys that stand for it would go to the agent.
  touchScroll(box, () => { const t = view(); return t?.mounted && !reading ? t : undefined })

  /** Who else has the session open, or types in it, as faces and in words. */
  const drawCompany = (s: Session) => {
    const p = proj(s.project), host = p?.shared?.host
    const ids = p && host ? present(p, sid) : [], typing = typist(sid)
    company.hidden = !host || (!ids.length && !typing)
    if (company.hidden) return
    const me = ws.hosts?.[host!]?.person
    const names = ids.filter(id => id !== me).map(id => person(host, id))
    const who = names.length > 2 ? tr('{a}, {b} and {n} more', { a: names[0], b: names[1], n: names.length - 2 }) : names.length === 2 ? tr('{a} and {b}', { a: names[0], b: names[1] }) : names[0]
    const words = typing ? tr('{name} is typing…', { name: person(host, typing) })
      : [!who ? '' : names.length === 1 ? tr('{name} is here', { name: who }) : tr('{names} are here', { names: who }),
        !ids.includes(me!) ? '' : deviceOf(host!, me!) === 'phone' ? tr('Also open on your other phone') : tr('Also open on your computer')].filter(Boolean).join(' · ')
    company.classList.toggle('typing', !!typing)
    setKids(company, [h('span', { class: 'm-faces' }, ...[...new Set([...(typing ? [typing] : []), ...ids])].slice(0, 4).map(id => face(host!, id))), h('span', null, words)])
  }

  /** The screen is looked at while the conversation shows, for a dialog that opens or closes. */
  let watching = 0, seen = ''
  const watch = () => {
    if (reading) asking.look()
    else asking.menu = null
    const key = JSON.stringify([asking.menu, typist(sid), asking.waits()])
    if (key === seen) return
    seen = key
    draw()
  }

  const draw = () => {
    const s = sess(sid)
    if (!s) { pop(); return }
    // An installer shows in the terminal alone, and so does the sign-in that the agent then begins with.
    if (reading && isInstalling(sid)) { read(false); return }
    const live = isLive(sid) && serverUp(s.host)
    const switcher = told(s) && !older
      ? h('button', { class: 'm-mode', onclick: () => { ws.settings.phoneTerminal = reading; save(); read(!reading) } }, reading ? tr('Terminal') : tr('Chat~mode'))
      : null
    setKids(head, [bar(s.name, [proj(s.project)?.name, mine(s) ? '' : person(s.host, s.owner), say(s), modelWords(talk.model())].filter(Boolean).join(' · '),
      [...(switcher ? [switcher] : []), ...(TALK && s.host ? [talkButton(s.host, sid)] : []), barButton('more', tr('Session actions'), () => void sessionMenu(sid))])])
    drawCompany(s)
    setKids(runs, live ? runsLine(s) : [])
    stage.classList.toggle('reading', reading)
    foot.classList.toggle('reading', reading)
    talk.foot(...(reading ? standing(s) : []))
    foot.hidden = !live
    compose.placeholder = reading && asking.holds && !takesWords(asking.holds) ? tr('Choose an answer above') : tr('Message {agent}', { agent: agentName(s.kind) })
    // What an ended run printed is megabytes to fetch and play: not while the conversation covers the terminal.
    if (!reading || isLive(sid)) ensureHistory(sid)
    renderEnd(sid)
  }

  const self: Screen = {
    el, draw, at: 's:' + sid,
    shown: () => {
      const s = sess(sid)
      if (!s) return
      current = sid
      showing = self
      // In the layout too, so that it counts as looked at, and the server is told where you are.
      openView({ t: 's', sid }, 'focus', undefined, false)
      termFor(sid).mount(box)
      keyboard(false)
      if (serverUp(s.host)) follow(sid)
      rt(sid).unseen = false
      if (reading) talk.start()
      watchBelow(sid)
      clearInterval(watching); watching = window.setInterval(watch, 400)
      redraw()
    },
    covered: () => {
      const t = view(), s = sess(sid)
      current = null
      showing = null
      talk.stop()
      clearInterval(watching)
      t?.unmount()
      if (!s) return
      hideView('s:' + sid)
      // A teammate's run stops being streamed once you look away.
      if (!mine(s)) t?.detach()
    },
    closed: () => watchBelow(null),
  }
  return self
}
