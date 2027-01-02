// Session lifecycle, recovery, status and navigation.

import { type AgyStatus, type Model, GROUPS, fitEffort, groupModels, readQuota, readStatus, splitModel } from './agy'
import { b64, boot, native, rpc, windows } from './bridge'
import { caller } from './connector'
import { activeView, checkpoint, currentView, focusedGroup, insert, locate, newGroup, removeKey, splitWith, vkey } from './layout'
import {
  alone, type Agent, type AgentState, type AgyLimits, type BgTask, type Canvas, type ExtraUsage, type Kind, type LimitReset, type Project, type RunRec, type Session, type Side, type Usage, type UsageWindow, type View,
  afterRender, agentName, attention, basename, childrenOf, cv, hasCrew, invalidate, isAgent, isIdle, isInstalling, isLive, isWorking, keptChild, lastRun, proj, rootById, rt, runningTasks, save, sess, syncBadge, tildify, touched, uid, uuid, ws,
  usageOn, dirname, canRun, fallbackCanvas, mine, online, person, visibleProjects,
} from './store'
import { addProjectHere } from './admin'
import { type Wants, speakFor, whyAway, wish, write } from './connect'
import { closeDrawer, sidebarShows } from './fit'
import { declines } from './menu'
import { type Theme, THEMES, themeById } from './themes'
import { type RunInfo, type TermView, PAUSE, onInput, onNotify, onStatus, onTitle, terms, termFor, termTheme, themeDark, themeFor } from './term'
import { type MenuItem, alert, clock, h, icon, prompt, toast } from './ui'
import { WEEK, clampPct, resetsText } from './usage'
import { dropDocs } from './views'
import { tr } from './words'

const runToSid = new Map<string, string>()
let windowFocused = true

// ------------------------------------------------------------ environment

interface EnvInfo { shell: string; claude: string | null; codex?: string | null; agy?: string | null; git: string | null; os?: string; claudeTheme?: string | null; worker?: string; codexOpen?: boolean }
const envs = new Map<string, Promise<EnvInfo>>(), known = new Map<string, EnvInfo>()
/** What this Mac has to start sessions with, or what a server has. Asked once, and `again` when that may have changed. */
export function envInfo(host = '', again = false): Promise<EnvInfo> {
  let p = again ? undefined : envs.get(host)
  if (!p) {
    const asked = p = rpc<EnvInfo>('env', host ? { host } : undefined)
    envs.set(host, asked)
    asked.then(e => known.set(host, e), () => { if (envs.get(host) === asked) envs.delete(host) })
  }
  return p
}
/** Whether an agent is known not to be installed there: nothing is said before that computer has answered. */
export const lacking = (kind: Kind, host = ''): boolean => isAgent(kind) && known.get(host)?.[kind as Agent] === null

/** Each agent's own installer, as its maker gives it: for a Mac and Linux, and for Windows. None needs an administrator. */
const INSTALL: Record<Agent, [unix: string, windows: string]> = {
  claude: ['curl -fsSL https://claude.ai/install.sh | bash', 'irm https://claude.ai/install.ps1 | iex'],
  codex: ['curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'irm https://chatgpt.com/codex/install.ps1 | iex'],
  agy: ['curl -fsSL https://antigravity.google/cli/install.sh | bash', 'irm https://antigravity.google/cli/install.ps1 | iex'],
}
const onWindows = (host = ''): boolean => (host ? known.get(host)?.os === 'windows' : windows)
const installLine = (s: Session): string => INSTALL[s.kind as Agent][onWindows(s.host) ? 1 : 0]

/** Whether the computer a session is on doesn't have its agent. One that wasn't there is looked for again: it may have
 *  been installed since. */
async function lacks(s: Session): Promise<boolean> {
  if (!isAgent(s.kind)) return false
  await envInfo(s.host).catch(() => {})
  if (lacking(s.kind, s.host)) await envInfo(s.host, true).catch(() => {})
  return lacking(s.kind, s.host)
}

/** The session's agent isn't there to start: its card says so, with a button to install it. */
function showLack(sid: string): void {
  rt(sid).setup = 'missing'
  renderEnd(sid, true)
  terms.get(sid)?.front?.paint()
  invalidate('sidebar', 'headers')
}

/** What to say of a session whose agent isn't installed where it runs, and the button that installs it. */
export function installer(s: Session, cls = 'btn'): [says: string, button: HTMLElement | ''] {
  const agent = agentName(s.kind)
  return [s.host ? tr('{agent} isn’t installed on {name}', { agent, name: ws.hosts?.[s.host]?.name || tr('Server') }) : tr('{agent} isn’t installed on this {computer}', { agent }),
    canRun(s) ? h('button', { class: cls, title: installLine(s), onclick: () => void install(s.id) }, tr('Install {agent}', { agent })) : '']
}

/** Runs the agent's installer in the session's own terminal, on whichever computer that is, and starts the agent after it. */
export async function install(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s || isLive(sid) || resuming.has(sid)) return
  if (await lacks(s)) await start(sid, 'install')
  else await installed(sid) // it got there some other way
}

/** The installs this Still began, by run: it goes on to start the agent. Another device that sees the run end doesn't. */
const installs = new Set<string>()
/** An installer is through. How it ended says little, since it came through a pipe: what counts is whether the agent
 *  is there now. It asks to sign in first, which only its terminal shows (`asText`). */
async function installed(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s) return
  let none = true, back = false
  resuming.add(sid)
  try {
    none = await lacks(s)
    back = !none && !!s.claudeId && await hasTranscript(s)
  } finally { resuming.delete(sid) }
  if (!sess(sid) || isLive(sid)) return
  if (none) { showLack(sid); return }
  rt(sid).setup = 'fresh'
  await start(sid, back ? 'resume' : 'new')
}
/** A request about a session goes to the server it is on, if it is on one. */
const at = (s: Session | undefined): { host?: string } => (s?.host ? { host: s.host } : {})

/** Claude's own theme, flipped to match Still's appearance. Keeps a daltonized or ANSI variant if the user picked one. */
function claudeTheme(userTheme: string | null | undefined, s: Session): string {
  const variant = userTheme?.match(/-(daltonized|ansi)$/)?.[0] ?? ''
  // Color themes: Claude's ANSI theme draws with the terminal palette, so it matches.
  const id = themeFor(s)
  return (themeDark(id) ? 'dark' : 'light') + (themeById(id) ? variant || '-ansi' : variant)
}

/** Whether a session's agent may ask Still for a secret or to run a connector (`still-session` is on its PATH then). */
const asksStill = (s: Session): boolean => { const p = proj(s.project); return !s.host && !!(p?.connector || p?.auto || p?.chats) }
/** What a run of an automation may do, and which folders it has beside its own (autos.ts). Its setup has those folders too,
 *  and no `rules`: there a person watches. */
export interface Leave { rules?: Record<string, string[]>; /** Extra arguments of its person's are left out. */ bare?: boolean; dirs: string[]; profile?: (socket: string) => string }
let leaveOf: (s: Session) => Leave | undefined = () => undefined
export const setLeave = (f: typeof leaveOf): void => { leaveOf = f }
/** Whether a run of an automation that was cut off goes on as it was (autos.ts). */
let goesOn: (s: Session) => boolean = () => false
export const setGoesOn = (f: typeof goesOn): void => { goesOn = f }

/** What an agent that builds or uses connectors may do unasked, and never (connectors.ts). */
let connectorRules: (s: Session, tool: string, socket: string) => Record<string, unknown> = () => ({})
export const setConnectorRules = (f: typeof connectorRules): void => { connectorRules = f }

function claudeSettings(s: Session, run: string, userTheme: string | null | undefined, own: StatusLine | null, worker = boot.worker): string[] {
  const cfg: Record<string, unknown> = {}
  if (ws.settings.claudeTheme !== false) cfg.theme = claudeTheme(userTheme, s)
  if (ws.settings.claudeHooks) cfg.hooks = claudeHooks(worker)
  // Folders never go by --add-dir: that asks at each start whether they are trusted, and loads their skills and commands.
  const leave = leaveOf(s), rules = leave?.rules ?? (leave?.dirs.length ? { additionalDirectories: leave.dirs } : undefined)
  if (rules) cfg.permissions = rules
  else if (hasCrew(s)) cfg.permissions = { allow: ['mcp__still'] } // what it starts asks for itself
  else if (asksStill(s) && !proj(s.project)?.auto) Object.assign(cfg, connectorRules(s, caller(worker), `${boot.runs}/${run}.sock`))
  // The status line carries the account's rate limits. Still's passes them on, then runs yours, if any.
  // Not on a server: the account there is the server's, and its limits aren't this sidebar's to show.
  if (usageOn('claude') && !s.host) {
    cfg.statusLine = { type: 'command', command: `${shq(boot.worker)} statusline${own ? ' ' + shq(own.command) : ''}`, ...(own?.padding !== undefined ? { padding: own.padding } : {}) }
  }
  return Object.keys(cfg).length ? ['--settings', JSON.stringify(cfg)] : []
}

/** The tools by which an agent has Still start others (crew.ts), for the run alone. Each works for as long as it takes. */
function crewArgs(s: Session, run: string): string[] {
  if (!hasCrew(s)) return []
  const STILL_SOCK = `${boot.runs}/${run}.sock`
  if (s.kind === 'claude') return ['--mcp-config', JSON.stringify({ mcpServers: { still: { command: boot.worker, args: ['tools'], env: { STILL_SOCK } } } })]
  const set = (k: string, v: string) => ['-c', `mcp_servers.still.${k}=${v}`]
  return [...set('command', JSON.stringify(boot.worker)), ...set('args', '["tools"]'), ...set('env', `{STILL_SOCK=${JSON.stringify(STILL_SOCK)}}`), ...set('tool_timeout_sec', '86400'), ...set('default_tools_approval_mode', '"approve"')]
}

/** Codex reports through its terminal: the title carries its state, thread id and thread name, and a
 *  notification says what it asks for. Set for the run only; nothing is written to the user's Codex config. */
const CODEX_CFG = [
  '-c', 'tui.terminal_title=["run-state","thread-id","thread-title"]',
  '-c', 'tui.notifications=true', '-c', 'tui.notification_method="osc9"', '-c', 'tui.notification_condition="always"',
]

/** Antigravity reports where it is to its terminal (OSC 7501), when it is asked to. Its status line, run by Still's
 *  worker, adds which conversation it is in, the model and the limits, and stays as it was to look at: its own under
 *  it, or yours. All of it goes with the run; nothing is written to the user's Antigravity settings. */
async function agyLaunch(s: Session, run: string, env: EnvInfo | null): Promise<{ args: string[]; vars: Record<string, string> }> {
  const { line: own, permissions } = s.host ? { line: null, permissions: {} } : await agySettings(), tools = await agyTools(s, run)
  const worker = (s.host ? env?.worker : boot.worker) || boot.worker
  const quoted = (s.host ? env?.os === 'windows' : windows) ? `"${worker}"` : shq(worker) // cmd.exe runs it there
  const statusLine = { type: 'command', command: `${quoted} statusline${own ? ' --env' : ''}`, ...(own ? own.look : { stack_with_default: true }) }
  // The user's own command travels as a variable: no quoting holds in both sh and cmd.exe.
  const allowed = tools && { permissions: { ...permissions, allow: [...(Array.isArray(permissions.allow) ? permissions.allow : []), 'mcp(still_still/*)'] } } // what it starts asks for itself
  return { args: [...(tools ? ['--add-dir', tools] : []), '--settings', JSON.stringify({ statusLine, ...allowed })], vars: { AGY_CLI_OSC7501: 'on', ...(own ? { STILL_STATUSLINE: own.command } : {}) } }
}

/** The same tools for Antigravity, which takes them from a plugin alone: one in a folder of the run's own, beside its
 *  journal, that it is given as a further folder. Nothing goes into its config. */
async function agyTools(s: Session, run: string): Promise<string | undefined> {
  if (!hasCrew(s)) return
  const now = Object.fromEntries(['start_agent', 'wait_for_agents', 'message_agent', 'list_agents', 'stop_agent'].map(t => [t, { eager: true, background: 'off' }]))
  const still = { command: boot.worker, args: ['tools'], env: { STILL_SOCK: `${boot.runs}/${run}.sock` }, timeoutSeconds: -1, tools: now }
  const dir = await rpc<unknown>('run.plugin', { id: run, mcp: JSON.stringify({ mcpServers: { still } }), rule: AGY_RULE }).catch(() => undefined)
  return typeof dir === 'string' ? dir : undefined
}
const AGY_RULE = `You run inside Still, which runs other coding agents for you: Claude, Codex and Antigravity. Whenever you are asked to have Claude, Codex or another Antigravity do something (a review, a second opinion, a part of the work), start it with the tool mcp_still_still_start_agent, then get its answer with mcp_still_still_wait_for_agents. Never look for their programs and never start them from a shell: the person would not see them, and most can't work there. Your own subagents (invoke_subagent) are for work that needs no other provider.

Should these tools be missing from your list, they are still loading. They are there from the person's next message on: say so, and end your turn.
`
let warm: (s: Session, run: string, then: () => void, say?: string) => void = () => {}
/** Who sees to it that Antigravity has its tools before its first message (crew.ts). */
export const setWarm = (f: typeof warm): void => { warm = f }

// ------------------------------------------------------------ models and effort

// Aliases: Claude resolves each to its latest version. Nothing on disk says which that is, so the name
// carries the newest version a session has reported (`ws.versions`), or the one known when this was written.
const CLAUDE_MODELS: (Model & { v: string })[] = [{ id: 'fable', name: 'Fable', v: '5.2' }, { id: 'opus', name: 'Opus', v: '5.6' }, { id: 'sonnet', name: 'Sonnet', v: '5.6' }, { id: 'haiku', name: 'Haiku', v: '5.5' }]
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0
const claudeModels = (): Model[] => CLAUDE_MODELS.map(m => {
  const seen = ws.versions?.[m.id]
  return { id: m.id, name: `${m.name} ${seen && newer(seen, m.v) ? seen : m.v}` }
})
/** A full model name such as claude-opus-5-6 says which version its alias stands for now. */
function noteVersion(id: string): void {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(id)
  if (!m || !CLAUDE_MODELS.some(x => x.id === m[1])) return
  const v = m[3] ? `${m[2]}.${m[3]}` : m[2], had = ws.versions?.[m[1]]
  if (!had || newer(v, had)) { (ws.versions ??= {})[m[1]] = v; save() }
}
/** Antigravity's models, which it asks its account for: that takes seconds, so the list is kept and asked for
 *  again once a day, behind what is shown. */
let agyAsking: Promise<Model[]> | undefined
function agyModels(): Promise<Model[]> {
  const had = ws.agyModels?.list ?? []
  if (Date.now() - (ws.agyModels?.at ?? 0) > 86400_000) {
    agyAsking ??= rpc<{ id: string; name: string }[]>('agy.models').then(l => {
      const list = groupModels(l ?? [])
      if (list.length) { ws.agyModels = { at: Date.now(), list }; save() }
      return list.length ? list : had
    }, () => had).finally(() => { agyAsking = undefined })
    if (!had.length) return agyAsking
  }
  return Promise.resolve(had)
}
/** The models to offer: Claude's aliases, the list Codex keeps for its own picker, or Antigravity's. */
/** `host` is the server whose Codex is meant, where it isn't this computer's. */
export const models = (k: Kind, host = ''): Promise<Model[]> => (k === 'codex' ? rpc<Model[]>('codex.models', host ? { host } : {}).catch(() => []) : k === 'agy' ? agyModels() : Promise.resolve(claudeModels()))
export const modelName = async (k: Kind, id: string, host = ''): Promise<string> => (await models(k, host)).find(m => m.id === id)?.name ?? id

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
export const effortName = (e: string): string => {
  switch (e) {
    case 'low': return tr('Low~effort')
    case 'medium': return tr('Medium~effort')
    case 'high': return tr('High~effort')
    case 'xhigh': return tr('Extra High~effort')
    case 'max': return tr('Max~effort')
    case 'none': return tr('None~effort')
  }
  return e.charAt(0).toUpperCase() + e.slice(1)
}

const setting = (k: Kind, key: 'Model' | 'Effort'): string => ws.settings[`${k === 'codex' || k === 'agy' ? k : 'claude'}${key}`] ?? ''
/** The model a session starts with: its own, or the one set for its agent in Settings. Empty leaves it to the agent. */
export const modelOf = (s: Session): string => s.model ?? (s.appsOwn ? '' : setting(s.kind, 'Model'))
export const effortOf = (s: Session): string => s.effort ?? (s.appsOwn ? '' : setting(s.kind, 'Effort'))

/** The effort a session runs at, as far as is known now: what its running agent reported, else its own or the one in
 *  Settings, else the agent's default for its model, which is read in the background and kept for a minute. */
export function effortNow(s: Session): string {
  const r = rt(s.id), model = modelOf(s)
  return (isLive(s.id) && !r.pendingModel && r.effort) || effortOf(s) || (s.appsOwn ? '' : lately(`effort:${s.kind}:${model}`, () => defaultEffort(s.kind, model)))
}
/** The name of the model a session runs on, known the same way. An agent on another computer has that one's default. */
export function modelNow(s: Session): string {
  const r = rt(s.id), model = modelOf(s)
  if (isLive(s.id) && !r.pendingModel && r.model) return r.model
  if (!model && s.host) return ''
  return lately(`model:${s.kind}:${model}`, async () => { const id = model || await defaultModel(s.kind); return id && modelName(s.kind, id) })
}
const seenLately = new Map<string, { v: string; at: number }>()
function lately(key: string, read: () => Promise<string>): string {
  const had = seenLately.get(key)
  if (!had || Date.now() - had.at > 60_000) {
    seenLately.set(key, { v: had?.v ?? '', at: Date.now() })
    void read().then(v => {
      if (v === seenLately.get(key)?.v) return
      seenLately.set(key, { v, at: Date.now() })
      invalidate('headers')
    }, () => {})
  }
  return had?.v ?? ''
}

/** What the agent's own configuration says it uses when it's given no model or effort. */
interface Own { model?: string; effort?: string; efforts?: Record<string, string> }
const own = (k: Kind): Promise<Own> => rpc<Own>('agent.defaults', { kind: k }).then(o => o ?? {}, () => ({})).then(o => (k === 'agy' ? agyOwn(o) : o))
/** Antigravity saves its choice as its picker shows it, "Gemini Neon (High)". With none saved, what it last ran on
 *  when it was given none. */
async function agyOwn(o: Own): Promise<Own> {
  const [, name, effort] = /^(.*?)(?:\s*\(([^()]*)\))?$/.exec(o.model ?? '') ?? []
  if (!name) return ws.agyOwn ?? {}
  const list = await agyModels(), whole = list.find(m => m.name === o.model || m.id === o.model)
  if (whole) return { model: whole.id }
  const m = list.find(x => x.name === name)
  return m ? { model: m.id, effort: effort?.toLowerCase() } : { model: o.model }
}

/** The model a session gets when it names none: the one in Settings (unless `agent` asks past it), else the agent's own. */
export const defaultModel = async (k: Kind, agent = false): Promise<string> => (!agent && setting(k, 'Model')) || (await own(k)).model || ''
/** The same for effort, on `model`. Claude keeps a level per model, by full name; Codex's models each have one to fall back on. */
export async function defaultEffort(k: Kind, model: string, agent = false): Promise<string> {
  if (!agent && setting(k, 'Effort')) return setting(k, 'Effort')
  const o = await own(k)
  model ||= o.model ?? ''
  if (k === 'codex') return o.effort || (await models(k)).find(m => m.id === model)?.effort || ''
  if (k === 'agy') return splitModel(model)[1] || fitEffort(o.effort ?? '', (await models(k)).find(m => m.id === model))
  // Its settings first, then what it reported the last time it ran on that model with no effort given.
  for (const known of [o.efforts ?? {}, ws.efforts ?? {}]) {
    const ids = Object.keys(known).filter(id => id === model || id.startsWith(`claude-${model}-`)).sort()
    if (model && ids.length) return known[ids[ids.length - 1]]
  }
  return ''
}

/** A menu of an agent's models. The first item picks none and says which model that comes to, `def`; any other can be named. */
export async function modelMenu(kind: Kind, cur: string, def: string, set: (model: string) => void, away = false, host = ''): Promise<MenuItem[]> {
  // Codex's and Antigravity's lists are of the computer they run on: this one's says nothing about a server's.
  const list = away && kind !== 'claude' ? [] : await models(kind, host)
  return [
    { label: def ? tr('Default ({name})', { name: await modelName(kind, def, host) }) : tr('Default'), checked: !cur, run: () => set('') },
    { sep: true },
    ...list.map(m => ({ label: m.name, checked: m.id === cur, run: () => set(m.id) })),
    ...(cur && !list.some(m => m.id === cur) ? [{ label: cur, checked: true }] : []),
    { sep: true },
    { label: tr('Other…'), run: async () => {
      const v = await prompt(tr('Model'), tr('A name or alias that {agent} takes with --model.', { agent: agentName(kind) }), [{ value: cur, mono: true }], tr('Use'))
      if (v?.[0].trim()) set(v[0].trim())
    } },
  ]
}

/** A session's model and effort, for its menu: the model by name, with the others under it, and the effort slider. */
export async function sessionLaunch(s: Session): Promise<MenuItem[]> {
  const def = s.appsOwn ? '' : await defaultModel(s.kind), model = s.model || def // an app elsewhere has defaults of its own
  return [
    { label: model ? tr('Model: {name}', { name: await modelName(s.kind, model) }) : tr('Model'), sub: await modelMenu(s.kind, s.model ?? '', def, m => setLaunch(s.id, { model: m }), !!s.host) },
    // A running session that was given no effort says itself what its default came to.
    await effortSlider(s.kind, model, s.effort ?? '', (!effortOf(s) && isLive(s.id) && rt(s.id).effort) || (s.appsOwn ? '' : await defaultEffort(s.kind, model)), e => setLaunch(s.id, { effort: e })),
  ]
}

/** A slider over the effort levels of `model`, for a menu. With none chosen it rests on the default, `def`, and
 *  letting go there chooses none again. An unknown default gets a stop of its own. */
export async function effortSlider(kind: Kind, model: string, cur: string, def: string, set: (effort: string) => void, host = ''): Promise<MenuItem> {
  const known = kind === 'claude' ? undefined : (await models(kind, host)).find(m => m.id === model), listed = known?.efforts
  if (kind === 'agy' && listed && !listed.length) return { header: true, label: tr('Effort: set by the model') }
  if (kind === 'agy') { cur = fitEffort(cur, known); def = fitEffort(def, known) } // as it will start
  const list = [...(listed?.length ? listed : kind === 'codex' ? EFFORTS.slice(0, 4) : EFFORTS)]
  for (const e of [def, cur]) if (e && !list.includes(e)) list.push(e)
  const stops = def ? list : ['', ...list]
  return {
    label: tr('Effort'), value: stops.indexOf(cur || def), slide: n => set(stops[n] === def ? '' : stops[n]),
    slider: stops.map(e => (!e ? tr('Default') : e === def ? tr('{level} (Default)', { level: effortName(e) }) : effortName(e))),
  }
}

/** Mutes a session, or lets it call for you again. */
export const muteItem = (s: Session): MenuItem => ({
  label: s.muted ? tr('Unmute') : tr('Mute'), icon: s.muted ? 'bell' : 'bell.slash', run: () => {
    if (s.muted) delete s.muted
    else { s.muted = true; rt(s.id).unseen = false }
    save()
    invalidate('sidebar', 'headers', 'canvas')
    syncBadge()
  },
})

/** A session's own theme, for its menu: Default follows the app's. */
export function sessionTheme(s: Session): MenuItem {
  const set = (id: string) => {
    if (id) s.theme = id
    else delete s.theme
    save()
    terms.get(s.id)?.colors()
  }
  const cur = themeById(s.theme ?? '')
  const look = (t: Theme) => [t.bg, t.text, t.accent, t.ansi[2], t.ansi[3], t.ansi[4]]
  // The app's own theme, or its plain light or dark: only the terminal's colors are known here.
  const app = themeById(ws.settings.theme), plain = termTheme()
  // Themes that differ from another by their sidebar alone look the same in a terminal, and are left out.
  const list = THEMES.filter(t => !t.sb || t === cur)
  return { label: cur ? tr('Theme: {label}', { label: cur.label }) : tr('Theme'), sub: [{
    value: cur ? list.indexOf(cur) + 1 : 0, slide: n => set(list[n - 1]?.id ?? ''),
    grid: [
      { title: tr('Default'), swatch: app ? look(app) : [plain.background!, plain.foreground!, plain.cursor!, plain.green!, plain.yellow!, plain.blue!] },
      ...list.map(t => ({ title: t.label, swatch: look(t) })),
    ],
  }] }
}

/** The same for Antigravity, which won't start with an effort its model doesn't come in: that becomes the nearest one. */
async function agyArgs(s: Session, extra: string[]): Promise<string[]> {
  const has = (name: string) => extra.some(a => new RegExp(`^--?${name}(=.*)?$`).test(a))
  if (has('model')) return effortOf(s) && !has('effort') ? ['--effort', effortOf(s)] : []
  const m = modelOf(s), [base, baked] = splitModel(m)
  // With no model named, the effort has to fit the one it will take by itself, as far as this computer knows.
  const on = m ? base : s.host ? '' : splitModel(await defaultModel('agy', true))[0]
  const known = on ? (await agyModels()).find(x => x.id === on) : undefined
  const e = has('effort') ? '' : fitEffort(effortOf(s) || baked, known)
  return [...(m ? ['--model', e || has('effort') ? base : m] : []), ...(e ? ['--effort', e] : [])]
}

/** The model and effort as arguments. Extra arguments that name either win over Still's choice. */
/** Codex by itself refuses whatever would leave its sandbox, or lets a reviewer of its own allow it. It is to ask you,
 *  unless its config (`open`) or Extra arguments say how it goes about that. */
const CODEX_ASK = ['-c', 'approval_policy="on-request"', '-c', 'approvals_reviewer="user"']
const askArgs = (open: boolean | undefined, extra: string[]): string[] =>
  open && !extra.some(a => /^(-[asp]|--(ask-for-approval|sandbox|profile|permission-profile|full-auto|yolo|dangerously-[\w-]+)(=.*)?)$|approval_policy|approvals_reviewer|sandbox_mode|default_permissions/.test(a)) ? CODEX_ASK : []

function launchArgs(s: Session, extra: string[]): string[] {
  const m = modelOf(s), e = effortOf(s)
  const has = (re: RegExp) => extra.some(a => re.test(a))
  return [
    ...(m && !has(/^(-m|--model(=.*)?)$/) ? ['--model', m] : []),
    ...(!e || has(/^--effort(=.*)?$|model_reasoning_effort/) ? [] : s.kind === 'codex' ? ['-c', `model_reasoning_effort="${e}"`] : ['--effort', e]),
  ]
}

/** Sets a session's model or effort; empty follows Settings. A running agent takes them only when it starts
 *  (its own /model also rewrites the user's default), so it restarts into the same conversation once it's idle. */
export async function setLaunch(sid: string, want: { model?: string; effort?: string }, sure = false): Promise<void> {
  const s = sess(sid)
  const news = (['model', 'effort'] as const).filter(k => want[k] !== undefined && want[k] !== (s?.[k] ?? ''))
  if (!s || !isAgent(s.kind) || !news.length) return
  const live = isLive(sid) && lastRun(s)?.mode !== 'bg'
  const tasks = live ? runningTasks(s).length : 0
  if (tasks && !sure && await alert(news[0] === 'model' ? tr('Restart “{name}” to switch its model?', { name: s.name }) : tr('Restart “{name}” to switch its effort?', { name: s.name }), tr('The conversation resumes, but {n} background {n#task stops|tasks stop}.', { n: tasks }), [tr('Restart'), tr('Cancel')]) !== 0) return
  if (s.appsOwn) { await wish(s, 'set', Object.fromEntries(news.map(k => [k, want[k]]))).catch(refused); return }
  for (const k of news) {
    if (want[k]) s[k] = want[k]
    else delete s[k]
  }
  if (s.host) speakFor(sid)
  save()
  if (live) { rt(sid).pendingModel = 'wait'; switchModel(sid) }
}

function switchModel(sid: string): void {
  const r = rt(sid)
  const t = terms.get(sid)
  if (r.pendingModel !== 'wait' || !t || !r.idle || (r.attn && !r.attn.acked) || !promptEmpty(t)) return
  r.pendingModel = 'restart'
  void stop(sid)
}

export const hasTranscript = (s: Session): Promise<boolean> =>
  s.host ? Promise.resolve(true) : // it is on the server, where the agent will look for it
  rpc<unknown>(conversationCall(s.kind), { id: s.claudeId }).then(t => !!t, () => false)
/** The request that finds an agent's conversation on this computer. */
export const conversationCall = (k: Kind): string => (k === 'codex' ? 'codex.session' : k === 'agy' ? 'agy.session' : 'claude.transcript')

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

interface StatusLine { command: string; padding?: number; look?: Record<string, unknown> }
/** What the user has set for Antigravity that Still's own settings of a run have to go along with: their status line, if
 *  it is on, and what they allow and forbid. */
async function agySettings(): Promise<{ line: StatusLine | null; permissions: { allow?: unknown[] } }> {
  const r = await rpc<{ text?: string }>('fs.read', { path: `${boot.home}/.gemini/antigravity-cli/settings.json`, max: 1 << 20 }).catch(() => null)
  try {
    const own = JSON.parse(r?.text ?? '') ?? {}, { command, type, enabled, ...look } = own.statusLine ?? {}
    return { line: typeof command === 'string' && command.trim() && enabled !== false ? { command, look } : null, permissions: own.permissions && typeof own.permissions === 'object' ? own.permissions : {} }
  } catch { return { line: null, permissions: {} } }
}
/** The status line Claude would use in `cwd`: local project, then project, then user settings. */
async function ownStatusLine(cwd: string): Promise<StatusLine | null> {
  for (const f of [`${cwd}/.claude/settings.local.json`, `${cwd}/.claude/settings.json`, `${boot.home}/.claude/settings.json`]) {
    const r = await rpc<{ text?: string }>('fs.read', { path: f, max: 1 << 20 }).catch(() => null)
    if (!r?.text) continue
    try {
      const sl = JSON.parse(r.text)?.statusLine
      if (sl?.type === 'command' && typeof sl.command === 'string' && sl.command.trim()) return { command: sl.command, padding: typeof sl.padding === 'number' ? sl.padding : undefined }
    } catch { /* not JSON: Claude ignores it too */ }
  }
  return null
}

/** Rate limits from a session's status line. A session says what its last answer from Claude carried, again
 *  and again while it sits idle, so only one whose figures changed has news. Said again, a figure counts for
 *  nothing: it may be a low one from days ago, or a high one from before a limit reset. */
function noteUsage(sid: string, rl: any): void {
  if (!rl || typeof rl !== 'object') return
  const win = (w: any): UsageWindow | undefined =>
    typeof w?.used_percentage === 'number' && typeof w?.resets_at === 'number' ? { pct: w.used_percentage, resets: w.resets_at * 1000 } : undefined
  const session = win(rl.five_hour), week = win(rl.seven_day)
  if (!session && !week) return
  const r = rt(sid), said = JSON.stringify([session, week]), before = r.limits
  r.limits = said
  if (said !== before) setUsage(Date.now(), session, week, before === undefined ? 'old' : 'news')
}

/** How far a figure must fall within a window for a session's word to count as a limit reset, in points:
 *  more than two answers that crossed on their way could differ by. */
const FELL = 5

/** Takes limits measured at `at`, unless Still already has newer ones. Use only grows within a window, until
 *  a limit reset takes it back, so how a lower figure is read depends on where it comes from:
 *  - `exact`: Claude Code's own reading, with its time. It is believed as it stands, also where a window is gone.
 *  - `news`: a session's changed figures. A clear fall is a limit reset; a point or two is an answer that came late.
 *  - `old`: the first figures of a session that was already running, of unknown age. They fill in what is
 *    missing and move nothing.
 *  A window a session didn't report keeps its last value until it resets, and a reading that names neither is none. */
function setUsage(at: number, session?: UsageWindow, week?: UsageWindow, from: 'exact' | 'news' | 'old' = 'exact'): void {
  const now = Date.now(), prev = ws.usage
  if (prev && (prev.at > at || (!session && !week))) return
  const live = (w?: UsageWindow) => (w && w.resets > now ? w : undefined)
  const same = (a: UsageWindow, b: UsageWindow) => Math.abs(a.resets - b.resets) < 3600_000
  let fell = false
  const pick = (w?: UsageWindow, p?: UsageWindow): UsageWindow | undefined => {
    w = live(w); p = live(p)
    if (!p || from === 'exact') { fell ||= !!w && !!p && same(w, p) && p.pct - w.pct >= FELL; return w ?? (from === 'exact' ? undefined : p) }
    if (!w || from === 'old') return p
    if (!same(w, p)) return w.resets > p.resets ? w : p // the window that began later
    if (w.pct >= p.pct) return w
    if (p.pct - w.pct < FELL) return p
    fell = true
    return w
  }
  const wk = pick(week, prev?.week)
  // A limit reset ends the session's window too: one from before it says nothing now.
  const weekFell = fell
  let ss = pick(session, prev?.session)
  if (weekFell && !live(session)) ss = undefined
  const changed = JSON.stringify([ss, wk]) !== JSON.stringify([live(prev?.session), live(prev?.week)])
  if (from === 'old' && prev && !changed) return // nothing was missing
  if (!ss && !wk && !prev) return
  // Figures of unknown age aren't a measurement made now.
  const when = from === 'old' ? prev?.at ?? 0 : at
  ws.usage = { at: when, session: ss, week: wk, extra: prev?.extra, fell: fell ? at : prev?.fell }
  if (wk && live(week) && from !== 'old') logUsage(at, wk.resets, wk.pct, undefined, 'usageLog', weekFell)
  if (changed || fell) { save(); invalidate('usage') }
  sayLimits()
  if (weekFell && at - (prev?.fell ?? 0) > 3600_000) spendReset(at) // one use, however many readings show it
}

/** Says that a limit is used up: once for each of its windows, and again only if use went back meanwhile (a limit
 *  reset). With Still in front it is said there. Called with each reading and not as the page redraws, which a window
 *  out of sight doesn't do. */
function sayLimits(): void {
  const now = Date.now(), told = (ws.limitsTold ??= {}), before = JSON.stringify(told)
  const all: [Agent, string, Pick<Usage, 'session' | 'week'> | undefined, string?][] = [['claude', 'claude', ws.usage], ['codex', 'codex', ws.codexUsage],
    ...GROUPS.map(([k, of]): [Agent, string, AgyLimits[typeof k], string] => ['agy', `agy.${k}`, ws.agyUsage?.[k], tr(of)])]
  for (const [who, key, u, of] of all) {
    const spent = (['week', 'session'] as const).filter(k => {
      const w = u?.[k], id = `${key}.${k}`
      if (!w || w.resets <= now) return false
      const said = Math.abs((told[id] ?? 0) - w.resets) < 3600_000
      if (clampPct(w.pct) < 100) { if (said && w.pct <= 100 - FELL) delete told[id]; return false }
      told[id] = w.resets
      return !said
    })
    if (!spent.length || !ws.settings.notifications || ws.settings.limitNotes === false) continue
    // With both used up, the week is what one waits for.
    const title = spent[0] === 'week' ? tr('{agent}: weekly limit reached', { agent: agentName(who) }) : tr('{agent}: session limit reached', { agent: agentName(who) })
    const body = [of, resetsText(u![spent[0]]!.resets, now)].filter(Boolean).join(' · '), sid = `limit:${who}`
    if (windowFocused) toast(`${title} · ${body}`, false, { label: tr('Show'), run: () => native.open(sid) })
    else rpc('notify', { title, body, sid }).catch(() => {})
  }
  if (JSON.stringify(told) !== before) save()
}

/** Use went back at `at`: a limit reset was used. Claude Code saves its list of them only now and then, so
 *  until it does Still takes one off the one that goes first, and none is shown that may be gone. The next
 *  list from Claude Code replaces the count. One that ran out within the hour may be the one that was used. */
function spendReset(at: number): void {
  const r = ws.resets?.claude
  if (!r || r.at >= at) return
  const one = r.list.find(x => x.left > 0 && x.usable !== false && (!x.until || x.until > at - 3600_000))
  if (!one) return
  ws.resets!.claude = { at, counted: true, list: r.list.map(x => (x === one ? { ...x, left: x.left - 1 } : x)).filter(x => x.left > 0) }
  save()
  invalidate('usage')
}

/** Keeps the readings of the current weekly window for the usage chart. A new point when the whole
 *  percent changes; while it holds, the last point moves forward, so a jump shows when it happened.
 *  Readings only climb within a window: a lower one is an old figure that arrived late, unless use `fell`
 *  (a limit reset), which goes in as a straight drop at the moment it was seen. */
function logUsage(at: number, resets: number, all?: number, model?: { name: string; pct: number }, key: 'usageLog' | 'codexUsageLog' | 'agyUsageLog' | 'agyOtherLog' = 'usageLog', fell = false): void {
  let log = ws[key]
  if (resets <= Date.now() || at < resets - WEEK) return
  if (!log || Math.abs(log.resets - resets) > 3600_000) { // another window
    if (log && resets < log.resets) return
    log = ws[key] = { resets, all: [] }
  }
  const add = (pts: [number, number][], pct: number, fell: boolean): boolean => {
    const n = pts.length, v = Math.round(pct * 10) / 10
    if (n && at <= pts[n - 1][0]) return false // older than what we have
    if (n && v < pts[n - 1][1]) {
      if (!fell) return false
      pts.push([at, pts[n - 1][1]], [at, v])
    } else if (n >= 2 && Math.round(pts[n - 1][1]) === Math.round(v) && Math.round(pts[n - 2][1]) === Math.round(v)) pts[n - 1] = [at, pts[n - 1][1]]
    else pts.push([at, v])
    return true
  }
  let changed = all !== undefined && add(log.all, all, fell)
  if (model) {
    if (log.name !== model.name) { log.name = model.name; log.model = [] }
    // A model's own limit comes from one source, with its time: lower there is a reset.
    changed = add(log.model ??= [], model.pct, true) || changed
  }
  if (changed) save()
}

/** Claude Code keeps the plan usage it last fetched in its own state file, so the limits show
 *  before any session started by Still has reported them. The others' are read along with them, unless `others` says not. */
export async function refreshUsage(fetch = false, others = true): Promise<any> {
  if (boot.web) { await borrowUsage(); return null }
  if (others) { void refreshCodexUsage(); void refreshAgyUsage() }
  if (!usageOn('claude')) return null
  // What Claude Code holds now is read before a fetch replaces it: its own views save the limit resets, a fetch doesn't.
  if (fetch) await refreshUsage(false, false)
  const c = await rpc<{ at: number; session: UsageWindow | null; week: UsageWindow | null; limits?: any[]; extra?: ExtraUsage; resets?: LimitReset[] } | null>(fetch ? 'claude.usage.refresh' : 'claude.usage').catch(() => null)
  if (!c) return c
  setUsage(c.at, c.session ?? undefined, c.week ?? undefined)
  if (c.resets) setResets('claude', c.at, c.resets)
  if (ws.usage && c.at >= ws.usage.at - 1 && JSON.stringify(ws.usage.extra) !== JSON.stringify(c.extra)) { ws.usage.extra = c.extra; save(); invalidate('usage') }
  // The first model with its own weekly limit, such as Fable.
  const m = c.limits?.find(l => l.group === 'weekly' && l.kind !== 'weekly_all' && l.name && typeof l.pct === 'number')
  if (m && c.week) logUsage(c.at, c.week.resets, undefined, { name: m.name, pct: m.pct })
  return c
}

/** In a browser the limits are those of your own computers' agents, as the Still on each last read them. Several
 *  computers mostly have the same accounts, and the newest reading of each agent counts. */
async function borrowUsage(): Promise<void> {
  if (!(['claude', 'codex', 'agy'] as const).some(usageOn)) return
  const keys = ['usage', 'codexUsage', 'agyUsage', 'usageLog', 'codexUsageLog', 'agyUsageLog', 'agyOtherLog', 'resets'] as const
  type Look = Partial<Pick<typeof ws, typeof keys[number]>>
  const looks = (await Promise.all([...online].map(host => rpc<Look>('app.look', { host }).catch(() => null)))).filter((l): l is Look => !!l)
  const newest = (at: (l: Look) => number | undefined) => looks.reduce<Look | undefined>((a, b) => ((at(b) ?? 0) > (a ? at(a) ?? 0 : 0) ? b : a), undefined)
  const claude = newest(l => l.usage?.at), codex = newest(l => l.codexUsage?.at), agy = newest(l => l.agyUsage?.at)
  const next: Look = {
    usage: claude?.usage, usageLog: claude?.usageLog, codexUsage: codex?.codexUsage, codexUsageLog: codex?.codexUsageLog,
    agyUsage: agy?.agyUsage, agyUsageLog: agy?.agyUsageLog, agyOtherLog: agy?.agyOtherLog,
    resets: { claude: claude?.resets?.claude, codex: codex?.resets?.codex },
  }
  // With every computer out of reach, what was last read stays. Its rows say when each limit resets.
  if (!looks.length || keys.every(k => JSON.stringify(next[k]) === JSON.stringify(ws[k]))) return
  Object.assign(ws, next)
  save()
  invalidate('usage')
  sayLimits()
}

/** Keeps an agent's limit resets as just seen. An older reading never replaces a newer one. */
function setResets(who: 'claude' | 'codex', at: number, list: LimitReset[]): void {
  const prev = ws.resets?.[who]
  if (prev && prev.at > at) return
  const same = prev && JSON.stringify(prev.list) === JSON.stringify(list)
  if (same && prev?.at === at) return // the reading Still has, read again: nothing to save
  ;(ws.resets ??= {})[who] = { at, list }
  save()
  if (!same) invalidate('usage')
}

/** Codex records its limits in a conversation after each turn. Read when one finishes, at launch and when Still
 *  comes to the front.
 *  `ask` has Codex itself answer, for its usage details: the limits as they stand, and its limit resets. */
let codexAsked = 0
export async function refreshCodexUsage(ask = false): Promise<void> {
  if (boot.web) return borrowUsage()
  if (!usageOn('codex') || !(ws.codexUsage || Object.values(ws.sessions).some(s => s.kind === 'codex'))) return
  // Unasked, Codex is asked every six hours, so a limit reset shows in the sidebar without its details opened.
  ask ||= Date.now() - Math.max(codexAsked, ws.resets?.codex?.at ?? 0) > 6 * 3600_000
  if (ask) codexAsked = Date.now()
  const told = ask ? await rpc<(Usage & { resets?: LimitReset[] }) | null>('codex.account').catch(() => null) : null
  if (told?.resets) setResets('codex', told.at, told.resets)
  // With a limit used up, Codex may name neither. That is no reading, and one saved as such gives way to any other.
  const says = (u?: Usage | null) => !!(u?.session || u?.week)
  const c = says(told) ? told : await rpc<Usage | null>('codex.usage').catch(() => null)
  const prev = says(ws.codexUsage) ? ws.codexUsage : undefined
  if (!c || !says(c) || (prev && prev.at >= c.at)) return
  ws.codexUsage = { at: c.at, session: c.session ?? undefined, week: c.week ?? undefined }
  // Codex's readings carry their time, so a clear fall within the week is a limit reset.
  const was = prev?.week && c.week && Math.abs(prev.week.resets - c.week.resets) < 3600_000 ? prev.week.pct : 0
  if (c.week) logUsage(c.at, c.week.resets, c.week.pct, undefined, 'codexUsageLog', was - c.week.pct >= FELL)
  if (was - (c.week?.pct ?? was) >= FELL && !told) void refreshCodexUsage(true) // a reset was used: Codex says what is left
  save()
  invalidate('usage')
  sayLimits()
}

/** Takes Antigravity's limits. `exact` is its own answer, just asked for; otherwise a session's status line, which
 *  may be behind another session's: use only grows within a window, but for a clear fall, which is a limit reset. */
function setAgyUsage(at: number, limits: AgyLimits, exact = false): void {
  const prev = ws.agyUsage
  if ((!limits.gemini && !limits.other) || (prev && prev.at > at)) return
  const next = { ...limits, at }
  for (const [k] of GROUPS) {
    const was = prev?.[k], now = limits[k]
    if (!now) { if (was) next[k] = was; continue }
    let fell = false
    const pick = (w?: UsageWindow, p?: UsageWindow): UsageWindow | undefined => {
      if (!w || !p || p.resets <= at) return w ?? p
      const same = Math.abs(w.resets - p.resets) < 3600_000
      if (same && p.pct - w.pct >= FELL) { fell = true; return w }
      return exact || (same ? w.pct >= p.pct : w.resets > p.resets) ? w : p
    }
    const week = pick(now.week, was?.week), weekFell = fell
    next[k] = { session: pick(now.session, was?.session), week }
    if (week?.resets) logUsage(at, week.resets, week.pct, undefined, k === 'gemini' ? 'agyUsageLog' : 'agyOtherLog', weekFell)
  }
  const said = (u?: AgyLimits) => JSON.stringify([u?.gemini, u?.other])
  ws.agyUsage = next
  if (said(prev) !== said(next)) { save(); invalidate('usage') }
  sayLimits()
}

/** A session's status line says its limits again and again: only changed figures are news, as with Claude's. */
function noteAgyUsage(sid: string, quota: unknown): void {
  if (!quota || !usageOn('agy')) return
  const r = rt(sid), limits = readQuota(quota), said = JSON.stringify(limits), before = r.limits
  r.limits = said
  // The first word of a session that was already running may be old: it only fills in what is missing.
  if (said !== before && !(before === undefined && ws.agyUsage)) setAgyUsage(Date.now(), limits)
}

/** Antigravity's limits as it gives them when asked (`agy usage`): no model call, but it goes to the network, so
 *  unasked only once an hour, and sessions report them meanwhile. `ask` is for its usage details. */
let agyAsked = 0
export async function refreshAgyUsage(ask = false): Promise<void> {
  if (boot.web) return borrowUsage()
  if (!usageOn('agy') || !(ws.agyUsage || Object.values(ws.sessions).some(s => s.kind === 'agy' && !s.host))) return
  if (!ask && Date.now() - Math.max(agyAsked, ws.agyUsage?.at ?? 0) < 3600_000) return
  agyAsked = Date.now()
  const u = await rpc<{ at: number; quota: unknown } | null>('agy.usage').catch(() => null)
  if (u) setAgyUsage(u.at, readQuota(u.quota), true)
}

/** Fills Codex's chart with the readings its conversations recorded this week, also before Still followed it. */
let codexBackfilled = false
export async function backfillCodexUsage(): Promise<boolean> {
  if (codexBackfilled) return false
  codexBackfilled = true
  const pts = await rpc<[number, number, number][]>('codex.usage.history').catch(() => [])
  const resets = pts.length ? pts[pts.length - 1][2] : 0
  if (resets <= Date.now()) return false
  // One point where the whole percent changes, and the last one.
  const all: [number, number][] = []
  for (const [at, pct, r] of pts) {
    if (Math.abs(r - resets) > 3600_000) continue
    const n = all.length
    if (n >= 2 && Math.round(all[n - 1][1]) === Math.round(pct) && Math.round(all[n - 2][1]) === Math.round(pct)) all[n - 1] = [at, pct]
    else all.push([at, pct])
  }
  if (all.length <= (ws.codexUsageLog?.all.length ?? 0) && Math.abs((ws.codexUsageLog?.resets ?? 0) - resets) <= 3600_000) return false
  ws.codexUsageLog = { resets, all }
  save()
  return true
}

function claudeHooks(worker: string): Record<string, unknown> {
  const cmd = `${shq(worker)} hook`
  const h = (matcher?: string) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd, timeout: 5 }] }]
  return {
    SessionStart: h(), UserPromptSubmit: h(), Notification: h(), Stop: h(), SessionEnd: h(),
    SubagentStart: h(), SubagentStop: h(),
    PostToolUse: h(), PreToolUse: h('AskUserQuestion|ExitPlanMode|Agent|Task'),
  }
}

function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

// ------------------------------------------------------------ projects and canvases

export function activate(canvasId: string): void {
  if (!ws.canvases[canvasId]) return
  closeDrawer()
  ws.active = canvasId
  const c = ws.canvases[canvasId]
  if (c.project) { const p = proj(c.project); if (p) p.open = true }
  save()
  invalidate('canvas', 'sidebar', 'toolbar', 'explorer', 'changes')
  afterRender(seeVisible)
}

export async function openFolder(path?: string): Promise<Project | undefined> {
  if (boot.web) return addProjectHere() // a folder on the server, not one of the visitor's
  path ??=(await rpc<string | null>('dialog.folder', { message: tr('Choose a workspace'), ok: tr('Open') })) ?? undefined
  if (!path) return
  for (const p of ws.projects) {
    if (p.roots.some(r => r.path === path && !r.host)) { activate(p.canvas); return p }
  }
  let info = await rpc<any>('git.info', { path }).catch(() => ({ git: false }))
  let rootPath = path
  if (info.git && info.top !== path) {
    const r = await alert(
      tr('Open the whole repository?'),
      tr('“{file}” is inside the Git repository “{file2}”. Files and Changes can show the whole repository, or only this workspace.', { file: basename(path), file2: basename(info.top) }),
      [tr('Only This Workspace'), tr('Whole Repository'), tr('Cancel')],
    )
    if (r === 2) return
    if (r === 1) {
      rootPath = info.top
      for (const p of ws.projects) if (p.roots.some(x => x.path === rootPath && !x.host)) { activate(p.canvas); return p }
    }
  }
  if (rootPath !== path) info = await rpc<any>('git.info', { path: rootPath }).catch(() => ({ git: false }))
  const cid = uid()
  const g = newGroup()
  const p: Project = {
    id: uid(), name: basename(rootPath), canvas: cid, sessions: [], open: true,
    roots: [{ id: uid(), path: rootPath, name: basename(rootPath), git: info.git ? { top: info.top, branch: info.branch, worktree: info.worktree } : null }],
  }
  ws.projects.push(p)
  ws.canvases[cid] = { id: cid, name: p.name, project: p.id, tree: g, focus: g.id }
  activate(cid)
  save(true)
  return p
}

/** Points a project's folder somewhere else: after it was moved or renamed, or to carry its sessions to another checkout.
 *  Sessions follow by the same path inside it. Running ones stay where they are until they next start. */
export async function changeFolder(rootId: string, path?: string): Promise<void> {
  const at = rootById(rootId)
  if (!at) return
  const { root: r, project: p } = at
  path ??= (await rpc<string | null>('dialog.folder', { message: tr('Choose the workspace for “{name}”', { name: p.name }), dir: dirname(r.path), ok: tr('Choose') })) ?? undefined
  if (!path || path === r.path) return
  const taken = ws.projects.find(x => x.roots.some(y => y.path === path && !y.host))
  if (taken) { toast(tr('That workspace is already open as “{name}”.', { name: taken.name }), true); return }
  const old = r.path
  for (const sid of p.sessions) {
    const s = sess(sid)
    if (s && (s.cwd === old || s.cwd.startsWith(old + '/'))) s.cwd = path + s.cwd.slice(old.length)
  }
  if (p.name === r.name) { p.name = basename(path); const c = ws.canvases[p.canvas]; if (c && c.name === r.name) c.name = p.name }
  r.path = path
  r.name = basename(path)
  r.git = null
  save(true)
  await refreshRootInfo(rootId)
  invalidate('sidebar', 'toolbar', 'headers', 'explorer', 'changes')
}

export async function refreshRootInfo(rootId: string): Promise<void> {
  const r = rootById(rootId)?.root
  if (!r) return
  const info = await rpc<any>('git.info', { path: r.path, host: r.host }).catch(() => null)
  if (!info) return
  const next = info.git ? { top: info.top, branch: info.branch, worktree: info.worktree } : null
  if (JSON.stringify(next) !== JSON.stringify(r.git ?? null)) {
    r.git = next
    save()
    invalidate('sidebar', 'toolbar', 'headers')
  }
}

export function newCanvas(name: string): void {
  const g = newGroup()
  const id = uid()
  ws.canvases[id] = { id, name, project: null, tree: g, focus: g.id }
  activate(id)
}

/** Root of whatever the user last deliberately focused. */
export function focusedRootId(c: Canvas | undefined = cv()): string | undefined {
  if (!c) return
  const v = currentView(c)
  if (v?.t === 's' && sess(v.sid)) return sess(v.sid)!.root
  if (v && v.t !== 's') return v.root
  if (c.lastRoot && rootById(c.lastRoot)) return c.lastRoot
  return c.project ? proj(c.project)?.roots[0]?.id : undefined
}

// ------------------------------------------------------------ sessions

function defaultName(kind: Kind, p: Project): string {
  const base = isAgent(kind) ? agentName(kind) : kind === 'shell' ? tr('Shell') : tr('Process')
  const used = new Set(p.sessions.map(id => ws.sessions[id]?.name))
  let n = 1
  while (used.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

export interface NewOpts { rootId?: string; place?: 'tab' | Side; gid?: string; command?: string; name?: string; cwd?: string; /** Its name isn't asked for, and it doesn't take the keyboard. */ quiet?: boolean; /** Nothing on the screen changes: it was asked for from another computer. */ behind?: boolean; /** What its agent is told as it starts. */ first?: string; /** One that another agent had Still start (crew.ts). */ parent?: string; made?: string; keep?: boolean; model?: string; effort?: string }

/** Set by the sidebar: shows an inline name field for a session. False means it was cancelled. */
let askName: ((sid: string) => Promise<boolean>) | null = null
export function onAskName(fn: (sid: string) => Promise<boolean>): void { askName = fn }

/** Set by connectors.ts: starts an agent that uses connectors. */
let withConnectors: (kind: Agent) => Promise<string | undefined> = async () => undefined
export const setWithConnectors = (f: typeof withConnectors): void => { withConnectors = f }

export async function newSession(kind: Kind, o: NewOpts = {}): Promise<string | undefined> {
  let rootId: string | undefined = o.rootId ?? focusedRootId() ?? visibleProjects()[0]?.roots[0]?.id
  if (!rootId) rootId = (await openFolder())?.roots[0]?.id
  const at = rootById(rootId)
  if (!at) return
  const { root, project } = at
  // Beside a connector's page an agent is there to use connectors: only its own conversation changes one.
  if (!o.rootId && project.connector && isAgent(kind)) return withConnectors(kind as Agent)
  if (kind === 'process' && !o.command) {
    const r = await prompt(tr('Add a process'), tr('Runs in {path} and keeps running when its view is closed.', { path: tildify(o.cwd ?? root.path) }), [
      { label: tr('Command'), placeholder: 'npm run dev', mono: true },
      { label: tr('Name'), placeholder: tr('Optional, e.g. web server') },
    ], tr('Start'))
    if (!r || !r[0].trim()) return
    o.command = r[0].trim()
    o.name = r[1].trim() || o.command.split(/\s+/).slice(0, 3).join(' ')
  }
  const s: Session = {
    id: uid(), project: project.id, root: root.id, kind, name: o.name || defaultName(kind, project), cwd: o.cwd ?? root.path,
    created: Date.now(), runs: [], command: o.command, claudeId: kind === 'claude' ? uuid() : undefined, named: !!o.name,
    ...(o.parent && { parent: o.parent, made: o.made }), ...(o.keep && { keep: true }), ...(o.model && { model: o.model }), ...(o.effort && { effort: o.effort }),
  }
  if (root.host) {
    s.host = root.host
    s.owner = ws.hosts?.[root.host]?.person
  }
  ws.sessions[s.id] = s
  project.sessions.push(s.id)
  project.open = true
  let c = o.behind ? undefined : cv()
  if (!o.behind && (!c || (c.project && c.project !== project.id))) { activate(project.canvas); c = cv() }
  if (c?.grid) c.gridFocus = s.id
  if (c) {
    checkpoint(c)
    const view: View = { t: 's', sid: s.id }
    if (o.place && o.place !== 'tab') splitWith(c, o.gid ?? c.focus, o.place, view)
    else insert(c, o.gid ?? c.focus, view)
  }
  invalidate('canvas', 'sidebar', 'toolbar')
  if (!o.behind) await new Promise<void>(r => afterRender(r)) // a window out of sight draws nothing
  // A new agent asks for its name first, so it starts with the right one.
  // Escape cancels the new session, as Escape on a new file's name does in a code editor.
  if (isAgent(kind) && !o.name && !o.quiet && askName && sidebarShows() && ws.sidebar.mode === 'sessions' && !await askName(s.id)) {
    forget(s.id)
    focusActive()
    return
  }
  if (!sess(s.id)) return
  if (s.host) { // the session exists for everyone before its program starts
    try { await rpc('session.create', { host: s.host, id: s.id, project: project.shared?.id, kind, name: s.name, cwd: s.cwd, more: sharedMore(s) }) } catch (e) {
      forget(s.id)
      invalidate('canvas', 'sidebar', 'toolbar')
      refused(e)
      return
    }
  }
  rt(s.id).first = o.first
  await start(s.id, 'new')
  if (!o.quiet) afterRender(() => terms.get(s.id)?.focus())
  return s.id
}

/** What of a session is the same for everyone who sees it on a server, beside what the server keeps itself. */
export const sharedMore = (s: Session): Record<string, unknown> =>
  ({ command: s.command ?? null, claudeId: s.claudeId ?? null, claudeIds: s.claudeIds ?? null, model: s.model ?? null, effort: s.effort ?? null, named: s.named ?? null })

/** Has the app on another computer of yours start a session it keeps, and waits until the run shows here. */
async function startThere(s: Session, act: 'start' | 'resume' | 'new', quiet = false): Promise<boolean> {
  if (isLive(s.id)) return true
  if (!canRun(s)) { toast(tr('{name} runs this one in the Still app on that computer: it starts there.', { name: person(s.host, s.owner) }), true); return false }
  const r = rt(s.id), was = r.state, rec = lastRun(s)
  r.state = 'starting'
  if (r.attn?.kind === 'failed') r.attn = undefined
  terms.get(s.id)?.clearEnd()
  invalidate('sidebar', 'headers')
  try {
    await wish(s, act)
    for (let i = 0; i < 100 && lastRun(s) === rec && sess(s.id) === s; i++) await new Promise(done => setTimeout(done, 100))
  } catch (e) { if (!quiet) refused(e) }
  if (lastRun(s) !== rec) return true
  if (rt(s.id).state === 'starting') { r.state = was; renderEnd(s.id); invalidate('sidebar', 'headers') }
  return false
}

/** Does with one of this computer's own sessions what its person asked for on another device of theirs. Nobody may be
 *  here to answer, so it asks nothing. Throws what stood in the way, in English. */
export async function askedFor(s: Session, act: string, want: Wants): Promise<void> {
  const sid = s.id, was = lastRun(s)
  if (act === 'set') {
    if (want.name) rename(sid, want.name)
    if (want.command && s.kind === 'process') { s.command = want.command; save() }
    if (want.model !== undefined || want.effort !== undefined) await setLaunch(sid, { model: want.model, effort: want.effort }, true)
    return
  }
  if (act === 'remove') {
    cancelRemove(sid)
    for (let i = 0; i < 50 && isLive(sid); i++) await new Promise(done => setTimeout(done, 100)) // it was stopped a moment ago
    if (isLive(sid)) throw new Error('It is still running. Stop it first.')
    await finishRemove(sid)
    return
  }
  if (isLive(sid)) return
  const at = await rpc<any>('fs.stat', { path: s.cwd }).catch(() => null)
  if (!at?.exists) throw new Error('Its workspace no longer exists on that computer.')
  if (isAgent(s.kind)) {
    historyShown.add(sid) // it draws its conversation itself
    if (act === 'new' && was) await newConversation(sid)
    else if (s.bg) await start(sid, 'bg')
    else if (act !== 'resume' || !s.claudeId) await start(sid)
    else if (await hasTranscript(s)) await start(sid, 'resume')
    else throw new Error('It has no saved conversation to resume. Start a new one.')
  } else {
    historyShown.delete(sid)
    ensureHistory(sid)
    await start(sid)
  }
  const now = lastRun(s)
  if (rt(sid).setup === 'missing') throw new Error(`${agentName(s.kind)} isn’t installed on that computer.`)
  if (now === was || now?.error) throw new Error(now?.error || 'It didn’t start.')
}

export async function start(sid: string, mode: 'new' | 'resume' | 'bg' | 'install' = 'new'): Promise<boolean> {
  const s = sess(sid)
  if (!s || isLive(sid)) return !!s
  if (s.appsOwn) return startThere(s, mode === 'resume' || mode === 'bg' ? 'resume' : 'start')
  if (s.host) speakFor(sid)
  // Starting from this moment: a second press while the launch is prepared does nothing, and the button says so.
  const r = rt(sid), was = r.state
  r.state = 'starting'
  invalidate('sidebar', 'headers')
  try {
    if (mode !== 'install' && await lacks(s)) {
      r.state = was
      showLack(sid)
      return false
    }
    if (r.setup === 'missing') r.setup = undefined
    return await launch(sid, s, mode)
  } catch (e) {
    if (r.state === 'starting') { r.state = was; invalidate('sidebar', 'headers') }
    throw e
  }
}

async function launch(sid: string, s: Session, mode: 'new' | 'resume' | 'bg' | 'install'): Promise<boolean> {
  cancelRemove(sid)
  // One that an automation started has its limits, or doesn't start.
  if (s.run && !s.host && !leaveOf(s)?.rules) throw new Error('What it may do isn’t known.')
  const r = rt(sid)
  const t = termFor(sid)
  await histories.get(sid)
  const env = await envInfo(s.host, s.kind === 'codex').catch(() => null) // its config may have changed
  const id = uid() // the run's, which its socket is named after
  let argv: string[]
  let envKind = 'full'
  let titled = false, warms = false
  let vars: Record<string, string> = {}
  if (s.kind === 'shell') {
    argv = [env?.shell || boot.shell, '-l']
    envKind = 'login'
  } else if (s.kind === 'process') {
    argv = [env?.shell || boot.shell, '-c', s.command || 'true']
  } else if (mode === 'install') {
    argv = [onWindows(s.host) ? env?.shell || boot.shell : '/bin/sh', '-c', installLine(s)]
    vars = { CODEX_NON_INTERACTIVE: '1' } // Codex's would ask whether to start it
  } else if (s.kind === 'codex') {
    const cmd = [env?.codex || 'codex', ...(mode === 'resume' && s.claudeId ? ['resume', s.claudeId] : [])]
    const extra = splitArgs(ws.settings.codexArgs)
    const leave = leaveOf(s)
    // A run keeps to what was agreed to for it, whatever Extra arguments say.
    argv = leave?.profile ? [...cmd, ...CODEX_CFG, ...CODEX_ASK, '-c', 'features.network_proxy=true', '-c', 'permissions.still=' + leave.profile(`${boot.runs}/${id}.sock`), '-c', 'default_permissions="still"', ...launchArgs(s, [])]
      : [...cmd, ...CODEX_CFG, ...crewArgs(s, id), ...askArgs(env?.codexOpen, extra), ...(leave?.dirs ?? []).flatMap(d => ['--add-dir', d]), ...launchArgs(s, extra), ...extra]
    titled = true
    // Codex names a thread itself, after the first prompt. A name chosen here goes to it with /rename.
    r.pendingName = s.untold || (mode !== 'resume' && s.named) ? s.name : undefined
  } else if (s.kind === 'agy') {
    const extra = splitArgs(ws.settings.agyArgs)
    const set = await agyLaunch(s, id, env)
    warms = set.args.includes('--add-dir')
    argv = [env?.agy || 'agy', ...(mode === 'resume' && s.claudeId ? ['--conversation', s.claudeId] : []), ...set.args, ...await agyArgs(s, extra), ...extra]
    vars = set.vars
    titled = true
    // It names a conversation itself, after the first prompt. A name chosen here goes to it with /rename.
    r.pendingName = s.untold || (mode !== 'resume' && s.named) ? s.name : undefined
  } else {
    const claude = env?.claude || 'claude'
    const hooks = [...crewArgs(s, id), ...claudeSettings(s, id, env?.claudeTheme, usageOn('claude') && !s.host ? await ownStatusLine(s.cwd) : null, s.host ? env?.worker : undefined)]
    const leave = leaveOf(s), args = leave?.rules || leave?.bare ? [] : splitArgs(ws.settings.claudeArgs)
    const extra = [...(leave?.rules ? ['--setting-sources', 'project', '--permission-mode', 'manual'] : []), ...launchArgs(s, args), ...args]
    // Claude shows Still's session name and reports renames back through its terminal title.
    const name = extra.some(a => a === '-n' || a === '--name' || a.startsWith('--name=')) ? [] : ['--name', s.name]
    if (mode === 'bg' && s.bg) argv = [claude, 'attach', s.bg]
    else if (mode === 'resume' && s.claudeId) { argv = [claude, '--resume', s.claudeId, ...name, ...hooks, ...extra]; titled = !!name.length }
    else {
      s.claudeId ??= uuid()
      argv = [claude, '--session-id', s.claudeId, ...name, ...hooks, ...extra]
      titled = !!name.length
    }
  }
  // Resumed with something to say: the agent takes it as its next prompt.
  const say = mode === 'resume' && s.claudeId ? r.say : mode === 'new' && isAgent(s.kind) ? r.first : undefined
  r.say = undefined
  if (mode !== 'install') r.first = undefined
  if (say && !warms) argv.push(s.kind === 'agy' ? '--prompt-interactive' : '--', say)
  const hadRuns = s.runs.length > 0
  const { cols, rows } = t.size()
  const ctheme = s.kind !== 'claude' || mode === 'bg' || mode === 'install' ? undefined : ws.settings.claudeTheme !== false ? claudeTheme(env?.claudeTheme, s) : env?.claudeTheme ?? undefined
  if (s.kind === 'claude' && titled) delete s.untold
  const rec: RunRec = { id, started: Date.now(), mode, titled: titled || undefined, dark: ctheme ? ctheme.startsWith('dark') : undefined, busy: say ? 'working' : undefined }
  s.runs.push(rec)
  if (mode === 'install') installs.add(rec.id)
  prune([s])
  t.colors()
  for (const t of s.tasks ?? []) if (t.kind === 'agent') agentNames.set(t.id, t.label) // Claude may take one up again
  s.tasks = undefined
  runToSid.set(rec.id, sid)
  r.state = 'starting'
  r.agent = 'unknown'
  r.idle = undefined
  r.warming = undefined
  r.pendingModel = undefined
  r.effort = r.model = undefined
  r.said = undefined
  r.limits = mode === 'bg' ? undefined : '' // a background session that is attached was already running
  if (r.attn?.kind === 'failed') r.attn = undefined
  r.stopAt = undefined
  await save(true) // the launch intent is durable before anything starts
  invalidate('sidebar', 'headers')
  terms.get(sid)?.front?.paint()
  if (hadRuns || mode === 'install') {
    const label = mode === 'install' ? installLine(s) : mode === 'resume' ? tr('Resumed {clock}', { clock: clock(rec.started) }) : mode === 'bg' ? tr('Attached to background session {clock}', { clock: clock(rec.started) }) : s.kind === 'shell' ? tr('New shell {clock}', { clock: clock(rec.started) }) : tr('Started {clock}', { clock: clock(rec.started) })
    t.writeNote(label)
    // Windows' console clears the screen as a program starts: what is on it moves up into the scrollback first.
    if (windows && !s.host) t.term.write('\r\n'.repeat(t.term.rows))
  }
  try {
    if (s.host && !env) throw new Error(tr('Not connected to {name}.', { name: ws.hosts?.[s.host]?.name || tr('Server') }))
    const res = await rpc<{ pid: number; child: number }>('run.spawn', { id: rec.id, cwd: s.cwd, argv, cols, rows, env: envKind, extra: { STILL_SESSION: sid, ...vars }, asks: asksStill(s) || undefined, ...(s.host ? { host: s.host, session: sid } : {}) })
    rec.child = res.child
    t.attach(rec.id, true)
    t.onSynced = undefined
    const ok = await rpc<boolean>('run.attach', { id: rec.id, ...at(s) })
    if (!ok) {
      // A program that is over at once (`ls`, a command that isn't found) has ended before anyone could attach.
      // That is no failure to reach it: how it ended is on record, and what it printed is in its journal.
      const st = (await rpc<Record<string, any>>('run.status', { ids: [rec.id], ...at(s) }).catch(() => null))?.[rec.id]
      if (st?.s !== 'exited') throw new Error(tr('The session started but could not be reached.'))
      finishRun(sid, rec.id, { code: st.code, sig: st.sig, ended: st.ended })
      historyShown.delete(sid)
      ensureHistory(sid)
      return true
    }
    save()
    syncBadge()
    if (warms) { r.warming = true; warm(s, rec.id, () => { r.warming = false; tellClaudeName(sid) }, say) }
    return true
  } catch (e: any) {
    rec.ended = Date.now()
    rec.error = String(e?.message ?? e)
    r.state = 'exited'
    t.markEnded()
    t.writeError(rec.error)
    renderEnd(sid)
    save()
    invalidate('sidebar', 'headers')
    return false
  }
}

/** A session keeps its last few runs. Only the last is read back (its saved output, how it ended), and the two
 *  before it stay for looking into by hand when a start went wrong. Older ones go with their journals, which
 *  would otherwise pile up for as long as a session is used. On this computer only: a server prunes its own. */
const RUNS_KEPT = 3
function prune(list: Session[]): void {
  const ids: string[] = []
  for (const s of list) {
    const old = s.host ? [] : s.runs.slice(0, -RUNS_KEPT).filter(x => x.ended)
    if (!old.length) continue
    s.runs = s.runs.filter(x => !old.includes(x))
    for (const x of old) { runToSid.delete(x.id); ids.push(x.id) }
  }
  if (!ids.length) return
  save()
  void rpc('run.delete', { ids }).catch(() => {})
}

const resuming = new Set<string>()
/** `found`: the caller has just seen that the conversation is there to resume. */
export async function resume(sid: string, quiet = false, found = false): Promise<void> {
  if (resuming.has(sid)) return
  resuming.add(sid)
  try { await resumeOnce(sid, quiet, found) } finally {
    resuming.delete(sid)
    if (!isLive(sid)) { renderEnd(sid); invalidate('sidebar') } // nothing started: its card is back
  }
}

/** Sessions a click is about to bring back, with the timer that will. */
const waking = new Map<string, number>()
/** Whether a session is on its way back, before its run has begun. */
export const isWaking = (sid: string): boolean => waking.has(sid) || resuming.has(sid)

/** Selecting a session that isn't running brings it back, with nothing to press first: an agent's background session if
 *  it has one, else its conversation, and a shell anew under its old output. A process keeps its card: its command
 *  may be one that shouldn't run again because somebody looked at what it said. It waits a moment, since a second
 *  click makes it a rename (`unwake`), and it asks nothing: a conversation that can't be found, or a session that
 *  just failed to start, keeps its card. */
export function wake(sid: string): void {
  const s = sess(sid), rec = s && lastRun(s)
  if (!s || s.kind === 'process' || isLive(sid) || resuming.has(sid) || !mine(s) || !canRun(s)) return
  const shell = s.kind === 'shell'
  if (shell && s.host && !online.has(s.host)) return
  if (rec?.error || ((shell || rec?.mode === 'resume') && rec && !rec.userStop && !!(rec.code || rec.sig) && (rec.ended ?? 0) - rec.started < 5000)) return
  clearTimeout(waking.get(sid))
  waking.set(sid, window.setTimeout(() => {
    waking.delete(sid)
    if (shell) { void start(sid); return }
    // Its saved output wasn't played, since the agent draws over it (`ensureHistory`), unless nothing came of this.
    void (s.bg ? start(sid, 'bg') : resume(sid, true)).then(() => { if (lastRun(s) === rec) ensureHistory(sid); else historyShown.add(sid) })
  }, 300))
  renderEnd(sid)
}

export function unwake(sid: string): void {
  const timer = waking.get(sid)
  if (timer === undefined) return
  clearTimeout(timer)
  waking.delete(sid)
  renderEnd(sid)
  ensureHistory(sid)
}

async function resumeOnce(sid: string, quiet: boolean, found: boolean): Promise<void> {
  const s = sess(sid)
  if (!s || isLive(sid)) return
  if (!isAgent(s.kind)) { await start(sid); return }
  if (s.appsOwn) { await startThere(s, 'resume', quiet); return }
  if (!s.claudeId) { await start(sid, 'new'); return }
  const where = await rpc<any>('fs.stat', { path: s.cwd, ...at(s) }).catch(() => null)
  if (s.host && !where) { toast(tr('Not connected to {name}.', { name: ws.hosts?.[s.host]?.name || tr('Server') }), true); return }
  if (!where?.exists) {
    toast(tr('The workspace {path} no longer exists. Change Workspace in its menu points it to the new place.', { path: tildify(s.cwd) }), true)
    return
  }
  if (await lacks(s)) { showLack(sid); return }
  if (!found && !await hasTranscript(s)) {
    if (quiet) return
    const r = await alert(
      tr('This conversation can’t be found'),
      tr('{agent} has no saved transcript for conversation {id}. It may have expired or been removed. The terminal history above stays readable.', { agent: s.kind === 'claude' ? 'Claude Code' : agentName(s.kind), id: s.claudeId.slice(0, 8) }),
      [tr('Start New Conversation'), tr('Try Anyway'), tr('Cancel')],
    )
    if (r === 2) return
    if (r === 0) { await newConversation(sid); return }
  }
  await start(sid, 'resume')
}

export async function newConversation(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s || isLive(sid)) return
  if (s.appsOwn) { await startThere(s, 'new'); return }
  if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
  s.claudeId = s.kind === 'claude' ? uuid() : undefined // the others pick their own id and report it
  s.bg = undefined
  await start(sid, 'new')
}

export async function stop(sid: string, force = false): Promise<void> {
  const s = sess(sid)
  const rec = s && lastRun(s)
  if (!s || !rec || !isLive(sid)) return
  rec.userStop = true
  const r = rt(sid)
  if (force) {
    await rpc('run.signal', { id: rec.id, sig: 9, ...at(s) }).catch(refused)
    return
  }
  await rpc('run.signal', { id: rec.id, sig: 1, ...at(s) }).catch(refused) // hangup, like closing a terminal window
  r.stopAt = Date.now()
  setTimeout(() => { if (isLive(sid) && rt(sid).stopAt) { invalidate('headers'); renderEnd(sid, true) } }, 5000)
}

// Removing waits 5 seconds, shown as a filling ring on the session's row; clicking the ring cancels it.
export const REMOVE_MS = 5000
const removing = new Map<string, { at: number; timer: number }>()

/** When a pending removal started, if one is pending. */
export function removingSince(sid: string): number | undefined { return removing.get(sid)?.at }

function countDown(sid: string): void {
  if (removing.has(sid)) return
  const timer = window.setTimeout(() => void finishRemove(sid), REMOVE_MS)
  removing.set(sid, { at: Date.now(), timer })
  invalidate('sidebar', 'headers')
}

/** Whether stopping a live session would cut something off: a turn, a program, words not sent yet, or a teammate. */
export async function cutsOff(s: Session): Promise<boolean> {
  const r = rt(s.id), child = lastRun(s)?.child
  if (r.state !== 'live' || r.draft || !mine(s)) return true
  if (childrenOf(s.id).some(c => isLive(c.id) && !keptChild(c) && !isIdle(c.id))) return true // they go with it
  if (isAgent(s.kind)) return !isIdle(s.id)
  return s.kind !== 'shell' || !!s.host || !child || rpc<boolean>('shells.busy', { pids: { [s.id]: child } }).catch(() => true)
}

/** Remove, from a session's row or menu. One that runs is stopped too, and only asked about when that cuts
 *  something off, unless that has been answered (`sure`). The countdown begins at once, over the stopping. */
export async function stopAndRemove(sid: string, sure = false): Promise<void> {
  const s = sess(sid)
  if (!s || removing.has(sid)) return
  if (!sure && isLive(sid) && await cutsOff(s)) {
    const r = await alert(tr('Stop and remove “{name}”?', { name: s.name }), tr('The running process is stopped first. The removal can still be cancelled for a few seconds.'), [tr('Stop and Remove'), tr('Cancel')], 0)
    if (r !== 0) return
  }
  if (!sess(sid)) return
  countDown(sid)
  if (!isLive(sid)) return
  await stop(sid)
  for (let i = 0; i < 60 && isLive(sid); i++) await new Promise(done => setTimeout(done, 100))
}

/** Stops a session and takes it out at once, with no countdown: one that an agent had Still start, and is done with. */
export async function drop(sid: string): Promise<void> {
  cancelRemove(sid)
  if (isLive(sid)) await stop(sid)
  for (let i = 0; i < 60 && isLive(sid); i++) await new Promise(done => setTimeout(done, 100))
  await finishRemove(sid)
}

export function cancelRemove(sid: string): void {
  const r = removing.get(sid)
  if (!r) return
  clearTimeout(r.timer)
  removing.delete(sid)
  invalidate('sidebar', 'headers')
}

async function finishRemove(sid: string): Promise<void> {
  removing.delete(sid)
  const s = sess(sid)
  if (!s || isLive(sid)) { invalidate('sidebar', 'headers'); return }
  if (s.host) { // on a server it is removed for everyone
    try { await (s.appsOwn ? wish(s, 'remove') : rpc('session.remove', { id: sid, host: s.host })) } catch (e) { refused(e); invalidate('sidebar', 'headers'); return }
    forget(sid)
    return
  }
  forget(sid)
  await rpc('run.delete', { ids: s.runs.map(x => x.id) }).catch(() => {})
}

/** Says why a server wouldn't do what was asked. */
function refused(e: unknown): void { toast(String((e as Error)?.message ?? e), true) }

/** Takes a project out of Still, with its sessions and its layout. What runs is left for the caller to stop. */
export function dropProject(p: Project): void {
  for (const sid of p.sessions) { hideEverywhere(sid); terms.get(sid)?.dispose(); terms.delete(sid) } // other canvases show them too
  for (const sid of p.sessions) delete ws.sessions[sid]
  ws.hiddenRecent = ws.hiddenRecent.filter(sid => !p.sessions.includes(sid))
  const c = ws.canvases[p.canvas]
  if (c) dropDocs(c)
  delete ws.canvases[p.canvas]
  ws.projects = ws.projects.filter(x => x !== p)
  if (ws.active === p.canvas) ws.active = fallbackCanvas()
  save()
  invalidate('sidebar', 'canvas', 'toolbar', 'explorer', 'changes')
  syncBadge()
}

/** Takes a session out of Still. Its saved runs are left for the caller. */
export function forget(sid: string): void {
  const s = sess(sid)
  if (!s) return
  hideEverywhere(sid)
  const p = proj(s.project)
  if (p) p.sessions = p.sessions.filter(x => x !== sid)
  delete ws.sessions[sid]
  terms.get(sid)?.dispose()
  terms.delete(sid)
  ws.hiddenRecent = ws.hiddenRecent.filter(x => x !== sid)
  save()
  invalidate('sidebar', 'canvas')
  syncBadge()
}

export function hideEverywhere(sid: string): void {
  for (const c of Object.values(ws.canvases)) removeKey(c, 's:' + sid)
}

export function rename(sid: string, name: string): void {
  const s = sess(sid)
  name = name.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (!s || !name || name === s.name) return
  if (!canRun(s)) { toast(tr('{name} runs this one in the Still app on that computer: rename it there.', { name: person(s.host, s.owner) }), true); return }
  if (s.appsOwn) { void wish(s, 'set', { name }).catch(refused); return } // its app tells the agent
  s.name = name
  s.named = true
  if (s.host) speakFor(sid)
  save()
  invalidate('sidebar', 'headers', 'toolbar')
  // A running agent learns the new name with /rename, typed when it's idle with an empty prompt.
  const rec = lastRun(s)
  if (!isAgent(s.kind) || !rec) return
  if (!s.host) { s.untold = true; save() }
  if (rec.titled && !rec.ended) { rt(sid).pendingName = name; tellClaudeName(sid) }
}

/** Gives a process another command, for its next start. */
export function setCommand(s: Session, command: string): void {
  if (s.appsOwn) { void wish(s, 'set', { command }).catch(refused); return }
  s.command = command
  if (s.host) speakFor(s.id)
  save()
}

function tellClaudeName(sid: string): void {
  const r = rt(sid)
  const t = terms.get(sid)
  const name = r.pendingName
  if (!name || !t || r.warming || !r.idle || (r.attn && !r.attn.acked) || !promptEmpty(t)) return
  const s = sess(sid)
  // To Antigravity /rename is the start of a conversation, which takes a moment, and a message sent in it begins another.
  if (s?.kind === 'agy' && !s.claudeId) return
  r.pendingName = undefined
  r.namedAt = Date.now()
  if (s?.untold) { delete s.untold; save() }
  t.term.input('/rename ' + name.replace(/\p{Cc}+/gu, ' ')) // which would be keys there
  setTimeout(() => t.term.input('\r'), 300)
}

/** What is typed on the agent's prompt line (❯ in Claude, › in Codex, > in Antigravity) and not sent. Placeholder hints
 *  don't count: they are dim, or a plain gray. Undefined when no such line shows, as before it is ready, and null when
 *  a page of the agent's own stands over it (/help, /status): what is typed then goes to the page. */
export const promptText = (t: TermView): string | null | undefined => t.hold ? undefined : onPrompt(t)
export function onPrompt(t: TermView): string | null | undefined {
  const b = t.term.buffer.active, agy = sess(t.sid)?.kind === 'agy', mark = agy ? /^>/ : /^[❯›]/
  const closes = agy ? /\besc (to )?(close|exit|(go )?back|dismiss)\b/i : /\besc (to )?(close|exit|(go )?back|dismiss|cancel)\b/i
  for (let y = b.length - 1; y >= Math.max(0, b.length - 60); y--) {
    const line = b.getLine(y)
    const words = line?.translateToString(true) ?? ''
    // The page's last line, under any prompt of before. Antigravity says "esc to cancel" of a turn as well.
    if (closes.test(words)) return null
    if (!line || !mark.test(words)) continue
    let text = ''
    for (let x = 1; x < line.length; x++) {
      const c = line.getCell(x), chars = c?.getChars()
      if (!c || c.isDim()) continue
      const fg = c.getFgColor()
      const gray = c.isFgRGB() ? Math.max(fg >> 16, (fg >> 8) & 255, fg & 255) - Math.min(fg >> 16, (fg >> 8) & 255, fg & 255) < 12 : c.isFgPalette() && fg === 8
      if (!gray) text += chars || ' '
    }
    return text.trim()
  }
}

/** What Claude suggests to write next: it stands in gray where one would type, as its hints do, and Tab takes it. */
export function suggested(t: TermView): string {
  const b = t.term.buffer.active, words = (y: number) => b.getLine(y)?.translateToString(true) ?? ''
  let y = b.length - 1
  while (y > 0 && b.length - y < 60 && !/^❯/.test(words(y))) y--
  const all = [words(y).replace(/^❯\s*/, '')]
  while (++y < b.length && words(y).trim() && !/^\s*─/.test(words(y))) all.push(words(y).trim())
  const text = all.join(' ').trim()
  return /^(Try ["“]|Press |Message @)/.test(text) ? '' : text
}

/** Whether Claude has ended its turn and waits for its subagents, which Esc doesn't reach. Its title goes on turning, but
 *  the line over its prompt says so. */
export function awaitsHelpers(t: TermView): boolean {
  const b = t.term.buffer.active, words = (y: number) => b.getLine(y)?.translateToString(true) ?? ''
  let y = b.length - 1
  while (y > 0 && b.length - y < 60 && !/^❯/.test(words(y))) y--
  do y--; while (y > 0 && /^[\s─]*(─.*)?$/.test(words(y)))
  return /^\S Waiting for \d+ background/.test(words(y))
}

export const promptEmpty = (t: TermView): boolean => promptText(t) === ''

// Typing into a session that asks for you answers it: Claude sends no event when a prompt is declined, nor
// when a permission is given, and the tool it was given for may run long. So the answer itself says that
// Claude goes on: Return, or the number of a choice; or that it has stopped, when the choice is a no, as nothing
// else tells. Codex's title doesn't change when it goes on.
onInput((sid, d) => {
  const r = rt(sid), asks = r.attn && r.attn.kind !== 'failed' ? r.attn : undefined
  if (d.includes('\r')) r.turn = true
  // Keys that write nothing come as escape sequences, and so does a paste, which writes.
  if (d.startsWith('\x1b[200~') || d >= ' ') r.draft = !d.endsWith('\r')
  else if (/^[\r\x03\x15]/.test(d)) r.draft = false // sent, interrupted or wiped
  if (!sess(sid)?.host) write(sid, !!r.draft, true) // a server hears of its own sessions' keys by itself
  if (!asks) return
  const fresh = !asks.acked
  const t = terms.get(sid)
  if (r.agent === 'needs' && sess(sid)?.kind === 'claude' && asks.kind === 'input' && t && declines(t.term, d)) {
    r.agent = 'ready'
    finished(sid)
    if (!fresh) { invalidate('sidebar', 'headers'); syncBadge() }
  } else if (r.agent === 'needs' && (sess(sid)?.kind === 'codex' ? fresh : asks.kind === 'input' && /^[1-9\r]$/.test(d))) {
    r.agent = 'working'
    if (!fresh) { invalidate('sidebar', 'headers'); syncBadge() }
  }
  if (fresh) acknowledge(sid)
})

/** Work ended. It earns the finished dot only if something started it: Claude also works on its own (a
 *  recap when you come back to a session, compaction before the prompt cache expires), and that isn't news. */
function finished(sid: string): void {
  const r = rt(sid), s = sess(sid)
  if (r.turn && !isVisible(sid) && !s?.muted && mine(s) && !(s?.parent && !keptChild(s))) r.unseen = true // a teammate's turn isn't yours to look at
  r.turn = false
  // What it changed shows in Changes, and in the count of uncommitted files beside its project.
  if (s) { touched.add(s.root); invalidate('changes') }
}

// Claude's title is "<status> <name>": ✳ when idle or waiting on you, a spinner while it works. What it says
// is true when it is written, but Claude writes it only now and then: it sits on one spinner frame for hours,
// through turns that end and begin. So a change of title is news (it is how an Esc interrupt shows, which no
// hook reports), and the lack of one says nothing: the hooks in `onEvent` say the rest.
onTitle((sid, title) => {
  const s = sess(sid)
  if (isInstalling(sid)) return
  if (s?.kind === 'codex') { codexTitle(s, title); return }
  if (s?.kind !== 'claude') return
  const m = /^(\S)\s+(.+)$/u.exec(title.trim())
  if (!m || /[\p{L}\p{N}]/u.test(m[1])) return
  const r = rt(sid)
  const idle = m[1] === '✳'
  if (r.idle !== idle) {
    if (r.idle === undefined && !idle) r.turn = true // joined mid-work, after a relaunch
    r.idle = idle
    if (!idle) r.agent = 'working'
    else if (r.agent === 'working') { r.agent = 'ready'; finished(sid) }
    invalidate('sidebar', 'headers')
    syncBadge()
  } else if (!idle && (r.agent === 'ready' || (r.agent === 'needs' && !(r.attn && !r.attn.acked)))) {
    // Stop came, and Claude went straight on (a background task ended, a hook sent it back): the title
    // never turned idle in between, so only the spinner still turning says it works. Likewise after a
    // question that was answered here: no spinner frame is written while one waits.
    r.agent = 'working'
    r.turn = true
    invalidate('sidebar', 'headers')
    syncBadge()
  }
  if (r.pendingModel) switchModel(sid)
  if (!lastRun(s)?.titled) return
  if (r.pendingName) { tellClaudeName(sid); return }
  const name = m[2].trim()
  if (name !== s.name) { s.name = name; s.named = true; save(); invalidate('sidebar', 'headers', 'toolbar') }
})

// Codex's title, as Still asks for it: "<state> | <thread id, shortened> | <thread name>". The state is
// Ready, Starting, Working or Action Required (which blinks a mark in front); the name is the id until
// the first prompt, then that prompt, then a title Codex writes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function codexTitle(s: Session, title: string): void {
  const parts = title.trim().split(' | ')
  const state = /(Ready|Starting|Working|Action Required)$/.exec(parts[0])?.[1]
  if (!state) return
  const sid = s.id, r = rt(sid)
  const short = (parts[1] ?? '').replace(/(\.\.\.|…)$/, '')
  const name = parts.slice(2).join(' | ').trim()
  if (short) codexThread(s, short, name)

  const was = `${r.agent} ${r.idle} ${r.attn?.kind}`
  const clear = () => { if (r.attn && r.attn.kind !== 'failed') r.attn = undefined }
  if (state === 'Working') {
    if (r.idle === undefined) r.turn = true // joined mid-work, after a relaunch
    r.idle = false
    // A focused Codex keeps saying Working while it asks: the question stays until it is answered.
    if (!r.attn || r.attn.acked || r.attn.kind === 'failed') { r.agent = 'working'; clear() }
  } else if (state === 'Action Required') {
    r.idle = false
    r.agent = 'needs'
    r.turn = true
    if (!r.attn || r.attn.kind === 'failed') raise(sid, 'input', tr('Needs your approval'))
  } else if (state === 'Ready') {
    const worked = r.agent === 'working' || r.agent === 'needs'
    r.idle = true
    r.agent = 'ready'
    clear()
    if (worked) { finished(sid); if (!sess(sid)?.host) void refreshCodexUsage() }
  }
  if (was !== `${r.agent} ${r.idle} ${r.attn?.kind}`) { invalidate('sidebar', 'headers'); syncBadge() }

  // The prompt may not be drawn yet when Codex first says Ready, and no other title follows.
  if (r.pendingModel) switchModel(sid)
  if (r.pendingName) { if (r.idle) { tellClaudeName(sid); setTimeout(() => tellClaudeName(sid), 1500) } return }
  if (s.appsOwn && s.named) return // its app says what it is called
  // A long name comes back cut short.
  const cut = /(\.\.\.|…)$/.test(name) && s.name.startsWith(name.replace(/(\.\.\.|…)$/, ''))
  if (name && !UUID.test(name) && !cut && name !== s.name) { s.name = name; s.named = true; save(); invalidate('sidebar', 'headers', 'toolbar') }
}

/** Keeps the thread Resume reopens: Codex moves to another on /new, /clear and a fork. The title shows
 *  the whole id only until the thread has a name, so a shortened one is looked up among Codex's sessions. */
const threadLookups = new Map<string, number>()
function codexThread(s: Session, short: string, name: string): void {
  if (s.claudeId?.startsWith(short)) return
  const set = (id: string) => {
    if (s.claudeId === id) return
    if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
    s.claudeId = id
    save()
  }
  if (UUID.test(short)) return set(short)
  if (UUID.test(name) && name.startsWith(short)) return set(name)
  if (Date.now() - (threadLookups.get(short) ?? 0) < 5000) return
  threadLookups.set(short, Date.now())
  if (s.host) return // its rollout files are on the server
  void rpc<{ id: string } | null>('codex.session', { id: short }).then(x => { if (x?.id && sess(s.id) === s) set(x.id) }).catch(() => {})
}

// Codex says what it waits for in a terminal notification, just before its title turns to Action Required.
onNotify((sid, text) => {
  if (sess(sid)?.kind !== 'codex') return
  const m = /^(Approval|Question) requested:?\s*(.*)$/s.exec(text)
  if (!m) return // a finished turn: the title says so too
  const r = rt(sid)
  if (r.attn && r.attn.kind !== 'failed' && !r.attn.acked) r.attn = undefined
  r.agent = 'needs'
  raise(sid, m[1] === 'Question' ? 'question' : 'input', m[2] ? (m[1] === 'Question' ? m[2] : tr('Wants to run {command}', { command: m[2] })) : m[1] === 'Question' ? tr('Has a question for you') : tr('Needs your approval'))
  invalidate('sidebar', 'headers')
  syncBadge()
})

// Antigravity says where it is (OSC 7501): idle, working, blocked on you, done, or stopped by an error, each with the
// conversation's title. It stays at `working` after a turn that leaves something running in the background, a
// command or a subagent, and there only its status line (`agyLine`) says that the turn has ended.
onStatus((sid, d) => {
  const s = sess(sid), st = readStatus(d)
  if (s?.kind === 'agy' && st) agyStatus(s, st)
})

const agyLater = new Map<string, number>()
function agyStatus(s: Session, st: AgyStatus): void {
  const sid = s.id, r = rt(sid), was = look(sid), idle = r.idle
  const said = r.said = { state: st.state, at: Date.now() }
  clearTimeout(agyLater.get(sid))
  switch (st.state) {
    case 'working': agyWorks(sid); break
    case 'blocked':
      // Every start passes through "sign in required" for a moment, until it has read who is signed in.
      if (st.kind === 'auth') agyLater.set(sid, window.setTimeout(() => { if (r.said === said) agyAsks(sid, 'input', tr('Sign in to Antigravity to go on')) }, 2000))
      else agyAsks(sid, st.kind === 'question' ? 'question' : 'input', st.msg)
      break
    case 'idle': case 'done': case 'error': agyRests(sid); break
  }
  if (look(sid) !== was || r.idle !== idle) { invalidate('sidebar', 'headers'); syncBadge() }
  agyNamed(s, st.title)
}

function agyWorks(sid: string): void {
  const r = rt(sid)
  if (r.idle === undefined) r.turn = true // joined mid-work, after a relaunch
  r.idle = false
  r.agent = 'working'
  if (r.attn && r.attn.kind !== 'failed') r.attn = undefined
}
function agyAsks(sid: string, kind: 'input' | 'question', msg: string): void {
  const r = rt(sid)
  r.idle = false
  r.agent = 'needs'
  r.turn = true
  if (r.attn && r.attn.kind !== 'failed' && r.attn.msg !== msg) r.attn = undefined // another one than before
  raise(sid, kind, msg || (kind === 'question' ? tr('Has a question for you') : tr('Needs your approval')))
  invalidate('sidebar', 'headers')
  syncBadge()
}
function agyRests(sid: string): void {
  const r = rt(sid), worked = r.agent === 'working' || r.agent === 'needs'
  r.idle = true
  r.agent = 'ready'
  if (r.attn && r.attn.kind !== 'failed') r.attn = undefined
  if (worked) finished(sid)
  // Its prompt may not be drawn yet, and nothing more is said once it is.
  if (r.pendingModel) { switchModel(sid); setTimeout(() => switchModel(sid), 1500) }
  if (r.pendingName) { tellClaudeName(sid); setTimeout(() => tellClaudeName(sid), 1500) }
}
function agyNamed(s: Session, title: string): void {
  // Its own title may still come once after it was told the name.
  if (!title || rt(s.id).pendingName || Date.now() - (rt(s.id).namedAt ?? 0) < 5000 || title === s.name || (s.appsOwn && s.named)) return
  s.name = title
  s.named = true
  save()
  invalidate('sidebar', 'headers', 'toolbar')
}

/** Antigravity's status line: which conversation, on what model, its subagents, the limits, and whether it is on a turn. */
function agyLine(s: Session, d: any): void {
  if (!d || typeof d !== 'object') return
  const sid = s.id, r = rt(sid), was = look(sid), effort = r.effort
  const id = str(d.conversation_id)
  if (UUID.test(id) && id !== s.claudeId) { // it moves to another on /new, /fork and /resume
    if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
    s.claudeId = id
    save()
  }
  if (!s.host) noteAgyUsage(sid, d.quota)
  if (str(d.model?.id)) {
    const [model, level] = splitModel(d.model.id)
    r.model = ws.agyModels?.list.find(m => m.id === model)?.name ?? model
    r.effort = str(d.model.effort) || level || undefined
    if (!s.host && !modelOf(s) && !effortOf(s) && !splitArgs(ws.settings.agyArgs).some(a => /^--?(model|effort)/.test(a))
      && (ws.agyOwn?.model !== model || ws.agyOwn?.effort !== r.effort)) { ws.agyOwn = { model, effort: r.effort }; save() }
  }
  r.commands = typeof d.task_count === 'number' ? d.task_count : undefined
  const tasks = agyTasks(s, Array.isArray(d.subagents) ? d.subagents : [])
  // Its own report comes first, where there is one: a line that ran a moment late says what was. Without one (a long
  // session's start is gone from the replay) the line is all there is.
  const state = str(d.agent_state), open = !r.said || r.said.state === 'working'
  clearTimeout(agyLater.get(sid + ' line'))
  if (open && state === 'idle') {
    const said = r.said
    const rest = () => { if (r.said === said && isLive(sid) && r.agent !== 'ready') { agyRests(sid); invalidate('sidebar', 'headers'); syncBadge() } }
    // Right after a prompt the line may still be that of the moment before it.
    agyLater.set(sid + ' line', window.setTimeout(rest, 1000))
  } else if (!r.said && d.tool_confirmation_pending) agyAsks(sid, 'input', tr('Needs your approval'))
  else if (open && (state === 'working' || state === 'tool_use') && r.agent !== 'working') {
    // With its last turn over, it went on by itself: what it had left running came back.
    if (r.agent === 'ready') r.turn = true
    agyWorks(sid)
  }
  if (tasks) save()
  if (tasks || look(sid) !== was || r.effort !== effort) { invalidate('sidebar', 'headers'); syncBadge() }
}

/** The subagents it lists, as the session's background tasks. They have no ids, and the list changes its
 *  order: what tells them apart is what they are for, and between two of the same, which comes first. */
function agyTasks(s: Session, list: any[]): boolean {
  const had = s.tasks ?? [], now = Date.now()
  let changed = false
  const seen = new Set<string>()
  list.slice(0, 40).forEach(a => {
    // Its role is often the whole of what it was told.
    const role = str(a?.role), label = (role.length > 80 ? role.slice(0, 79).trimEnd() + '…' : role) || str(a?.name) || tr('Agent'), on = str(a?.status) !== 'completed'
    let n = 0
    while (seen.has(`${n} ${label}`)) n++
    const id = `${n} ${label}`
    seen.add(id)
    const t = had.find(x => x.id === id)
    if (!t) { if (on) { had.push({ id, kind: 'agent', label, detail: str(a?.model) || undefined, state: 'running', started: now }); changed = true } }
    else if (on !== (t.state === 'running')) { t.state = on ? 'running' : 'done'; t.ended = on ? undefined : now; changed = true }
  })
  for (const t of had) if (t.state === 'running' && !seen.has(t.id)) { t.state = 'done'; t.ended = now; changed = true }
  if (changed) s.tasks = had
  return changed
}

// The spark turns while Claude works. When it stops, the spark finishes its turn, then rests.
// All sparks share one clock (see syncSpin), so a turn ends at a multiple of SPIN_MS.
export const SPIN_MS = 2800
const spinning = new Set<string>()
const settling = new Map<string, number>()

/** How a session's spark moves now: turning, finishing its turn until a time on the shared clock, or still. */
export function spin(sid: string): { cls: '' | 'working' | 'settling'; until?: number } {
  const now = Number(document.timeline.currentTime ?? performance.now())
  if (isWorking(sid)) {
    spinning.add(sid)
    settling.delete(sid)
    return { cls: 'working' }
  }
  if (spinning.delete(sid)) {
    const until = Math.ceil(now / SPIN_MS) * SPIN_MS
    settling.set(sid, until)
    setTimeout(() => invalidate('sidebar', 'headers'), until - now + 30)
  }
  const until = settling.get(sid)
  if (until !== undefined && now < until) return { cls: 'settling', until }
  settling.delete(sid)
  return { cls: '' }
}

// ------------------------------------------------------------ tiles view

/** The sessions a project shows as windows: those that run, wait to be started or are open somewhere, terminals and processes too. */
export function windowSessions(projectId: string | null): Session[] {
  const p = projectId ? proj(projectId) : undefined
  if (!p) return []
  const shown = (sid: string) => Object.values(ws.canvases).some(c => !!locate(c, 's:' + sid))
  return p.sessions.map(id => ws.sessions[id]).filter((s): s is Session =>
    !!s && (shown(s.id) || !!s.pinned || ((isLive(s.id) || !lastRun(s)) && !(s.parent && !s.opened)))) // one that an agent started is a tile once it was opened
}

export function setWindows(c: Canvas, on: boolean): void {
  c.grid = on || undefined
  const all = on ? windowSessions(c.project) : []
  if (on && !all.some(s => s.id === c.gridFocus) && !c.gridViews?.some(x => vkey(x) === c.gridFocus)) {
    const v = activeView(focusedGroup(c))
    c.gridFocus = (v?.t === 's' && all.find(s => s.id === v.sid) || all[0])?.id
  }
  save()
  invalidate('canvas', 'sidebar', 'toolbar')
  afterRender(focusActive)
  afterRender(seeVisible)
}

/** Keep Awake: on or off, and whether it holds always or only while an agent works. */
export function setAwake(on: boolean, always = ws.settings.awakeWhen === 'always'): void {
  ws.settings.awake = on || undefined
  ws.settings.awakeWhen = always ? 'always' : undefined
  save()
  syncBadge()
  invalidate('toolbar')
}

export function acknowledge(sid: string): void {
  const r = rt(sid)
  if (r.attn) r.attn.acked = true
  invalidate('sidebar', 'headers')
  syncBadge()
}

// ------------------------------------------------------------ opening and navigation

const back: { canvas: string; group: string; key?: string }[] = []
const fwd: typeof back = []

function here(): (typeof back)[number] | undefined {
  const c = cv()
  if (!c) return
  const g = focusedGroup(c)
  const v = activeView(g)
  return { canvas: c.id, group: g.id, key: v ? vkey(v) : undefined }
}

export function pushBack(): void {
  const h = here()
  if (!h) return
  const last = back[back.length - 1]
  if (last && last.canvas === h.canvas && last.group === h.group && last.key === h.key) return
  back.push(h)
  if (back.length > 50) back.shift()
  fwd.length = 0
}

function restore(p: (typeof back)[number]): void {
  const c = ws.canvases[p.canvas]
  if (!c) return
  activate(c.id)
  if (p.key) {
    const at = locate(c, p.key)
    if (at) { at.g.active = at.i; c.focus = at.g.id }
  } else c.focus = p.group
  invalidate('canvas')
  afterRender(focusActive)
}

export function goBack(): void {
  const p = back.pop()
  if (!p) return
  const h = here()
  if (h) fwd.push(h)
  restore(p)
}

export function goForward(): void {
  const p = fwd.pop()
  if (!p) return
  const h = here()
  if (h) back.push(h)
  restore(p)
}

/** Focuses a view. Sessions not on this canvas open on their project's canvas, unless `here`. */
export function openView(v: View, how: 'focus' | 'here' = 'focus', place?: { gid: string; side?: Side; index?: number }, takeFocus = true): void {
  closeDrawer()
  const key = vkey(v), own = v.t === 's' ? sess(v.sid) : undefined
  if (own?.parent && !own.opened) { own.opened = true; save() } // it is its person's from here on
  if (v.t === 's' && how === 'focus' && !place) {
    const p = proj(sess(v.sid)?.project ?? '')
    const pc = p && ws.canvases[p.canvas]
    if (p && pc?.grid) {
      if (windowSessions(p.id).some(s => s.id === v.sid)) {
        if (cv()?.id !== pc.id) activate(pc.id)
        pc.gridFocus = v.sid
        rt(v.sid).unseen = false
        save()
        invalidate('canvas', 'sidebar', 'explorer')
        afterRender(() => {
          document.querySelector(`.win[data-sid="${v.sid}"]`)?.scrollIntoView({ block: 'nearest' })
          if (takeFocus) terms.get(v.sid)?.focus()
        })
        return
      }
      pc.grid = undefined // a finished session opens in the panes, as usual
    }
  }
  let c = cv()
  // In the tiles view a file or a diff opens as a window of its own on the board. A preview (a single click in
  // the file list) takes the place of the preview before it.
  if (c?.grid && v.t !== 's' && !place) {
    const list = c.gridViews ??= []
    if (!list.some(x => vkey(x) === key)) {
      const old = v.pre ? list.findIndex(x => x.pre) : -1
      if (old < 0) list.push(v)
      else {
        const was = vkey(list[old]), g = c.gridCustom
        list[old] = v
        if (g?.by[was]) { g.by[key] = g.by[was]; delete g.by[was] }
        if (c.gridOrder) c.gridOrder = c.gridOrder.map(id => id === was ? key : id)
      }
    }
    c.gridFocus = key
    if (c.gridCustom) c.gridCustom.z = [...(c.gridCustom.z ?? []).filter(id => id !== key), key]
    save()
    invalidate('canvas', 'sidebar', 'explorer')
    afterRender(() => {
      const win = [...document.querySelectorAll<HTMLElement>('.win')].find(w => w.dataset.sid === key)
      win?.scrollIntoView({ block: 'nearest' })
      if (takeFocus) (win?.querySelector('.doc') as HTMLElement | null)?.focus()
    })
    return
  }
  if (c && !place) {
    const at = locate(c, key)
    if (at) {
      pushBack()
      at.g.active = at.i
      c.focus = at.g.id
      after(v, takeFocus)
      return
    }
  }
  pushBack()
  if (v.t === 's' && how === 'focus' && !place) {
    const s = sess(v.sid)
    const p = s && proj(s.project)
    if (p && c?.id !== p.canvas && (!c || c.project !== null)) { activate(p.canvas); c = cv() }
  }
  if (!c) return
  checkpoint(c)
  if (place?.side) splitWith(c, place.gid, place.side, v)
  else insert(c, place?.gid ?? c.focus, v, place?.index)
  after(v, takeFocus)
}

function after(v: View, takeFocus = true): void {
  if (v.t === 's') { rt(v.sid).unseen = false; ws.hiddenRecent = ws.hiddenRecent.filter(x => x !== v.sid) }
  save()
  invalidate('canvas', 'sidebar', 'toolbar', 'explorer')
  if (takeFocus) afterRender(focusActive)
}

export function focusActive(): void {
  const c = cv()
  if (!c) return
  if (c.grid) {
    const sid = c.gridFocus ?? windowSessions(c.project)[0]?.id
    if (sid && terms.get(sid)) terms.get(sid)!.focus()
    else (document.querySelector('.win.focused .doc') as HTMLElement | null)?.focus() // a file's window
    return
  }
  const v = activeView(focusedGroup(c))
  if (v?.t === 's') terms.get(v.sid)?.focus()
  else if (v) (document.querySelector('.group.focused .doc') as HTMLElement | null)?.focus()
}

export function hideView(key: string, c: Canvas | undefined = cv()): void {
  if (!c) return
  checkpoint(c)
  removeKey(c, key)
  if (key.startsWith('s:')) {
    const sid = key.slice(2)
    ws.hiddenRecent = [sid, ...ws.hiddenRecent.filter(x => x !== sid)].slice(0, 8)
  }
  save()
  invalidate('canvas', 'sidebar', 'toolbar', 'explorer')
  afterRender(focusActive)
}

export function reopenHidden(): void {
  const sid = ws.hiddenRecent.find(id => ws.sessions[id])
  if (sid) { openView({ t: 's', sid }, 'here'); wake(sid) }
}

/** Clears the finished dot of every session now in view. */
function seeVisible(): void {
  for (const s of Object.values(ws.sessions)) {
    const r = rt(s.id)
    if (r.unseen && isVisible(s.id)) { r.unseen = false; invalidate('sidebar', 'headers') }
  }
}

export function isVisible(sid: string): boolean {
  const c = cv()
  if (!c || !windowFocused) return false
  if (c.grid) { // the selected window on the board, scrolled into view: the others are in sight, but not looked at
    if ((c.gridFocus ?? windowSessions(c.project)[0]?.id) !== sid) return false
    const win = document.querySelector(`.board .win[data-sid="${CSS.escape(sid)}"]`)
    const board = win?.closest('.board')
    if (!win || !board) return false
    const a = win.getBoundingClientRect(), b = board.getBoundingClientRect()
    return a.bottom > b.top + 30 && a.top < b.bottom - 30
  }
  const at = locate(c, 's:' + sid)
  return !!at && at.g.active === at.i
}

export function nextAttention(): void {
  const list = attention()
  if (!list.length) { toast(tr('Nothing needs your attention.')); return }
  const c = cv()
  const cur = c && currentView(c)
  const curSid = cur?.t === 's' ? cur.sid : ''
  const i = list.findIndex(x => x.sid === curSid)
  const next = list[(i + 1) % list.length]
  openView({ t: 's', sid: next.sid })
}

// ------------------------------------------------------------ end-of-run chrome

/** The card over a session's terminal that says how it ended and offers to start it again. `rise` when it just ended. */
export function renderEnd(sid: string, rise = false): void {
  const s = sess(sid)
  const t = terms.get(sid)
  if (!s || !t) return
  const r = rt(sid)
  const rec = lastRun(s)
  if (waking.has(sid) || (resuming.has(sid) && !isLive(sid))) { t.clearEnd(); return } // on its way back
  if (s.host && r.state === 'unreachable') { t.clearEnd(); return } // its server can't say, and it may well run on
  if (isLive(sid)) {
    if (r.stopAt && Date.now() - r.stopAt >= 5000) {
      t.showEnd(h('div', { class: 'endbar' },
        h('span', { class: 'msg' }, h('b', null, tr('Still stopping')), ` · ${tr('not responding to hangup')}`),
        h('button', { class: 'btn primary', onclick: () => stop(sid, true) }, tr('Force Stop'))), rise)
    } else t.clearEnd()
    return
  }
  if (r.setup === 'missing') {
    const [says, button] = installer(s, 'btn primary')
    t.showEnd(h('div', { class: 'endbar' }, h('span', { class: 'msg' }, h('b', null, says)), button), rise)
    return
  }
  if (!rec) {
    t.showEnd(h('div', { class: 'endbar' }, h('span', { class: 'msg' }, h('b', null, tr('Not started'))), startButtons(s)))
    return
  }
  const when = rec.ended ? clock(rec.ended) : ''
  let msg: (string | HTMLElement)[]
  if (rec.error) msg = [h('b', null, tr('Couldn’t start')), ` · ${rec.error}`]
  else if (rec.lost) msg = [h('b', null, tr('Ended while Still was closed')), ` · ${tr('restart or crash')} · ${tr('showing saved output')}`]
  else {
    const how = rec.sig ? tr('signal {sig}', { sig: rec.sig }) : tr('exit {code}', { code: rec.code ?? 0 })
    const what = isAgent(s.kind) ? (rec.mode === 'bg' ? tr('Detached from background session') : tr('{agent} ended', { agent: agentName(s.kind) })) : s.kind === 'shell' ? tr('Shell ended') : tr('{name} stopped', { name: s.name })
    msg = [h('b', null, what), ` · ${how}${when ? ' · ' + when : ''}`]
  }
  t.showEnd(h('div', { class: 'endbar' }, h('span', { class: 'msg' }, ...msg), startButtons(s)), rise)
}

function startButtons(s: Session): HTMLElement[] {
  const sid = s.id
  if (!canRun(s)) return []
  if (isAgent(s.kind)) {
    const out: HTMLElement[] = []
    if (s.bg) out.push(h('button', { class: 'btn primary', onclick: () => start(sid, 'bg') }, tr('Reattach')))
    out.push(h('button', { class: 'btn' + (s.bg ? '' : ' primary'), title: s.claudeId ? (s.kind === 'codex' ? `codex resume ${s.claudeId}` : s.kind === 'agy' ? `agy --conversation ${s.claudeId}` : `claude --resume ${s.claudeId}`) : '', onclick: () => resume(sid) }, tr('Resume')))
    out.push(h('button', { class: 'btn', title: tr('Start a new conversation in this session'), onclick: () => newConversation(sid) }, tr('Start New')))
    return out
  }
  if (s.kind === 'shell') return [h('button', { class: 'btn primary', title: tildify(s.cwd), onclick: () => start(sid) }, tr('New Shell'))]
  return [h('button', { class: 'btn primary', title: s.command, onclick: () => start(sid) }, icon('play'), tr('Restart'))]
}

// ------------------------------------------------------------ run events from workers

function finishRun(sid: string, runId: string, st: { code?: number; sig?: number; ended: number; lost?: boolean }, quiet = false): void {
  const s = sess(sid)
  const rec = s?.runs.find(r => r.id === runId)
  if (!s || !rec || rec.ended) return
  rec.ended = st.ended
  rec.code = st.code
  rec.sig = st.sig
  rec.lost = st.lost
  if (lastRun(s)?.id !== runId) { save(); return }
  const r = rt(sid)
  r.state = st.lost ? 'lost' : 'exited'
  r.agent = 'unknown'
  r.idle = undefined
  const again = r.pendingModel === 'restart'
  r.pendingModel = undefined
  r.below = r.commands = undefined
  for (const k of s.tasks ?? []) if (k.state === 'running') { k.state = 'done'; k.ended = st.ended }
  r.stopAt = undefined
  const t = terms.get(sid)
  t?.markEnded()
  // Hangup, interrupt and terminate are ordinary ways to stop, whether as a signal or as the 128+n exit code a program reports.
  const stopped = st.sig === 1 || st.sig === 2 || st.sig === 15 || st.code === 129 || st.code === 130 || st.code === 143
  const failed = !rec.userStop && !st.lost && !!(st.sig || st.code) && s.kind !== 'shell' && !stopped
  if (failed && !quiet) r.attn = { kind: 'failed', since: st.ended, msg: st.sig ? tr('Ended by signal {sig}', { sig: st.sig }) : tr('Exited with code {code}', { code: st.code ?? 0 }), short: st.sig ? undefined : tr('Exit {code}', { code: st.code ?? 0 }) }
  else if (r.attn?.kind !== 'failed') r.attn = undefined
  if (installs.delete(runId)) {
    if (rec.userStop) r.setup = 'missing'
    else void installed(sid)
  }
  renderEnd(sid, !quiet)
  save()
  invalidate('sidebar', 'headers', 'toolbar')
  syncBadge()
  if (rec.mode === 'install') return
  if (s.kind === 'claude' && !rec.userStop && rec.mode !== 'bg' && !st.lost && !quiet && !s.host) void checkBackgrounded(sid)
  // Stopped to switch model or effort: back into the conversation, or a new one if nothing was said yet.
  if (again) void (async () => start(sid, s.claudeId && await hasTranscript(s) ? 'resume' : 'new'))()
}

/** When Claude hands itself to the background, follow it instead of reporting an exit. */
async function checkBackgrounded(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s?.claudeId) return
  const list = await rpc<any[]>('claude.agents').catch(() => [])
  const hit = Array.isArray(list) ? list.find(a => a.sessionId === s.claudeId && a.kind === 'background') : undefined
  if (!hit || isLive(sid)) return
  s.bg = String(hit.id)
  save()
  await start(sid, 'bg')
}

export function raise(sid: string, kind: 'input' | 'question', msg: string, at?: number, from?: { use?: string; by?: string }): void {
  const r = rt(sid)
  if (r.attn && !r.attn.acked && r.attn.kind === kind) { r.attn.msg = msg; return }
  r.attn = { kind, since: at || Date.now(), msg, ...from }
  const s = sess(sid)
  if (s && !s.muted && mine(s) && ws.settings.notifications && !windowFocused) {
    rpc('notify', { title: `${s.name} · ${proj(s.project)?.name ?? ''}`, body: msg, sid }).catch(() => {})
  }
}

/** Set by connectors.ts: what a command inside a session asks of Still (`Ask`), or that it waits no more (`AskGone`). */
let asked: ((sid: string, run: string, ev: any) => void) | null = null
export function onAsked(fn: (sid: string, run: string, ev: any) => void): void { asked = fn }

const lastEv = new Map<string, string>()
/** What a session's row and title bar show of its state: a redraw is due only when this changes. */
function look(sid: string): string {
  const r = rt(sid)
  return `${r.state} ${r.agent} ${r.unseen} ${r.attn?.kind} ${r.attn?.acked} ${r.attn?.msg}`
}
const pendingAgents = new Map<string, string[]>()
const agentNames = new Map<string, string>() // by the subagent's id, when that was heard before it started
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Follows the background shells and subagents a Claude session starts. Returns whether anything changed. */
function trackTasks(s: Session, ev: any): boolean {
  const d = ev.data
  const list = (s.tasks ??= [])
  const at: number = ev.at || Date.now()
  const find = (id: string) => (id ? list.find(t => t.id === id) : undefined)
  const add = (t: Omit<BgTask, 'state' | 'started'>) => {
    if (find(t.id)) return
    list.push({ ...t, state: 'running', started: at })
    if (list.length > 40) list.splice(0, list.length - 40)
  }
  // A subagent's tool call names it. One whose start went unseen (Still was closed, or it runs under a
  // workflow) is running all the same.
  let met = false
  if ((ev.event === 'PreToolUse' || ev.event === 'PostToolUse') && str(ev.agent) && !find(ev.agent)) {
    add({ id: ev.agent, kind: 'agent', label: tr('Agent') })
    met = true
  }
  if (!d || typeof d !== 'object') return met
  const end = (t: BgTask | undefined, state: 'done' | 'stopped') => { if (t?.state === 'running') { t.state = state; t.ended = at } }
  const inp = d.tool_input ?? {}
  const res = d.tool_response ?? {}
  const agentTool = ev.tool === 'Agent' || ev.tool === 'Task'
  switch (ev.event) {
    case 'PreToolUse':
      if (agentTool) {
        const q = pendingAgents.get(s.id) ?? []
        q.push(str(inp.description) || str(inp.subagent_type))
        pendingAgents.set(s.id, q.slice(-8))
      }
      return met
    case 'PostToolUse':
      if (ev.tool === 'Bash' && str(res.backgroundTaskId)) {
        add({ id: res.backgroundTaskId, kind: 'shell', label: str(inp.description) || str(inp.command) || tr('Shell'), detail: str(inp.command), out: str(res.backgroundOutputPath) || undefined })
        return true
      }
      if (agentTool && str(res.agentId)) {
        const t = find(res.agentId)
        if (!t && str(inp.description)) { // several start at once, and what is said of one may come before its start
          const q = pendingAgents.get(s.id) ?? [], i = q.indexOf(inp.description)
          if (i >= 0) q.splice(i, 1)
          agentNames.set(res.agentId, inp.description)
        }
        if (t) {
          t.label = str(inp.description) || t.label
          t.out = str(res.outputFile) || t.out
          if (res.status && res.status !== 'async_launched') end(t, 'done')
        }
        return true
      }
      if (/^(TaskStop|KillShell|KillBash)$/.test(ev.tool)) { end(find(str(inp.task_id) || str(inp.shell_id) || str(res.task_id)), 'stopped'); return true }
      return met
    case 'SubagentStart': {
      const id = str(d.agent_id)
      if (!id) return false
      // Subagent transcripts sit next to the session's: <session>/subagents/agent-<id>.jsonl
      const parent = str(d.transcript_path).replace(/\.jsonl$/, ''), was = find(id)
      if (was && was.state !== 'running') { was.state = 'running'; was.started = at; was.ended = undefined } // taken up again
      add({ id, kind: 'agent', label: agentNames.get(id) || pendingAgents.get(s.id)?.shift() || str(d.agent_type) || tr('Agent'), detail: str(d.agent_type), out: parent ? `${parent}/subagents/agent-${id}.jsonl` : undefined })
      return true
    }
    case 'SubagentStop':
    case 'Stop': {
      // Both list every background task still running in the session. A workflow is agents at work, as a
      // subagent is. A shell missing from the list has finished: nothing else says so. A subagent missing
      // from it may still run (one in the foreground, or under a workflow or another subagent, isn't
      // listed), so only the end of Claude's own turn ends it this way; its own stop does otherwise.
      if (Array.isArray(d.background_tasks)) {
        const running = d.background_tasks.filter((b: any) => b?.status === 'running' && str(b.id) && !/mcp__still|wait_for_agents/.test(JSON.stringify(b))) // those it waits for are rows of their own
        for (const b of running) add({ id: b.id, kind: b.type === 'subagent' || b.type === 'workflow' ? 'agent' : 'shell', label: str(b.description) || str(b.command) || str(b.agent_type) || str(b.name), detail: str(b.command) || str(b.agent_type) })
        const live = new Set(running.map((b: any) => b.id))
        for (const t of list) if (!live.has(t.id) && (t.kind === 'shell' || ev.event === 'Stop')) end(t, 'done')
      }
      if (ev.event === 'SubagentStop') {
        const t = find(str(d.agent_id))
        end(t, 'done')
        if (t && str(d.last_assistant_message)) t.note = d.last_assistant_message
        if (t && str(d.agent_transcript_path)) t.out = d.agent_transcript_path
      }
      return true
    }
  }
  return met
}

const unnamed = new Set<string>()
/** The subagents of a session on another computer that ran before this one was there to hear of them: their names,
 *  those not heard of, and an end to those that ended meanwhile. */
async function helpersOf(s: Session): Promise<void> {
  if (!s.host || s.kind !== 'claude') return
  const from = Date.now(), list = await rpc<{ id: string; label: string; type: string; started: number }[]>('session.helpers', { ...at(s), session: s.id }).catch(() => null)
  if (!Array.isArray(list) || !isLive(s.id)) return // an older server: they are told of as they work
  const had = (s.tasks ??= []), on = new Set(list.map(x => x.id))
  let changed = false
  for (const x of list) {
    const t = had.find(t => t.id === x.id)
    if (t && t.state !== 'running') continue
    // Where it is kept there says only that it can be asked for (`session.helper`, by its id).
    const more = { label: x.label || t?.label || x.type || tr('Agent'), detail: x.type || t?.detail, out: t?.out || x.id }
    if (t && t.label === more.label && t.out === more.out) continue
    if (t) Object.assign(t, more)
    else had.push({ id: x.id, kind: 'agent', state: 'running', started: x.started || from, ...more })
    changed = true
  }
  for (const t of had) if (t.kind === 'agent' && t.state === 'running' && !on.has(t.id) && t.started < from - 5000) { t.state = 'done'; t.ended = from; changed = true }
  if (changed) { save(); invalidate('sidebar', 'headers'); syncBadge() }
}

/** Claude's status line names the model and effort in use. With no effort asked for, that is the model's default. */
function noteEffort(s: Session, d: any): void {
  const level = d?.effort?.level, id = d?.model?.id
  if (typeof id === 'string') { noteVersion(id); rt(s.id).model = str(d.model.display_name) || id }
  if (typeof level !== 'string' || typeof id !== 'string') return
  rt(s.id).effort = level
  if (effortOf(s) || splitArgs(ws.settings.claudeArgs).some(a => a.startsWith('--effort'))) return
  if (ws.efforts?.[id] !== level) { (ws.efforts ??= {})[id] = level; save() }
}

function onEvent(sid: string, ev: any): void {
  const s = sess(sid)
  if (!s || typeof ev?.event !== 'string') return
  if (ev.event === 'StatusLine' && s.kind === 'agy') { agyLine(s, ev.data); return }
  if (ev.event === 'StatusLine') { if (!s.host) noteUsage(sid, ev.data?.rate_limits); noteEffort(s, ev.data); return }
  const key = `${ev.event}:${ev.at}:${ev.use ?? ev.agent ?? ''}`
  if (lastEv.get(sid) === key) return
  lastEv.set(sid, key)
  const r = rt(sid)
  const clear = () => { if (r.attn && r.attn.kind !== 'failed') r.attn = undefined }
  // It asks, and nobody answered in its terminal. Then only the tool it asked about moves it: its question
  // or plan by the call's id, a permission by who wanted it. Other tools run on meanwhile (a subagent
  // beside the one that waits, the rest of a batch), and the question stays open.
  const a = r.attn && !r.attn.acked && r.attn.kind !== 'failed' ? r.attn : undefined
  const open = !!a && !(a.use ? ev.use === a.use : (ev.agent ?? '') === (a.by ?? ''))
  const running = () => s.tasks?.filter(t => t.state === 'running').length ?? 0
  const before = running(), was = look(sid)
  const tasks = trackTasks(s, ev)
  if (tasks && s.host && s.tasks?.some(t => t.kind === 'agent' && t.state === 'running' && (!t.out || t.label === t.detail) && !unnamed.has(t.id) && unnamed.add(t.id))) void helpersOf(s)
  if (tasks) save()
  if (running() < before) r.turn = true // Claude reports a finished background task in a turn of its own
  // Claude moves to a new conversation id on /clear, a resume and a rewind (a fork), and only the first
  // sends SessionStart; every event carries the current id, so Resume always reopens the latest one.
  if (typeof ev.session === 'string' && /^[0-9a-f-]{36}$/.test(ev.session) && ev.session !== s.claudeId) {
    if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
    s.claudeId = ev.session
    save()
  }
  switch (ev.event) {
    case 'SessionStart':
      // A compaction says SessionStart too, in the middle of a turn as often as not, and so does a subagent's.
      if (!ev.agent && ev.source !== 'compact') r.agent = 'ready'
      break
    case 'UserPromptSubmit':
      r.agent = 'working'
      r.turn = true
      r.unseen = false
      clear()
      break
    case 'PreToolUse':
      r.turn = true
      if (ev.tool === 'AskUserQuestion') { r.agent = 'needs'; raise(sid, 'question', tr('Has a question for you'), ev.at, { use: ev.use }) }
      else if (ev.tool === 'ExitPlanMode') { r.agent = 'needs'; raise(sid, 'input', tr('Plan ready for review'), ev.at, { use: ev.use }) }
      else if (!a && (!ev.agent || r.idle === undefined)) r.agent = 'working'
      break
    case 'PostToolUse':
      r.turn = true
      if (open) break
      // A tool that ran in the main conversation (`agent` names the subagent otherwise) means Claude is on a
      // turn, whatever its title last said, and however the turn began: not every one sends UserPromptSubmit.
      // A subagent's tool says so only where nothing else can, since one in the background runs while Claude rests.
      if (!ev.agent || r.idle === undefined || (r.agent === 'needs' && !r.idle)) r.agent = 'working'
      clear()
      break
    case 'Notification': {
      const type = String(ev.type ?? '')
      const m = String(ev.message ?? '')
      if (type === 'permission_prompt' || (!type && /permission/i.test(m))) { r.agent = 'needs'; raise(sid, 'input', m || tr('Needs your permission'), ev.at, { by: ev.agent }) }
      else if (type === 'elicitation_dialog') { r.agent = 'needs'; raise(sid, 'question', m || tr('Has a question for you'), ev.at, { by: ev.agent }) }
      else if (type === 'idle_prompt' || /waiting for your input/i.test(m)) { if (r.agent !== 'needs') r.agent = 'ready' }
      break
    }
    case 'Stop':
      if (r.pendingName) setTimeout(() => tellClaudeName(sid), 500)
      if (r.pendingModel) setTimeout(() => switchModel(sid), 500)
      r.agent = 'ready'
      clear()
      finished(sid)
      break
    case 'SessionEnd':
      r.agent = 'unknown'
      r.idle = undefined
      break
  }
  // A busy agent sends an event or two for every tool it runs, and most change nothing that shows.
  if (tasks || look(sid) !== was) { invalidate('sidebar', 'headers'); syncBadge() }
}

// What the hooks and the title leave out, Claude's screen shows. While it works it draws every second (its
// spinner, the clock and the token count beside it); at rest it draws what you type and little else. So a
// screen that keeps moving with nobody at it is Claude at work: after a compaction, or on a turn it began by
// itself (a background task that ended, a teammate's message), which sends no hook until its first tool is
// done. And one that falls still after moving is Claude waiting: for a permission it has yet to send word
// of, or after an Esc that left its title where it was.
const MOVING = 3000, STILL = 8000
const pulses = new Map<string, { at: number; from: number; still: number; beats: boolean; was: AgentState }>()
function pulse(): void {
  const now = performance.now()
  let changed = false
  for (const [sid, t] of terms) {
    const s = sess(sid), r = rt(sid)
    if (s?.kind !== 'claude' || r.state !== 'live' || !t.live || isInstalling(sid)) { pulses.delete(sid); continue }
    let p = pulses.get(sid)
    if (!p) pulses.set(sid, (p = { at: now, from: now, still: 0, beats: false, was: r.agent }))
    // Stillness adds up look by look, 3 s a look at most: one that came late (the Mac slept, a hidden page's
    // timers slow down) saw no more than that.
    p.still = t.outAt > p.at ? 0 : p.still + Math.min(now - p.at, 3000)
    p.at = now
    const working = r.agent === 'working'
    // Moving counts from when the session last stopped working (its screen settles a moment later), and from
    // when nothing else explains it. A subagent in the background moves the screen too, and is counted as
    // work already; a question nobody has looked at stays, since what else of the session runs on may be all
    // that moves.
    if (!working && (p.was === 'working' || (r.attn && !r.attn.acked) || runningTasks(s).some(x => x.kind === 'agent'))) p.from = now
    const moving = now - t.selfAt < PAUSE && t.selfAt - Math.max(t.selfFrom, p.from) >= MOVING
    if (!working && moving) {
      if (r.attn && r.attn.kind !== 'failed') r.attn = undefined
      r.agent = 'working'
      changed = true
    } else if (working && !moving && p.beats && p.still >= STILL) {
      // Only a screen seen moving says something by falling still.
      r.agent = 'ready'
      finished(sid)
      changed = true
    } else if (r.agent === 'needs' && p.still >= MOVING && typeof promptText(t) === 'string') {
      // Its prompt is free again, so nothing is asked any more: a no, or a question left, is all the replay of a
      // session it ended in tells.
      r.agent = 'ready'
      if (r.attn?.kind !== 'failed') r.attn = undefined
      changed = true
    }
    p.beats = r.agent === 'working' && (moving || p.beats)
    p.was = r.agent
  }
  if (changed) { invalidate('sidebar', 'headers'); syncBadge() }
}
setInterval(pulse, 1000)

/** A program that runs with no session, and what to do once it is over. */
const ends = new Map<string, (code: number) => void>()
/** Runs a program with no session of its own, which may ask Still for a connector as a session does. Its exit code: 124 if it
 *  took too long. `wanted` says whether it still is, once it has started. */
export async function runAlone(id: string, argv: string[], cwd: string, extra: Record<string, string>, limit: number, wanted: () => boolean): Promise<number> {
  alone.add(id)
  try {
    const over = new Promise<number>(done => ends.set(id, done))
    await rpc('run.spawn', { id, cwd, argv, cols: 100, rows: 30, env: 'full', extra, asks: true })
    if (!await rpc<boolean>('run.attach', { id })) void native.closed(id)
    if (!wanted()) void rpc('run.signal', { id, sig: 9 }).catch(() => {})
    let late = 0
    const code = await Promise.race([over, new Promise<number>(done => { late = window.setTimeout(() => done(124), limit) })])
    clearTimeout(late)
    if (code === 124) await rpc('run.signal', { id, sig: 9 }).catch(() => {})
    return code
  } finally {
    alone.delete(id)
    ends.delete(id)
    void rpc('run.delete', { ids: [id] }).catch(() => {})
  }
}

native.info = (id, json) => {
  const sid = runToSid.get(id)
  if (!sid) return
  let info: RunInfo
  try { info = JSON.parse(json) } catch { return }
  const s = sess(sid)
  const rec = s?.runs.find(r => r.id === id)
  if (rec) rec.child = info.child
  if (s) void helpersOf(s)
  rt(sid).state = 'live'
  terms.get(sid)?.onInfo(info)
  invalidate('sidebar', 'headers')
  syncBadge()
}
native.replay = (id, data, cut, since) => { const sid = runToSid.get(id); if (sid) void terms.get(sid)?.onReplay(b64(data), cut, since) }
native.d = (id, data) => { const sid = runToSid.get(id); if (sid) terms.get(sid)?.data(b64(data)) }
native.ev = (id, json) => {
  const sid = runToSid.get(id)
  if (!sid && !ends.has(id)) return
  let ev: any
  try { ev = JSON.parse(json) } catch { return }
  if (!sid) { if (ev?.event === 'Ask') asked?.('', id, ev); return }
  if (ev?.event === 'Ask' || ev?.event === 'AskGone') { if (!sess(sid)?.host) asked?.(sid, id, ev); return }
  try { onEvent(sid, ev) } catch { /* malformed event */ }
}
native.exit = (id, s) => {
  const sid = runToSid.get(id)
  if (!sid) { const [code, sig] = s.split(' ').map(Number); ends.get(id)?.(sig ? 128 + sig : code); return }
  const [code, sig] = s.split(' ').map(Number)
  finishRun(sid, id, { code, sig, ended: Date.now() })
}
native.closed = async (id, why) => {
  if (ends.has(id)) { const st = (await rpc<any>('run.status', { ids: [id] }).catch(() => null))?.[id]; ends.get(id)?.(st?.s === 'exited' ? (st.sig ? 128 + st.sig : st.code) : 1); return }
  const sid = runToSid.get(id)
  const s = sid && sess(sid)
  const rec = s && s.runs.find(r => r.id === id)
  if (!sid || !s || !rec || rec.ended) return
  // The server is out of reach, or the session is no longer yours to watch. It runs on, and is back when you are.
  if (why === 'offline' || why === 'denied') { unreachable(sid); return }
  const st = (await rpc<any>('run.status', { ids: [id], ...at(s) }).catch(() => null))?.[id]
  if (s.host && !st) { unreachable(sid); return }
  if (st?.s === 'live') {
    // Our connection dropped but the worker is fine: reconnect.
    const t = termFor(sid), after = t.after(id)
    t.attach(id, false)
    await rpc('run.attach', { id, after, ...at(s) }).catch(() => unreachable(sid))
  } else if (st?.s === 'exited') finishRun(sid, id, { code: st.code, sig: st.sig, ended: st.ended })
  else finishRun(sid, id, { ended: Date.now(), lost: true })
}
/** A session on a server that can't be reached now. */
function unreachable(sid: string): void {
  const r = rt(sid)
  terms.get(sid)?.onSynced?.()
  if (r.state === 'unreachable') return
  r.state = 'unreachable'
  r.agent = 'unknown'
  terms.get(sid)?.away(whyAway(sess(sid)!.host!))
  invalidate('sidebar', 'headers')
  syncBadge()
}
/** Says it anew over those terminals, once more is known of why. */
export function sayAway(): void {
  for (const [sid, t] of terms) { const s = sess(sid); if (s?.host && rt(sid).state === 'unreachable') t.away(whyAway(s.host)) }
}

native.size = (id, cols, rows) => { const sid = runToSid.get(id); if (sid) terms.get(sid)?.sized(cols, rows) }

native.focus = on => {
  windowFocused = on
  if (on) {
    seeVisible()
    invalidate('changes')
    void refreshUsage()
  }
}
// Claude Code's reading may change at any minute. Codex's changes when one of its turns ends, which is read then,
// and finding it means going through every conversation Codex has kept: not once a minute.
setInterval(() => { if (!document.hidden) void refreshUsage(false, false) }, 60_000)
native.open = sid => { if (sess(sid)) openView({ t: 's', sid }) }

// ------------------------------------------------------------ startup reconciliation

/** Reattaches runs that are still alive, and brings back the sessions that closing Still stopped. Dead runs show
 *  their saved output. */
export async function reconcile(): Promise<void> {
  void refreshUsage()
  const all = Object.values(ws.sessions)
  // What is on a server waits for its connection (`settle` again, from connect.ts).
  for (const s of all) if (s.host) { for (const rec of s.runs) runToSid.set(rec.id, s.id); const rec = lastRun(s); rt(s.id).state = !rec ? 'none' : !rec.ended ? 'unreachable' : rec.lost ? 'lost' : 'exited' }
  const local = all.filter(s => !s.host)
  // Closing Still ends what runs on this computer, without the page hearing of it: a run that isn't marked ended
  // was on then, or when the computer went down.
  const on = local.filter(s => { const rec = lastRun(s); return !!rec && !rec.ended && !rec.userStop && (!s.run || goesOn(s)) })
  await settle(local)
  prune(local) // what sessions that are never started again have gathered
  for (const s of on) {
    const rec = lastRun(s)
    // A command that had finished by itself is not run again: closing Still cuts one off, which it ends by a signal.
    if (s.kind === 'process' && rec?.code === 0 && !rec.sig) continue
    if (!isLive(s.id) && rec?.ended) await bringBack(s)
  }
}

/** Starts a session again: an agent in its conversation, a shell or a process anew under its old output. An
 *  agent that was cut off in the middle of a turn is told to go on, or to ask again what it had asked. */
async function bringBack(s: Session): Promise<void> {
  const rec = lastRun(s)
  if (rec?.busy) rt(s.id).say = rec.busy === 'asking' ? 'Still was closed while you were waiting for my answer. Ask me again.' : 'Continue where you left off.'
  if (isAgent(s.kind)) historyShown.add(s.id) // it draws its conversation itself
  else { historyShown.delete(s.id); ensureHistory(s.id) }
  try {
    if (!isAgent(s.kind)) await start(s.id)
    else if (s.bg && rec?.mode === 'bg') await start(s.id, 'bg')
    // One that never had a prompt has nothing to resume.
    else if (s.claudeId && !await hasTranscript(s)) await (s.kind !== 'claude' ? newConversation(s.id) : start(s.id, 'new'))
    else await resume(s.id, true, true)
  } catch (e) { console.error(e) } // one that can't start doesn't hold up the rest
  rt(s.id).say = undefined // not for a later start by hand
  if (lastRun(s) === rec) { historyShown.delete(s.id); ensureHistory(s.id) } // nothing started: what it printed, and its card
}

/** Which live runs are streamed into their terminals. A computer streams them all; a phone only what it shows
 *  or answers for (mobile/web), since every stream costs it data. */
let streams: (s: Session) => boolean = () => true
export function setStreams(f: (s: Session) => boolean): void { streams = f }

/** Streams a session's live run into its terminal, unless it does already. */
export function follow(sid: string): void {
  const s = sess(sid), rec = s && lastRun(s)
  if (!s || !rec || rec.ended) return
  const r = rt(sid), t = termFor(sid)
  // Attached already, or being started here. One that its app elsewhere was asked to start is that app's run.
  if (isLive(sid) && ((r.state === 'starting' && !s.appsOwn) || (t.run === rec.id && t.live))) return
  r.state = 'starting'
  if (r.setup === 'missing') { r.setup = undefined; t.front?.paint() } // it is there now: someone started it
  if (s.untold && rec.titled) r.pendingName = s.name // or its title would bring the old name back
  const after = t.after(rec.id)
  t.attach(rec.id, false)
  rpc('run.attach', { id: rec.id, host: s.host, after }).then(ok => { if (!ok) native.closed(rec.id) }, () => native.closed(rec.id, s.host ? 'offline' : undefined))
}

/** On a slow line everything at once is nothing for a long time. So the terminals of a server that have only missed some
 *  output are attached at once, and the others one after another, first what shows. */
async function inTurn(list: Session[]): Promise<void> {
  const rest: Session[] = []
  for (const s of list) {
    const r = rt(s.id)
    if (r.state === 'starting' || terms.get(s.id)?.after(lastRun(s)!.id)) follow(s.id)
    else { rest.push(s); r.state = 'live' }
  }
  while (rest.length) {
    const [s] = rest.splice(Math.max(0, rest.findIndex(s => terms.get(s.id)?.mounted)), 1)
    if (sess(s.id) !== s || lastRun(s)?.ended) continue // gone while it waited
    const t = termFor(s.id)
    if (t.live) continue
    await new Promise<void>(done => { t.onSynced = done; setTimeout(done, 15_000); follow(s.id) })
    t.onSynced = undefined
  }
}

/** Brings sessions in line with their runs, on this Mac or on one server: a run that is alive is attached,
 *  unless it is already, and one that has ended is marked so. */
export async function settle(list: Session[], host?: string): Promise<void> {
  const pending: string[] = []
  for (const s of list) {
    for (const rec of s.runs) runToSid.set(rec.id, s.id)
    const rec = lastRun(s)
    if (rec && !rec.ended) pending.push(rec.id)
  }
  const later: Session[] = []
  const st = pending.length ? await rpc<Record<string, any>>('run.status', { ids: pending, host }).catch(() => ({} as Record<string, any>)) : {}
  for (const s of list) {
    if (sess(s.id) !== s) continue
    const rec = lastRun(s)
    if (!rec) continue
    const r = rt(s.id)
    if (rec.ended) {
      if (!isLive(s.id)) r.state = rec.lost ? 'lost' : 'exited'
      continue
    }
    const x = st[rec.id]
    if (x?.s === 'live') {
      if (streams(s)) { if (host) later.push(s); else follow(s.id) }
      else if (!isLive(s.id)) r.state = 'live'
    } else if (x?.s === 'exited') {
      finishRun(s.id, rec.id, { code: x.code, sig: x.sig, ended: x.ended }, !host || !mine(s))
    } else if (x && !(host && x.s === 'none')) { // a server says none of a run that isn't yours to watch
      r.state = 'lost'
      finishRun(s.id, rec.id, { ended: Date.now(), lost: true }, true)
    } else {
      r.state = 'unreachable'
    }
  }
  void inTurn(later)
  invalidate('sidebar', 'headers', 'canvas')
  syncBadge()
}

/** Called when a session's terminal is first shown: dead sessions replay their saved output. */
const historyShown = new Set<string>()
/** Saved output still being played. A new run waits for it, or the old output would land over the new. */
const histories = new Map<string, Promise<void>>()
export function ensureHistory(sid: string): void {
  if (historyShown.has(sid)) return
  const s = sess(sid)
  if (!s) return
  const rec = lastRun(s)
  if (!rec || !rec.ended || isLive(sid)) { if (rec) historyShown.add(sid); return }
  if (s.host && !online.has(s.host)) return // its output is on the server: read when that answers
  // About to run again (`wake`): megabytes of a long session's old output would be read and played only for the
  // agent to draw over them, and its start would wait for that.
  if (waking.has(sid) && isAgent(s.kind)) return
  historyShown.add(sid)
  const t = termFor(sid)
  const shown = t.showHistory(rec.id).then(found => {
    histories.delete(sid)
    if (isLive(sid)) return // started again meanwhile
    // Its server went away before it answered: the output is read when it is back.
    if (!found && s.host && !online.has(s.host)) { historyShown.delete(sid); return }
    if (!found && !rec.error) t.writeNote(tr('No saved output'))
    renderEnd(sid)
  })
  histories.set(sid, shown)
}

export { runToSid }
