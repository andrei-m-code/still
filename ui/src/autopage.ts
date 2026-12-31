// How automations look: the page of one, the form for a new one, and their rows in the Sessions list. What they do is
// in autos.ts.

import { type Auto, type When, type With } from './auto'
import { type Automation, type By, active, agentOf, automation, automations, change, dirsOf, farAutos, look, lookAgain, make, missing, nextOf, open, placesOf, removeAuto, review, runNow, setBy, setUp, shows, spare, standsAs, stopRun, switchOn, takesWords, tells, tooWide, turnOff, turnOn, waysOf } from './autos'
import { boot, rpc } from './bridge'
import { pickFolder } from './admin'
import { isOnline } from './connect'
import { connectors, dialog, newConnector } from './connectors'
import { currentView } from './layout'
import { locale } from './lang'
import { type AutoRun, type Session, agentName, invalidate, isLive, on, rt, save, sess, tildify, ws } from './store'
import { effortName, effortNow, envInfo, lacking, modelNow, models, openView } from './actions'
import { alert, clock, h, ibtn, icon, kindIcon, menuAt, type MenuItem, popup, prompt, setKids, toast } from './ui'
import { type DocView, setAutoPage } from './views'
import { hear } from './lang'
import { tr } from './words'

// ------------------------------------------------------------ in words

const hour = (at: string): string => { const [a, b] = at.split(':').map(Number); return new Date(2026, 0, 1, a, b).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) }
const day = (d: number, style: 'short' | 'long' = 'short'): string => new Date(2026, 0, 4 + d).toLocaleDateString(locale(), { weekday: style }) // 4 January 2026 is a Sunday
export function whenSaid(w: When | undefined): string {
  if (!w) return tr('On demand')
  if ('every' in w) return w.unit === 'hours' ? tr('Every {n#hour|hours}', { n: w.every }) : tr('Every {n#minute|minutes}', { n: w.every })
  const time = hour(w.at)
  if ('date' in w) return tr('Monthly on the {date}, at {time}', { date: w.date, time })
  if (!w.days) return tr('Every day at {time}', { time })
  return String(w.days) === '1,2,3,4,5' ? tr('Weekdays at {time}', { time }) : tr('{days} at {time}', { days: w.days.map(d => day(d)).join(', '), time })
}
/** How long until then, short. */
function until(t: number): string {
  const m = Math.max(1, Math.round((t - Date.now()) / 60e3))
  return m < 60 ? tr('in {n} min', { n: m }) : m < 48 * 60 ? tr('in {n} h', { n: Math.round(m / 60) }) : tr('in {n} d', { n: Math.round(m / 1440) })
}
const ago = (t: number): string => new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${new Date(t).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}, ${new Date(t).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}`

function whenMenu(now: When | undefined, set: (w: When | undefined) => void): MenuItem[] {
  const at = now && 'at' in now ? now.at : '09:00', same = (w: When | undefined) => JSON.stringify(w) === JSON.stringify(now)
  const item = (w: When | undefined): MenuItem => ({ label: whenSaid(w), checked: same(w), run: () => set(w) })
  const known: (When | undefined)[] = [undefined, { every: 15, unit: 'minutes' }, { every: 1, unit: 'hours' }, { at }, { at, days: [1, 2, 3, 4, 5] }, { at, days: [1] }]
  return [item(undefined), { sep: true }, ...(now && !known.some(same) ? [item(now)] : []), ...known.slice(1).map(item), { sep: true },
    { label: tr('Time…'), disabled: !now || !('at' in now), run: async () => {
      const r = await prompt(tr('Run at what time?'), tr('In 24 hours, such as 07:30.'), [{ value: at }], tr('Save'))
      const m = /^(\d{1,2})[:.](\d{2})$/.exec(r?.[0].trim() ?? '')
      if (!r || !now || !('at' in now)) return
      if (!m || +m[1] > 23 || +m[2] > 59) { toast(tr('That is no time of the day.'), true); return }
      set({ ...now, at: `${m[1].padStart(2, '0')}:${m[2]}` })
    } }]
}

const nameOf = (w: With, host?: string): string => (w.workspace ? placesOf(host).find(p => p.id === w.workspace || p.name === w.workspace)?.name ?? w.workspace : host ? w.folder! : tildify(dirsOf([w]).dirs[0].path))
/** The menu that adds a workspace or a folder. */
function addMenu(has: With[], add: (w: With) => void, host?: string): MenuItem[] {
  const free = placesOf(host).filter(p => !has.some(w => w.workspace === p.id || w.workspace === p.name))
  return [...free.map((p): MenuItem => ({ label: p.name, run: () => add({ workspace: p.id, change: false }) })), ...(free.length ? [{ sep: true }] : []),
    { label: tr('Choose Folder…'), icon: 'folder', run: async () => {
      const path = host ? await pickFolder(host, tr('Choose a folder'), tr('Add')) : await rpc<string | null>('dialog.folder', { message: tr('Choose a folder'), ok: tr('Add') })
      if (!path) return
      if (!host && tooWide(path)) { toast(tr('That folder holds everything. Choose one inside it.'), true); return }
      if (!has.some(w => w.folder === path)) add({ folder: path, change: false })
    } }]
}
/** What an automation works with, as chips: a click on one says whether it may be changed. */
function withChips(list: With[], set: (l: With[]) => void, host?: string): HTMLElement[] {
  const chips = list.map((w, i) => {
    const put = (x: With | null) => set(list.flatMap((y, j) => (j === i ? (x ? [x] : []) : [y]))), gone = !!dirsOf([w], host).gone
    const b: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip' + (gone ? ' warn' : ''), onclick: () => void menuAt(b, [
      { label: tr('Can Look'), checked: !w.change, run: () => put({ ...w, change: false }) }, { label: tr('Can Make Changes'), checked: w.change, run: () => put({ ...w, change: true }) },
      { sep: true }, { label: tr('Remove'), run: () => put(null) }]) },
    icon('folder'), h('span', null, nameOf(w, host)), h('small', null, gone ? tr('Missing') : w.change ? tr('can make changes') : tr('can look')))
    return b
  })
  const plus: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip add', onclick: () => void menuAt(plus, addMenu(list, w => set([...list, w]), host)) }, icon('plus'), h('span', null, tr('Workspace or Folder')))
  return [...chips, plus]
}

// ------------------------------------------------------------ a new one

/** `host` is another computer of one's own that is to have it. */
export function newAutomation(words = '', o: { when?: When; with?: With[]; host?: string; route?: string } = {}): void {
  const { host } = o
  if (host ? !isOnline(host) || !tells(host) : boot.web) return
  let when = o.when, list = o.with ?? [], routes = o.route !== undefined
  const use = new Set<string>()
  const text = h('textarea', { rows: 4, spellcheck: 'true', placeholder: tr('Every morning, tell me on Telegram what changed in my projects'), 'aria-label': tr('What should it do?') })
  text.value = words
  const at = h('button', { type: 'button', class: 'btn pick', onclick: () => void menuAt(at, whenMenu(when, w => { when = w; draw() })) })
  const then = h('button', { type: 'button', class: 'btn pick', onclick: () => void menuAt(then, [
    { label: tr('What I Said'), checked: !routes, run: () => { routes = false; draw() } },
    { label: tr('Automatic Routing'), note: tr('Each message goes to the agent it is for'), checked: routes, run: () => { routes = true; draw(); how.focus() } }]) })
  const how = h('textarea', { rows: 3, spellcheck: 'true', placeholder: tr('Invoices go to books. Ask me back if it isn’t clear.'), 'aria-label': tr('Routing details') })
  how.value = o.route ?? ''
  const dirs = h('div', { class: 'au-chips' }), ways = h('div', { class: 'au-chips' })
  const asIs = h('button', { class: 'btn', type: 'button', title: tr('For what needs no scripts: your words are its instructions'), onclick: () => go(true) }, tr('Use As Is'))
  const ok = h('button', { class: 'btn primary', type: 'submit' }, tr('Set Up'))
  const draw = () => {
    at.replaceChildren(h('span', null, when ? whenSaid(when) : tr('As I said, or on demand')), icon('chev'))
    then.replaceChildren(h('span', null, routes ? tr('Automatic Routing') : tr('What I Said')), icon('chev'))
    details.hidden = !routes
    text.placeholder = routes ? tr('Look for new messages from me on Telegram') : tr('Every morning, tell me on Telegram what changed in my projects')
    dirs.replaceChildren(...withChips(list, l => { list = l; draw() }, host))
    ways.replaceChildren(...waysOf(host).filter(c => c.can && !(routes && c.id === 'still')).map(c => {
      const b: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip' + (use.has(c.id) ? ' on' : ''), 'aria-pressed': String(use.has(c.id)), onclick: () => { if (!use.delete(c.id)) use.add(c.id); draw() } }, h('span', { class: 'conn-icon' }, c.icon || icon('plug')), h('span', null, c.name))
      return b
    }), host ? '' : h('button', { type: 'button', class: 'au-chip add', onclick: () => { close(); newConnector() } }, icon('plus'), h('span', null, tr('Connector'))))
    ok.disabled = !text.value.trim()
    asIs.disabled = ok.disabled || routes // that takes a script that looks for messages
  }
  const go = (plain: boolean) => {
    const said = text.value.trim()
    if (!said) return
    close()
    const all = waysOf(host).filter(c => use.has(c.id)).flatMap(c => Object.keys(c.can!).map(w => `${c.id}.${w}`))
    void make({ host, words: said, when, with: list, use: plain ? all : [...new Set(all)], asIs: plain, route: routes ? how.value.trim() : undefined }).catch(e => toast(String((e as Error)?.message ?? e), true))
  }
  const line = (label: string, el: HTMLElement) => h('div', { class: 'au-line' }, h('label', null, label), el)
  const details = line(tr('Routing details'), how)
  const { sheet, close } = dialog(host ? tr('New automation on {name}', { name: ws.hosts?.[host]?.name ?? '' }) : tr('New Automation'), [h('p', { class: 'conn-ask' }, tr('What should it do?')), text, line(tr('When'), at), line(tr('Then'), then), details, line(tr('Works with'), dirs), ...(host && !waysOf(host).some(c => c.can) ? [] : [line(tr('Connectors'), ways)]),
    h('p', { class: 'foot' }, tr('An agent sets it up with you and asks what isn’t clear. Nothing runs until you turn it on.'))], [asIs, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => close() }, tr('Cancel')), ok])
  sheet.classList.add('au-new')
  sheet.addEventListener('submit', e => { e.preventDefault(); go(false) })
  text.addEventListener('input', draw)
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sheet.requestSubmit() } })
  void envInfo(host).catch(() => {})
  draw()
  text.focus()
}

/** Asks for some lines of text. */
const words = (title: string, was: string, hint: string): Promise<string | null> => new Promise(done => {
  const text = h('textarea', { rows: 6, spellcheck: 'true', placeholder: hint, 'aria-label': title })
  text.value = was
  const { sheet, close } = dialog(title, [text], [h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => { close(); done(null) } }, tr('Cancel')), h('button', { class: 'btn primary', type: 'submit' }, tr('Save'))])
  sheet.classList.add('au-new')
  sheet.addEventListener('submit', e => { e.preventDefault(); close(); done(text.value.trim()) })
  text.focus()
})

// ------------------------------------------------------------ running, and what there is to do with one

/** Runs it with a few words more, which it may need. */
export async function askToRun(a: Automation): Promise<void> {
  if (!takesWords(a)) { runNow(a); return }
  const r = await prompt(tr('Run “{name}” now', { name: a.project.name }), a.about?.words ? tr('It needs to know a little more.') : tr('Add something for this run, or leave it empty.'), [{ placeholder: a.about?.words ?? tr('Just the ones from July') }], tr('Run Now'))
  if (!r) return
  if (a.about?.words && !r[0].trim()) { toast(a.about.words, true); return }
  runNow(a, r[0])
}
export function autoMenu(a: Automation): MenuItem[] {
  const how = standsAs(a), run = active(a)
  return [
    { label: tr('Open'), run: () => open(a) },
    ...(how !== 'setup' ? [{ label: takesWords(a) ? tr('Run Now…') : tr('Run Now'), icon: 'play', run: () => void askToRun(a) }] : []),
    ...(run ? [{ label: tr('Stop'), icon: 'stop', run: () => void stopRun(a, run) }] : []),
    ...(how === 'on' ? [{ label: tr('Turn Off'), run: () => turnOff(a) }] : []),
    { sep: true },
    ...(a.about ? [{ label: tr('Automatic Routing'), checked: a.about.route !== undefined, run: () => void change(a, { ...a.about!, route: a.about!.route === undefined ? '' : undefined }) }] : []),
    { label: tr('Change…'), icon: 'pencil', run: () => void setUp(a) },
    ...(a.host ? [] : [{ label: tr('Reveal in {fileManager}'), icon: 'folder', run: () => void rpc('reveal', { path: a.path }) }]),
    { sep: true },
    { label: tr('Remove…'), icon: 'trash', run: async () => {
      if (await alert(tr('Remove the automation “{name}”?', { name: a.project.name }), tr('Its folder goes with it: instructions, scripts, what it remembers, what is in its out folder, and its history. Its connectors stay.'), [tr('Remove'), tr('Cancel')], 0) === 0) await removeAuto(a)
    } },
  ]
}

const iconOf = (a: Automation): HTMLElement => h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock'))
/** What a row says at its right: what a run is at, when the next one is, or what is missing. */
export function says(a: Automation): { text: string; cls?: string; ring?: boolean } {
  if (a.host && !isOnline(a.host)) return { text: tr('Offline') }
  const run = active(a), r = run?.sid ? rt(run.sid) : undefined, how = standsAs(a), setup = a.state.setup ? rt(a.state.setup) : undefined
  if ((r?.attn && !r.attn.acked) || (how === 'setup' && setup?.attn && !setup.attn.acked)) return { text: tr('Needs input'), cls: 'input' }
  if (run) return { text: tr('Running'), ring: true }
  if (how === 'setup') return a.state.setup && isLive(a.state.setup) && setup?.agent === 'working' ? { text: tr('Setting up'), ring: true } : { text: a.about?.ready ? tr('Ready to turn on') : tr('Not finished') }
  if (how === 'paused') return { text: tr('Paused'), cls: 'failed' }
  const next = nextOf(a)
  return { text: how === 'on' ? (next ? until(next) : '') : a.about?.when ? tr('Off') : '' }
}

/** The automations of a computer under its row: this one's, or those of another of one's own. */
export function autoRows(sel: string | undefined, host = ''): HTMLElement[] {
  const all = host ? farAutos(host) : automations(), off = !!host && !isOnline(host)
  if (!all.length) return []
  if (!host) lookAgain()
  const key = '#automations' + host, unfolded = !ws.sidebar.folded?.includes(key)
  const head = h('div', { class: 'row proj conn-head' + (unfolded ? ' open' : ''), 'data-p': key, onclick: () => {
    const was = ws.sidebar.folded ?? []
    ws.sidebar.folded = unfolded ? [...was, key] : was.filter(x => x !== key)
    save()
    invalidate('sidebar')
  } },
  h('span', { class: 'glyph', title: unfolded ? tr('Fold') : tr('Unfold') }, icon('chev', 'chev')), icon('clock'), h('span', { class: 'name' }, tr('Automations')),
  off ? null : h('span', { class: 'acts' }, ibtn('plus', tr('New Automation'), () => newAutomation('', { host: host || undefined }))))
  if (!unfolded) return [head]
  const kids = h('div', { class: 'kids' }), v = ws.active && ws.canvases[ws.active] ? currentView(ws.canvases[ws.active]) : undefined
  for (const a of all) {
    // Those of another computer share one canvas: there it is the page or the conversation in front that says which.
    const here = host ? (v?.t === 'f' ? v.auto === a.id : !!sel && (a.state.setup === sel || a.state.review === sel || a.state.runs.some(r => r.sid === sel))) : ws.active === a.project.canvas && !(sel && sess(sel)?.project !== a.project.id), s = says(a), now = () => automation(a.id) ?? a
    const row = h('div', { class: 'row sess conn' + (here ? ' sel' : '') + (off ? ' off' : ''), role: 'option', 'data-sid': 'auto:' + a.id, 'aria-selected': String(here), title: `${a.project.name} · ${whenSaid(a.about?.when)}` },
      iconOf(a), h('span', { class: 'name' }, a.project.name),
      h('span', { class: 'meta' }, s.ring ? h('span', { class: 'st working', title: s.text }, h('i', { class: 'spinner' })) : s.text ? h('span', { class: 'st ' + (s.cls ?? 'dead') }, s.text) : null))
    row.addEventListener('click', () => open(now()))
    row.addEventListener('contextmenu', e => { e.preventDefault(); void popup(autoMenu(now()), e.clientX, e.clientY) })
    kids.append(row)
  }
  return [head, kids]
}

// ------------------------------------------------------------ the page

const OUT: Record<NonNullable<AutoRun['outcome']>, string> = { done: 'check', nothing: 'check', failed: 'warn', stopped: 'stop' }

export class AutoPage implements DocView {
  el: HTMLElement
  private body = h('div', { class: 'au-page' })
  private area?: HTMLTextAreaElement
  private poll = 0
  private name = ''
  dirty = false
  constructor(private readonly id: string, readonly key: string) {
    this.el = h('div', { class: 'doc au', tabindex: '-1' }, this.body)
    pages.add(this)
  }
  label(): string { return automation(this.id)?.project.name ?? (this.name || tr('Automation')) }
  mount(parent: HTMLElement): void {
    if (this.el.parentElement !== parent) parent.append(this.el)
    look(automation(this.id))
    this.draw()
    clearInterval(this.poll)
    this.poll = window.setInterval(() => { if (document.hasFocus() && !this.id.includes('/')) lookAgain(); this.draw() }, 5000)
  }
  unmount(): void { clearInterval(this.poll); this.el.remove() }
  focus(): void { this.el.focus({ preventScroll: true }) }
  dispose(): void { pages.delete(this); this.unmount() }
  openFind(): void {}
  refresh(): void { look(automation(this.id)) }

  edit(): void {
    const a = automation(this.id)
    if (!a || this.area) return
    this.area = h('textarea', { class: 'au-edit', spellcheck: 'true', 'aria-label': tr('Instructions') })
    this.area.value = a.instructions.trim()
    this.area.addEventListener('input', () => { this.dirty = true })
    this.area.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); this.leave() }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.keep() }
    })
    this.draw()
    this.area.focus()
  }
  private leave(): void { this.area = undefined; this.dirty = false; this.draw() }
  private keep(): void { const a = automation(this.id), t = this.area?.value ?? ''; this.leave(); if (a && t.trim()) void this.rewrite(a, t) }
  /** A script does what it did, whatever its instructions say now. */
  private async rewrite(a: Automation, t: string): Promise<void> {
    const other = t.trim() !== a.instructions.trim()
    await change(a, null, t)
    if (!other || !a.about?.check || a.about.agent) return
    if (await alert(tr('Change its script as well?'), tr('It runs as a script, with no agent, so new instructions change nothing by themselves. An agent can bring the script in line with them. You turn it on again afterwards.'), [tr('Change Script'), tr('Not Now')]) === 0) void review(automation(this.id) ?? a, true)
  }

  draw(): void {
    const a = automation(this.id)
    if (!this.el.isConnected) return
    if (!a) {
      const host = this.id.includes('/') ? this.id.slice(0, this.id.lastIndexOf('/')) : ''
      setKids(this.body, [h('p', { class: 'foot' }, host && !tells(host) ? tr('Its computer isn’t connected.') : tr('This automation is gone.'))])
      return
    }
    this.name = a.project.name
    const about = a.about, how = standsAs(a), now = () => automation(this.id) ?? a
    const set = (f: (x: Auto) => void) => { const x = now(); if (!x.about) return; const copy = structuredClone(x.about); f(copy); void change(x, copy) }
    const more: HTMLButtonElement = ibtn('more', tr('More'), () => void menuAt(more, autoMenu(now())))
    const next = nextOf(a), agent = agentOf(a)
    const face: HTMLButtonElement = h('button', { class: 'au-icon', title: tr('Change the icon'), onclick: async () => {
      const r = await prompt(tr('Icon'), tr('One emoji.'), [{ value: now().about?.icon ?? '' }], tr('Save'))
      if (r) set(x => { x.icon = r[0].trim() })
    } }, about?.icon || icon('clock'))
    const away = !!a.host && !isOnline(a.host), top = h('header', { class: 'au-top' }, face,
      h('h1', null, a.project.name), h('span', { class: 'grow' }),
      how === 'setup' || !about?.when ? null : h('button', { class: 'toggle' + (how === 'on' ? ' on' : ''), role: 'switch', disabled: away, 'aria-checked': String(how === 'on'), title: how === 'on' ? tr('On') : tr('Off'), onclick: () => { const x = now(); if (standsAs(x) === 'on') turnOff(x); else switchOn(x) } }),
      how === 'setup' ? null : h('button', { class: 'btn', disabled: away, onclick: () => void askToRun(now()) }, takesWords(a) ? tr('Run Now…') : tr('Run Now')), more)
    const at: HTMLButtonElement = h('button', { class: 'au-when', onclick: () => void menuAt(at, whenMenu(now().about?.when, w => set(x => { x.when = w }))) }, whenSaid(about?.when), icon('updown'))
    const sub = h('p', { class: 'au-sub' }, at, ...[
      next && tr('Next: {time}', { time: ago(next) }), about?.check && a.state.checked && tr('Checked at {time}', { time: ago(a.state.checked) }),
      how === 'on' && about?.when && about.agent && (a.host ? a.spare : spare(agent)) && tr('Waiting: the last 20% of {agent}’s limits are left for you', { agent: agentName(agent) }),
    ].filter((x): x is string => !!x).map(x => h('span', null, x)))
    const off = away ? h('section', { class: 'au-card' }, h('p', null, tr('Its computer isn’t connected.'))) : null
    setKids(this.body, [top, sub, ...(off ? [off] : this.standing(a)), this.told(a), ...this.routes(a), this.works(a, set), this.by(a), this.past(a)])
  }

  /** What it takes yet to turn it on, or why it was paused. */
  private standing(a: Automation): HTMLElement[] {
    const how = standsAs(a), lacks = missing(a), now = () => automation(this.id) ?? a
    if (how === 'paused') return [h('section', { class: 'au-card warn' }, h('p', null, tr('Paused: {why}', { why: hear(a.state.paused!) })), ...this.agrees(a), h('div', { class: 'au-acts' }, h('button', { class: 'btn', onclick: () => void setUp(now()) }, tr('Change…')), h('button', { class: 'btn primary', onclick: () => void turnOn(now()) }, tr('Turn On'))))]
    const ways = lacks.map(id => { const c = waysOf(a.host).find(x => x.id === id); return h('div', { class: 'au-step' }, icon('plug'), h('span', { class: 'grow' }, a.host ? tr('{name} isn’t connected yet. Connect it on that computer.', { name: c?.name ?? id }) : tr('{name} isn’t connected yet', { name: c?.name ?? id })), a.host ? null : h('button', { class: 'btn', onclick: () => { const p = connectors().find(x => x.id === id)?.project; if (p?.sessions.length) openView({ t: 's', sid: p.sessions.at(-1)! }); else newConnector(id) } }, tr('Connect…'))) })
    if (how !== 'setup') return ways.length ? [h('section', { class: 'au-card' }, ...ways)] : []
    if (!a.about?.ready) return [h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still setting it up.')), ...ways, h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void setUp(now()) }, tr('Go On'))))]
    const tried = a.state.runs.filter(r => r.by === 'test').at(-1)
    return [h('section', { class: 'au-card' }, h('p', null, tr('It is ready. This is what you agree to:')), ...this.agrees(a), ...ways, h('div', { class: 'au-acts' },
      h('button', { class: 'btn', onclick: () => void setUp(now()) }, tr('Change…')),
      h('button', { class: 'btn', title: a.about.agent ? tr('Runs it once. Its connectors only read, its workspaces and folders can’t be changed, and it says what it would have sent.') : tr('Runs its script once. Its connectors only read, and the script is told that this is a test.'), disabled: !!lacks.length || !!active(a), onclick: () => runNow(now(), '', true) }, tried ? tr('Try Again') : tr('Try It')),
      h('button', { class: 'btn primary', disabled: !!lacks.length, onclick: () => void turnOn(now()) }, tr('Turn On'))))]
  }
  private agrees(a: Automation): HTMLElement[] {
    const may = a.about?.may, all = waysOf(a.host), item = (glyph: string, text: string, mono = false) => h('li', null, icon(glyph), h('span', { class: mono ? 'mono' : '' }, text))
    const out = [item('clock', whenSaid(a.about?.when))]
    if (a.about && !a.about.agent) out.push(item('shell', tr('Runs its script, with no agent and no tokens')))
    for (const w of a.about?.with ?? []) out.push(item('folder', w.change ? tr('Reads and changes {name}', { name: nameOf(w, a.host) }) : tr('Reads {name}', { name: nameOf(w, a.host) })))
    for (const u of may?.use ?? []) { const p = u.split('.'), c = all.find(x => x.id === p[0]); out.push(item('plug', `${c?.name ?? p[0]}${p.length === 3 ? ` (${p[1]})` : ''}: ${hear(c?.can?.[p.at(-1)!] ?? p.at(-1)!)}`)) }
    for (const r of may?.run ?? []) out.push(item('shell', r, true))
    if (may?.web.length) out.push(item('globe', may.web.join(', ')))
    return [h('ul', { class: 'au-list' }, ...out)]
  }
  private told(a: Automation): HTMLElement {
    const head = h('h4', null, tr('Instructions'), h('span', { class: 'grow' }), this.area || (a.host && !isOnline(a.host)) ? null : h('button', { class: 'au-link', title: tr('An agent compares what it does with these instructions, and tells you what differs'), onclick: () => void review(automation(this.id) ?? a) }, tr('Review')),
      this.area || (a.host && !isOnline(a.host)) ? null : h('button', { class: 'au-link', onclick: () => this.edit() }, tr('Edit')))
    return h('section', null, head, this.area ?? h('div', { class: 'au-told' }, a.instructions.trim()),
      this.area ? h('div', { class: 'au-acts' }, h('button', { class: 'btn', onclick: () => this.leave() }, tr('Cancel')), h('button', { class: 'btn primary', onclick: () => this.keep() }, tr('Save'))) : null)
  }
  /** How it routes, in the person's words: its agent reads them at each run, so they count from the next one on. */
  private routes(a: Automation): HTMLElement[] {
    const r = a.about?.route
    if (r === undefined) return []
    const edit = async () => {
      const x = automation(this.id), t = x?.about && await words(tr('Routing details'), x.about.route ?? '', tr('Invoices go to books. Ask me back if it isn’t clear.')), y = automation(this.id)
      if (typeof t === 'string' && y?.about) void change(y, { ...y.about, route: t })
    }
    return [h('section', null, h('h4', null, tr('Automatic Routing'), h('span', { class: 'grow' }), a.host && !isOnline(a.host) ? null : h('button', { class: 'au-link', onclick: () => void edit() }, tr('Edit'))),
      h('div', { class: 'au-told' + (r ? '' : ' none') }, r || tr('Each message goes to the agent it is for. Add details to say how.')))]
  }
  private works(a: Automation, set: (f: (x: Auto) => void) => void): HTMLElement {
    const used = [...new Set((a.about?.may.use ?? []).map(u => u.split('.')[0]))].map(id => { const c = waysOf(a.host).find(x => x.id === id); return h('span', { class: 'au-chip still' }, h('span', { class: 'conn-icon' }, c?.icon || icon('plug')), h('span', null, c?.name ?? id)) })
    return h('section', null, h('h4', null, tr('Works with')), h('div', { class: 'au-chips' }, ...used, ...withChips(a.about?.with ?? [], l => set(x => { x.with = l }), a.host)))
  }
  /** The agent, its model and effort, and what happens if a run is still going: one quiet line. */
  private by(a: Automation): HTMLElement {
    const st = a.state, agent = agentOf(a), host = a.host ?? '', put = (by: By) => { setBy(automation(this.id) ?? a, by); this.draw() }
    const like = { id: 'auto:' + a.id, kind: agent, model: st.model, effort: st.effort, ...(host && { host, appsOwn: true }) } as Session // what a session with these would run on
    const pick = (text: string, items: () => MenuItem[] | Promise<MenuItem[]>, glyph?: string) => { const b: HTMLButtonElement = h('button', { class: 'conn-by', onclick: async () => void menuAt(b, await items()) }, glyph ? icon(glyph) : null, text, icon('updown', 'dim')); return b }
    return h('div', { class: 'au-by' }, ...(a.about && !a.about.agent ? [h('span', { class: 'conn-by' }, icon('shell'), tr('A script, no agent'))] : [
      pick(agentName(agent), () => (['claude', 'codex'] as const).map(k => ({ label: agentName(k), mark: kindIcon(k), checked: k === agent, note: lacking(k, host) ? tr('Not installed') : undefined, run: () => put({ agent: k, model: undefined, effort: undefined }) })), kindIcon(agent)),
      pick(modelNow(like) || tr('Default'), async () => [{ label: tr('Default'), checked: !st.model, run: () => put({ model: undefined, effort: undefined }) }, ...(await models(agent, host)).map(m => ({ label: m.name, checked: st.model === m.id, run: () => put({ model: m.id }) }))]),
      pick(effortName(effortNow(like)) || tr('Default'), async () => [{ label: tr('Default'), checked: !st.effort, run: () => put({ effort: undefined }) }, ...((await models(agent, host)).find(m => m.id === st.model)?.efforts ?? ['low', 'medium', 'high']).map(e => ({ label: effortName(e), checked: st.effort === e, run: () => put({ effort: e }) }))])]),
      a.about?.when ? pick(st.meet === 'skip' ? tr('Skips a run while one is going') : tr('Waits while a run is going'), () => [
        { label: tr('Wait'), note: tr('One more run starts afterwards'), checked: !st.meet, run: () => put({ meet: undefined }) }, { label: tr('Skip'), note: tr('This time is left out'), checked: st.meet === 'skip', run: () => put({ meet: 'skip' }) }]) : null)
  }
  private past(a: Automation): HTMLElement {
    const runs = [...a.state.runs].reverse()
    return h('section', null, h('h4', null, tr('History')), runs.length ? h('div', { class: 'au-runs' }, ...runs.map(r => this.run(r))) : h('p', { class: 'foot' }, tr('Nothing has run yet. Runs are kept for a week.')))
  }
  private run(r: AutoRun): HTMLElement {
    const s = r.sid ? rt(r.sid) : undefined, asks = r.stage === 'running' && s?.attn && !s.attn.acked
    const text = r.stage === 'waiting' ? tr('Waiting') : r.stage === 'check' ? tr('Checking') : r.stage === 'running' ? (asks ? tr('Needs input: {what}', { what: s!.attn!.msg }) : tr('Running'))
      : r.summary ? hear(r.summary) : r.outcome === 'stopped' ? tr('Stopped') : r.outcome === 'failed' ? tr('Failed') : tr('Done')
    const el = h('div', { class: 'au-run' + (asks ? ' asks' : r.outcome === 'failed' ? ' failed' : '') + (r.sid ? ' to' : ''), role: r.sid ? 'button' : undefined, tabindex: r.sid ? '0' : undefined, 'data-run': r.id },
      r.stage === 'over' ? icon(OUT[r.outcome!]) : r.stage === 'waiting' ? icon('clock') : h('i', { class: 'spinner' }),
      h('span', { class: 'au-at' }, ago(r.began ?? r.at)), h('span', { class: 'grow' }, text, r.words ? h('small', null, `“${r.words}”`) : null, r.by === 'test' ? h('small', null, tr('Test')) : null),
      r.stage !== 'over' ? h('button', { class: 'btn', onclick: (e: Event) => { e.stopPropagation(); const x = automation(this.id), y = x?.state.runs.find(y => y.id === r.id); if (x && y) void stopRun(x, y) } }, tr('Stop')) : r.ended && r.began ? h('span', { class: 'au-took' }, took(r.ended - r.began)) : null)
    const go = () => { if (r.sid && sess(r.sid)) shows.talk(r.sid) }
    el.addEventListener('click', go)
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === el) go() })
    return el
  }
}
const took = (ms: number): string => (ms < 60e3 ? tr('{n} s', { n: Math.max(1, Math.round(ms / 1000)) }) : tr('{n} min', { n: Math.round(ms / 60e3) }))

const pages = new Set<AutoPage>()
on('sidebar', () => { for (const p of pages) p.draw() })
setAutoPage((id, key) => new AutoPage(id, key))
