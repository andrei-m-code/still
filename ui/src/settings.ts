// Settings sheet.

import { boot, rpc } from './bridge'
import { commands, conflicts, eventKey, prettyKey, resetTable, bindingOf } from './keymap'
import { type Kind, type Settings, invalidate, save, setShown, shown, ws } from './store'
import { refreshTermThemes, terms } from './term'
import { type MenuItem, h, ibtn, icon, menuAt } from './ui'
import { fmtSize } from './views'
import { defaultEffort, defaultModel, effortName, effortSlider, modelMenu, modelName, refreshUsage } from './actions'
import { THEMES as COLOR_THEMES, cssVars, sidebarVars, swatch, themeById } from './themes'

const THEME_VARS = Object.keys(cssVars(COLOR_THEMES[0]))

export function applyTheme(): void {
  const t = themeById(ws.settings.theme)
  const root = document.documentElement
  if (t) {
    root.dataset.theme = t.id
    for (const [k, v] of Object.entries(cssVars(t))) root.style.setProperty(k, v)
  } else {
    delete root.dataset.theme
    for (const k of THEME_VARS) root.style.removeProperty(k)
  }
  // A dark sidebar beside a light work area: the sidebar gets its own colors.
  const side = document.getElementById('sidebar')
  if (side) {
    side.removeAttribute('style')
    for (const [k, v] of Object.entries((t && sidebarVars(t)) ?? {})) side.style.setProperty(k, v)
  }
  refreshTermThemes()
  void rpc('appearance', { theme: t ? (t.dark ? 'dark' : 'light') : ws.settings.theme }).catch(() => {})
}

export function setTheme(id: string): void {
  ws.settings.theme = id
  applyTheme()
  save()
}

export type Section = 'general' | 'appearance' | 'terminal' | 'claude' | 'codex' | 'shortcuts' | 'storage'
const SECTIONS: { id: Section; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'appearance', label: 'Appearance', icon: 'appearance' },
  { id: 'terminal', label: 'Terminal', icon: 'shell' },
  { id: 'claude', label: 'Claude Code', icon: 'agent' },
  { id: 'codex', label: 'Codex', icon: 'codex' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
  { id: 'storage', label: 'Storage', icon: 'disk' },
]
let lastSection: Section = 'general'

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
  const show = (key: string, topic: 'sidebar' | 'usage') => toggle(() => shown(key), v => { setShown(key, v); invalidate(topic) })
  const row = (label: string, hint: string | null, control: HTMLElement | null) =>
    h('div', { class: 'set' }, h('label', null, label, hint ? h('small', null, hint) : null), control)
  const card = (title: string | null, ...rows: (HTMLElement | null)[]) =>
    h('section', null, title ? h('h4', null, title) : null, h('div', { class: 'set-card' }, ...rows))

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
    const paint = () => {
      const bad = conflicts()
      const groups = [...new Set(commands.map(c => c.group))]
      out.replaceChildren(...groups.map(g => card(g, ...commands.filter(c => c.group === g).map(c => {
        const b = h('button', { class: 'kb' + (bad.has(c.id) ? ' conflict' : ''), title: 'Click, then press a shortcut. Backspace clears it.' }, prettyKey(bindingOf(c.id)) || '—')
        b.addEventListener('click', () => {
          b.classList.add('rec')
          b.textContent = 'Press keys…'
          const onKey = (e: KeyboardEvent) => {
            e.preventDefault()
            e.stopPropagation()
            if (['Meta', 'Shift', 'Alt', 'Control'].includes(e.key)) return
            window.removeEventListener('keydown', onKey, true)
            if (e.key === 'Escape') { paint(); return }
            st.keys[c.id] = e.key === 'Backspace' ? '' : eventKey(e)
            resetTable()
            save()
            paint()
          }
          window.addEventListener('keydown', onKey, true)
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

  const storage = () => {
    const size = h('span', { class: 'dim num' }, '…')
    rpc<number>('run.bytes').then(n => { size.textContent = fmtSize(n) }).catch(() => { size.textContent = '' })
    return h('div', null,
      card(null,
        row('Saved terminal history', 'Kept on this Mac until you delete a session’s history. Folder permissions restrict it to your user; it is not encrypted.', size),
        row('Data folder', null, h('button', { class: 'btn', onclick: () => rpc('reveal', { path: boot.runs }) }, 'Show in Finder'))))
  }

  const build: Record<Section, () => HTMLElement> = {
    general: () => h('div', null,
      card(null,
        row('Notify when Claude or Codex needs you', 'Only while Still is in the background.', toggle(() => st.notifications, v => (st.notifications = v)))),
      card('Next to each project',
        row('Claude button', 'Starts a Claude session in one click.', show('btn.claude', 'sidebar')),
        row('Codex button', 'Starts a Codex session in one click. Shown when Codex is installed.', show('btn.codex', 'sidebar'))),
      card('Usage limits in the sidebar',
        row('Claude session', null, show('usage.claude.session', 'usage')),
        row('Claude week', null, show('usage.claude.week', 'usage')),
        row('Codex session', null, show('usage.codex.session', 'usage')),
        row('Codex week', null, show('usage.codex.week', 'usage'))),
      card('Windows view',
        row('Snapping', 'How far apart the dots are that windows snap to when you move or resize them.',
          choice<Settings['snap']>([['fine', 'Fine'], [undefined, 'Medium'], ['coarse', 'Coarse']], () => st.snap, v => { st.snap = v; invalidate('canvas') }))),
      card('Files',
        row('External editor', 'App name or bundle ID used by Open in Editor. Empty uses Visual Studio Code, Cursor, Zed or Sublime Text if one is installed, else the system default.', text(() => st.editor, v => (st.editor = v), 'Automatic')),
        row('Show hidden files', null, toggle(() => st.showHidden, v => (st.showHidden = v))),
        row('Show ignored files', 'Files matched by .gitignore.', toggle(() => st.showIgnored, v => (st.showIgnored = v))))),
    appearance: () => h('div', null,
      card(null, h('div', { class: 'set col' }, h('label', null, 'Theme', h('small', null, 'Auto follows the system. The others also color the terminals, and Claude sessions started afterwards.')), themes()))),
    terminal: () => h('div', null,
      card('Text',
        row('Font', 'Empty uses Berkeley Mono or IBM Plex Mono when installed, otherwise SF Mono.', text(() => st.fontFamily, v => (st.fontFamily = v), 'SF Mono')),
        row('Size', null, num(() => st.fontSize, v => (st.fontSize = v), 9, 24, 1, 'pt')),
        row('Line height', null, num(() => st.lineHeight, v => (st.lineHeight = v), 1, 2, 0.05)),
        row('Minimum contrast', 'Raises faint colors. 1 keeps colors exactly as programs send them.', num(() => st.minContrast, v => (st.minContrast = v), 1, 7, 0.5))),
      card('Keyboard',
        row('Use Option as Meta', 'Option+arrows move by word and Option+Enter adds a newline in Claude and Codex. Turn off to type accented characters with Option.', toggle(() => st.optionMeta, v => (st.optionMeta = v))))),
    claude: () => h('div', null,
      card(null,
        row('Status from hooks', 'Passes per-session hooks with --settings so Still can show when Claude is working, done or waiting, plus its background shells and subagents. Nothing is written to your Claude configuration.', toggle(() => st.claudeHooks, v => (st.claudeHooks = v))),
        row('Match Still’s theme', 'Starts Claude in its light or dark theme to match Still, keeping your colorblind or ANSI variant.', toggle(() => st.claudeTheme !== false, v => (st.claudeTheme = v))),
        row('Usage limits', 'Shows how much of your session and weekly limits you’ve used, and when they reset, at the bottom of the sidebar. They come from Claude Code’s own usage data and its status line, so they update while a session runs; your own status line keeps working. Codex’s limits show too, once it has run here.', toggle(() => st.claudeUsage !== false, v => { st.claudeUsage = v; invalidate('usage'); if (v) void refreshUsage() }))),
      card('Launch',
        row('Model', 'New sessions start with it. A session’s menu picks its own; a running one restarts into its conversation.', model('claude', () => st.claudeModel ?? '', v => (st.claudeModel = v))),
        row('Effort', 'How hard Claude thinks. More is slower and uses more of your limits.', effort('claude', () => st.claudeModel ?? '', () => st.claudeEffort ?? '', v => (st.claudeEffort = v))),
        row('Extra arguments', 'Added to every new or resumed Claude session.', text(() => st.claudeArgs, v => (st.claudeArgs = v), '--effort high', true))),
      h('p', { class: 'foot' }, 'Changes apply to sessions started afterwards.')),
    codex: () => h('div', null,
      card(null,
        h('p', { class: 'foot' }, 'Still follows Codex through its terminal: the title tells when it works, waits for you or is done, and which conversation to resume. Both are set for each session Still starts; your Codex configuration is left as it is.')),
      card('Launch',
        row('Model', 'New sessions start with it. A session’s menu picks its own; a running one restarts into its conversation.', model('codex', () => st.codexModel ?? '', v => (st.codexModel = v))),
        row('Effort', 'How hard Codex thinks. The levels are those of the model above.', effort('codex', () => st.codexModel ?? '', () => st.codexEffort ?? '', v => (st.codexEffort = v))),
        row('Extra arguments', 'Added to every new or resumed Codex session.', text(() => st.codexArgs, v => (st.codexArgs = v), '--search', true))),
      h('p', { class: 'foot' }, 'Changes apply to sessions started afterwards.')),
    shortcuts: keys,
    storage,
  }
  return build
}

export interface SettingRow { section: Section; sectionLabel: string; label: string; hint: string }
let index: SettingRow[] | null = null

/** Every setting by name, read once from the pages themselves, for search. */
export function settingsIndex(): SettingRow[] {
  if (index) return index
  const b = builders(() => {})
  index = SECTIONS.filter(x => x.id !== 'shortcuts').flatMap(x =>
    [...b[x.id]().querySelectorAll('.set > label')].map(l => ({
      section: x.id, sectionLabel: x.label,
      label: (l.firstChild?.textContent ?? '').trim(), hint: l.querySelector('small')?.textContent ?? '',
    })))
  return index
}

export const settingSections = SECTIONS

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
  const show = (id: Section) => {
    lastSection = id
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.id === id))
    title.textContent = SECTIONS.find(x => x.id === id)!.label
    pane.replaceChildren(build[id]())
    pane.scrollTop = 0
  }
  nav.append(...SECTIONS.map(x => h('button', { 'data-id': x.id, role: 'tab', onclick: () => show(x.id) }, icon(x.icon), x.label)))
  nav.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const i = SECTIONS.findIndex(x => x.id === lastSection) + (e.key === 'ArrowDown' ? 1 : -1)
    const next = SECTIONS[(i + SECTIONS.length) % SECTIONS.length].id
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
