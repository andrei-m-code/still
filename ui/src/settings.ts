// Settings sheet.

import { boot, rpc, send, windows, pc } from './bridge'
import { canSay, counted, setCounted } from './here'
import { bindingOf, commands, conflicts, eventKey, keyLabel, prettyKey, resetTable } from './keymap'
import { type Kind, type Settings, invalidate, isAdmin, save, sayAgain, setShown, shown, syncBadge, ws } from './store'
import { computersPage } from './computers'
import { accountHost, accountHosts, accountPage, chooseHost } from './account'
import { projectsPage, usersPage } from './admin'
import { ASK_EFFORT, ASK_MODEL, askAgent, askHost, askHosts, dropChat } from './ask'
import { activityPage } from './activity'
import { button, card, fact, note, picker, row } from './form'
import { refreshTermThemes, terms } from './term'
import { fade } from './motion'
import { type MenuItem, h, ibtn, icon, menuAt, toast } from './ui'
import { fmtSize } from './views'
import { exportProjects, importProjects } from './transfer'
import { defaultEffort, defaultModel, effortName, effortSlider, modelMenu, modelName, refreshUsage, setAwake } from './actions'
import { LANGS, type Lang, speak } from './lang'
import { THEMES as COLOR_THEMES, paint, sidebarVars, swatch, themeById } from './themes'
import { tr, type Constant } from './words'

export function applyTheme(): void {
  const t = themeById(ws.settings.theme)
  const look = paint(ws.settings.theme)
  // A dark sidebar beside a light work area: the sidebar gets its own colors.
  const side = document.getElementById('sidebar')
  if (side) {
    side.removeAttribute('style')
    for (const [k, v] of Object.entries((t && sidebarVars(t)) ?? {})) side.style.setProperty(k, v)
  }
  refreshTermThemes()
  void rpc('appearance', { theme: look }).catch(() => {})
}

export function setTheme(id: string): void {
  ws.settings.theme = id
  applyTheme()
  save()
}

const TITLES = ['About Still', 'Check for Updates…', 'Settings…', 'Hide Still', 'Hide Others', 'Show All', 'Quit Still', 'File', 'Open Workspace…', 'Quick Open File…',
  'Edit~menu', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All', 'View', 'Command Palette…', 'Search or Ask…', 'Sessions', 'Files', 'Changes', 'Toggle Sidebar',
  'Enter Full Screen', 'Full Screen', 'Window', 'Minimize', 'Maximize', 'Zoom', 'Bring All to Front'] as const
/** Gives the app its menu bar's titles in the language of the moment. */
export const sayTitles = (): void => { if (!boot.web) send('titles', { words: Object.fromEntries(TITLES.map(t => [t.replace('~menu', ''), tr(t)])) }) }

/** Speaks the language in the settings from here on, everywhere at once. */
export function applyLanguage(): void {
  speak(ws.settings.language)
  if (boot.web) send('language', { language: ws.settings.language })
  index = null
  sayTitles()
  sayAgain()
  invalidate('toolbar', 'sidebar', 'canvas', 'headers', 'usage', 'explorer', 'changes')
}

export type Section = 'general' | 'appearance' | 'spotlight' | 'sidebar' | 'terminal' | 'claude' | 'codex' | 'agy' | 'connect' | 'account' | 'users' | 'projects' | 'activity' | 'shortcuts'
/** Those of a `group` stand together under a heading that folds. */
const SECTIONS: { id: Section; label: Constant; icon: string; group?: Constant }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'appearance', label: 'Appearance', icon: 'appearance' },
  { id: 'spotlight', label: 'Spotlight', icon: 'spark' },
  { id: 'sidebar', label: 'Sidebar', icon: 'sidebar' },
  { id: 'terminal', label: 'Terminal', icon: 'shell' },
  { id: 'claude', label: 'Claude Code', icon: 'agent', group: 'Agents' },
  { id: 'codex', label: 'Codex', icon: 'codex', group: 'Agents' },
  { id: 'agy', label: 'Antigravity', icon: 'agy', group: 'Agents' },
  { id: 'connect', label: 'Connect', icon: 'computer' },
  { id: 'account', label: 'Account', icon: 'person' },
  { id: 'users', label: 'Users', icon: 'people' },
  { id: 'projects', label: 'Workspaces', icon: 'folder' },
  { id: 'activity', label: 'Activity', icon: 'history' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
]
const OF_A_SERVER: Section[] = ['account', 'users', 'projects', 'activity']
let lastSection: Section = boot.web ? 'account' : 'general'
const folded = new Set<string>() // the groups folded since Still opened: at first all of it shows

/** The sections there is something to show in. A browser and the Windows and Linux apps have an account's pages,
 *  and the owner's; what was done on a server is there for every app signed in to one. A browser has these first. */
export function settingSections(): { id: Section; label: string; icon: string; group?: string }[] {
  const host = accountHost()
  const account = boot.web || pc ? host : undefined
  const admin = isAdmin(account)
  // A computer reached through Still Cloud is let in on the account's word: no login to keep there, nobody to add.
  const own = !!account && !ws.hosts?.[account]?.cloud
  const has = (id: Section): boolean => id === 'account' ? own : id === 'users' ? admin && own : id === 'projects' ? admin
    : id === 'activity' ? !!host : id !== 'connect' || !boot.web || !!account && !own // one reached by a login has its own pages
  const list = SECTIONS.filter(x => has(x.id)).map(x => ({ ...x, label: tr(x.label), group: x.group && tr(x.group) }))
  return boot.web ? list.sort((a, b) => Number(OF_A_SERVER.includes(b.id)) - Number(OF_A_SERVER.includes(a.id))) : list
}

export const themeChoices = (): { id: string; label: string }[] =>
  [{ id: 'system', label: tr('Auto') }, { id: 'light', label: tr('Light') }, { id: 'dark', label: tr('Dark') }, ...COLOR_THEMES]

/** Who answers in Spotlight, in a word or two: the agent and its model. */
export async function askName(k: 'claude' | 'codex'): Promise<string> {
  const m = ws.settings.askModel ?? ASK_MODEL[k], on = askHosts().find(x => x.id === askHost())
  return [k === 'claude' ? 'Claude' : 'Codex', m && (await modelName(k, m, askHost())).replace(/^GPT-/, ''), on?.name].filter(Boolean).join(' · ')
}

/** Every section's page. `changed` runs after a control changes a setting. */
function builders(changed: () => void): Record<Section, () => HTMLElement> {
  const st = ws.settings

  // ---- controls
  const toggle = (get: () => boolean, set: (v: boolean) => void) => {
    const b = h('button', { class: 'toggle' + (get() ? ' on' : ''), role: 'switch', 'aria-checked': String(get()) })
    b.addEventListener('click', () => { set(!get()); b.classList.toggle('on', get()); b.setAttribute('aria-checked', String(get())); changed() })
    return b
  }
  const text = (get: () => string, set: (v: string) => void, placeholder = '', mono = false) => {
    const i = h('input', { type: 'text', value: get(), placeholder, spellcheck: 'false', class: mono ? 'mono' : '' }) as HTMLInputElement
    i.addEventListener('change', () => { set(i.value.trim()); changed() })
    i.addEventListener('keydown', e => e.stopPropagation())
    return i
  }
  const num = (get: () => number, set: (v: number) => void, min: number, max: number, step: number, unit = '') => {
    const i = h('input', { type: 'number', value: String(get()), min: String(min), max: String(max), step: String(step) }) as HTMLInputElement
    i.addEventListener('change', () => { const v = Math.max(min, Math.min(max, Number(i.value) || get())); i.value = String(v); set(v); changed() })
    i.addEventListener('keydown', e => e.stopPropagation())
    return unit ? h('span', { class: 'unit' }, i, h('span', null, unit)) : i
  }
  // A pop-up button over a native menu. With nothing chosen the agent's own default applies, and the button names it.
  const picks: (() => void)[] = []
  const pick = (get: () => string, set: (v: string) => void, def: () => Promise<string>, label: (v: string) => string | Promise<string>,
    menu: (cur: string, def: string, set: (v: string) => void) => Promise<MenuItem[]>) => {
    const name = h('span')
    const b = h('button', { class: 'btn pick' }, name, icon('chev'))
    const paint = async () => { const v = get(), d = v ? '' : await def(); name.textContent = v ? await label(v) : d ? tr('Default ({name})', { name: await label(d) }) : tr('Default') }
    b.addEventListener('click', async () => void menuAt(b, await menu(get(), await def(), v => { set(v); for (const p of picks) p(); changed() })))
    picks.push(() => void paint())
    void paint()
    return b
  }
  const model = (kind: Kind, get: () => string, set: (v: string) => void) =>
    pick(get, set, () => defaultModel(kind, true), v => modelName(kind, v), (cur, def, to) => modelMenu(kind, cur, def, to))
  const effort = (kind: Kind, of: () => string, get: () => string, set: (v: string) => void) =>
    pick(get, set, () => defaultEffort(kind, of(), true), effortName, async (cur, def, to) => [await effortSlider(kind, of() || await defaultModel(kind, true), cur, def, to)])
  const choice = <T,>(opts: [T, string][], get: () => T, set: (v: T) => void) => {
    const el = h('div', { class: 'seg set-seg', role: 'radiogroup' })
    const paint = () => el.replaceChildren(...opts.map(([v, label]) => h('button', { class: get() === v ? 'on' : '', role: 'radio', 'aria-checked': String(get() === v),
      onclick: () => { set(v); paint(); changed() } }, label)))
    paint()
    return el
  }
  const show = (key: string, topic: 'sidebar' | 'usage') => toggle(() => shown(key), v => { setShown(key, v); invalidate(topic); if (v && topic === 'usage') void refreshUsage() })
  // ---- sections
  const themes = () => {
    const wrap = h('div', { class: 'themes', role: 'radiogroup', 'aria-label': tr('Theme') })
    const paint = () => wrap.replaceChildren(...themeChoices().map(t => {
      const c = themeById(t.id)
      const sw = c ? swatch(c) : null
      const part = (cls: keyof ReturnType<typeof swatch>) => h('i', { class: cls, style: sw ? `background: ${sw[cls]}` : '' })
      return h('button', { class: 'theme ' + t.id + (st.theme === t.id ? ' on' : ''), role: 'radio', 'aria-checked': String(st.theme === t.id), title: t.label,
        onclick: () => { st.theme = t.id; applyTheme(); paint(); changed() } },
        h('span', { class: 'swatch', style: sw ? `background: ${sw.bg}` : '' }, part('side'), part('bar'), part('l1'), part('l2')),
        h('span', { class: 'name' }, t.label))
    }))
    paint()
    return wrap
  }

  const keys = () => {
    const out = h('div')
    let stopRec: (() => void) | undefined // ends the recording of a shortcut that is under way
    const paint = () => {
      const bad = conflicts()
      const groups = [...new Set(commands.map(c => c.group))]
      const changedAny = Object.keys(st.keys).length > 0
      out.replaceChildren(h('div', { class: 'set-lead' },
        h('span', null, tr('Click a shortcut, then press the new keys. Backspace clears it.')),
        changedAny ? h('button', { class: 'btn', onclick: () => { st.keys = {}; resetTable(); save(); paint() } }, tr('Reset All')) : null),
      ...groups.map(g => card(g, ...commands.filter(c => c.group === g).map(c => {
        const b = h('button', { class: 'kb' + (bad.has(c.id) ? ' conflict' : ''), 'aria-label': c.label, title: bad.has(c.id) ? tr('Another command uses this shortcut.') : '' }, prettyKey(bindingOf(c.id)) || '—')
        b.addEventListener('click', () => {
          stopRec?.() // one shortcut is recorded at a time
          b.classList.add('rec')
          b.textContent = tr('Press keys…')
          const onKey = (e: KeyboardEvent) => {
            if (!b.isConnected) { stopRec?.(); return } // Settings was closed, or showed another page: the key is not for it
            e.preventDefault()
            e.stopPropagation()
            if (['Meta', 'Shift', 'Alt', 'Control', 'AltGraph'].includes(e.key)) return
            stopRec?.()
            if (e.key === 'Escape') { paint(); return }
            const key = e.key === 'Backspace' ? '' : eventKey(e)
            if (e.key !== 'Backspace' && !key) return // typed with AltGr: a character, not a shortcut
            st.keys[c.id] = key
            resetTable()
            save()
            paint()
          }
          window.addEventListener('keydown', onKey, true)
          stopRec = () => {
            window.removeEventListener('keydown', onKey, true)
            stopRec = undefined
            b.classList.remove('rec')
            b.textContent = prettyKey(bindingOf(c.id)) || '—'
          }
        })
        const reset = st.keys[c.id] !== undefined
          ? h('button', { class: 'tbtn small', onclick: () => { delete st.keys[c.id]; resetTable(); save(); paint() } }, tr('Reset'))
          : null
        return h('div', { class: 'set' }, h('label', null, c.label), reset, b)
      }))))
    }
    paint()
    return out
  }

  const data = () => {
    const size = h('span', { class: 'dim num' }, '…')
    rpc<number>('run.bytes').then(n => { size.textContent = fmtSize(n) }).catch(() => { size.textContent = '' })
    return card(tr('Data'),
      row(tr('Export workspaces'), tr('All your workspaces, sessions, their layout and settings in one file, with the latest part of open Claude conversations. Commands and conversations go in as written, so mind who gets it.'), h('button', { class: 'btn', onclick: () => void exportProjects() }, tr('Export…'))),
      row(tr('Import workspaces'), tr('Adds the workspaces in a file to yours. Nothing is started.'), h('button', { class: 'btn', onclick: () => void importProjects() }, tr('Import…'))),
      row(tr('Saved terminal history'), tr('Kept on this {computer}, readable only by your user, not encrypted. Deleting a session’s history removes it.'), size),
      row(tr('Data folder'), null, h('button', { class: 'btn', onclick: () => rpc('reveal', { path: boot.runs }) }, tr('Show in {fileManager}'))))
  }
  // A page of a server's, with which server it is when there are several.
  const onServer = (page: (host: string) => HTMLElement): (() => HTMLElement) => () => {
    const host = accountHost()
    const out = h('div')
    if (!host) { out.append(note(tr('No server answers right now.'))); return out }
    const all = accountHosts()
    if (all.length > 1) out.append(card(null, row(tr('Server'), null, picker(ws.hosts![host].name, () => all.map(x => ({ label: x.name, checked: x.id === host, run: () => { chooseHost(x.id); out.replaceWith(onServer(page)()) } }))))))
    out.append(page(host))
    return out
  }
  // A browser asks before a page may notify you, and only when you press something.
  // Whether Still opens at login is the system's to keep (the Mac's Login Items, the Run key, an autostart entry),
  // where it can be changed as well: so it is asked, and the switch shows what the system answers. A test copy can't.
  // What the system keeps of Still at login, so each is asked for every time. The second is for a Linux computer
  // that starts with nobody at its keyboard, and shows where the native side says it can do it.
  const atLogin = (): HTMLElement[] => {
    if (boot.web) return []
    type Kept = { can: boolean; on: boolean; boot?: boolean }
    const rows = ([
      ['on', tr('Open at login'), tr('Still opens by itself when you log in: your sessions come back, and what you share through Still Cloud can be reached again.')],
      ['boot', tr('Share from startup'), tr('What you share through Still Cloud can be reached from the moment this computer starts, before anyone logs in, and while Still is closed. Your sessions run on when Still closes, and come back when the computer starts.')],
    ] as const).map(([key, label, hint]) => {
      const sw = h('button', { class: 'toggle', role: 'switch', 'aria-checked': 'false' })
      const show = (on: boolean) => { sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on)) }
      const r = row(label, hint, sw)
      if (key !== 'on') r.style.display = 'none' // until it is known to be there
      sw.addEventListener('click', () => {
        const on = !sw.classList.contains('on')
        show(on)
        sw.disabled = true // one request at a time: a second press would ask for the opposite meanwhile
        void rpc<Kept>('login.set', { [key]: on }).then(all, e => { show(!on); toast(String((e as Error).message), true) }).finally(() => { sw.disabled = false })
      })
      return { key, r, show }
    })
    const all = (x: Kept) => {
      for (const { key, r, show } of rows) {
        const on = key === 'on' ? (x.can ? x.on : undefined) : x[key]
        if (on === undefined) r.remove()
        else { show(on); r.style.display = '' }
      }
    }
    void rpc<Kept>('login.get').then(all, () => rows.forEach(x => x.r.remove()))
    return rows.map(x => x.r)
  }
  // The second is there with the first on: with that off, nothing notifies.
  const notes = (): HTMLElement[] => {
    const limits = row(tr('Usage limit notifications'), tr('When a session or weekly limit is used up, with when it resets.'), toggle(() => st.limitNotes !== false, v => { st.limitNotes = v ? undefined : false }))
    const show = () => { limits.style.display = st.notifications ? '' : 'none' }
    show()
    return [row(tr('Notifications'), tr('When an agent needs you, while Still is in the background.'), toggle(() => st.notifications, v => { st.notifications = v; show() })), limits]
  }
  const permission = () => {
    if (!boot.web || !('Notification' in window) || Notification.permission === 'granted') return null
    const blocked = Notification.permission === 'denied'
    const allow = button(tr('Allow…'), () => void Notification.requestPermission().then(p => { if (p === 'granted') allow.closest('.set')?.remove() }))
    return row(tr('Browser permission'), blocked ? tr('Notifications are blocked for this page. Allow them in the browser’s settings to get them.') : tr('The browser asks before a page may notify you.'), blocked ? null : allow)
  }
  const launch = (kind: Kind, who: string, get: { model: () => string; effort: () => string; args: () => string },
    set: { model: (v: string) => void; effort: (v: string) => void; args: (v: string) => void }, effortHint: string, example: string) =>
    card(tr('New sessions'),
      row(tr('Model'), tr('A session can pick its own from its menu.'), model(kind, get.model, set.model)),
      row(tr('Effort'), effortHint, effort(kind, get.model, get.effort, set.effort)),
      row(tr('Extra arguments'), tr('Added to the command of every {who} session, new or resumed.', { who }), text(get.args, set.args, example, true)))

  const language = (id: Lang | undefined) => { st.language = id; save(); applyLanguage(); openSettings('general') }

  const build: Record<Section, () => HTMLElement> = {
    general: () => h('div', null,
      card(null,
        row(tr('Language'), null, picker(LANGS.find(([id]) => id === st.language)?.[1] ?? tr('Auto'), () => [
          { label: tr('Auto'), checked: !st.language, run: () => language(undefined) },
          { sep: true },
          ...LANGS.map(([id, label]) => ({ label, checked: st.language === id, run: () => language(id) })),
        ])),
        ...notes(),
        permission(),
        boot.web ? null : row(tr('Update automatically'), tr('You have Still {version}. A new version is downloaded from GitHub by itself and put in place when Still closes, or while you’re away: it then restarts by itself, within a day even if something runs in it.', { version: boot.version }),
          toggle(() => st.updates !== false, v => { st.updates = v ? undefined : false })),
        ...atLogin(),
        canSay() ? row(tr('Let us know Still is in use'), tr('Every ten minutes while it is open, Still tells us its version, which system it runs on, a random number made for this copy and, when you’re signed in, your account. We keep that with your country and the time. It never says anything of your workspaces, sessions or files.'),
          toggle(counted, setCounted)) : null),
      boot.web ? null : card(tr('Keep awake'),
        row(tr('Keep {computer} awake'), tr('Keeps the {computer} from going to sleep by itself while Still is open: always, or only while an agent works and isn’t waiting for you.'),
          choice<'working' | 'always' | undefined>([[undefined, tr('Never')], ['working', tr('While Working')], ['always', tr('Always')]],
            () => (st.awake ? st.awakeWhen ?? 'working' : undefined), v => setAwake(!!v, v ? v === 'always' : undefined))),
        row(pc ? tr('Screen') : tr('Lid open'), tr('While the {computer} is kept awake, its screen can still turn off and lock, or stay on as well.'),
          choice<boolean>([[false, tr('Screen Can Sleep')], [true, tr('Screen Stays On')]], () => !!st.awakeDisplay, v => { st.awakeDisplay = v || undefined; syncBadge() })),
        pc ? null : row(tr('Lid closed'), tr('While the Mac is kept awake, it can also keep running with the lid closed, on power only. On battery, closing the lid puts it to sleep.'),
          choice<boolean>([[false, tr('Sleep')], [true, tr('Keep Running')]], () => !!st.awakeLid, v => { st.awakeLid = v || undefined; syncBadge(); invalidate('toolbar') })),
        row(tr('Show Keep Awake in toolbar'), tr('A coffee cup button at the top of the window that turns Keep Awake on and off, with a menu for when. Hiding it changes nothing else: Keep Awake still works as set here.'),
          toggle(() => shown('btn.awake'), v => { setShown('btn.awake', v); invalidate('toolbar') }))),
      card(tr('Tiles'),
        row(tr('Gaps'), tr('Spaced keeps room around each tile. Glued has them meet on the dots.'),
          choice<boolean>([[true, tr('Glued')], [false, tr('Spaced')]], () => !!st.glued, v => { st.glued = v; invalidate('canvas') })),
        row(tr('Snapping'), tr('How far apart the dots are that tiles snap to.'),
          choice<Settings['snap']>([['fine', tr('Fine')], [undefined, tr('Medium~snap')], ['coarse', tr('Coarse')]], () => st.snap, v => { st.snap = v; invalidate('canvas') })),
        row(tr('Close button'), tr('The side of a tile, and of a session in the Sessions list, that has the X. While the session works, Stop is there instead.'),
          choice<Settings['closeSide']>([['left', tr('Left~side')], [undefined, tr('Right~side')]], () => st.closeSide, v => { if (v) st.closeSide = v; else delete st.closeSide; invalidate('headers', 'canvas', 'sidebar') }))),
      boot.web ? null : card(tr('Agents that start others'),
        row(tr('Let agents start others'), tr('Asked for a review by another agent, Claude and Codex have Still start it: a session of its own, under theirs, that you can open and go on with. Applies from a session’s next start.'),
          toggle(() => st.crew !== false, v => { if (v) delete st.crew; else st.crew = false })),
        row(tr('When one is done'), tr('Its answer is taken first. One you have opened is yours, unless it is always closed.'),
          choice<Settings['crewDone']>([[undefined, tr('Close Unless Opened')], ['close', tr('Always Close')], ['keep', tr('Keep~done')]], () => st.crewDone, v => { if (v) st.crewDone = v; else delete st.crewDone }))),
      card(tr('Files'),
        boot.web ? null : row(tr('External editor'), windows
          ? tr('A program’s name or the full path of its .exe, for Open in Editor. Empty picks Visual Studio Code, Cursor or Sublime Text, else Notepad.')
          : pc ? tr('A program’s name or full path, for Open in Editor. Empty takes the system default.')
          : tr('App name or bundle ID for Open in Editor. Empty picks Visual Studio Code, Cursor, Zed or Sublime Text, else TextEdit.'), text(() => st.editor, v => (st.editor = v), tr('Automatic'))),
        row(tr('Show hidden files'), tr('Files whose names start with a dot.'), toggle(() => st.showHidden, v => (st.showHidden = v))),
        row(tr('Show ignored files'), tr('Files matched by .gitignore.'), toggle(() => st.showIgnored, v => (st.showIgnored = v)))),
      boot.web ? null : data()),
    appearance: () => h('div', null,
      card(null, h('div', { class: 'set col' }, h('label', null, tr('Theme'), h('small', null, tr('Auto follows the system. A color theme also colors the terminals. A session can have its own from its menu.'))), themes()))),
    spotlight: () => {
      const page = h('div'), again = () => { changed(); invalidate('toolbar'); page.replaceChildren(...rows()) }
      const kind = (): 'claude' | 'codex' => st.askAgent ?? found
      let found: 'claude' | 'codex' = 'claude'
      const rows = (): (HTMLElement | string)[] => [
        card(null,
          row(tr('Ask in plain words'), tr('{key} also takes what you want in your own words, and does it: switch a model, lay out sessions, commit, invite someone. Off, it only searches.', { key: keyLabel('findSession') || tr('Search') }),
            toggle(() => st.ask !== false, v => { st.ask = v ? undefined : false; again() })),
          st.ask === false ? null : row(tr('Recognize questions'), tr('Tells a search from a question while you type. Tab turns it over either way.'),
            choice<Settings['askWhen']>([[undefined, tr('Automatically')], ['tab', tr('Only with Tab')]], () => st.askWhen, v => { st.askWhen = v }))),
        ...(st.ask === false ? [] : [
          card(tr('Who answers'),
            row(tr('Agent'), tr('It runs on your computer, signed in as you are, and uses your limits.'),
              choice<'claude' | 'codex'>([['claude', 'Claude'], ['codex', 'Codex']], kind, v => { st.askAgent = v; delete st.askModel; delete st.askEffort; again() })),
            row(tr('Model'), tr('A quick one is best here: these are small tasks.'), pick(() => st.askModel ?? '', v => { if (v) st.askModel = v; else delete st.askModel }, () => ASK_MODEL[kind()] ? Promise.resolve(ASK_MODEL[kind()]) : Promise.resolve(''), v => modelName(kind(), v, askHost()), (cur, def, to) => modelMenu(kind(), cur, def, to, false, askHost()))),
            row(tr('Effort'), null, pick(() => st.askEffort ?? '', v => { if (v) st.askEffort = v; else delete st.askEffort }, () => Promise.resolve(ASK_EFFORT), effortName, async (cur, def, to) => [await effortSlider(kind(), st.askModel || ASK_MODEL[kind()] || await defaultModel(kind(), true), cur, def, to, askHost())])),
            boot.web && askHosts().length ? row(tr('Runs on'), tr('Which of your computers answers.'), picker(askHosts().find(x => x.id === askHost())?.name ?? '', () => askHosts().map(x => ({ label: x.name, checked: x.id === askHost(), run: () => { st.askHost = x.id; again() } })))) : null),
          note(tr('What you ask goes to that agent, with what Still shows: the names of your workspaces and sessions, how they stand, your settings, your limits, and the names and addresses of the people you invited. Nothing goes before you press Return.')),
          card(tr('Chats'), row(tr('Earlier Chats'), tr('The last 30, kept on this {computer}.'), button(tr('Clear'), () => { dropChat(); again() }))),
        ]),
      ]
      page.append(...rows())
      if (!st.askAgent) void askAgent().then(k => { if (k && k !== found) { found = k; page.replaceChildren(...rows()) } })
      return page
    },
    sidebar: () => h('div', null,
      card(tr('Workspaces'),
        row(tr('Layout'), tr('How the Sessions list shows workspaces: as a list under headings, or each in a card of its own.'),
          choice<'' | 'cards'>([['', tr('List')], ['cards', tr('Cards')]], () => st.projects ?? '', v => { if (v) st.projects = v; else delete st.projects; invalidate('sidebar') })),
        row(tr('Session icons'), tr('Shows what each session is before its name: its agent’s logo, a shell or a process.'), show('session.icons', 'sidebar')),
        row(tr('Uncommitted files'), tr('Marks a workspace in a Git repository with how many of its files have changes that aren’t committed.'), show('git.changes', 'sidebar')),
        boot.web ? null : row(tr('Account'), tr('Your account, or how to get one, at the foot of the sidebar.'), show('cloud', 'sidebar'))),
      card(tr('Usage limits'),
        row(tr('Compact view'), tr('Each agent as a ring and two percentages, the session above and the week below.'),
          toggle(() => st.usageView === 'compact', v => { st.usageView = v ? 'compact' : undefined; invalidate('usage') })),
        row(tr('Claude session'), null, show('usage.claude.session', 'usage')),
        row(tr('Claude week'), null, show('usage.claude.week', 'usage')),
        row(tr('Codex session'), null, show('usage.codex.session', 'usage')),
        row(tr('Codex week'), null, show('usage.codex.week', 'usage')),
        row(tr('Antigravity session'), tr('Of Google’s models or the others it runs, whichever is nearer its limit.'), show('usage.agy.session', 'usage')),
        row(tr('Antigravity week'), null, show('usage.agy.week', 'usage'))),
      note(boot.web ? tr('The limits of the agents on your own computers, as Still last read them there.') : tr('Claude’s limits come from its own usage data and its status line; your status line keeps working. Codex’s and Antigravity’s show once they have run here. With an agent’s rows off, Still doesn’t read its limits.'))),
    terminal: () => h('div', null,
      card(tr('Open sessions as'),
        boot.web ? null : row(tr('Agents'), tr('Conversation is easy to read and wraps to the window. Terminal is the agent’s own screen.'),
          choice<Settings['agentView']>([[undefined, tr('Conversation')], ['terminal', tr('Terminal')]], () => st.agentView, v => (st.agentView = v))),
        boot.web || Object.values(ws.hosts ?? {}).some(x => !x.off) ? fact(tr('Agents on computers you connect to'), tr('Always a conversation'), tr('An agent there has one terminal for everyone, with the size of the window it was started in. In the conversation, the text fits your window, and each person scrolls and writes on their own.')) : null,
        row(tr('Shells and processes'), tr('Text is their output, wrapped to the window.'),
          choice<Settings['shellView']>([['text', tr('Text')], [undefined, tr('Terminal')]], () => st.shellView, v => (st.shellView = v)))),
      note(tr('Switch any session at its top right corner, or with {key}. A session you have switched keeps your choice.', { key: keyLabel('toggleText') || '—' })),
      card(tr('Appearance'),
        row(tr('Font'), tr('Empty picks Berkeley Mono or IBM Plex Mono if installed, else SF Mono.'), text(() => st.fontFamily, v => (st.fontFamily = v), tr('Automatic'))),
        row(tr('Size'), null, num(() => st.fontSize, v => (st.fontSize = v), 9, 24, 1, tr('pt'))),
        row(tr('Line height'), null, num(() => st.lineHeight, v => (st.lineHeight = v), 1, 2, 0.05)),
        row(tr('Minimum contrast'), tr('Raises faint colors. 1 leaves colors as programs send them.'), num(() => st.minContrast, v => (st.minContrast = v), 1, 7, 0.5))),
      pc ? null : card(tr('Keyboard'),
        row(tr('Use Option as Meta'), tr('Option-arrows move by word and Option-Return adds a line in an agent’s prompt. Turn off to type accented characters with Option.'), toggle(() => st.optionMeta, v => (st.optionMeta = v))),
        boot.web ? null : row(tr('Focus what you click'), tr('When a click brings Still forward from another app, it also opens the session you clicked in the list, or puts you in the terminal you clicked. Off, that click only brings Still forward.'), toggle(() => st.clickFocus !== false, v => { st.clickFocus = v ? undefined : false })))),
    claude: () => h('div', null,
      launch('claude', 'Claude', { model: () => st.claudeModel ?? '', effort: () => st.claudeEffort ?? '', args: () => st.claudeArgs },
        { model: v => (st.claudeModel = v), effort: v => (st.claudeEffort = v), args: v => (st.claudeArgs = v) },
        tr('How hard Claude thinks. More is slower and uses more of your limits.'), '--add-dir ../shared'),
      card(tr('Integration'),
        row(tr('Status from hooks'), tr('Shows when Claude works, waits for you or is done, with its background tasks.'), toggle(() => st.claudeHooks, v => (st.claudeHooks = v))),
        row(tr('Match Still’s theme'), tr('Starts Claude light or dark like Still, keeping your colorblind or ANSI variant.'), toggle(() => st.claudeTheme !== false, v => (st.claudeTheme = v)))),
      note(tr('These apply to sessions started afterwards. Still passes them for each session; your Claude configuration isn’t changed.'))),
    codex: () => h('div', null,
      launch('codex', 'Codex', { model: () => st.codexModel ?? '', effort: () => st.codexEffort ?? '', args: () => st.codexArgs },
        { model: v => (st.codexModel = v), effort: v => (st.codexEffort = v), args: v => (st.codexArgs = v) },
        tr('How hard Codex thinks. The levels depend on the model.'), '--search'),
      note(tr('These apply to sessions started afterwards. Still follows Codex through its terminal title and notifications, set for each session, and has it ask you before it leaves its sandbox, unless you’ve set that yourself; your Codex configuration isn’t changed.'))),
    agy: () => h('div', null,
      launch('agy', 'Antigravity', { model: () => st.agyModel ?? '', effort: () => st.agyEffort ?? '', args: () => st.agyArgs },
        { model: v => (st.agyModel = v), effort: v => (st.agyEffort = v), args: v => (st.agyArgs = v) },
        tr('How hard it thinks. The levels depend on the model, and one it doesn’t have becomes the nearest.'), '--mode plan'),
      note(tr('These apply to sessions started afterwards. Still follows Antigravity’s CLI (agy) through its status reports and status line, set for each session; your own status line keeps working and your settings aren’t changed.'))),
    connect: computersPage,
    account: onServer(accountPage),
    users: onServer(usersPage),
    projects: onServer(projectsPage),
    activity: onServer(activityPage),
    shortcuts: keys,
  }
  return build
}

export interface SettingRow { section: Section; sectionLabel: string; label: string; hint: string }
let index: SettingRow[] | null = null

/** Every setting by name, read once from the pages themselves, for search. */
export function settingsIndex(): SettingRow[] {
  if (index) return index
  const b = builders(() => {})
  index = SECTIONS.filter(x => x.id !== 'shortcuts' && x.id !== 'connect' && !OF_A_SERVER.includes(x.id)).flatMap(x =>
    [...b[x.id]().querySelectorAll('.set > label')].map(l => ({
      section: x.id, sectionLabel: tr(x.label),
      label: (l.firstChild?.textContent ?? '').trim(), hint: l.querySelector('small')?.textContent ?? '',
    })))
  return index
}

export function openSettings(section: Section = lastSection, focus?: string): void {
  const overlay = document.getElementById('overlay')!
  const prev = document.activeElement as HTMLElement | null
  const close = () => { overlay.replaceChildren(); prev?.focus?.() }
  const changed = () => { save(); for (const t of terms.values()) t.applySettings(); invalidate('explorer') }
  const build = builders(changed)

  // ---- layout
  const nav = h('nav', { class: 'set-nav', role: 'tablist', 'aria-label': tr('Settings sections') })
  const title = h('h2')
  const pane = h('div', { class: 'set-body' })
  const sections = settingSections()
  if (!sections.some(x => x.id === section)) section = sections[0].id
  const show = (id: Section) => {
    lastSection = id
    nav.querySelectorAll<HTMLElement>('[role=tab]').forEach(b => { b.classList.toggle('on', b.dataset.id === id); b.setAttribute('aria-selected', String(b.dataset.id === id)) })
    const group = sections.find(x => x.id === id)?.group
    for (const g of groups) { g.head.classList.toggle('has', g.name === group); if (g.name === group) g.fold(false) }
    title.textContent = tr(SECTIONS.find(x => x.id === id)!.label)
    pane.replaceChildren(build[id]())
    pane.scrollTop = 0
  }
  const tab = (x: (typeof sections)[number]) => h('button', { 'data-id': x.id, role: 'tab', onclick: () => show(x.id) }, icon(x.icon), x.label)
  const groups: { name: string; head: HTMLElement; fold: (shut: boolean) => void }[] = []
  const grouped = (name: string) => {
    const kids = h('div', { class: 'set-kids', role: 'group', 'aria-label': name }, ...sections.filter(x => x.group === name).map(tab))
    const fold = (shut: boolean) => {
      const opens = kids.hidden && !shut
      if (shut) folded.add(name)
      else folded.delete(name)
      kids.hidden = shut
      head.setAttribute('aria-expanded', String(!shut))
      if (opens) fade(kids)
    }
    const head = h('button', { class: 'set-group', onclick: () => fold(!kids.hidden) }, icon('chev'), name)
    fold(folded.has(name))
    groups.push({ name, head, fold })
    return [head, kids]
  }
  nav.append(...sections.flatMap((x, i) => !x.group ? [tab(x)] : sections[i - 1]?.group === x.group ? [] : grouped(x.group)))
  nav.addEventListener('keydown', e => {
    const at = document.activeElement as HTMLElement
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { // as in a list with arrows in Finder
      const g = groups.find(g => g.head === at || g.head.nextElementSibling!.contains(at))
      if (!g) return
      e.preventDefault()
      g.fold(e.key === 'ArrowLeft')
      if (e.key === 'ArrowLeft') g.head.focus()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...nav.querySelectorAll('button')].filter(b => b.offsetParent) // what is folded away is passed by
    const next = all[(all.indexOf(at as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]
    if (next.dataset.id) show(next.dataset.id as Section)
    next.focus()
  })

  const sheet = h('div', { class: 'sheet settings', role: 'dialog', 'aria-label': tr('Settings') },
    h('div', { class: 'set-side' }, h('div', { class: 'set-title' }, tr('Settings')), nav),
    h('div', { class: 'set-main' }, h('header', null, title, ibtn('close', tr('Close'), close)), pane))
  overlay.replaceChildren(h('div', { class: 'scrim', onclick: close }), sheet)
  sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } })
  show(section)
  ;(nav.querySelector('.on') as HTMLElement)?.focus()
  // From search: scroll to the setting and mark it briefly.
  const row = focus ? [...pane.querySelectorAll<HTMLElement>('.set')].find(r => r.querySelector('label')?.firstChild?.textContent?.trim() === focus) : undefined
  if (row) {
    row.scrollIntoView({ block: 'center' })
    row.classList.add('found')
    setTimeout(() => row.classList.remove('found'), 1600)
  }
}
