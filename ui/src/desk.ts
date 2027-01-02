// What Spotlight can do only where there is a desktop to do it on, the app's or a browser's: going to places, laying out
// panes and tiles, settings, and the commands of the palette. The rest is in does.ts.

import { activate, openView, setAwake, setWindows, wake, windowSessions } from './actions'
import { newAutomation as fillIn } from './autopage'
import { type Connector, askConnector, connectorBy, connectors, openConnector, startWith, standsAs as connectorStands } from './connectors'
import { type Automation, type By, active, automation, everyAuto, going, placeOf as placeThere, nextOf, open as openAuto, removeAuto, runNow, setBy, standsAs, stopRun, switchOn, takesWords, turnOff } from './autos'
import type { Linked } from './auto'
import { type Args, type Did, type Plan, Slip, type Tool, type Undo, teachTools } from './ask'
import { boot, pc } from './bridge'
import { layOut } from './canvas'
import { runCommand } from './commands'
import { named, projectIn, sessionsIn } from './does'
import { showSidebar } from './fit'
import { counted, setCounted } from './here'
import { LANGS } from './lang'
import { commands } from './keymap'
import { checkpoint, currentView, groups, newGroup } from './layout'
import { type Section, applyLanguage, applyTheme, openSettings, settingSections, themeChoices } from './settings'
import { type Canvas, type Node, type Session, type Settings, type View, cv, invalidate, isLive, proj, save, sess, setShown, shown, syncBadge, ws } from './store'
import { terms } from './term'
import { tr } from './words'

const q = (s: unknown): string => JSON.stringify(s)

// ------------------------------------------------------------ settings

/** A setting that can be asked for. What can start a program (extra arguments, the editor, hooks) isn't among them. */
interface Setting { label: () => string; is: string; of?: string[]; num?: [number, number]; get(): string; set(v: string): void; show?: (v: string) => string }
const st = ws.settings
const onOff = (get: () => boolean, set: (on: boolean) => void): Pick<Setting, 'of' | 'get' | 'set'> => ({ of: ['on', 'off'], get: () => get() ? 'on' : 'off', set: v => set(v === 'on') })
const oneOf = (of: string[], get: () => string, set: (v: string) => void): Pick<Setting, 'of' | 'get' | 'set'> => ({ of, get, set })
const hides = (label: () => string, is: string, key: string): Setting => ({ label, is, ...onOff(() => shown(key), v => setShown(key, v)) })
const word = (label: () => string, is: string, key: 'claudeModel' | 'claudeEffort' | 'codexModel' | 'codexEffort' | 'agyModel' | 'agyEffort' | 'askModel' | 'askEffort' | 'fontFamily'): Setting =>
  ({ label, is, get: () => st[key] ?? '', set: v => { if (v.startsWith('-') || v.length > 100) throw new Slip('That can’t be it.'); st[key] = v } })
const num = (label: () => string, is: string, key: 'fontSize' | 'lineHeight' | 'minContrast', least: number, most: number): Setting => ({ label, is, num: [least, most], get: () => String(st[key]), set: v => { st[key] = Number(v) } })
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

const settings: Record<string, Setting> = {
  theme: { label: () => tr('Theme'), is: 'of the whole app', ...oneOf(themeChoices().map(t => t.id), () => st.theme, v => { st.theme = v; applyTheme() }), show: v => themeChoices().find(t => t.id === v)?.label ?? v },
  language: { label: () => tr('Language'), is: 'Still speaks; auto follows the system', ...oneOf(['auto', ...LANGS.map(([id]) => id)], () => st.language ?? 'auto', v => { st.language = LANGS.find(([id]) => id === v)?.[0]; applyLanguage() }), show: v => LANGS.find(([id]) => id === v)?.[1] ?? tr('Auto') },
  notifications: { label: () => tr('Notifications'), is: 'when an agent needs the person', ...onOff(() => st.notifications, v => { st.notifications = v }) },
  usage_limit_notifications: { label: () => tr('Usage limit notifications'), is: 'when a session or weekly limit is used up; needs notifications on', ...onOff(() => st.limitNotes !== false, v => { st.limitNotes = v ? undefined : false }) },
  say_still_is_in_use: { label: () => tr('Let us know Still is in use'), is: 'a word to Still’s makers every ten minutes: version, system, a random id, country', ...onOff(counted, setCounted) },
  ...(boot.web ? {} : {
    updates: { label: () => tr('Update automatically'), is: 'of Still itself', ...onOff(() => st.updates !== false, v => { st.updates = v ? undefined : false }) },
    keep_awake: { label: () => tr('Keep {computer} awake'), is: 'holds off sleep', ...oneOf(['never', 'working', 'always'], () => st.awake ? st.awakeWhen ?? 'working' : 'never', v => setAwake(v !== 'never', v === 'never' ? undefined : v === 'always')), show: v => v === 'never' ? tr('Never') : v === 'always' ? tr('Always') : tr('While Working') },
    screen_stays_on: { label: () => tr('Screen Stays On'), is: 'while kept awake', ...onOff(() => !!st.awakeDisplay, v => { st.awakeDisplay = v || undefined }) },
    ...(pc ? {} : { runs_with_lid_closed: { label: () => tr('Keep Running with the Lid Closed'), is: 'while kept awake and on power; on battery a closed lid still means sleep', ...onOff(() => !!st.awakeLid, v => { st.awakeLid = v || undefined }) },
      focus_what_you_click: { label: () => tr('Focus what you click'), is: 'when a click brings Still forward', ...onOff(() => st.clickFocus !== false, v => { st.clickFocus = v ? undefined : false }) } }),
    keep_awake_button: hides(() => tr('Show Keep Awake in toolbar'), 'the coffee cup', 'btn.awake'),
    agents_open_as: { label: () => tr('Agents'), is: 'what a session shows as at first', ...oneOf(['conversation', 'terminal'], () => st.agentView ?? 'conversation', v => { st.agentView = v === 'terminal' ? 'terminal' : undefined }), show: v => v === 'terminal' ? tr('Terminal') : tr('Conversation') },
    agents_start_agents: { label: () => tr('Let agents start others'), is: 'Claude and Codex can have Still start other agents under their session', ...onOff(() => st.crew !== false, v => { if (v) delete st.crew; else st.crew = false }) },
    started_agents_when_done: { label: () => tr('When one is done'), is: 'an agent that another agent started', ...oneOf(['close unless opened', 'close', 'keep'], () => st.crewDone ?? 'close unless opened', v => { if (v === 'close' || v === 'keep') st.crewDone = v; else delete st.crewDone }), show: v => v === 'close' ? tr('Always Close') : v === 'keep' ? tr('Keep~done') : tr('Close Unless Opened') },
    account_button: hides(() => tr('Account'), 'the button at the foot of the sidebar', 'cloud'),
  } as Record<string, Setting>),
  shells_open_as: { label: () => tr('Shells and processes'), is: 'what a session shows as at first', ...oneOf(['terminal', 'text'], () => st.shellView ?? 'terminal', v => { st.shellView = v === 'text' ? 'text' : undefined }), show: v => v === 'text' ? tr('Text') : tr('Terminal') },
  tile_gaps: { label: () => tr('Gaps'), is: 'between tiles', ...oneOf(['glued', 'spaced'], () => st.glued ? 'glued' : 'spaced', v => { st.glued = v === 'glued' }), show: v => v === 'glued' ? tr('Glued') : tr('Spaced') },
  snapping: { label: () => tr('Snapping'), is: 'how far apart the dots are that tiles snap to', ...oneOf(['fine', 'medium', 'coarse'], () => st.snap ?? 'medium', v => { st.snap = v === 'medium' ? undefined : v as Settings['snap'] }), show: v => v === 'fine' ? tr('Fine') : v === 'coarse' ? tr('Coarse') : tr('Medium~snap') },
  close_button: { label: () => tr('Close button'), is: 'its side', ...oneOf(['left', 'right'], () => st.closeSide ?? 'right', v => { if (v === 'left') st.closeSide = 'left'; else delete st.closeSide }), show: v => v === 'left' ? tr('Left~side') : tr('Right~side') },
  hidden_files: { label: () => tr('Show hidden files'), is: 'names with a dot first', ...onOff(() => st.showHidden, v => { st.showHidden = v }) },
  ignored_files: { label: () => tr('Show ignored files'), is: 'by .gitignore', ...onOff(() => st.showIgnored, v => { st.showIgnored = v }) },
  sidebar_layout: { label: () => tr('Layout'), is: 'of the Sessions list', ...oneOf(['list', 'cards'], () => st.projects ?? 'list', v => { if (v === 'cards') st.projects = 'cards'; else delete st.projects }), show: v => v === 'cards' ? tr('Cards') : tr('List') },
  sidebar: { label: () => tr('Sidebar'), is: 'whether it shows', ...onOff(() => !ws.sidebar.hidden, v => showSidebar(v)) },
  session_icons: hides(() => tr('Session icons'), 'in the Sessions list', 'session.icons'),
  uncommitted_files: hides(() => tr('Uncommitted files'), 'their count beside each workspace', 'git.changes'),
  usage_compact: { label: () => tr('Compact view'), is: 'of the usage limits in the sidebar', ...onOff(() => st.usageView === 'compact', v => { st.usageView = v ? 'compact' : undefined }) },
  usage_claude_session: hides(() => tr('Claude session'), 'in the sidebar', 'usage.claude.session'), usage_claude_week: hides(() => tr('Claude week'), 'in the sidebar', 'usage.claude.week'),
  usage_codex_session: hides(() => tr('Codex session'), 'in the sidebar', 'usage.codex.session'), usage_codex_week: hides(() => tr('Codex week'), 'in the sidebar', 'usage.codex.week'),
  usage_antigravity_session: hides(() => tr('Antigravity session'), 'in the sidebar', 'usage.agy.session'), usage_antigravity_week: hides(() => tr('Antigravity week'), 'in the sidebar', 'usage.agy.week'),
  terminal_font: word(() => tr('Font'), 'of terminals; empty is automatic', 'fontFamily'),
  terminal_font_size: num(() => tr('Size'), 'of terminals, in points', 'fontSize', 9, 24),
  terminal_line_height: num(() => tr('Line height'), 'of terminals', 'lineHeight', 1, 2),
  terminal_contrast: num(() => tr('Minimum contrast'), 'of terminals; 1 leaves colors as they are', 'minContrast', 1, 7),
  ...(pc ? {} : { option_as_meta: { label: () => tr('Use Option as Meta'), is: 'in terminals', ...onOff(() => st.optionMeta, (v: boolean) => { st.optionMeta = v }) } as Setting }),
  claude_matches_theme: { label: () => tr('Match Still’s theme'), is: 'Claude starts light or dark like Still', ...onOff(() => st.claudeTheme !== false, v => { st.claudeTheme = v }) },
  claude_model: word(() => `Claude · ${tr('Model')}`, 'new Claude sessions start with; empty leaves it to Claude', 'claudeModel'), claude_effort: word(() => `Claude · ${tr('Effort')}`, 'the same', 'claudeEffort'),
  codex_model: word(() => `Codex · ${tr('Model')}`, 'new Codex sessions start with', 'codexModel'), codex_effort: word(() => `Codex · ${tr('Effort')}`, 'the same', 'codexEffort'),
  antigravity_model: word(() => `Antigravity · ${tr('Model')}`, 'new Antigravity sessions start with', 'agyModel'), antigravity_effort: word(() => `Antigravity · ${tr('Effort')}`, 'the same', 'agyEffort'),
  spotlight_recognizes_questions: { label: () => tr('Recognize questions'), is: 'off: only with Tab', ...onOff(() => st.askWhen !== 'tab', v => { st.askWhen = v ? undefined : 'tab' }) },
}

/** Everything that shows a setting is drawn again. */
function applied(): void {
  save()
  for (const t of terms.values()) t.applySettings()
  syncBadge()
  invalidate('toolbar', 'sidebar', 'canvas', 'headers', 'usage', 'explorer')
}

function setting(a: Args): ReturnType<Tool['plan']> {
  const x = Object.hasOwn(settings, String(a.name)) ? settings[String(a.name)] : undefined
  if (!x) throw new Slip(`There is no setting ${q(a.name)}.`)
  let v = typeof a.value === 'boolean' ? (a.value ? 'on' : 'off') : String(a.value ?? '')
  if (x.of && !x.of.includes(v)) throw new Slip(`${a.name} is one of ${x.of.join(', ')}.`)
  if (x.num) { const n = Number(v); if (!v || !Number.isFinite(n)) throw new Slip('That needs a number.'); v = String(Math.max(x.num[0], Math.min(x.num[1], n))) }
  const say = (to: string): string => x.show?.(to) ?? (to === 'on' ? tr('On~switch') : to === 'off' ? tr('Off') : to ? (/effort/.test(String(a.name)) ? cap(to) : to) : tr('Default'))
  return {
    says: `${/^terminal_/.test(String(a.name)) ? `${tr('Terminal')} · ` : ''}${x.label()}: ${say(v)}`,
    mild: true,
    run: async () => {
      const was = x.get()
      if (was === v) return
      x.set(v)
      applied()
      return { undo: { holds: () => x.get() === v, run: () => { x.set(was); applied() } } }
    },
  }
}

// ------------------------------------------------------------ layout

type Place = { ids: string[]; size: number } | { dir: 'row' | 'col'; kids: Place[]; size: number }
/** Reads a layout as an agent writes it: a session's id, {tabs}, {columns} or {rows}, each with a share. */
function placeOf(v: any, used: Set<string>, deep = 0): Place {
  const size = Math.max(0.1, Math.min(20, Number(v?.size) || 1))
  const one = (id: unknown): string => { const [s] = sessionsIn({ session: id }, true); if (used.has(s.id)) throw new Slip(`${q(s.id)} is there twice.`); used.add(s.id); return s.id }
  if (typeof v === 'string') return { ids: [one(v)], size }
  if (v?.session !== undefined) return { ids: [one(v.session)], size }
  if (Array.isArray(v?.tabs) && v.tabs.length) return { ids: v.tabs.map(one), size }
  const kids = v?.columns ?? v?.rows
  if (!Array.isArray(kids) || !kids.length || deep > 6) throw new Slip('A layout is a session’s id, {"tabs": […]}, {"columns": […]} or {"rows": […]}.')
  return { dir: v.columns ? 'row' : 'col', kids: kids.map(k => placeOf(k, used, deep + 1)), size }
}
function treeOf(p: Place): Node {
  if ('ids' in p) return newGroup(p.ids.map((sid): View => ({ t: 's', sid })))
  if (p.kids.length === 1) return treeOf(p.kids[0])
  const all = p.kids.reduce((n, k) => n + k.size, 0)
  return { t: 'split', dir: p.dir, kids: p.kids.map(treeOf), sizes: p.kids.map(k => k.size / all) }
}
function shares(p: Place, [x, y, w, t]: number[], out: Map<string, number[]>): Map<string, number[]> {
  if ('ids' in p) { p.ids.forEach((id, i) => out.set(id, [x, y + (t * i) / p.ids.length, w, t / p.ids.length])); return out }
  const all = p.kids.reduce((n, k) => n + k.size, 0)
  let at = 0
  for (const k of p.kids) {
    const part = k.size / all
    shares(k, p.dir === 'row' ? [x + w * at, y, w * part, t] : [x, y + t * at, w, t * part], out)
    at += part
  }
  return out
}

const layoutOf = (c: Canvas): string => JSON.stringify([c.tree, c.grid, c.gridSize, c.gridCustom?.by])
/** Takes a canvas back to how it was before `run`, as long as nothing else has moved on it. */
function movable(c: Canvas, run: () => void): Undo {
  const { tree, focus, grid, gridFocus, gridSize, gridCustom, gridOrder } = structuredClone(c)
  checkpoint(c)
  run()
  const redraw = () => { save(); invalidate('canvas', 'sidebar', 'toolbar') }
  redraw()
  const now = layoutOf(c)
  return { holds: () => ws.canvases[c.id] === c && layoutOf(c) === now, run: () => { Object.assign(c, { tree, focus, grid, gridFocus, gridSize, gridCustom, gridOrder }); redraw() } }
}

function arrange(a: Args): ReturnType<Tool['plan']> {
  const c = a.workspace === undefined ? cv() : ws.canvases[projectIn(a.workspace).canvas]
  if (!c) throw new Slip('Name the workspace.')
  const tiles = a.view === 'tiles', used = new Set<string>()
  if (!tiles && a.view !== 'panes') throw new Slip('The view is panes or tiles.')
  if (tiles && !c.project) throw new Slip('Only a workspace has tiles.')
  const p = a.layout === undefined ? undefined : placeOf(a.layout, used), all = [...used].map(id => sess(id)!)
  if (tiles && p) {
    const there = new Set(windowSessions(c.project).map(s => s.id)), not = all.filter(s => !there.has(s.id))
    if (not.length) throw new Slip(`Not on the board, since they don’t run or belong to another workspace: ${not.map(s => s.id).join(', ')}. Resume them first, or leave them out.`)
  }
  const size = a.size === 'small' ? 's' : a.size === 'large' ? 'l' : undefined, name = c.name
  return {
    says: p ? tr('Arrange {sessions}', { sessions: named(all) }) : tiles ? tr('Show {name} as tiles', { name }) : tr('Show {name} in panes', { name }),
    mild: true,
    run: async () => {
      if (cv() !== c) activate(c.id)
      const undo = movable(c, () => {
        if (tiles) {
          if (!c.grid) setWindows(c, true)
          if (p) layOut(c, shares(p, [0, 0, 1, 1], new Map()))
          else if (a.size) { c.gridCustom = undefined; c.gridSize = size }
          return
        }
        c.grid = undefined
        if (p) { c.tree = treeOf(p); c.focus = groups(c.tree)[0].id }
      })
      for (const s of all) if (!isLive(s.id)) wake(s.id)
      return { undo }
    },
  }
}

// ------------------------------------------------------------ the tools

/** The palette's commands that can be given: the rest have a tool of their own, or can't be taken back. */
const COMMANDS = ['nextAttention', 'back', 'forward', 'exportProjects', 'importProjects', 'checkUpdates', 'about', 'modeSessions', 'modeFiles', 'modeChanges', 'openFolder', 'hidePane', 'reopenHidden', 'windowsLarger', 'windowsSmaller', 'undoLayout', 'redoLayout', 'toggleText', 'chooseModel', 'newAutomation', 'newConnector', 'newCanvas']
const LEADS = ['nextAttention', 'exportProjects', 'importProjects', 'checkUpdates', 'about', 'openFolder', 'chooseModel', 'newAutomation', 'newConnector', 'newCanvas']
const offered = (): string[] => COMMANDS.filter(id => commands.some(c => c.id === id))
const away = (run: () => void) => async (): Promise<Did> => { run(); return { away: true } }

teachTools({
  new_automation: {
    takes: '{"words": what it should do, in the person’s own words and in full, "when": when it is to run, in their words ("every weekday at 8", "when a PDF lands in Downloads"), left out where they didn’t say, "workspaces": [{"workspace": id, "change": true only if it has to change files there}]}: opens the form for a new automation with that filled in. One can also bring messages (from a bot, a mailbox) to the sessions they are for: then the words say so, and which go where. The person sets it up from there. Use it for whatever is to happen again and again, by itself, or at the press of a button.',
    plan(a) {
      const words = said(a.words, 4000), when = said(a.when, 1000)
      if (!words) throw new Slip('Say what it should do.')
      const hosts = new Set<string>()
      const list = (Array.isArray(a.workspaces) ? a.workspaces : []).map((w): Linked => {
        const p = projectIn((w as Args)?.workspace), at = placeThere(p)
        if (!at) throw new Slip(`Workspace ${p.id} is on a computer that isn’t the person’s own, or isn’t connected: no automation can be made there.`)
        hosts.add(at.host ?? '')
        return { workspace: at.id, change: (w as Args).change === true }
      })
      if (hosts.size > 1) throw new Slip('Those workspaces are on different computers. An automation runs on one, and works with what is there.')
      const host = [...hosts][0] || undefined
      if (!host && boot.web) throw new Slip('Name a workspace it works with: it says on which computer the automation is to run.')
      return { says: tr('New Automation'), quote: words, mild: true, run: away(() => fillIn(words, { when, workspaces: list, host })) }
    },
  },
  automation: {
    takes: '{"automation": id, "do": "run" | "stop" | "on" | "off" | "open" | "history" | "set" | "remove", "words": what to tell it for this run alone, only with "run", "closed": "once" | "skip" and "meet": "wait" | "skip" | "together", only with "set": what becomes of a run whose time passed while Still was closed, and of one whose time comes while another is going}: runs one now (whatever its schedule, also when it is off), stops its run, switches its schedule, shows its page, brings back what its runs came to, or removes it for good.',
    plan: automate,
  },
}, () => {
  const all = everyAuto()
  return ['# Automations', ...(all.length ? all.map(a => {
    const last = a.state.runs.at(-1), next = nextOf(a), how = standsAs(a)
    return `- automation ${a.id}: ${q(a.project.name)}${a.host ? ` on ${q(ws.hosts?.[a.host]?.name ?? '')}` : ''}, ${JSON.stringify(a.about?.when ?? 'on demand')}, ${how === 'setup' ? 'not set up yet' : how}${next ? `, next at ${new Date(next).toLocaleString('en')}` : ''}${active(a) ? ', RUNNING' : last ? `, last run ${last.stage === 'over' ? last.outcome : 'waits its turn'}` : ''}${a.about?.words ? `, needs words when run by hand: ${q(a.about.words)}` : ''}`
  }) : ['None yet.'])].join('\n')
})

teachTools({
  connector: {
    takes: '{"do": "ask" | "open", "connector": id, "words": with "ask", what to find out or do, in the person’s own words and in full}: starts a session in which an agent can use all of the connectors, also several for one task, and answers there (Still asks before one sends or changes anything), or shows the page of one. With "ask", name a connector only if the task needs just that one.',
    plan(a) {
      const c = connectorBy(String(a.connector ?? '')), words = said(a.words, 4000)
      if (a.do === 'ask' && !a.connector) {
        if (!connectors().some(c => !hasLeft(c))) throw new Slip('No connector is ready yet.')
        if (!words) throw new Slip('Say what to do.')
        return { says: tr('Start a session with your connectors'), quote: words, run: async () => { if (!await startWith(undefined, words)) throw new Error(tr('It didn’t start.')); return { away: true } } }
      }
      if (!c) throw new Slip(`There is no connector ${q(a.connector)}.`)
      const name = c.project.name
      if (a.do === 'open') return { says: tr('Open {name}', { name }), looks: true, run: away(() => openConnector(c)) }
      if (a.do !== 'ask') throw new Slip('That can’t be done with a connector.')
      if (hasLeft(c)) throw new Slip('It isn’t ready yet: open it, and the person goes on there.')
      if (!words) throw new Slip('Say what to ask it.')
      return { says: tr('Chat with “{name}”', { name }), quote: words, run: async () => { if (!await askConnector(c, words)) throw new Error(tr('It didn’t start.')); return { away: true } } }
    },
  },
}, () => {
  const all = connectors()
  return all.length ? ['# Connectors: ways into the person’s own services', ...all.map(c => `- connector ${c.id}: ${q(c.project.name)}${hasLeft(c) ? ', not ready yet' : `, can ${Object.values(c.about?.can ?? {}).join('; ')}`}`)].join('\n') : ''
})
const hasLeft = (c: Connector): boolean => connectorStands(c) !== 'ready'

const said = (v: unknown, most: number): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\t\n]/gu, '').trim().slice(0, most) : '')
function automate(x: Args): Plan {
  const found = automation(String(x.automation))
  if (!found) throw new Slip(`There is no automation ${q(x.automation)}.`)
  const a: Automation = found, name = a.project.name, how = standsAs(a), run = active(a), words = said(x.words, 4000)
  switch (x.do) {
    case 'open': return { says: tr('Open {name}', { name }), looks: true, run: away(() => openAuto(a)) }
    case 'history': return { says: tr('Read “{name}”', { name }), looks: true, reads: true, run: async () => ({ text: a.state.runs.slice(-30).map(r => `${new Date(r.at).toLocaleString('en')}: ${r.stage === 'over' ? r.outcome : r.stage}${r.words ? `, told ${q(r.words)}` : ''}${r.summary ? `. ${r.summary}` : ''}`).join('\n') || 'Nothing has run in the last week.' }) }
    case 'run':
      if (how === 'setup') throw new Slip('It isn’t set up yet: open it, and the person turns it on there.')
      if (a.about?.words && !words) throw new Slip(`It needs words with it. Ask the person: ${q(a.about.words)}`)
      if (words && !takesWords(a)) throw new Slip('It runs a script that takes no words, so what was added would not reach it. Run it without, or have it changed on its page.')
      return { says: tr('Run “{name}” now', { name }), quote: words || undefined, run: async () => { runNow(a, words) } }
    case 'stop':
      if (!run) throw new Slip('It isn’t running.')
      return { says: tr('Stop {sessions}', { sessions: name }), run: async () => { for (const r of going(a)) await stopRun(a, r) } }
    case 'set': {
      const by: By = {}, does: string[] = []
      if (x.closed === 'once' || x.closed === 'skip') { by.missed = x.closed === 'once' ? 'once' : undefined; does.push(`${tr('If Still was closed')}: ${x.closed === 'skip' ? tr('Skip') : tr('Catch Up Once')}`) }
      if (x.meet === 'wait' || x.meet === 'skip' || x.meet === 'together') { by.meet = x.meet === 'skip' ? undefined : x.meet; does.push(`${tr('If a run is still going')}: ${x.meet === 'wait' ? tr('Wait') : x.meet === 'skip' ? tr('Skip') : tr('Run in Parallel')}`) }
      if (!does.length) throw new Slip('Say what to set: "closed" or "meet".')
      return { says: `${name}: ${does.join(', ')}`, run: async () => setBy(a, by) }
    }
    case 'off': return { says: `${tr('Turn Off')}: ${name}`, run: async () => turnOff(a) }
    case 'on':
      // What it may do is agreed to on its page, with the list in front of one.
      if (how !== 'off') { if (how === 'on') throw new Slip('It is on.'); return { says: tr('Open {name}', { name }), looks: true, run: away(() => openAuto(a)) } }
      return { says: `${tr('Turn On')}: ${name}`, run: async () => switchOn(a) }
    case 'remove': return { says: tr('Remove the automation “{name}”?', { name }), ask: { title: tr('Remove the automation “{name}”?', { name }), lines: [tr('Its folder goes with it: instructions, scripts, what it remembers, what is in its out folder, and its history. Its connectors stay.')], ok: tr('Remove'), final: true }, run: () => removeAuto(a) }
  }
  throw new Slip('That can’t be done with an automation.')
}

teachTools({
  open: {
    takes: '{"session": id} or {"workspace": id} or {"settings": section}: goes there. Use it only when the person wants to see it.',
    plan(a) {
      if (a.settings !== undefined) {
        const x = settingSections().find(s => s.id === a.settings) ?? settingSections()[0]
        return { says: tr('Open Settings › {section}', { section: x.label }), looks: true, run: away(() => openSettings(x.id as Section)) }
      }
      if (a.workspace !== undefined) { const p = projectIn(a.workspace); return { says: tr('Open {name}', { name: p.name }), looks: true, run: away(() => activate(p.canvas)) } }
      const [s] = sessionsIn(a, true)
      return { says: tr('Open {name}', { name: s.name }), looks: true, run: away(() => { openView({ t: 's', sid: s.id }); wake(s.id) }) }
    },
  },
  arrange: {
    takes: '{"view": "panes" | "tiles", "workspace": id (else the one in front), "layout": how sessions stand, "size": "small" | "medium" | "large" (tiles of one size, with no layout)}. A layout is a session’s id, {"columns": [layouts]}, {"rows": [layouts]} or {"tabs": [ids]}, each object with a "size" for its share, 1 unless given: {"columns": [{"session": "a", "size": 2}, {"rows": ["b", "c"]}]} has a at the left, twice as wide, and b over c at the right. Keep the view that shows unless the person names one. Panes show only what the layout names, and the others stay in the list.',
    plan: arrange,
  },
  set: { takes: '{"name": setting, "value": value}: changes a setting of Still.', plan: setting },
  command: {
    takes: '{"id": one of the commands below}',
    plan(a) {
      const c = commands.find(x => x.id === a.id && offered().includes(x.id))
      if (!c) throw new Slip(`There is no command ${q(a.id)}.`)
      return { says: c.label, looks: c.id !== 'exportProjects', mild: true, run: async () => { runCommand(c.id); return { away: LEADS.includes(c.id) } } }
    },
  },
}, () => {
  const c = cv(), v = c && currentView(c), p = c?.project ? proj(c.project) : undefined
  const show = (n: Node): unknown => n.t === 'g' ? { tabs: n.tabs.map(x => x.t === 's' ? x.sid : `file ${x.path}`) } : { [n.dir === 'row' ? 'columns' : 'rows']: n.kids.map(show) }
  const tiles = p ? windowSessions(p.id).map((s: Session) => s.id) : []
  return [
    '# Settings (name: what it is, now; what it can be)',
    ...Object.entries(settings).map(([k, x]) => `${k}: ${x.is}, now ${q(x.get())}${x.of ? `; ${x.of.join(' | ')}` : x.num ? `; ${x.num.join(' to ')}` : ''}`),
    'Shortcuts, extra arguments, the external editor and hooks can’t be changed from here: open their page of Settings.',
    `Pages of Settings: ${settingSections().map(s => s.id).join(', ')}`,
    `# Commands\n${offered().map(id => `${id}: ${commands.find(x => x.id === id)!.label}`).join('\n')}`,
    '# What shows now',
    !c ? 'Nothing is open.' : `${p ? `Workspace ${p.id}` : `The canvas ${q(c.name)}`}, as ${c.grid ? `tiles (${tiles.join(', ') || 'none'})` : `panes: ${q(show(c.tree))}`}.${v?.t !== 's' && v ? ` Selected: the file ${q(v.path)}.` : ''}`,
  ].join('\n')
})
