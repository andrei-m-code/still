// Settings sheet.

import { boot, keepsAwake, rpc, fileManager, windows, pc, computer } from './bridge'
import { commands, conflicts, eventKey, prettyKey, resetTable, bindingOf } from './keymap'
import { type Host, type Kind, type Settings, invalidate, isAdmin, save, setShown, shown, syncBadge, ws } from './store'
import { CLOUD, cloudNow, cloudPlan, cloudSignIn, cloudSignOut, cloudState, forgetServer, invite, isOnline, join, known, present, setServer, signIn, takeOffer, watch } from './connect'
import { accountHost, accountHosts, accountPage, chooseHost } from './account'
import { addProject, projectsPage, usersPage } from './admin'
import { activityPage } from './activity'
import { bubble } from './faces'
import { button, card, field, note, picker, row, sub } from './form'
import { refreshTermThemes, terms } from './term'
import { type MenuItem, h, ibtn, icon, menuAt } from './ui'
import { fmtSize } from './views'
import { exportProjects, importProjects } from './transfer'
import { defaultEffort, defaultModel, effortName, effortSlider, modelMenu, modelName, refreshUsage, setAwake } from './actions'
import { THEMES as COLOR_THEMES, paint, sidebarVars, swatch, themeById } from './themes'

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

export type Section = 'general' | 'appearance' | 'sidebar' | 'terminal' | 'claude' | 'codex' | 'agy' | 'connect' | 'account' | 'users' | 'projects' | 'activity' | 'shortcuts'
const SECTIONS: { id: Section; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'appearance', label: 'Appearance', icon: 'appearance' },
  { id: 'sidebar', label: 'Sidebar', icon: 'sidebar' },
  { id: 'terminal', label: 'Terminal', icon: 'shell' },
  { id: 'claude', label: 'Claude Code', icon: 'agent' },
  { id: 'codex', label: 'Codex', icon: 'codex' },
  { id: 'agy', label: 'Antigravity', icon: 'agy' },
  { id: 'connect', label: 'Connect', icon: 'people' },
  { id: 'account', label: 'Account', icon: 'person' },
  { id: 'users', label: 'Users', icon: 'people' },
  { id: 'projects', label: 'Projects', icon: 'folder' },
  { id: 'activity', label: 'Activity', icon: 'history' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
]
const OF_A_SERVER: Section[] = ['account', 'users', 'projects', 'activity']
let lastSection: Section = boot.web ? 'account' : 'general'

/** The sections there is something to show in. A browser and the Windows and Linux apps have an account's pages,
 *  and a super admin's; what was done on a server is there for every app signed in to one. A browser has these first. */
export function settingSections(): typeof SECTIONS {
  const host = accountHost()
  const account = boot.web || pc ? host : undefined
  const admin = isAdmin(account)
  // A computer reached through Still Cloud is let in on the account's word: no login to keep there, nobody to add.
  const own = !!account && !ws.hosts?.[account]?.cloud
  const has = (id: Section): boolean => id === 'account' ? own : id === 'users' ? admin && own : id === 'projects' ? admin
    : id === 'activity' ? !!host : id !== 'connect' || !boot.web
  const list = SECTIONS.filter(x => has(x.id))
  return boot.web ? list.sort((a, b) => Number(OF_A_SERVER.includes(b.id)) - Number(OF_A_SERVER.includes(a.id))) : list
}

export const THEME_CHOICES: { id: string; label: string }[] = [
  { id: 'system', label: 'Auto' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, ...COLOR_THEMES,
]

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
    const paint = async () => { const v = get(), d = v ? '' : await def(); name.textContent = v ? await label(v) : d ? `Default (${await label(d)})` : 'Default' }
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
    const wrap = h('div', { class: 'themes', role: 'radiogroup', 'aria-label': 'Theme' })
    const paint = () => wrap.replaceChildren(...THEME_CHOICES.map(t => {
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
        h('span', null, 'Click a shortcut, then press the new keys. Backspace clears it.'),
        changedAny ? h('button', { class: 'btn', onclick: () => { st.keys = {}; resetTable(); save(); paint() } }, 'Reset All') : null),
      ...groups.map(g => card(g, ...commands.filter(c => c.group === g).map(c => {
        const b = h('button', { class: 'kb' + (bad.has(c.id) ? ' conflict' : ''), 'aria-label': c.label, title: bad.has(c.id) ? 'Another command uses this shortcut.' : '' }, prettyKey(bindingOf(c.id)) || '—')
        b.addEventListener('click', () => {
          stopRec?.() // one shortcut is recorded at a time
          b.classList.add('rec')
          b.textContent = 'Press keys…'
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
          ? h('button', { class: 'tbtn small', onclick: () => { delete st.keys[c.id]; resetTable(); save(); paint() } }, 'Reset')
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
    return card('Data',
      row('Export projects', 'Folders, sessions and windows in one file. Code and conversations stay where they are.', h('button', { class: 'btn', onclick: exportProjects }, 'Export…')),
      row('Import projects', 'Adds projects from a file. Nothing you have is changed, and nothing is started.', h('button', { class: 'btn', onclick: () => void importProjects() }, 'Import…')),
      row('Saved terminal history', `Kept on this ${computer}, readable only by your user, not encrypted. Deleting a session’s history removes it.`, size),
      row('Data folder', null, h('button', { class: 'btn', onclick: () => rpc('reveal', { path: boot.runs }) }, `Show in ${fileManager}`)))
  }
  // Still Connect: the servers this Mac has joined. Each is switched on or off here, and with none on, nothing
  // of this shows anywhere else in Still.
  const server = (host: Host): HTMLElement => {
    const on = !host.off, up = isOnline(host.id), me = host.people?.[host.person]?.name
    const where = host.addrs[0] ?? ''
    const state = !on ? 'Off. Still holds no connection to it, and its projects don’t show.'
      : host.cloud ? cloudState(host).text
      : up ? `Connected to ${where}${me ? ` as ${me}` : ''}.` : `Can’t reach ${where}. Still keeps trying.`
    const own = !host.cloud // joined by link or login: an account of its own there, and this app's to forget
    const projects = ws.projects.filter(p => p.shared?.host === host.id)
    const there = new Set(projects.flatMap(p => present(p)))
    const admin = isAdmin(host.id)
    const to = (section: Section) => () => { chooseHost(host.id); openSettings(section) }
    // Everyone with an account there has all of it.
    const people = Object.entries(host.people ?? {}).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, who]) =>
      sub(row(who.name + (id === host.person ? ' (you)' : ''), [who.admin ? 'Super admin' : '', who.email, there.has(id) ? 'here now' : ''].filter(Boolean).join(' · ') || null,
        null, bubble(who.name, id, who.avatar, ''))))
    return card(host.name || 'Server',
      row(own ? 'Use this server' : 'Use this computer', state, toggle(() => !host.off, v => setServer(host.id, v))),
      pc && up && own ? row('Your account', 'Your picture, name, password and other devices.', button('Open…', to('account'))) : null,
      pc && up && admin ? row(own ? 'Manage server' : 'Shared folders', own ? 'Who has an account, and which folders are shared.' : 'The folders of this computer that show as projects.',
        h('span', { class: 'set-acts' }, own ? button('Users…', to('users')) : null, button('Projects…', to('projects')))) : null,
      up ? row('Activity', `What has been done on this ${own ? 'server' : 'computer'}, and by whom.`, button('Open…', to('activity'))) : null,
      up && admin && own ? row('Invite link', 'Adds one person to the server, with all its projects. It works once, within a week.', button('Copy Link', () => void invite(host.id))) : null,
      ...(on ? projects.map(p => row(p.name, p.roots[0]?.path ?? '', null, 'folder')) : []),
      on && up && !projects.length ? row('No projects yet', admin ? `A project is a folder on the ${own ? 'server' : 'computer'}.` : 'A super admin adds them.',
        admin ? button('Add Project…', () => void addProject(host.id)) : null) : null,
      ...(on && own && people.length ? [row('People', null, null, 'people'), ...people] : []),
      own ? row('Forget this server', 'Takes it and its projects out of this Still. Nothing changes on the server.', h('button', { class: 'btn', onclick: () => void forgetServer(host.id) }, 'Forget…')) : null)
  }
  // Still Cloud: the account this app is signed in to. Its computers are servers like the others, listed above.
  const stillCloud = (): { el: HTMLElement; paint: () => void } => {
    const el = h('div')
    // The form is built once: what is typed in it stays while the page is redrawn.
    const addr = field('cloud.example.com', '', true), email = field('you@example.com'), password = field('Password', '', false, 'password')
    const go = button('Sign In', async () => {
      go.disabled = true
      if (await cloudSignIn(addr.value, email.value, password.value)) password.value = ''
      go.disabled = false
    }, true)
    password.addEventListener('keydown', e => { if (e.key === 'Enter') go.click() })
    const form = card('Still Cloud',
      CLOUD ? null : row('Address', 'Where your Still Cloud account is.', addr),
      row('Email', null, email),
      row('Password', null, password),
      row('Sign in', `The computers linked to your account come here as servers, each with its projects and sessions, while it is on.`, go))
    let drawn = ''
    const paint = () => {
      const now = cloudNow(), a = now.account
      const key = JSON.stringify([a, now.url])
      if (key === drawn) return
      drawn = key
      if (!a) { el.replaceChildren(form); return }
      el.replaceChildren(card('Still Cloud',
        row(a.email, [a.name, cloudPlan(a)].filter(Boolean).join(' · ') || null, h('span', { class: 'set-acts' },
          button('Account…', () => void rpc('open.url', { url: `${now.url}/account` })), button('Sign Out', () => void cloudSignOut())), 'person')))
    }
    paint()
    return { el, paint }
  }
  // Windows and Linux can also sign in with a login, where there is no invite link to paste.
  const login = () => {
    const addr = field('still.example.com:7455', '', true), name = field('Your login'), password = field('Password', '', false, 'password')
    const go = button('Sign In', async () => {
      go.disabled = true
      if (await signIn(addr.value, name.value, password.value)) password.value = ''
      go.disabled = false
    })
    password.addEventListener('keydown', e => { if (e.key === 'Enter') go.click() })
    return card('Sign in with a login',
      row('Server address', 'Where you’d open it in a browser.', addr),
      row('Login', null, name),
      row('Password', null, password),
      row('Sign in', 'Still shows the server’s fingerprint first, for you to check.', go))
  }
  // A page of a server's, with which server it is when there are several.
  const onServer = (page: (host: string) => HTMLElement): (() => HTMLElement) => () => {
    const host = accountHost()
    const out = h('div')
    if (!host) { out.append(note('No server answers right now.')); return out }
    const all = accountHosts()
    if (all.length > 1) out.append(card(null, row('Server', null, picker(ws.hosts![host].name, () => all.map(x => ({ label: x.name, checked: x.id === host, run: () => { chooseHost(x.id); out.replaceWith(onServer(page)()) } }))))))
    out.append(page(host))
    return out
  }
  // A browser asks before a page may notify you, and only when you press something.
  const permission = () => {
    if (!boot.web || !('Notification' in window) || Notification.permission === 'granted') return null
    const blocked = Notification.permission === 'denied'
    const allow = button('Allow…', () => void Notification.requestPermission().then(p => { if (p === 'granted') allow.closest('.set')?.remove() }))
    return row('Browser permission', blocked ? 'Notifications are blocked for this page. Allow them in the browser’s settings to get them.' : 'The browser asks before a page may notify you.', blocked ? null : allow)
  }
  const connect = () => {
    const list = h('div'), account = stillCloud()
    const paint = () => list.replaceChildren(...Object.values(ws.hosts ?? {}).sort((a, b) => a.name.localeCompare(b.name)).map(server))
    watch(() => { if (list.isConnected) { paint(); account.paint() } })
    paint()
    // The form is built once: what is typed in it stays while the servers above are redrawn.
    const me = known()
    const link = field('still://join/…', takeOffer(), true), name = field('As your team will see you', me.name), email = field('Optional', me.email)
    const go = h('button', { class: 'btn primary' }, 'Join') as HTMLButtonElement
    go.addEventListener('click', async () => {
      go.disabled = true
      const ok = await join(link.value, name.value, email.value)
      go.disabled = false
      if (ok) link.value = ''
    })
    link.addEventListener('keydown', e => { if (e.key === 'Enter') go.click() })
    return h('div', null, list, account.el,
      card('Join a server',
        row('Invite link', 'From whoever shares their projects with you. It works once.', link),
        row('Your name', null, name),
        row('Email', 'Goes on the commits you make there.', email),
        row('Join', `This ${computer} gets a key of its own for the server. There is no password.`, go)),
      pc ? login() : null,
      note('A server is a computer whose projects and sessions a team shares. Switch one off and Still looks as if you had never joined it; nothing stops running there.'))
  }

  const launch = (kind: Kind, who: string, get: { model: () => string; effort: () => string; args: () => string },
    set: { model: (v: string) => void; effort: (v: string) => void; args: (v: string) => void }, effortHint: string, example: string) =>
    card('New sessions',
      row('Model', 'A session can pick its own from its menu.', model(kind, get.model, set.model)),
      row('Effort', effortHint, effort(kind, get.model, get.effort, set.effort)),
      row('Extra arguments', `Added to the command of every ${who} session, new or resumed.`, text(get.args, set.args, example, true)))

  const build: Record<Section, () => HTMLElement> = {
    general: () => h('div', null,
      card(null,
        row('Notifications', 'When an agent needs you, while Still is in the background.', toggle(() => st.notifications, v => (st.notifications = v))),
        permission()),
      !keepsAwake ? null : card('Keep awake',
        row(`Keep ${computer} awake`, 'Holds off sleep while Still is open: always, or only while an agent works.',
          choice<'working' | 'always' | undefined>([[undefined, 'Never'], ['working', 'While Working'], ['always', 'Always']],
            () => (st.awake ? st.awakeWhen ?? 'working' : undefined), v => setAwake(!!v, v ? v === 'always' : undefined))),
        row(pc ? 'Screen' : 'Lid open', `While the ${computer} is kept awake, its screen can still turn off and lock, or stay on as well.`,
          choice<boolean>([[false, 'Screen Can Sleep'], [true, 'Screen Stays On']], () => !!st.awakeDisplay, v => { st.awakeDisplay = v || undefined; syncBadge() })),
        pc ? null : row('Lid closed', 'Keep Running lets the work go on with the lid shut while the Mac is on power. On battery it sleeps, as macOS requires.',
          choice<boolean>([[false, 'Sleep'], [true, 'Keep Running']], () => !!st.awakeLid, v => { st.awakeLid = v || undefined; syncBadge(); invalidate('toolbar') })),
        row('Show Keep Awake in toolbar', 'A coffee cup button at the top of the window that turns Keep Awake on and off, with a menu for when. Hiding it changes nothing else: Keep Awake still works as set here.',
          toggle(() => shown('btn.awake'), v => { setShown('btn.awake', v); invalidate('toolbar') }))),
      card('Windows view',
        row('Snapping', 'How far apart the dots are that windows snap to.',
          choice<Settings['snap']>([['fine', 'Fine'], [undefined, 'Medium'], ['coarse', 'Coarse']], () => st.snap, v => { st.snap = v; invalidate('canvas') }))),
      card('Files',
        boot.web ? null : row('External editor', windows
          ? 'A program’s name or the full path of its .exe, for Open in Editor. Empty picks Visual Studio Code, Cursor or Sublime Text, else Notepad.'
          : pc ? 'A program’s name or full path, for Open in Editor. Empty takes the system default.'
          : 'App name or bundle ID for Open in Editor. Empty picks Visual Studio Code, Cursor, Zed or Sublime Text, else the system default.', text(() => st.editor, v => (st.editor = v), 'Automatic')),
        row('Show hidden files', 'Files whose names start with a dot.', toggle(() => st.showHidden, v => (st.showHidden = v))),
        row('Show ignored files', 'Files matched by .gitignore.', toggle(() => st.showIgnored, v => (st.showIgnored = v)))),
      boot.web ? null : data()),
    appearance: () => h('div', null,
      card(null, h('div', { class: 'set col' }, h('label', null, 'Theme', h('small', null, 'Auto follows the system. A color theme also colors the terminals. A session can have its own from its menu.')), themes()))),
    sidebar: () => h('div', null,
      card('Projects',
        row('Project layout', 'Headings set each project apart, with its sessions flush under it. Tree indents them under a row for the project.',
          choice<Settings['projects']>([[undefined, 'Headings'], ['tree', 'Tree']], () => st.projects, v => { st.projects = v; invalidate('sidebar') })),
        row('Uncommitted files', 'Marks a project in a Git repository with how many of its files have changes that aren’t committed.', show('git.changes', 'sidebar'))),
      card('On each project',
        row('New Claude button', null, show('btn.claude', 'sidebar'), 'agent'),
        row('New Codex button', 'Only when Codex is installed.', show('btn.codex', 'sidebar'), 'codex'),
        row('New Antigravity button', 'Only when Antigravity’s CLI is installed.', show('btn.agy', 'sidebar'), 'agy')),
      ...(boot.web ? [] : [card('Usage limits',
        row('Claude session', null, show('usage.claude.session', 'usage')),
        row('Claude week', null, show('usage.claude.week', 'usage')),
        row('Codex session', null, show('usage.codex.session', 'usage')),
        row('Codex week', null, show('usage.codex.week', 'usage')),
        row('Antigravity session', 'Of Google’s models or the others it runs, whichever is nearer its limit.', show('usage.agy.session', 'usage')),
        row('Antigravity week', null, show('usage.agy.week', 'usage'))),
      note('Claude’s limits come from its own usage data and its status line; your status line keeps working. Codex’s and Antigravity’s show once they have run here. With an agent’s rows off, Still doesn’t read its limits.')])),
    terminal: () => h('div', null,
      card('Text',
        row('Font', 'Empty picks Berkeley Mono or IBM Plex Mono if installed, else SF Mono.', text(() => st.fontFamily, v => (st.fontFamily = v), 'Automatic')),
        row('Size', null, num(() => st.fontSize, v => (st.fontSize = v), 9, 24, 1, 'pt')),
        row('Line height', null, num(() => st.lineHeight, v => (st.lineHeight = v), 1, 2, 0.05)),
        row('Minimum contrast', 'Raises faint colors. 1 leaves colors as programs send them.', num(() => st.minContrast, v => (st.minContrast = v), 1, 7, 0.5))),
      pc ? null : card('Keyboard',
        row('Use Option as Meta', 'Option-arrows move by word and Option-Return adds a line in an agent’s prompt. Turn off to type accented characters with Option.', toggle(() => st.optionMeta, v => (st.optionMeta = v))))),
    claude: () => h('div', null,
      launch('claude', 'Claude', { model: () => st.claudeModel ?? '', effort: () => st.claudeEffort ?? '', args: () => st.claudeArgs },
        { model: v => (st.claudeModel = v), effort: v => (st.claudeEffort = v), args: v => (st.claudeArgs = v) },
        'How hard Claude thinks. More is slower and uses more of your limits.', '--add-dir ../shared'),
      card('Integration',
        row('Status from hooks', 'Shows when Claude works, waits for you or is done, with its background tasks.', toggle(() => st.claudeHooks, v => (st.claudeHooks = v))),
        row('Match Still’s theme', 'Starts Claude light or dark like Still, keeping your colorblind or ANSI variant.', toggle(() => st.claudeTheme !== false, v => (st.claudeTheme = v)))),
      note('These apply to sessions started afterwards. Still passes them for each session; your Claude configuration isn’t changed.')),
    codex: () => h('div', null,
      launch('codex', 'Codex', { model: () => st.codexModel ?? '', effort: () => st.codexEffort ?? '', args: () => st.codexArgs },
        { model: v => (st.codexModel = v), effort: v => (st.codexEffort = v), args: v => (st.codexArgs = v) },
        'How hard Codex thinks. The levels depend on the model.', '--search'),
      note('These apply to sessions started afterwards. Still follows Codex through its terminal title and notifications, set for each session; your Codex configuration isn’t changed.')),
    agy: () => h('div', null,
      launch('agy', 'Antigravity', { model: () => st.agyModel ?? '', effort: () => st.agyEffort ?? '', args: () => st.agyArgs },
        { model: v => (st.agyModel = v), effort: v => (st.agyEffort = v), args: v => (st.agyArgs = v) },
        'How hard it thinks. The levels depend on the model, and one it doesn’t have becomes the nearest.', '--mode plan'),
      note('These apply to sessions started afterwards. Still follows Antigravity’s CLI (agy) through its status reports and status line, set for each session; your own status line keeps working and your settings aren’t changed.')),
    connect,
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
      section: x.id, sectionLabel: x.label,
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
  const nav = h('nav', { class: 'set-nav', role: 'tablist', 'aria-label': 'Settings sections' })
  const title = h('h2')
  const pane = h('div', { class: 'set-body' })
  const sections = settingSections()
  if (!sections.some(x => x.id === section)) section = sections[0].id
  const show = (id: Section) => {
    lastSection = id
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.id === id))
    title.textContent = SECTIONS.find(x => x.id === id)!.label
    pane.replaceChildren(build[id]())
    pane.scrollTop = 0
  }
  nav.append(...sections.map(x => h('button', { 'data-id': x.id, role: 'tab', onclick: () => show(x.id) }, icon(x.icon), x.label)))
  nav.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const i = sections.findIndex(x => x.id === lastSection) + (e.key === 'ArrowDown' ? 1 : -1)
    const next = sections[(i + sections.length) % sections.length].id
    show(next)
    ;(nav.querySelector(`[data-id="${next}"]`) as HTMLElement).focus()
  })

  const sheet = h('div', { class: 'sheet settings', role: 'dialog', 'aria-label': 'Settings' },
    h('div', { class: 'set-side' }, h('div', { class: 'set-title' }, 'Settings'), nav),
    h('div', { class: 'set-main' }, h('header', null, title, ibtn('close', 'Close', close)), pane))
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
