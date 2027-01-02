// How automations look: the page of one, the form for a new one, and their rows in the Sessions list. What they do is
// in autos.ts.

import { type Auto, type When, type Linked, watches } from './auto'
import { type Automation, type By, active, agentOf, automation, automations, change, dirsOf, farAutos, follow, look, lookAgain, make, missing, nextOf, open, placesOf, removeAuto, runNow, setBy, setUp, shows, spare, standsAs, stopRun, switchOn, takesWords, tells, tooWide, turnOff, turnOn, waysOf } from './autos'
import { boot, rpc } from './bridge'
import { OwnPage, field, nameRow, setUpButton } from './ownpage'
import { card, row } from './form'
import { gist } from './connector'
import { STILL } from './itself'
import { pickFolder } from './admin'
import { isOnline } from './connect'
import { connectors, dialog, newConnector, openConnector } from './connectors'
import { currentView } from './layout'
import { locale } from './lang'
import { type AutoRun, type Session, agentName, basename, invalidate, isLive, on, proj, rt, save, sess, tildify, visibleProjects, workspaceAt, ws } from './store'
import { effortName, effortNow, envInfo, lacking, modelNow, models } from './actions'
import { alert, clock, h, ibtn, icon, kindIcon, menuAt, type MenuItem, popup, prompt, toast } from './ui'
import { setAutoPage } from './views'
import { hear } from './lang'
import { tr } from './words'

/** What a connector goes by. Still, which is one for automations too, by its own icon. */
const wayIcon = (c?: { id: string; icon?: string }): HTMLElement => h('span', { class: 'conn-icon' }, c?.id === STILL ? h('img', { src: 'icon.png', alt: '', draggable: 'false' }) : c?.icon || icon('plug'))

// ------------------------------------------------------------ in words

const hour = (at: string): string => { const [a, b] = at.split(':').map(Number); return new Date(2026, 0, 1, a, b).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) }
const day = (d: number, style: 'short' | 'long' = 'short'): string => new Date(2026, 0, 4 + d).toLocaleDateString(locale(), { weekday: style }) // 4 January 2026 is a Sunday
/** `whole` names a watched folder with its path. */
export function whenSaid(w: When | undefined, whole = false): string {
  if (!w) return tr('On demand')
  if ('folder' in w) {
    const folder = whole ? tildify(w.folder) : basename(w.folder) || w.folder
    return w.names ? tr('When {names} arrive or change in {folder}', { names: w.names.join(', '), folder }) : tr('When files arrive or change in {folder}', { folder })
  }
  if ('every' in w) return w.unit === 'hours' ? (w.every === 1 ? tr('Every hour') : tr('Every {n} {n#hour|hours}', { n: w.every })) : w.every === 1 ? tr('Every minute') : tr('Every {n} {n#minute|minutes}', { n: w.every })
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
/** The same as one would say it: in 20 minutes, in 3 hours, tomorrow, in 3 days. */
function soonSaid(t: number): string {
  const now = Date.now(), m = Math.max(1, Math.round((t - now) / 60e3)), midnight = (x: number) => new Date(x).setHours(0, 0, 0, 0), days = Math.round((midnight(t) - midnight(now)) / 864e5), say = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' })
  return m < 60 ? say.format(m, 'minute') : !days || m < 12 * 60 ? say.format(Math.round(m / 60), 'hour') : say.format(days, 'day')
}
const fully = (t: number): string => new Date(t).toLocaleString(locale(), { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })
const ago = (t: number): string => new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${new Date(t).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}, ${new Date(t).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}`

/** A folder that somebody picks, on this computer or another of theirs. Nothing if it holds everything. */
async function chooseFolder(host?: string): Promise<string | undefined> {
  const path = host ? await pickFolder(host, tr('Choose a folder'), tr('Add')) : await rpc<string | null>('dialog.folder', { message: tr('Choose a folder'), ok: tr('Add') })
  if (!path) return
  if (!host && tooWide(path)) { toast(tr('That folder holds everything. Choose one inside it.'), true); return }
  return path
}
function whenMenu(now: When | undefined, set: (w: When | undefined) => void, host?: string): MenuItem[] {
  const files = watches(now)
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
    } }, { label: tr('Files in a Folder…'), run: async () => { const folder = await chooseFolder(host); if (folder) set({ ...files, folder }) } },
    ...(files ? [{ sep: true }, { label: tr('File Names…'), note: files.names?.join(', ') ?? tr('All files'), run: async () => {
      const r = await prompt(tr('Which files?'), tr('Names with * for what varies, separated by commas. Empty: all files.'), [{ value: files.names?.join(', ') ?? '', placeholder: '*.pdf, scan-*' }], tr('Save'))
      if (!r) return
      const names = r[0].split(',').map(x => x.trim()).filter(Boolean)
      set({ ...files, names: names.length ? names : undefined })
    } },
    { label: tr('Folders Inside Count Too'), checked: !!files.inside, run: () => set({ ...files, inside: !files.inside }) },
    { label: tr('Deleted Files Count Too'), checked: !!files.gone, run: () => set({ ...files, gone: !files.gone }) }] : [])]
}

const nameOf = (w: Linked, host?: string): string => (w.workspace ? placesOf(host).find(p => p.id === w.workspace || p.name === w.workspace)?.name ?? w.workspace : host ? w.folder! : tildify(dirsOf([w]).dirs[0].path))
/** The menu that adds a workspace or a folder. */
function workspaceMenu(has: Linked[], add: (w: Linked) => void, host?: string): MenuItem[] {
  const free = placesOf(host).filter(p => !has.some(w => w.workspace === p.id || w.workspace === p.name))
  return [...free.map((p): MenuItem => ({ label: p.name, run: () => add({ workspace: p.id, change: false }) })), ...(free.length ? [{ sep: true }] : []),
    { label: tr('Choose Folder…'), icon: 'folder', run: async () => {
      const path = await chooseFolder(host)
      if (path && !has.some(w => w.folder === path)) add({ folder: path, change: false })
    } }]
}
/** The workspaces and folders of a new one, as chips: a click on one says whether it may be changed. */
function workspaceChips(list: Linked[], set: (l: Linked[]) => void, host?: string): HTMLElement[] {
  const chips = list.map((w, i) => {
    const put = (x: Linked | null) => set(list.flatMap((y, j) => (j === i ? (x ? [x] : []) : [y]))), gone = !!dirsOf([w], host).gone
    const b: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip' + (gone ? ' warn' : ''), onclick: () => void menuAt(b, [
      { label: tr('Can Look'), checked: !w.change, run: () => put({ ...w, change: false }) }, { label: tr('Can Make Changes'), checked: w.change, run: () => put({ ...w, change: true }) },
      { sep: true }, { label: tr('Remove'), run: () => put(null) }]) },
    icon('folder'), h('span', null, nameOf(w, host)), h('small', null, gone ? tr('Missing') : w.change ? tr('can make changes') : tr('can look')))
    return b
  })
  const plus: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip add', onclick: () => void menuAt(plus, workspaceMenu(list, w => set([...list, w]), host)) }, icon('plus'), h('span', null, tr('Workspace or Folder')))
  return [...chips, plus]
}

/** What a new one may use, to tick: Still, which it has unless that is taken away, each connector there is, and a way to another. */
function wayList(use: Set<string>, host: string | undefined, another: () => void): HTMLElement[] {
  return [...waysOf(host).filter(c => c.can).map(c => {
    const for_ = host || c.id === STILL ? '' : gist(connectors().find(x => x.id === c.id)?.project.connector?.instructions ?? '').split('\n')[0]
    const says = c.id === STILL ? tr('Passes messages to your sessions, and starts new ones') : c.ok ? for_ : tr('Needs a password')
    return h('label', null, wayIcon(c), h('span', null, c.name, says ? h('small', c.ok ? null : { class: 'warn' }, says) : null),
      h('input', { type: 'checkbox', checked: use.has(c.id), 'aria-label': c.name, onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) use.add(c.id); else use.delete(c.id) } }))
  }), ...(host ? [] : [h('button', { type: 'button', onclick: another }, h('span', { class: 'conn-icon' }, icon('plus')), h('span', null, tr('New Connector…')))])]
}

// ------------------------------------------------------------ a new one

/** What was filled in when its person went to make a connector for it first: it is there when they come back. */
let begun: { name: string; icon: string; when: string; words: string; list: Linked[]; use: Set<string> } | undefined

/** `host` is another computer of one's own that is to have it. */
export function newAutomation(words = '', o: { when?: string; workspaces?: Linked[]; host?: string } = {}): void {
  const { host } = o
  if (host ? !isOnline(host) || !tells(host) : boot.web) return
  const had = host || words || o.when || o.workspaces ? undefined : begun
  if (had) begun = undefined
  let list = had?.list ?? o.workspaces ?? []
  const use = had?.use ?? new Set([STILL]), head = nameRow('clock', tr('Morning brief'), had?.icon)
  head.name.value = had?.name ?? ''
  const when = h('textarea', { class: 'own-when', rows: 1, spellcheck: 'true', placeholder: tr('Every weekday at 8, or when a PDF lands in Downloads. Empty: only when I run it.'), 'aria-label': tr('When') })
  const text = h('textarea', { class: 'own-words', rows: 7, spellcheck: 'true', 'aria-label': tr('Instructions'),
    placeholder: `${tr('Look at what changed in my projects since yesterday, and send me a short summary on Telegram.')}\n\n${tr('Or: read what I write to my Telegram bot, and pass each message on to the session it is for. Invoices go to books. Ask me if it isn’t clear.')}` })
  when.value = had?.when ?? o.when ?? ''
  text.value = had?.words ?? words
  const dirs = h('div', { class: 'au-chips' }), ways = h('div', { class: 'own-ticks' }), ok = setUpButton()
  const draw = () => {
    dirs.replaceChildren(...workspaceChips(list, l => { list = l; draw() }, host))
    ok.disabled = !text.value.trim()
  }
  const { sheet, close } = dialog(host ? tr('New automation on {name}', { name: ws.hosts?.[host]?.name ?? '' }) : tr('New Automation'), [head.el, field(tr('When'), when), field(tr('Instructions'), text), field(tr('Workspaces'), dirs), ...(host && !waysOf(host).some(c => c.can) ? [] : [field(tr('Connectors'), ways)]),
    h('p', { class: 'foot' }, tr('An agent sets it up with you and asks what isn’t clear. Nothing runs until you turn it on.'))], [h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => close() }, tr('Cancel')), ok])
  sheet.classList.add('au-new')
  ways.replaceChildren(...wayList(use, host, () => {
    begun = { name: head.name.value, icon: head.icon(), when: when.value, words: text.value, list, use }
    close()
    newConnector()
  }))
  sheet.addEventListener('submit', e => {
    e.preventDefault()
    const said = text.value.trim()
    if (!said) return
    close()
    const all = waysOf(host).filter(c => use.has(c.id)).flatMap(c => Object.keys(c.can!).map(w => `${c.id}.${w}`))
    void make({ host, words: said, name: head.name.value, icon: head.icon(), when: when.value.trim(), workspaces: list, use: all }).catch(e => toast(String((e as Error)?.message ?? e), true))
  })
  text.addEventListener('input', draw)
  for (const x of [when, text]) x.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sheet.requestSubmit() } })
  void envInfo(host).catch(() => {})
  draw()
  ;(words ? text : head.name).focus()
}

// ------------------------------------------------------------ running, and what there is to do with one

/** Runs it with a few words more, which it may need. */
export async function askToRun(a: Automation): Promise<void> {
  if (!takesWords(a)) { runNow(a); return }
  const r = await prompt(tr('Run “{name}” now', { name: a.project.name }), a.about?.words ? tr('It needs to know a little more.') : tr('Add something for this run, or leave it empty.'), [{ placeholder: a.about?.words ?? tr('Just the ones from July') }], tr('Run Now'))
  if (!r) return
  if (a.about?.words && !r[0].trim()) { toast(a.about.words, true); return }
  runNow(a, r[0])
}
export const callIt = (a: Automation, name: string): void => { const x = name.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 60); if (a.about && x && x !== a.project.name) void change(a, { ...a.about, name: x }) }
async function askToRemove(a: Automation): Promise<void> {
  if (await alert(tr('Remove the automation “{name}”?', { name: a.project.name }), tr('Its folder goes with it: instructions, scripts, what it remembers, what is in its out folder, and its history. Its connectors stay.'), [tr('Remove'), tr('Cancel')], 0) === 0) await removeAuto(a)
}
/** What is wanted of one without going to its page, where the rest is. */
export function autoMenu(a: Automation): MenuItem[] {
  const how = standsAs(a), run = active(a)
  return [
    ...(how !== 'setup' ? [{ label: takesWords(a) ? tr('Run Now…') : tr('Run Now'), icon: 'play', run: () => void askToRun(a) }] : []),
    ...(run ? [{ label: tr('Stop'), icon: 'stop', run: () => void stopRun(a, run) }] : []),
    ...(how === 'on' && a.about!.when ? [{ label: tr('Turn Off'), run: () => turnOff(a) }] : how === 'off' && a.about!.when ? [{ label: tr('Turn On'), run: () => switchOn(a) }] : []),
    ...(how === 'setup' ? [] : [{ sep: true }]),
    ...(a.host ? [] : [{ label: tr('Reveal in {fileManager}'), icon: 'folder', run: () => void rpc('reveal', { path: a.path }) }, { sep: true }]),
    { label: tr('Remove'), icon: 'trash', run: () => void askToRemove(a) },
  ]
}

const iconOf = (a: Automation): HTMLElement => h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock'))
/** What a row says at its right: what a run is at, when the next one is, or what is missing. */
export function says(a: Automation): { text: string; cls?: string; ring?: boolean } {
  if (a.host && !isOnline(a.host)) return { text: tr('Offline') }
  const run = active(a), r = run?.sid ? rt(run.sid) : undefined, how = standsAs(a), setup = a.state.editor ? rt(a.state.editor) : undefined
  if ((r?.attn && !r.attn.acked) || (how === 'setup' && setup?.attn && !setup.attn.acked)) return { text: tr('Needs input'), cls: 'input' }
  if (run) return { text: tr('Running'), ring: true }
  if (how === 'setup') return a.state.editor && isLive(a.state.editor) && setup?.agent === 'working' ? { text: tr('Setting up'), ring: true } : { text: a.about?.ready ? tr('Ready to turn on') : tr('Not finished') }
  if (how === 'paused') return { text: tr('Paused'), cls: 'failed' }
  const next = nextOf(a)
  if (how === 'on' && watches(a.about!.when)) return a.state.lost ? { text: tr('Missing'), cls: 'failed' } : { text: tr('Watching') }
  return { text: how === 'on' ? (next ? until(next) : '') : a.about?.when ? tr('Off') : '' }
}

/** The automations of a computer under its row: this one's, or those of another of one's own. */
/** `talks`: the rows of conversations, as far as they show. */
export function autoRows(sel: string | undefined, host: string, talks: (ids: (string | undefined)[]) => HTMLElement[]): HTMLElement[] {
  const all = host ? farAutos(host) : automations(), off = !!host && !isOnline(host)
  if (!all.length) return []
  if (!host) lookAgain()
  const key = '#automations' + host, unfolded = !ws.sidebar.folded?.includes(key)
  const head = h('div', { class: 'row proj conn-head bare' + (unfolded ? ' open' : ''), 'data-p': key, onclick: () => {
    const was = ws.sidebar.folded ?? []
    ws.sidebar.folded = unfolded ? [...was, key] : was.filter(x => x !== key)
    save()
    invalidate('sidebar')
  } },
  h('span', { class: 'glyph', title: unfolded ? tr('Fold') : tr('Unfold') }, icon('chev', 'chev')), h('span', { class: 'name' }, tr('Automations')),
  off ? null : h('span', { class: 'acts' }, ibtn('plus', tr('New Automation'), () => newAutomation('', { host: host || undefined }))))
  if (!unfolded) return [head]
  const kids = h('div', { class: 'kids' }), v = ws.active && ws.canvases[ws.active] ? currentView(ws.canvases[ws.active]) : undefined
  for (const a of all) {
    // Those of another computer share one canvas: there it is the page or the conversation in front that says which.
    const here = host ? (v?.t === 'f' ? v.auto === a.id : !!sel && (a.state.editor === sel || a.state.runs.some(r => r.sid === sel))) : ws.active === a.project.canvas && !(sel && sess(sel)?.project !== a.project.id), s = says(a), now = () => automation(a.id) ?? a
    const next = standsAs(a) === 'on' ? nextOf(a) : undefined, under = talks([a.state.editor]), own = under.some(r => r.dataset.sid === sel)
    const row = h('div', { class: 'row sess conn' + (here && !own ? ' sel' : '') + (off ? ' off' : ''), role: 'option', 'data-sid': 'auto:' + a.id, 'aria-selected': String(here && !own), title: [a.project.name, whenSaid(a.about?.when), next && tr('Next: {time}', { time: fully(next) })].filter(Boolean).join(' · ') },
      iconOf(a), h('span', { class: 'name' }, a.project.name),
      h('span', { class: 'meta' }, s.ring ? h('span', { class: 'st working', title: s.text }, h('i', { class: 'spinner' })) : s.text ? h('span', { class: 'st ' + (s.cls ?? 'dead') }, s.text) : null))
    row.addEventListener('click', () => open(now()))
    row.addEventListener('contextmenu', e => { e.preventDefault(); void popup(autoMenu(now()), e.clientX, e.clientY) })
    kids.append(row, ...under)
  }
  return [head, kids]
}

// ------------------------------------------------------------ the page

const OUT: Record<NonNullable<AutoRun['outcome']>, string> = { done: 'check', nothing: 'check', failed: 'warn', stopped: 'stop' }

export class AutoPage extends OwnPage {
  private name = ''
  constructor(private readonly id: string, key: string) { super(key); pages.add(this) }
  label(): string { return automation(this.id)?.project.name ?? (this.name || tr('Automation')) }
  dispose(): void { pages.delete(this); super.dispose() }
  protected read(now: boolean): void { if (now) look(automation(this.id)); else if (!this.id.includes('/')) lookAgain() }
  protected instructions(): string { return automation(this.id)?.instructions.trim() ?? '' }
  protected rewrite(t: string): void { const a = automation(this.id); if (a) void this.instruct(a, t) }
  /** A script does what it did, whatever its instructions say now. */
  private async instruct(a: Automation, t: string): Promise<void> {
    const other = t.trim() !== a.instructions.trim()
    await change(a, null, t)
    if (!other || !a.about?.check || a.about.agent) return
    if (await alert(tr('Change its script as well?'), tr('It runs as a script, with no agent, so new instructions change nothing by themselves. An agent can bring the script in line with them. You turn it on again afterwards.'), [tr('Change Script'), tr('Not Now')]) === 0) void follow(automation(this.id) ?? a)
  }

  protected show(): (HTMLElement | null)[] {
    const a = automation(this.id)
    if (!a) {
      const host = this.id.includes('/') ? this.id.slice(0, this.id.lastIndexOf('/')) : ''
      return [h('p', { class: 'foot' }, host && !tells(host) ? tr('Its computer isn’t connected.') : tr('This automation is gone.'))]
    }
    this.name = a.project.name
    const about = a.about, how = standsAs(a), now = () => automation(this.id) ?? a
    const set = (f: (x: Auto) => void) => { const x = now(); if (!x.about) return; const copy = structuredClone(x.about); f(copy); void change(x, copy) }
    const next = nextOf(a), agent = agentOf(a)
    const away = !!a.host && !isOnline(a.host), top = this.top(this.face(about?.icon ?? '', 'clock', x => set(y => { y.icon = x })),
      about && !away ? this.title(a.project.name, x => set(y => { y.name = x })) : h('h1', null, a.project.name),
      how === 'setup' || !about?.when ? null : h('button', { class: 'toggle' + (how === 'on' ? ' on' : ''), role: 'switch', disabled: away, 'aria-checked': String(how === 'on'), title: how === 'on' ? tr('On') : tr('Off'), onclick: () => { const x = now(); if (standsAs(x) === 'on') turnOff(x); else switchOn(x) } }),
      how === 'setup' ? null : h('button', { class: 'btn', disabled: away, onclick: () => void askToRun(now()) }, takesWords(a) ? tr('Run Now…') : tr('Run Now')),
      about?.ready ? h('button', { class: 'btn', disabled: away, title: tr('An agent changes it with you'), onclick: () => void setUp(now()) }, tr('Editor Session')) : null, // until then its card leads there
      h('button', { class: 'btn', disabled: away, onclick: () => void askToRemove(now()) }, tr('Remove')))
    const at: HTMLButtonElement = h('button', { class: 'au-when', onclick: () => void menuAt(at, whenMenu(now().about?.when, w => set(x => { x.when = w }), a.host)), title: about?.when && watches(about.when) ? whenSaid(about.when, true) : undefined }, whenSaid(about?.when), icon('updown'))
    const sub = h('p', { class: 'au-sub' }, at, next ? h('span', { title: fully(next) }, tr('Next: {time}', { time: soonSaid(next) })) : null, ...[
      how === 'on' && about?.when && about.agent && (a.host ? a.spare : spare(agent)) && tr('Waiting: the last 20% of {agent}’s limits are left for you', { agent: agentName(agent) }),
      how === 'on' && a.state.lost && (a.state.lost === 'denied' ? tr('Still may not look into the folder') : tr('The folder isn’t there just now')),
      !!a.state.owed?.length && tr('{n} {n#file|files} of a failed run come again with the next one', { n: a.state.owed.length }),
    ].filter((x): x is string => !!x).map(x => h('span', null, x)))
    const off = away ? h('section', { class: 'au-card' }, h('p', null, tr('Its computer isn’t connected.'))) : null
    return [top, sub, ...(off ? [off] : this.standing(a)), this.told(tr('Say what you want from it.'), !away), card(tr('Settings'), this.ways(a), ...this.linked(a, set, !away), this.by(a), ...this.times(a)), this.past(a)]
  }

  /** What it takes yet to turn it on, or why it was paused. */
  private standing(a: Automation): HTMLElement[] {
    const how = standsAs(a), lacks = missing(a), now = () => automation(this.id) ?? a
    if (how === 'paused') return [h('section', { class: 'au-card warn' }, h('p', null, tr('Paused: {why}', { why: hear(a.state.paused!) })), ...this.agrees(a), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void turnOn(now()) }, tr('Turn On'))))]
    const ways = lacks.map(id => { const c = waysOf(a.host).find(x => x.id === id); return h('div', { class: 'au-step' }, icon('plug'), h('span', { class: 'grow' }, a.host ? tr('{name} isn’t connected yet. Connect it on that computer.', { name: c?.name ?? id }) : tr('{name} isn’t connected yet', { name: c?.name ?? id })), a.host ? null : h('button', { class: 'btn', onclick: () => { const c = connectors().find(x => x.id === id); if (c) openConnector(c); else newConnector(id) } }, tr('Connect…'))) })
    if (how !== 'setup') return ways.length ? [h('section', { class: 'au-card' }, ...ways)] : []
    if (!a.about?.ready) return [h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still setting it up.')), ...ways, h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void setUp(now()) }, tr('Go On'))))]
    const tried = a.state.runs.filter(r => r.by === 'test').at(-1)
    return [h('section', { class: 'au-card' }, h('p', null, tr('It is ready. This is what you agree to:')), ...this.agrees(a), ...ways, h('div', { class: 'au-acts' },
      h('button', { class: 'btn', title: a.about.agent ? tr('Runs it once. Its connectors only read, its workspaces and folders can’t be changed, and it says what it would have sent.') : tr('Runs its script once. Its connectors only read, and the script is told that this is a test.'), disabled: !!lacks.length || !!active(a), onclick: () => runNow(now(), '', true) }, tried ? tr('Try Again') : tr('Try It')),
      h('button', { class: 'btn primary', disabled: !!lacks.length, onclick: () => void turnOn(now()) }, tr('Turn On'))))]
  }
  private agrees(a: Automation): HTMLElement[] {
    const may = a.about?.may, all = waysOf(a.host), item = (glyph: string, text: string, mono = false) => h('li', null, icon(glyph), h('span', { class: mono ? 'mono' : '' }, text))
    const out = [item('clock', whenSaid(a.about?.when, true))], files = watches(a.about?.when)
    if (files?.inside) out.push(item('folder', tr('Folders Inside Count Too')))
    if (files?.gone) out.push(item('trash', tr('Deleted Files Count Too')))
    if (files) out.push(item('folder', tr('Reads {name}', { name: tildify(files.folder) })))
    if (a.about && !a.about.agent) out.push(item('shell', tr('Runs its script, with no agent and no tokens')))
    for (const w of a.about?.workspaces ?? []) out.push(item('folder', w.change ? tr('Reads and changes {name}', { name: nameOf(w, a.host) }) : tr('Reads {name}', { name: nameOf(w, a.host) })))
    for (const u of may?.use ?? []) { const p = u.split('.'), c = all.find(x => x.id === p[0]); out.push(item('plug', `${c?.name ?? p[0]}${p.length === 3 ? ` (${p[1]})` : ''}: ${hear(c?.can?.[p.at(-1)!] ?? p.at(-1)!)}`)) }
    for (const r of may?.run ?? []) out.push(item('shell', r, true))
    if (may?.web.length) out.push(item('globe', may.web.join(', ')))
    return [h('ul', { class: 'au-list' }, ...out)]
  }
  /** Its workspaces and folders, as rows of the card: what each is, where it lies, and a menu with what there is to do with it. */
  private linked(a: Automation, set: (f: (x: Auto) => void) => void, can: boolean): (HTMLElement | null)[] {
    const all = a.about?.workspaces ?? [], of = (w: Linked) => (w.workspace ?? w.folder)!, put = (key: string, f: (w: Linked) => Linked[]) => set(x => { x.workspaces = x.workspaces.flatMap(w => (of(w) === key ? f(w) : [w])) })
    // Of another computer's workspaces only those that are shared say here where they lie.
    const lies = (w: Linked): string[] => {
      if (!a.host) return dirsOf([w]).dirs.map(d => d.path)
      const shared = w.workspace && placesOf(a.host).find(p => p.id === w.workspace || p.name === w.workspace)?.shared
      return w.folder ? [w.folder] : shared ? visibleProjects().find(p => p.shared?.id === shared && p.roots[0]?.host === a.host)?.roots.map(r => r.path) ?? [] : []
    }
    const plus: HTMLButtonElement = h('button', { class: 'conn-by', onclick: () => void menuAt(plus, workspaceMenu(all, w => set(x => { x.workspaces = [...x.workspaces, w] }), a.host)) }, icon('plus'), tr('Add'))
    if (!can && !all.length) return []
    const head = row(tr('Workspaces'), null, h('div', { class: 'au-vals' }, can ? plus : null))
    if (all.length) head.classList.add('au-over')
    return [head, ...all.map(w => {
      const key = of(w), at = lies(w), space = at[0] ? workspaceAt(at[0], a.host || undefined)?.id : undefined, gone = !!dirsOf([w], a.host).gone
      const name = w.folder ? (space && proj(space)?.name) || basename(w.folder) || w.folder : nameOf(w, a.host), go = () => { const p = space && proj(space); if (p) shows.workspace(p) }
      const note = () => this.describe(key, w.note ?? '', t => put(key, x => [{ ...x, note: t || undefined }]))
      const more: HTMLButtonElement = h('button', { class: 'conn-by' + (gone ? ' warn' : ''), disabled: !can, onclick: () => void menuAt(more, [
        ...(gone ? [] : [{ label: tr('Can Look'), checked: !w.change, run: () => put(key, x => [{ ...x, change: false }]) }, { label: tr('Can Make Changes'), checked: !!w.change, run: () => put(key, x => [{ ...x, change: true }]) }, { sep: true }]),
        ...(space ? [{ label: tr('Open {name}', { name }), run: go }] : []), ...(a.host ? [] : at.map(p => ({ label: at.length > 1 ? `${tr('Reveal in {fileManager}')}: ${basename(p)}` : tr('Reveal in {fileManager}'), run: () => void rpc('reveal', { path: p }) }))), { label: tr('Description…'), run: note }, { sep: true }, { label: tr('Remove'), run: () => put(key, () => []) }]) },
      gone ? tr('Missing') : w.change ? tr('can make changes') : tr('can look'), can ? icon('updown', 'dim') : null)
      return h('div', { class: 'set au-ws' + (space ? ' space' : ''), 'data-space': space ?? '' }, icon('folder'), h('div', { class: 'grow' },
        space ? h('button', { class: 'au-name', title: tr('Open {name}', { name }), onclick: go }, name) : h('span', { class: 'au-name' }, name),
        h('div', { class: 'au-where' }, h('span', null, space || w.workspace ? tr('Workspace') : tr('Folder')), ...at.map(p => h('span', null, a.host ? p : tildify(p)))),
        this.noting?.key === key ? this.noting.field : w.note ? h('button', { class: 'au-note', disabled: !can, onclick: note }, w.note) : null), h('div', { class: 'au-vals' }, more))
    })]
  }
  private noting?: { key: string; field: HTMLInputElement }
  /** The line on what one is, written in its place. */
  private describe(key: string, was: string, put: (note: string) => void): void {
    const hint = tr('What it is, and what this automation does there'), field = h('input', { class: 'au-note', maxlength: '500', value: was, placeholder: hint, 'aria-label': hint })
    const end = (keep: boolean) => {
      if (this.noting?.field !== field) return
      this.noting = undefined
      const note = field.value.replace(/\s+/g, ' ').trim()
      if (keep && note !== was) put(note)
      this.draw()
    }
    field.addEventListener('keydown', e => { e.stopPropagation(); if (!e.isComposing && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); end(e.key === 'Enter') } })
    field.addEventListener('blur', () => { if (document.hasFocus()) end(true) })
    this.noting = { key, field }
    this.draw()
    field.focus()
  }
  private ways(a: Automation): HTMLElement | null {
    const used = [...new Set((a.about?.may.use ?? []).map(u => u.split('.')[0]))].map(id => {
      const c = waysOf(a.host).find(x => x.id === id), has = [wayIcon(c), h('span', null, c?.name ?? id)], own = () => connectors().find(x => x.id === id)
      return !a.host && own() ? h('button', { class: 'conn-by', title: tr('Open {name}', { name: c?.name ?? id }), onclick: () => { const x = own(); if (x) openConnector(x) } }, ...has) : h('span', { class: 'conn-by' }, ...has)
    })
    return used.length ? row(tr('Connectors'), null, h('div', { class: 'au-vals' }, ...used)) : null
  }
  /** The agent, its model and effort. */
  private by(a: Automation): HTMLElement {
    const st = a.state, agent = agentOf(a), host = a.host ?? '', put = (by: By) => { setBy(automation(this.id) ?? a, by); this.draw() }
    const like = { id: 'auto:' + a.id, kind: agent, model: st.model, effort: st.effort, ...(host && { host, appsOwn: true }) } as Session // what a session with these would run on
    const pick = (text: string, items: () => MenuItem[] | Promise<MenuItem[]>, glyph?: string) => { const b: HTMLButtonElement = h('button', { class: 'conn-by', onclick: async () => void menuAt(b, await items()) }, glyph ? icon(glyph) : null, text, icon('updown', 'dim')); return b }
    return row(tr('Agent'), null, h('div', { class: 'au-vals' }, ...(a.about && !a.about.agent ? [h('span', { class: 'conn-by' }, tr('None, it runs a script'))] : [
      pick(agentName(agent), () => (['claude', 'codex'] as const).map(k => ({ label: agentName(k), mark: kindIcon(k), checked: k === agent, note: lacking(k, host) ? tr('Not installed') : undefined, run: () => put({ agent: k, model: undefined, effort: undefined }) })), kindIcon(agent)),
      pick(modelNow(like) || tr('Default'), async () => [{ label: tr('Default'), checked: !st.model, run: () => put({ model: undefined, effort: undefined }) }, ...(await models(agent, host)).map(m => ({ label: m.name, checked: st.model === m.id, run: () => put({ model: m.id }) }))]),
      pick(effortName(effortNow(like)) || tr('Default'), async () => [{ label: tr('Default'), checked: !st.effort, run: () => put({ effort: undefined }) }, ...((await models(agent, host)).find(m => m.id === st.model)?.efforts ?? ['low', 'medium', 'high']).map(e => ({ label: effortName(e), checked: st.effort === e, run: () => put({ effort: e }) }))])])))
  }
  /** What becomes of a run that couldn't start at its time. */
  private times(a: Automation): (HTMLElement | null)[] {
    // Nothing is left out there, so there is nothing to choose: what comes meanwhile waits, and is found.
    if (watches(a.about?.when)) return [row(tr('Looks for files'), tr('It runs once nothing has changed for 10 seconds, with all that came together. A large folder is looked at less often, at least once a minute. What comes while Still is closed is found when it opens.'), h('div', { class: 'au-vals' }, h('span', { class: 'conn-by' }, tr('Every few seconds'))))]
    const st = a.state, timed = !!a.about?.when, pick = (label: string, title: string, now: string | undefined, all: { as?: string; label: string; note: string; by: By }[]) => {
      const at = all.find(x => x.as === now) ?? all[0]
      const b: HTMLButtonElement = h('button', { class: 'conn-by', onclick: () => void menuAt(b, all.map(x => ({ label: x.label, note: x.note, checked: x === at, run: () => { setBy(automation(this.id) ?? a, x.by); this.draw() } }))) }, at.label, icon('updown', 'dim'))
      const el = row(label, null, h('div', { class: 'au-vals' }, b))
      el.title = title
      return el
    }
    return [
      timed ? pick(tr('If Still was closed'), tr('Or the computer was asleep'), st.missed, [
        { label: tr('Skip'), note: tr('It waits for its next time'), by: { missed: undefined } },
        { as: 'once', label: tr('Catch Up Once'), note: tr('One run, however many were missed'), by: { missed: 'once' } }]) : null,
      pick(tr('If a run is still going'), '', st.meet, [
        ...(timed ? [{ label: tr('Skip'), note: tr('This time is left out'), by: { meet: undefined } as By }] : []),
        { as: 'wait', label: tr('Wait'), note: tr('One more run starts afterwards'), by: { meet: 'wait' } },
        { as: 'together', label: tr('Run in Parallel'), note: tr('It starts right away, up to three at once'), by: { meet: 'together' } }])]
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
