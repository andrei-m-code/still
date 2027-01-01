// Spotlight. ⌘K searches everything: sessions, projects, files in the current project, settings, usage, commands and
// earlier chats; and what is no search but a wish, in plain words, is asked (ask.ts). What is typed says which of the two
// it is (guess.ts), the panel shows it while one types, and Tab turns it over. On a session's row Tab takes the session
// into the field instead, as one names somebody in a chat, and what is written then goes there; on a connector's it
// begins a new session with that. ⇧⌘P (or ">") runs a command, ⌘P opens a file.

import { type Connector, askConnector, connectors, keyOf, openConnector, standsAs as standsAsConnector } from './connectors'
import { activate, openView, resume, wake } from './actions'
import { answer, answers, ask, askAgent, asks, cancel, chatById, chats, dropChat, isAsking, lastChat, lastTurn, onAsk, seen, waits } from './ask'
import { chatView } from './askview'
import { boot, pc, rpc } from './bridge'
import { current as inFront, tell } from './does'
import { askToRun } from './autopage'
import { type Automation, everyAuto, open as openAuto, runNow, standsAs, takesWords } from './autos'
import { runCommand } from './commands'
import { openPreview, resolveRoot } from './explorer'
import { type Reading, addressed, guess } from './guess'
import { commandFor, commands, keyLabel } from './keymap'
import { hear } from './lang'
import { calm } from './motion'
import { type AskChat, type Session, afterRender, basename, dirname, hostOf, isAgent, isLive, proj, rootById, rt, sess, visibleProjects, ws } from './store'
import { terms } from './term'
import { askName, openSettings, setTheme, settingSections, settingsIndex, themeChoices } from './settings'
import { showUsage } from './sidebar'
import { h, ibtn, icon, kindIcon, timeAgo, toast } from './ui'
import { Mic, canListen } from './voice'
import { tr } from './words'

type Mode = 'sessions' | 'commands' | 'files'
const CAP: Record<string, number> = { Sessions: 10, Projects: 5, Canvases: 5, Files: 8, Settings: 6, Themes: 12, Usage: 1, Commands: 6, Chats: 4 }
/** Whom one can write to from the field: an agent, a connector, with which that begins a session, or an automation, which runs with the words. */
interface Whom { id: string; name: string; glyph: string; /** An emoji, in place of the glyph. */ mark?: string; /** Where it is, or what it begins. */ at: string; says: string; send: (words: string, typed?: string, to?: string) => void; go: () => void; /** What Return does, where that isn't to send, and whether it does it with nothing written. */ does?: string; bare?: boolean }
interface Item { /** An emoji, in place of the glyph. */ mark?: string; glyph: string; title: string; sub?: string; kbd?: string; score: number; idx: number[]; run: () => void; group?: string; /** It asks what is typed. */ asks?: boolean; /** It says it to the session of this name. */ says?: string; /** It leaves the panel open. */ stays?: boolean; chat?: AskChat; /** The agent that Tab takes into the field. */ to?: Whom }

/** What a row of an automation says it is: with its computer, where that is another one. */
const whose = (a: Automation): string => (a.host ? `${tr('Automation')} · ${ws.hosts?.[a.host]?.name ?? ''}` : tr('Automation'))

function fuzzy(q: string, s: string): { score: number; idx: number[] } | null {
  q = q.trim().toLowerCase()
  if (!q) return { score: 0, idx: [] }
  const sl = s.toLowerCase()
  const idx: number[] = []
  let si = 0, score = 0, prev = -2
  for (const ch of q) {
    if (ch === ' ') continue
    const j = sl.indexOf(ch, si)
    if (j < 0) return null
    idx.push(j)
    score += (j === prev + 1 ? 6 : 0) + (j === 0 || /[\s/._-]/.test(s[j - 1]) ? 4 : 0) - Math.min(4, j - si) * 0.3
    prev = j
    si = j + 1
  }
  return { score: score - s.length * 0.02, idx }
}

function marked(s: string, idx: number[]): (string | HTMLElement)[] {
  if (!idx.length) return [s]
  const set = new Set(idx)
  const out: (string | HTMLElement)[] = []
  let buf = '', on = false
  for (let i = 0; i < s.length; i++) {
    const m = set.has(i)
    if (m !== on) { if (buf) out.push(on ? h('mark', null, buf) : buf); buf = ''; on = m }
    buf += s[i]
  }
  if (buf) out.push(on ? h('mark', null, buf) : buf)
  return out
}

// The files of the folder last searched, for half a minute: one list, not one for every folder ever searched.
let fileCache: { root: string; at: number; files: string[] } | undefined

/** The field in the toolbar. It is one element for as long as the page lives, so that what moves on it goes on when the
 *  toolbar is drawn anew: it turns while something is being worked on, and has a dot once an answer waits. */
let pill: HTMLElement | undefined
export function searchPill(open: () => void): HTMLElement {
  if (!pill) {
    pill = h('button', { class: 'search-pill', onclick: open }, h('i', { class: 'sp-rim' }, h('i')), h('i', { class: 'sp-sheen' }), h('span', { class: 'sp-glyph' }, icon('search'), h('i', { class: 'sp-star' }), h('i', { class: 'sp-dot' })), h('span', { class: 'sp-says' }), h('kbd'))
    onAsk(paintPill)
  }
  paintPill()
  return pill
}
function paintPill(): void {
  if (!pill) return
  const ai = asks(), all = ai ? ws.asks ?? [] : [], says = ai ? tr('Search or ask') : tr('Search'), card = all.some(c => waits(c))
  pill.classList.toggle('ai', ai)
  pill.classList.toggle('busy', ai && isAsking() && !card)
  pill.classList.toggle('news', card || all.some(c => c.news))
  pill.querySelector('.sp-says')!.textContent = says
  pill.querySelector('kbd')!.textContent = keyLabel('findSession')
  pill.setAttribute('aria-label', says)
}

/** What sends the words to the session in front. */
const SAY = pc ? 'Ctrl+↩' : '⌘↩'

/** What could be asked, for whoever turns to asking with nothing typed. */
const IDEAS = ['Which of my agents are waiting for me?', 'How much of this week is left?', 'Show the running sessions side by side', 'Commit what changed here with a good message'] as const

/** What didn't get there while something else was open: it stands in the field when that is opened next. */
const unsent: { words: string; to?: string }[] = []

/** Words go to a session as they are, as if written in its own box, and one goes there with them. Where they can't get
 *  there, what was typed comes back with why, and `to` whom if that session stood in the field. */
async function sayTo(sid: string, words: string, typed = words, to?: string): Promise<void> {
  if (inFront()?.id !== sid) openView({ t: 's', sid })
  await new Promise<void>(done => afterRender(done))
  try {
    const rests = !isLive(sid)
    // Where its conversation shows they go through that: they are seen at once there, and wait as what is written in it.
    const reader = terms.get(sid)?.front
    if (reader?.on) reader.say(words)
    if (rests) await resume(sid, true)
    if (reader?.on) return
    await tell(sid, words, () => false, rests ? 60_000 : 8000)
  } catch (e) {
    returned(sess(sid)?.name ?? '', e, typed, to)
  }
}

/** A new session with a connector, which begins with these words. */
async function begin(c: Connector, words: string, typed = words, to?: string): Promise<void> {
  try { if (!await askConnector(c, words)) throw new Error('It didn’t start.') } catch (e) { returned(c.project.name, e, typed, to) }
}
function returned(name: string, e: unknown, typed: string, to?: string): void {
  toast(tr('“{name}” didn’t get your message. {why}', { name, why: hear(String((e as Error).message ?? e)) }), true)
  if (document.getElementById('overlay')!.childElementCount) unsent.push({ words: typed, to })
  else openPalette('sessions', typed, to)
}

const ofSession = (s: Session): Whom => ({
  id: s.id, name: s.name, glyph: kindIcon(s.kind), at: proj(s.project)?.name ?? '', says: tr('Write a message…'),
  send: (words, typed, to) => void sayTo(s.id, words, typed, to), go: () => { openView({ t: 's', sid: s.id }); wake(s.id) },
})
const ofConnector = (c: Connector): Whom => ({
  id: keyOf(c), name: c.project.name, glyph: 'plug', mark: c.icon, at: tr('New session'), says: tr('Ask it something, or tell it what to do'),
  send: (words, typed, to) => void begin(c, words, typed, to), go: () => openConnector(c),
})
const ready = (): Connector[] => connectors().filter(c => standsAsConnector(c) === 'ready')
const ofAuto = (a: Automation): Whom => ({
  id: 'auto:' + a.id, name: a.project.name, glyph: 'clock', mark: a.about?.icon, at: whose(a), does: tr('Run Now'), bare: !a.about?.words,
  says: takesWords(a) ? a.about?.words ?? tr('Add something for this run, or leave it empty') : tr('It runs a script that takes no message.'),
  send: (words, typed = words, to) => {
    if (words && !takesWords(a)) { returned(a.project.name, tr('It runs a script that takes no message.'), typed, to); return }
    openAuto(a)
    runNow(a, words)
  },
  go: () => openAuto(a),
})
const runnable = (): Automation[] => everyAuto().filter(a => standsAs(a) !== 'setup')
const whomBy = (id: string): Whom | undefined => { const s = sess(id); return s ? ofSession(s) : [...ready().map(ofConnector), ...runnable().map(ofAuto)].find(w => w.id === id) }
/** Whether what is typed begins a word of this name: then it leads there, and not to the sessions it was named in. */
const leads = (q: string, name: string): boolean => ` ${name.toLowerCase()}`.includes(` ${q.trim().toLowerCase()}`)

export function openPalette(mode: Mode = 'sessions', words = '', to?: string): void {
  const overlay = document.getElementById('overlay')!
  const prevFocus = document.activeElement as HTMLElement | null
  const ai = mode === 'sessions' && asks()
  if (mode === 'sessions' && !words) ({ words, to } = unsent.pop() ?? { words })
  const input = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': tr('Search') }) as HTMLInputElement
  const list = h('div', { class: 'list', role: 'listbox' })
  let items: Item[] = []
  let sel = 0
  let files: string[] | null = null
  const root = resolveRoot().rootId
  const searches = mode === 'commands' ? tr('Run a command…') : mode === 'files' ? root ? tr('Open a file in {name}…', { name: rootById(root)?.root.name ?? '' }) : tr('Open a file…') : ai ? tr('Search, or ask Still to do something…') : tr('Search sessions, files, settings and commands…')
  if (mode === 'commands') input.value = '>'

  // ---- search, question, chat
  let view: 'search' | 'say' | 'chat' | 'history' = 'search', chat: AskChat | undefined
  /** Whom one writes to (`say`), and what was typed to find them. */
  let whom: Whom | undefined, sought = ''
  /** Turned over by hand, until the field is empty again. */
  let turned: Reading | undefined
  /** What stands in the field was said, not typed: that is a question unless it is a name. */
  let spoken = false
  /** A new chat was asked for: the last one doesn't go on. */
  let anew = false
  /** The agent in front, to which what is typed can go as it is. What is asked here may bring another there. */
  const current = (): Whom | undefined => { const s = inFront(); return s && isAgent(s.kind) ? ofSession(s) : undefined }
  /** Whom words are addressed to ("to current: …", "to Indexer: …", "to Gmail: …"), and what is to be said to it. */
  const aimed = (q: string): { to: Whom; words: string } | undefined => {
    if (!ai || turned === 'search' || !q) return
    const agents = [...visibleProjects().flatMap(p => p.sessions.map(id => ws.sessions[id])).filter(s => s && isAgent(s.kind)).map(ofSession), ...ready().map(ofConnector), ...runnable().map(ofAuto)]
    const a = addressed(q, spoken, agents.map(s => s.name)), here = current()
    if (!a) return
    const all = a.name ? agents.filter(s => s.name.toLowerCase() === a.name.toLowerCase()) : here ? [here] : []
    return all.length === 1 ? { to: all[0], words: a.words } : undefined
  }
  const reads = (hits: Item[]): Reading => {
    const q = input.value.trim(), low = q.toLowerCase()
    if (!ai || q.startsWith('>')) return 'search'
    if (turned) return turned
    const named = low.length > 2 && hits.some(i => i.title.toLowerCase().startsWith(low))
    if (spoken && q) return named ? 'search' : 'ask'
    if (ws.settings.askWhen === 'tab') return /^[?？¿]./.test(q) ? 'ask' : 'search'
    const words = low.split(/\s+/)
    return guess(q, named, hits.some(i => words.every(w => i.title.toLowerCase().includes(w))))
  }

  // The keyboard goes back to where it was, also before a command runs: one that takes it nowhere leaves it there.
  const close = () => {
    overlay.replaceChildren()
    prevFocus?.focus?.()
  }

  const compute = () => {
    let q = input.value
    let m: Mode = mode
    if (q.startsWith('>')) { m = 'commands'; q = q.slice(1) }
    else if (mode === 'commands') m = 'sessions'
    const out: Item[] = []
    if (m === 'commands') {
      for (const c of commands) {
        const f = fuzzy(q, c.label)
        if (f) out.push({ glyph: 'chev', title: c.label, sub: c.group, kbd: keyLabel(c.id), ...f, run: () => runCommand(c.id) })
      }
    } else if (m === 'files') {
      if (!files) return []
      for (const p of files) {
        const f = fuzzy(q, p)
        if (f) out.push({ glyph: 'file', title: basename(p), sub: dirname(p), ...f, idx: [], run: () => root && openPreview({ t: 'f', root, path: p }, true) })
        if (out.length > 4000) break
      }
    } else {
      for (const s of Object.values(ws.sessions)) {
        const p = proj(s.project)
        if (s.run || p?.autos) continue // an automation's: they are in its history
        const f = fuzzy(q, s.name) ?? fuzzy(q, `${s.name} ${p?.name ?? ''}`)
        if (!f) continue
        const r = rt(s.id)
        const state = r.attn && !r.attn.acked ? (r.attn.kind === 'failed' ? tr('Failed') : tr('Needs input')) : isLive(s.id) ? (r.agent === 'working' ? tr('Working') : tr('Running')) : tr('Stopped')
        out.push({ glyph: kindIcon(s.kind), title: s.name, sub: `${p?.name ?? ''} · ${state}`, ...f, idx: f.idx.filter(i => i < s.name.length), score: f.score + (isLive(s.id) ? 2 : 0) + (r.attn ? 3 : 0), to: mode === 'sessions' && isAgent(s.kind) ? ofSession(s) : undefined, run: () => { openView({ t: 's', sid: s.id }); wake(s.id) }, group: tr('Sessions') })
      }
      for (const p of visibleProjects()) {
        const f = fuzzy(q, p.name)
        if (f) out.push({ glyph: 'folder', title: p.name, sub: tr('Workspace'), ...f, score: f.score - 1, run: () => activate(p.canvas), group: tr('Workspaces') })
      }
      if (q.trim()) for (const a of everyAuto()) {
        const name = a.project.name, f = fuzzy(q, name), to = standsAs(a) === 'setup' ? undefined : ofAuto(a), g = to && fuzzy(q, tr('Run “{name}” now', { name }))
        if (f) out.push({ glyph: 'clock', mark: a.about?.icon, title: name, sub: whose(a), ...f, score: f.score + (leads(q, name) ? 6 : -1), to, run: () => openAuto(a), group: tr('Automations') })
        if (g) out.push({ glyph: 'play', title: tr('Run “{name}” now', { name }), sub: whose(a), ...g, score: g.score - 2, to, run: () => void askToRun(a), group: tr('Automations') })
      }
      if (q.trim()) for (const c of connectors()) {
        const name = c.project.name, f = fuzzy(q, name)
        if (f) out.push({ glyph: 'plug', mark: c.icon, title: name, sub: tr('Connector'), ...f, score: f.score + (leads(q, name) ? 6 : -1), to: standsAsConnector(c) === 'ready' ? ofConnector(c) : undefined, run: () => openConnector(c), group: tr('Connectors') })
      }
      for (const c of Object.values(ws.canvases)) {
        if (c.project) continue
        const f = fuzzy(q, c.name)
        if (f) out.push({ glyph: 'canvas', title: c.name, sub: tr('Canvas'), ...f, score: f.score - 1, run: () => activate(c.id), group: tr('Canvases') })
      }
      if (q.trim()) everything(q, out)
    }
    if (!input.value.replace(/^>/, '').trim()) return out.slice(0, 200)
    if (m !== 'sessions') return out.sort((a, b) => b.score - a.score).slice(0, 200)
    // Grouped: the strongest group first, each sorted and capped.
    const groups = new Map<string, Item[]>()
    for (const it of out) { const g = it.group ?? ''; if (!groups.has(g)) groups.set(g, []); groups.get(g)!.push(it) }
    const best = (l: Item[]) => Math.max(...l.map(x => x.score))
    return [...groups.entries()].sort((a, b) => best(b[1]) - best(a[1]))
      .flatMap(([g, l]) => l.sort((a, b) => b.score - a.score).slice(0, CAP[g] ?? 8))
  }

  /** The rest of the workspace for a typed query: files in the current project, settings, usage and
   *  commands. Only close matches, so scattered letters in long names don't crowd the list. */
  const everything = (q: string, out: Item[]) => {
    const close = (f: { score: number } | null) => !!f && f.score >= q.replace(/\s/g, '').length * 2.5
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (files) {
      let n = 0
      for (const p of files) {
        const f = fuzzy(q, basename(p)) ?? fuzzy(q, p)
        if (close(f)) out.push({ glyph: 'file', title: basename(p), sub: dirname(p), ...f!, idx: fuzzy(q, basename(p))?.idx ?? [], score: f!.score - 2, run: () => root && openPreview({ t: 'f', root, path: p }, true), group: tr('Files') })
        if (++n > 20000) break
      }
    }
    for (const r of settingsIndex()) {
      const f = fuzzy(q, r.label)
      const inHint = words.every(w => `${r.label} ${r.hint} ${r.sectionLabel}`.toLowerCase().includes(w))
      if (close(f) || inHint) out.push({ glyph: 'gear', title: r.label, sub: tr('Settings · {section}', { section: r.sectionLabel }), score: close(f) ? f!.score : 0, idx: close(f) ? f!.idx : [], run: () => openSettings(r.section, r.label), group: tr('Settings') })
    }
    for (const x of settingSections()) {
      const f = fuzzy(q, x.label), inGroup = !!x.group && words.every(w => `${x.group} ${x.label}`.toLowerCase().includes(w))
      if (close(f) || inGroup || /^settings?|prefer/i.test(q.trim()) || tr('Settings').toLowerCase() === q.trim().toLowerCase()) out.push({ glyph: 'gear', title: x.label, sub: x.group ? tr('Settings · {section}', { section: x.group }) : tr('Settings'), score: f?.score ?? 0, idx: close(f) ? f!.idx : [], run: () => openSettings(x.id), group: tr('Settings') })
    }
    for (const t of themeChoices()) {
      const f = fuzzy(q, tr('{label} theme', { label: t.label }))
      if (close(f) || (words.includes('theme') && words.length === 1)) out.push({ glyph: 'appearance', title: tr('{label} theme', { label: t.label }), sub: ws.settings.theme === t.id ? tr('Current') : tr('Switch theme'), score: f?.score ?? 0, idx: close(f) ? f!.idx : [], run: () => setTheme(t.id), group: tr('Themes') })
    }
    const u = ws.usage
    if ((!boot.web || u || ws.codexUsage || ws.agyUsage) && (fuzzy(q, tr('Usage limits')) || words.some(w => /^(usage|limits?|quota|week(ly)?|session|fable|plan|reset)/.test(w)))) {
      const parts = [u?.session ? tr('Session {n}%', { n: Math.round(u.session.pct) }) : '', u?.week ? tr('Week {n}%', { n: Math.round(u.week.pct) }) : ''].filter(Boolean)
      out.push({ glyph: 'gauge', title: tr('Usage limits'), sub: parts.join(' · ') || 'Claude Code', score: 30, idx: [], run: () => showUsage(), group: tr('Usage') })
    }
    if (ai) for (const c of chats()) {
      const f = fuzzy(q, c.title)
      if (close(f)) out.push({ ...ofChat(c), ...f!, score: f!.score - 3 })
    }
    for (const c of commands) {
      const f = fuzzy(q, c.label)
      if (close(f)) out.push({ glyph: 'chev', title: c.label, sub: c.group, kbd: keyLabel(c.id), ...f!, score: f!.score - 1, run: () => runCommand(c.id), group: tr('Commands') })
    }
  }

  const ofChat = (c: AskChat): Item => ({ glyph: 'spark', title: c.title, sub: isAsking(c) ? tr('Working') : timeAgo(c.at), score: 0, idx: [], stays: true, chat: c, run: () => show(c), group: tr('Chats') })

  const render = () => {
    const q = input.value.trim(), hits = view === 'chat' || view === 'say' ? [] : view === 'history' ? chats().filter(c => fuzzy(q, c.title)).map(ofChat) : compute()
    const reading: Reading = view === 'chat' || view === 'say' ? 'ask' : view === 'history' ? 'search' : reads(hits)
    const asking: Item = { glyph: 'spark', title: q.replace(/^[?？¿]\s*/, ''), score: 0, idx: [], asks: true, stays: true, run: () => put(q) }
    const aim = view === 'search' ? aimed(q) : undefined, one = aim?.to ?? current(), what = aim ? aim.words : q, held = fresh ? undefined : items[sel]
    if (fresh) chosen = false
    const saying: Item[] = one ? [{ glyph: one.glyph, mark: one.mark, title: what, says: one.name, kbd: SAY, score: 0, idx: [], stays: !what, run: () => { if (what) one.send(what, q) } }] : []
    if (view !== 'search' || !ai || q.startsWith('>')) items = hits
    else if (!q) items = reading === 'search' ? hits : [...chats().slice(0, 3).map(ofChat), ...IDEAS.map(t => ({ glyph: 'spark', title: tr(t), score: 0, idx: [], stays: true, run: () => put(tr(t)), group: tr('Try asking') }))]
    else if (aim) items = [...saying, asking]
    else items = reading === 'ask' ? [asking, ...saying, ...hits.slice(0, 8)] : [...hits, asking, ...saying]
    // Who asks or says stays chosen, wherever its row stands by now.
    if (held?.asks || held?.says) { const i = items.findIndex(x => !!x.asks === !!held.asks && !!x.says === !!held.says); if (i >= 0) sel = i }
    // Nothing found is no question yet: Return asks only what one has turned to.
    const least = (!q && reading === 'ask') || (reading === 'search' && items[0]?.asks) ? -1 : 0
    sel = Math.max(least, Math.min(fresh ? least : sel, items.length - 1))
    fresh = false
    const grouped = view === 'search' && mode !== 'commands' && mode !== 'files' && !input.value.startsWith('>') && (!!q || reading === 'ask')
    const rows = items.flatMap((it, i) => {
      const head = grouped && it.group && it.group !== items[i - 1]?.group ? [h('div', { class: 'gh' }, it.group)] : []
      const el = h('div', { class: 'it' + (it.asks ? ' asks' : '') + (i === sel ? ' on' : ''), role: 'option', 'aria-selected': String(i === sel) },
        h('span', { class: 'glyph' }, it.mark ? h('i', { class: 'sp-mark' }, it.mark) : it.glyph === 'spark' ? h('i', { class: 'sp-star' }) : icon(it.glyph)),
        h('span', { class: 't' }, ...(it.asks ? [h('b', null, tr('Ask~verb')), ` ${it.title}`] : it.says ? [h('b', null, tr('Say to “{name}”', { name: it.says })), ` ${it.title}`] : marked(it.title, it.idx))),
        it.sub ? h('span', { class: 's' }, it.sub) : null,
        it.kbd ? h('kbd', null, it.kbd) : it.to ? h('kbd', { class: 'tab' }, '⇥') : null,
        view === 'history' ? ibtn('trash', tr('Delete'), () => { dropChat(it.chat!.id); input.focus() }) : null)
      el.addEventListener('mousemove', () => { if (sel !== i) { sel = i; chosen = true; paint() } })
      el.addEventListener('click', () => pick(it))
      return [...head, el]
    })
    const none = view === 'history' ? tr('No chats yet') : files === null && mode === 'files' ? tr('Loading files…') : tr('No matches')
    if (!hits.length && reading === 'search' && (input.value.replace(/^>/, '').trim() || mode === 'files' || view === 'history')) rows.unshift(h('div', { class: 'none' }, none))
    sized(() => {
      list.replaceChildren(...rows)
      list.hidden = view === 'chat' || view === 'say'
      talk.hidden = view !== 'chat'
      if (view === 'chat' && chat) drawn.draw(chat)
      dress(reading)
    })
  }
  const paint = () => {
    list.querySelectorAll('.it').forEach((el, i) => el.classList.toggle('on', i === sel))
    ;(list.querySelectorAll('.it')[sel] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' })
    dress()
  }
  const pick = (it: Item | undefined) => {
    if (!it) return
    if (!it.stays) close()
    it.run()
  }

  // ---- how it shows which it is
  const talk = h('div', { class: 'sp-chat', hidden: true }), drawn = chatView(talk, q => put(q))
  const chip = h('button', { class: 'sp-chip', tabindex: '-1', onclick: () => { turn(); input.focus() } }, h('span', null, h('i', null, tr('Search')), h('i', null, tr('Ask~verb'))), h('kbd', null, '⇥'))
  const mic = new Mic(input, {
    begins: () => { spoken = true; input.focus() },
    // A recognizer ends a sentence with a stop, which no name has.
    changed: () => { if (mic.on && input.value) input.value = input.value.replace(/([^\s.])[.。]$/, '$1'); 
      if (view === 'chat') { dress(); return }
      fresh = !chosen // what one has gone to meanwhile stays
      render()
    },
    end: () => { const to = aside; aside = false; if (to) say(); else enter() },
  })
  let aside = false, chosen = false
  const tools = h('div', { class: 'sp-tools' })
  const tag = h('button', { class: 'sp-to', tabindex: '-1', hidden: true, onclick: () => { back(); input.focus() } })
  const foot = h('div', { class: 'sp-foot' })
  const glyph = ai ? h('span', { class: 'sp-glyph' }, icon('search'), h('i', { class: 'sp-star' })) : icon(mode === 'commands' ? 'chev' : 'search')
  const palette = h('div', { class: 'palette', role: 'dialog', 'aria-label': ai ? 'Spotlight' : tr('Command palette') },
    h('div', { class: 'field' }, glyph, tag, input, ai && canListen ? mic.el : null, ai ? chip : null, ai ? tools : null), talk, list, ai ? foot : null)
  const spot = h('div', { class: 'spot' + (ai ? ' ai' : '') }, ai ? h('i', { class: 'sp-aura' }, h('i')) : null, palette, ai ? h('i', { class: 'sp-rim' }, h('i')) : null)
  let fresh = true, who = '', last: Reading = 'search', moving: Animation | undefined

  /** The panel grows and shrinks to what it shows, from where it stands. */
  const sized = (draw: () => void) => {
    const was = palette.isConnected ? palette.offsetHeight : 0
    moving?.cancel()
    draw()
    const is = palette.offsetHeight
    if (was && is !== was && !calm()) moving = palette.animate([{ height: `${was}px` }, { height: `${is}px` }], { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' })
  }
  const hint = (key: string, does: string) => h('span', null, h('kbd', null, key), does)
  const dress = (reading = last) => {
    const front = current()
    last = reading
    tag.hidden = view !== 'say'
    if (!ai) { input.placeholder = view === 'say' ? whom!.says : searches; return }
    const card = chat && view === 'chat' ? waits(chat) : undefined, busy = !!chat && view === 'chat' && isAsking(chat)
    // What Return would do is what shows: the row that asks may be chosen in a search, and a session under a question.
    const on = view === 'chat' || view === 'say' || (view === 'search' && (items[sel] ? !!items[sel].asks || !!items[sel].says || (!input.value.trim() && reading === 'ask') : reading === 'ask'))
    spot.classList.toggle('asking', on)
    spot.classList.toggle('busy', (busy && !card) || mic.on)
    spot.classList.toggle('hears', mic.on)
    chip.hidden = view !== 'search'
    const to = view === 'search' ? items[sel]?.says : undefined, tabs = named()
    chip.querySelector('i:last-of-type')!.textContent = to ? tr('Send') : tr('Ask~verb')
    chip.title = tabs ? '' : on ? tr('Search instead (Tab)') : tr('Ask instead (Tab)')
    chip.querySelector('kbd')!.hidden = !!tabs
    const says = mic.on ? tr('Listening…') : view === 'chat' ? tr('Go on, or ask something else…') : view === 'history' ? tr('Search chats…') : view === 'say' ? whom!.says : on && !input.value ? tr('What should Still do?') : searches
    if (input.placeholder !== says) input.placeholder = says
    tools.replaceChildren(...[
      busy && !card ? ibtn('stop', tr('Stop'), () => { cancel(chat!); input.focus() }) : null,
      view === 'chat' ? ibtn('plus', tr('New Chat'), () => { mic.hush(); anew = true; view = 'search'; chat = undefined; turned = 'ask'; input.value = ''; fresh = true; render(); input.focus() }) : null,
      chats().length ? ibtn('history', tr('Earlier Chats'), () => { mic.hush(); view = view === 'history' ? 'search' : 'history'; input.value = ''; fresh = true; render(); input.focus() }, view === 'history' ? 'on' : '') : null,
    ].filter(x => !!x))
    // No model reads what is written to a session.
    foot.replaceChildren(view === 'say' ? h('span', { class: 'sp-who' }, whom!.at) : h('button', { class: 'sp-who', tabindex: '-1', title: tr('Spotlight Settings'), onclick: () => openSettings('spotlight') }, who),
      ...(card ? [hint('↩', card.all.length > 1 ? tr('Do All') : card.all[0].ok), hint('esc', tr('Cancel'))]
        : view === 'chat' ? [hint('↩', tr('Ask~verb')), ...(front ? [hint(SAY, tr('Say to “{name}”', { name: front.name }))] : []), hint('esc', tr('Back'))]
        : view === 'history' ? [hint('↩', tr('Open')), hint('esc', tr('Back'))]
        : view === 'say' ? [hint('↩', input.value.trim() || whom!.bare ? whom!.does ?? tr('Send') : tr('Open')), hint('esc', tr('Back'))]
        : [hint('↩', to ? tr('Say to “{name}”', { name: to }) : on ? tr('Ask~verb') : tr('Open')), hint('⇥', tabs ? tr('Message {name}', { name: tabs.name }) : on ? tr('Search') : tr('Ask~verb'))]))
  }

  /** The agent, connector or automation in the row that is chosen, which Tab takes into the field. With nothing typed the first row is nobody's choice yet. */
  const named = (): Whom | undefined => view === 'search' && (chosen || input.value.trim()) ? items[sel]?.to : undefined
  const write = (to: Whom, words = '') => {
    mic.hush()
    view = 'say'
    whom = to
    sought = words ? to.name : input.value
    input.value = words
    tag.replaceChildren(to.mark ? h('i', { class: 'sp-mark' }, to.mark) : icon(to.glyph), h('span', null, to.name))
    tag.title = to.at
    render()
    input.focus()
  }

  const turn = () => {
    mic.hush()
    if (view !== 'search') { view = 'search'; turned = 'search' } else turned = spot.classList.contains('asking') ? 'search' : 'ask'
    fresh = true
    render()
  }
  const show = (c: AskChat) => {
    mic.hush() // what is being said was for what stood here before
    anew = false
    chat = c
    view = 'chat'
    input.value = ''
    turned = undefined
    seen(c)
    render()
    input.focus()
  }
  /** Asks what is typed, in the chat that shows, or the one that was just being had. */
  const put = (q: string) => {
    if (!q.replace(/^[?？¿]\s*/, '').trim()) return
    if (view === 'chat' && answers(chat, q)) { input.value = ''; dress(); return }
    const l = anew ? undefined : lastChat()
    // What leads elsewhere takes the panel away, unless it has put something in its place already, or one has gone on
    // to another chat or begun to write.
    const c: AskChat = ask(q, view === 'chat' ? chat : l && !isAsking(l) ? l : undefined, () => { if (palette.isConnected && view === 'chat' && chat === c && !input.value.trim() && !mic.on) overlay.replaceChildren() })
    show(c)
  }
  /** What Return does. */
  const enter = () => {
    if (mic.on) { void mic.finish(); return }
    if (view === 'say') { const to = whom!, q = input.value.trim(); close(); if (q || to.bare) to.send(q, q, to.id); else to.go() }
    else if (view !== 'chat') pick(items[sel])
    else if (input.value.trim()) { if (aimed(input.value.trim())) say(); else put(input.value) }
  }
  /** Says it to the session in front. */
  const say = () => {
    if (view === 'say') { enter(); return }
    const q = input.value.trim(), aim = aimed(q), one = aim?.to ?? current(), what = aim ? aim.words : q
    if (mic.on) { aside = true; void mic.finish(); return }
    if (one && what) { close(); one.send(what, q) }
  }
  const back = () => {
    mic.hush()
    if (chat && view === 'chat' && waits(chat)) { answer(chat, false); return }
    if (view === 'search') { close(); return }
    input.value = view === 'say' ? sought : ''
    view = 'search'
    turned = undefined
    fresh = true
    render()
  }

  input.addEventListener('input', () => { mic.hush(); spoken = aside = false; if (!input.value) turned = undefined; fresh = true; if (view === 'chat' || view === 'say') dress(); else render() })
  input.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.isComposing) return
    if (commandFor(e) === 'findSession') { e.preventDefault(); close() }
    else if (e.key === 'Tab' && !e.shiftKey && named()) { e.preventDefault(); write(named()!) }
    else if (e.key === 'Tab' && view === 'say' && !e.shiftKey) e.preventDefault()
    else if (e.key === 'Tab' && ai) { e.preventDefault(); if (e.shiftKey) reach(-1); else turn() }
    else if (e.key === 'Backspace' && view === 'say' && !input.value) { e.preventDefault(); if (!e.repeat) back() }
    else if (view === 'chat' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); talk.scrollBy({ top: e.key === 'ArrowDown' ? 60 : -60 }) }
    else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); chosen = true; paint() }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); sel = Math.max(0, sel - 1); chosen = true; paint() }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (ai && (pc ? e.ctrlKey : e.metaKey)) say()
      else if (view === 'chat' && !mic.on && !input.value.trim()) { if (chat && !e.repeat) answer(chat, true, true) }
      else enter()
    }
    else if (e.key === 'Escape') { e.preventDefault(); if (mic.on) { aside = false; mic.hush(true) } else back() }
  })
  // The keyboard stays with the field: what is done meanwhile may give it to a terminal.
  const hold = () => { if (palette.isConnected && !palette.contains(document.activeElement)) input.focus() }
  /** ⇧Tab leads from the field to the buttons, and from there on Tab goes round them all. */
  const reach = (by: number) => {
    const all = [input, ...palette.querySelectorAll<HTMLElement>('button')].filter(b => b.tabIndex >= 0 && b.offsetParent)
    all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus()
  }
  palette.addEventListener('keydown', e => {
    if (e.target === input) return
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); back(); input.focus() }
    else if (e.key === 'Tab') { e.preventDefault(); reach(e.shiftKey ? -1 : 1) }
  })

  overlay.replaceChildren(h('div', { class: 'scrim', onclick: () => close() }), spot)
  // However the panel goes, nobody listens any longer.
  const gone = new MutationObserver(() => { if (!spot.isConnected) { gone.disconnect(); mic.hush() } })
  gone.observe(overlay, { childList: true })
  input.focus()
  const again = to ? whomBy(to) : undefined
  if (ai) {
    // An answer that waits, or one that is being worked on, is what one comes back for.
    const open = chats().find(c => waits(c)) ?? chats().find(c => c.news || isAsking(c))
    if (again) write(again, words)
    else if (words) { input.value = words; turned = 'ask' }
    if (open && !words) show(open)
    else render()
    const off = onAsk(() => {
      if (!palette.isConnected) { off(); return }
      if (chat && !chatById(chat.id)) { chat = undefined; if (view === 'chat') view = 'search' }
      if (view === 'chat' && chat && !isAsking(chat) && chat.news && lastTurn(chat)?.done) { seen(chat); return } // which says so again
      render()
      afterRender(() => setTimeout(hold, 40))
    })
    void askAgent().then(async k => { who = k ? await askName(k) : tr('No agent to ask'); if (palette.isConnected) dress() })
  } else if (again) write(again, words)
  else render()

  if (root && mode !== 'commands') {
    const path = root === '~' ? null : rootById(root)?.root.path
    if (fileCache?.root === root && Date.now() - fileCache.at < 30000) { files = fileCache.files; render() }
    else if (path) rpc<string[]>('fs.walk', { path, host: hostOf(root) }).then(f => { files = f; fileCache = { root, at: Date.now(), files: f }; if (input.isConnected) render() }).catch(() => { files = []; render() })
    else { files = []; render() }
  }
}
