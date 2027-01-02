// Workspace model (persisted) and runtime state (not persisted).

import { boot, mobile, native, rpc, send, pc } from './bridge'
import { toast } from './ui'
import { type Lang, speak } from './lang'
import type { Auto, Dir } from './auto'
import { tr } from './words'

export type Agent = 'claude' | 'codex' | 'agy'
export type Kind = Agent | 'shell' | 'process'
/** Claude, Codex and Antigravity (`agy`): sessions with a conversation, a working state and a name of their own. */
export const isAgent = (k: Kind | undefined): boolean => k === 'claude' || k === 'codex' || k === 'agy'
export const agentName = (k: Kind): string => (k === 'codex' ? 'Codex' : k === 'agy' ? 'Antigravity' : 'Claude')
export type Side = 'left' | 'right' | 'top' | 'bottom'

/** `host` names the server a folder is on (Still Connect). Unset, it is on this Mac. */
export interface Root { id: string; path: string; name: string; host?: string; git?: { top: string; branch?: string; worktree?: boolean } | null }
export interface Project {
  id: string; name: string; roots: Root[]; canvas: string; sessions: string[]; open: boolean
  /** A project that lives on a server a team shares: the server, and its id there. Everyone with an account
   *  there has it. */
  shared?: { host: string; id: string; /** For one of this computer's own: the name last agreed with its server. */ name?: string }
  /** A shared project that is this computer's own: its server runs here, its folders and its sessions are
   *  local, and only what others start there lives on the server. */
  own?: boolean
  /** A shared one that is kept from everyone but the owner, for now. */
  paused?: boolean
  /** No workspace but a connector (connectors.ts): the name of its folder, and when it last did what it is for. The
   *  lists of workspaces leave it out. */
  connector?: { id: string; /** What its folder was called before, the first first. */ was?: string[]; /** What it is being renamed to just now. */ to?: string; ok?: number; /** As its person calls it, and the icon they chose: what it says of itself comes after. */ name?: string; icon?: string; /** Its instructions, as in its folder. */ instructions?: string; /** What its person lets sessions do with it unasked: an account and a word, with what that did when they allowed it. */ always?: Record<string, string> }
  /** No workspace but an automation (autos.ts). */
  auto?: AutoState
  /** No workspace but where the sessions are that use connectors (connectors.ts), all in one folder. */
  chats?: boolean
  /** No workspace but where the conversations of another computer's automations are (`Automation.host`). */
  autos?: boolean
}
/** A server this Mac has joined. `id` is its key's pin, `rev` the number of the last change of its state seen here.
 *  Switched `off` (Settings › Connect), Still holds no connection to it and shows nothing of its projects. */
/** A file in a folder that an automation watches, and what became of it. */
export interface Seen { path: string; how: 'new' | 'changed' | 'gone' }
/** Once that an automation ran, or is about to. */
export interface AutoRun {
  id: string; at: number; by: 'time' | 'files' | 'hand' | 'test'; words?: string
  /** The files it is for, by their path in the watched folder. Gone once it is over. */
  files?: Seen[]
  stage: 'waiting' | 'check' | 'running' | 'over'
  began?: number; ended?: number; /** How long its agent worked, not counting what it waited for its person. */ spent?: number
  outcome?: 'done' | 'nothing' | 'failed' | 'stopped'; summary?: string; sid?: string
  /** What it was started with, which holds for it whatever its files say later: what it may do, the folders it works with as
   *  they really are, and the fingerprint of it all. Gone once it is over. */
  as?: { about: Auto; dirs: Dir[]; print: string }
  /** Its check, by its id at the worker. */
  worker?: string
  /** Since when it may have changed something somewhere: a connector was asked for more than to look. */
  acted?: number
  /** What the automation remembered before it is to be put back yet. */
  undo?: boolean
  /** Another one ran at the same time, so what is remembered isn't this one's alone, and is never put back. */
  beside?: boolean
}
/** What Still keeps of an automation, out of reach of the agents that work in its folder. */
export interface AutoState {
  /** The name of its folder. */
  id: string
  on?: boolean
  /** The fingerprint of the files that were agreed to. */
  agreed?: string
  /** Its time was last looked after then. */
  from?: number
  runs: AutoRun[]
  /** The conversation with its agent, which sets it up, looks it over and changes it. */
  editor?: string
  agent?: 'claude' | 'codex'; model?: string; effort?: string
  /** If a run is still going when it is time again, that time is left out, unless one more is to wait, or to run beside it. */
  meet?: 'wait' | 'together'
  /** If its time passed while Still was closed or the computer slept, that is left out, unless it is to run once for it. */
  missed?: 'once'
  /** Why Still turned it off for now, in English (`hear`), and the failures in a row that lead to that. */
  paused?: string; failed?: number[]
  /** Why the folder it watches can't be looked into just now, and the files of a run that failed, which the next one gets. */
  lost?: 'gone' | 'denied'; owed?: Seen[]
}
export interface Host {
  id: string; name: string; addrs: string[]; device: string; person: string; os?: string; version?: string; rev?: number; off?: boolean
  people?: Record<string, { name: string; email?: string; avatar?: string; admin?: boolean }>
  /** The newest message read about each session (talk.ts), and under "*" what counts as read about all of them. */
  read?: Record<string, number>
  /** It runs on this computer and shows this app's sessions. */
  self?: boolean
  /** A computer of your Still Cloud account, reached through it: `id` is what Still Cloud calls the computer,
   *  there are no addresses, and `pin` is the key its server showed when last reached. */
  cloud?: boolean; pin?: string
  /** Its server passes on to the app there what you ask for its own sessions (`session.ask`). */
  asks?: boolean
  /** It tells of the automations there, to the person whose computer it is (`auto.list`, `auto.ask`). */
  autos?: boolean
}
export interface RunRec {
  id: string; started: number; ended?: number; code?: number; sig?: number; lost?: boolean
  child?: number; userStop?: boolean; error?: string; mode?: string
  /** The agent was in the middle of a turn when last heard of: working, or waiting for your answer. */
  busy?: 'working' | 'asking'
  /** The agent's terminal title carries the session name: Claude started with --name, or any Codex or Antigravity. */
  titled?: boolean
  /** Claude started in a dark theme. It keeps drawing in it until it restarts. */
  dark?: boolean
}
export interface Session {
  /** One that uses connectors: those it has used so far (`keyOf`), so that it is known what it may carry elsewhere. */
  read?: string[]
  /** `claudeId` is the agent's conversation: Claude's session id, or Codex's thread or Antigravity's
   *  conversation once it reports one. */
  id: string; project: string; root: string; kind: Kind; name: string; cwd: string; created: number
  command?: string; claudeId?: string; claudeIds?: string[]; bg?: string; runs: RunRec[]
  pinned?: boolean; named?: boolean
  /** Its agent hasn't been told the name chosen here, and goes by the one before. */
  untold?: boolean
  /** The model and effort chosen for this session. Unset follows Settings. */
  model?: string; effort?: string
  /** A color theme of its own. Unset follows the app's. */
  theme?: string
  /** Never calls for you: no glow, no dot, no notification, and it stays out of the count of sessions that need you. */
  muted?: boolean
  /** Background shells and subagents Claude started during the current run. */
  tasks?: BgTask[]; tasksOpen?: boolean
  /** On a server: which, who started it there, and the number of its last change. */
  host?: string; owner?: string; rev?: number
  /** On a server, one that the Still app on that computer keeps: it shows here, and is run there. */
  appsOwn?: boolean
  /** Whether it shows here as its terminal, or as text of one's own (reader.ts). Unset, as `asText` says. */
  asTerminal?: boolean
  /** A run of an automation, by its id: what it may do is what was agreed to for that. */
  run?: string
  /** One that another agent had Still start (crew.ts): that one's session, and by which question of its. */
  parent?: string; made?: string
  /** It stays when it is done: the other agent was asked for that, or its person has opened it, which makes it theirs,
   *  or has said so either way (Stay When Done in its menu). */
  keep?: boolean; opened?: boolean; stays?: boolean
  /** The one that had it started has its answer. */
  over?: boolean
}
export interface BgTask {
  id: string; kind: 'shell' | 'agent'; label: string; detail?: string; out?: string; note?: string
  state: 'running' | 'done' | 'stopped'; started: number; ended?: number
  /** The other agent it is (below.ts), and the task it runs under, if not the session itself. */
  by?: Agent; up?: string
  /** The conversation of that other agent, once it is known (`procs.talk`). */
  talk?: string
  /** The command of the shell it was started in. */
  shell?: string
}
export type View =
  | { t: 's'; sid: string }
  | { t: 'f'; root: string; path: string; pre?: boolean; name?: string; chat?: true | Agent; of?: string; /** An automation's page, by the name of its folder. */ auto?: string; /** What it was opened to follow while that ran: the session, and the task's id there. */ task?: [string, string] } // `of` is the session on another computer it belongs to; a subagent's conversation: `true` for Claude's by its file, any other, and one of another agent, by its id
  /** A diff: of what is staged, unstaged or untracked, or (`kind` a commit's hash) of what that commit changed. */
  | { t: 'd'; root: string; path: string; kind: string; pre?: boolean }
export interface Group { t: 'g'; id: string; tabs: View[]; active: number }
export interface Split { t: 'split'; dir: 'row' | 'col'; kids: Node[]; sizes: number[] }
export type Node = Group | Split
export interface Canvas {
  id: string; name: string; project: string | null; tree: Node; focus: string
  lastRoot?: string | null
  /** The tiles view: the project's agent sessions tiled as windows, and the one in front. */
  grid?: boolean; gridFocus?: string
  /** Files and diffs opened in the tiles view: windows on the board beside the sessions'. Layout, order and
   *  selection name them by their view key. */
  gridViews?: Exclude<View, { t: 's' }>[]
  /** Window size in that view (medium when unset), and the windows' order. */
  gridSize?: 's' | 'l'; gridOrder?: string[]
  /** The custom layout, once a window has been resized by hand: each window as [columns, rows, column, row] on
   *  a fine grid that stretches with the board (`by`), and the [columns, rows] of a window with no place yet. */
  gridCustom?: { def: number[]; by: Record<string, number[]>; /** The grid's columns when it was saved. */ n?: number; /** Back to front: the windows last selected. */ z?: string[] }
}
export interface ExplorerState { open: string[]; sel?: string; sub?: string; scroll?: number }
export interface Settings {
  /** The agent that builds connectors, once one was chosen. */
  connectorAgent?: Agent
  /** The language Still speaks. Unset follows the system. */
  language?: Lang
  theme: string; fontSize: number; fontFamily: string; lineHeight: number
  /** On a phone: open an agent on its terminal rather than its conversation. */
  phoneTerminal?: boolean
  /** On a phone's browser: that Still can go on the Home Screen has been put away. */
  noInstall?: boolean
  optionMeta: boolean; claudeHooks: boolean; notifications: boolean; minContrast: number
  /** Off: with notifications on, none for a usage limit that is used up. */
  limitNotes?: boolean
  showHidden: boolean; showIgnored: boolean; editor: string; keys: Record<string, string>
  claudeArgs: string; claudeTheme?: boolean; codexArgs: string; agyArgs: string
  /** The model and effort new sessions start with. Empty leaves the choice to the agent. */
  claudeModel?: string; codexModel?: string; claudeEffort?: string; codexEffort?: string; agyModel?: string; agyEffort?: string
  /** Pieces turned off in Settings: the sidebar's `usage.<agent>.session`, `usage.<agent>.week`, `git.changes`
   *  (the count of uncommitted files) and `session.icons` (what each session is, before its name), and the
   *  toolbar's `btn.awake`. */
  hide?: string[]
  /** Off: Still doesn't update by itself, nor look for new versions. */
  updates?: false
  /** Off: this copy doesn't tell Still Cloud that it is in use (here.ts). */
  counted?: false
  /** What a session shows as until it is switched itself. Unset, an agent is its conversation, and a shell or a process
   *  its terminal. */
  agentView?: 'terminal'; shellView?: 'text'
  /** How fine the grid is that windows snap to in a custom layout. Unset is medium. */
  snap?: 'fine' | 'coarse'
  /** Windows meet on the dots, with no room around them, unless this is off. */
  glued?: boolean
  /** Which side a tile and a session's row have their close button on. Unset is the right. */
  closeSide?: 'left'
  /** Agents may have Still start others, unless it is false. */
  crew?: false
  /** What becomes of one that is done. Unset: it is closed, unless its person has opened it. */
  crewDone?: 'close' | 'keep'
  /** How the Sessions list shows workspaces. Unset, a list under headings; `cards`, each in a card of its own. */
  projects?: 'cards'
  /** How the sidebar shows usage limits. Unset, each as a row with its bar; `compact`, an agent's as a ring and percentages. */
  usageView?: 'compact'
  /** Off: the click that brings Still forward on a Mac doesn't also move the keyboard to the terminal it fell on. */
  clickFocus?: boolean
  /** Keep Awake: the Mac isn't let to sleep by itself, while an agent works or (`always`) for as long as Still is open.
   *  With the lid open the display may still turn off and lock, unless `awakeDisplay` keeps it on too. Closing
   *  the lid puts the Mac to sleep, unless `awakeLid` keeps it running (macOS allows that on power only). */
  awake?: boolean; awakeWhen?: 'always'; awakeDisplay?: boolean; awakeLid?: boolean
  /** Spotlight (ask.ts): off, it only searches; `tab`, it takes nothing for a question by itself. The agent that answers,
   *  its model and effort, and in a browser or on a phone which computer it runs on. */
  ask?: false; askWhen?: 'tab'; askAgent?: 'claude' | 'codex'; askModel?: string; askEffort?: string; askHost?: string
}
/** Claude's rate limits as its status line last reported them: percent used and when each resets (ms). */
export interface UsageWindow { pct: number; resets: number }
/** Extra usage, paid for past a limit: what this month's came to, and the monthly cap if one is set. */
export interface ExtraUsage { used: number; limit?: number; pct?: number; currency: string }
/** `fell` is when use was last seen to go back within a window: a limit reset was used. */
export interface Usage { at: number; session?: UsageWindow; week?: UsageWindow; extra?: ExtraUsage; fell?: number }
/** Antigravity's limits: one pair for Google's models, one for the other makers' (`agy.ts`). A window nothing was
 *  used of has no time to reset at: 0. */
export interface AgyLimits { gemini?: Pick<Usage, 'session' | 'week'>; other?: Pick<Usage, 'session' | 'week'> }
export interface AgyUsage extends AgyLimits { at: number }
/** A limit reset the account holds: what it is called, how many uses are left and until when (ms). `whole`: it
 *  clears the week, not one model's own limit; `used` is how much of what it clears was in use when it was listed. */
export interface LimitReset { name: string; left: number; until?: number; usable?: boolean; whole?: boolean; used?: number }
/** An agent's limit resets as last seen, and when that was, the one it uses next first. `counted`: Still has
 *  taken one off since, because use went back. */
export interface Resets { at: number; list: LimitReset[]; counted?: boolean }
/** One weekly window's readings, as [time, percent]: all models, and the model with its own limit. */
export interface UsageLog { resets: number; all: [number, number][]; model?: [number, number][]; name?: string }

/** What Spotlight was asked and what became of it (ask.ts): a chat is what was asked in one go. A step is one thing it
 *  did, or wants to do: `wait` for a yes, `left` when that was a no. */
export interface AskStep { tool: string; args: Record<string, unknown>; says: string; state: 'run' | 'wait' | 'done' | 'failed' | 'left'; why?: string; show?: 'usage' }
export interface AskTurn { q: string; at: number; say?: string; steps: AskStep[]; error?: string; /** It is over. */ done?: boolean }
export interface AskChat { id: string; title: string; at: number; turns: AskTurn[]; /** Its answer hasn't been looked at. */ news?: boolean; /** What others wrote has been in it, for good: turns go, this stays. */ read?: boolean }

export interface Workspace {
  v: 1
  /** Spotlight's chats, the newest last. */
  asks?: AskChat[]
  /** Whether this computer's system is in dark mode, for a phone that follows its colors. */
  dark?: boolean
  usage?: Usage
  usageLog?: UsageLog
  /** The newest version a Claude session reported for each model alias, such as opus: 5.6. */
  versions?: Record<string, string>
  /** The effort Claude reported for a model (by full name) when it was given none: its default there. */
  efforts?: Record<string, string>
  /** Codex's limits, as its latest conversation recorded them, or as Codex last answered. */
  codexUsage?: Usage
  /** The limit resets each agent's account holds, as last seen. Claude Code saves its own only now and then. */
  resets?: Partial<Record<Agent, Resets>>
  /** Codex's weekly readings, for its burn-up chart. */
  codexUsageLog?: UsageLog
  /** Antigravity's limits as it last gave them, and the weekly readings of each group for their charts. */
  agyUsage?: AgyUsage; agyUsageLog?: UsageLog; agyOtherLog?: UsageLog
  /** The limits that were said to be used up, each by when its window resets, so each is said once. */
  limitsTold?: Record<string, number>
  /** The models Antigravity last listed, and what it ran on when it was given none. */
  agyModels?: { at: number; list: { id: string; name: string; efforts?: string[] }[] }
  agyOwn?: { model: string; effort?: string }
  projects: Project[]
  sessions: Record<string, Session>
  /** The servers this Mac has joined, by id. */
  hosts?: Record<string, Host>
  /** What this computer's person named it. Once it is linked to Still Cloud, the name there is what shows. */
  computer?: string
  canvases: Record<string, Canvas>
  active: string | null
  /** The chat panel's width, once it has been dragged. */
  talkWidth?: number
  /** `folded` are the computers folded in the Sessions list: a server's id, or '' for this one. */
  sidebar: { w: number; hidden: boolean; mode: 'sessions' | 'files' | 'changes'; folded?: string[] }
  explorer: Record<string, ExplorerState>
  settings: Settings
  hiddenRecent: string[]
  /** The version Still last restarted for. One that is still newer at the next launch couldn't be put in place. */
  tried?: string
  /** The version that ran here last. A newer one at a launch is an update that went in meanwhile, which is then said. */
  ran?: string
  /** The random id this copy goes by when it says that it is in use (here.ts). It never leaves with an export. */
  install?: string
}

export const defaultSettings: Settings = {
  theme: 'system', fontSize: 13, fontFamily: '', lineHeight: 1.45, optionMeta: true, claudeHooks: true, notifications: true,
  minContrast: 1, showHidden: true, showIgnored: false, editor: '', keys: {}, claudeArgs: '', claudeTheme: true, codexArgs: '', agyArgs: '',
  glued: true,
}

function fresh(): Workspace {
  return {
    v: 1, projects: [], sessions: {}, canvases: {}, active: null,
    sidebar: { w: 264, hidden: false, mode: 'sessions' }, explorer: {}, settings: { ...defaultSettings }, hiddenRecent: [],
  }
}

const USAGE_ROWS = ['usage.claude.session', 'usage.claude.week', 'usage.codex.session', 'usage.codex.week', 'usage.agy.session', 'usage.agy.week']

/** A workspace was saved and couldn't be taken: it is damaged, or a newer Still wrote it. Still starts empty and
 *  leaves it as it is: nothing is saved over it until its user says so (`startOver`, asked in main.ts). A phone
 *  keeps only which servers it has joined, and starts over by itself. */
let untaken = false
export const unreadable = (): boolean => untaken
export function startOver(): void { untaken = false; save() }

function load(): Workspace {
  try {
    if (boot.ws) {
      const w = JSON.parse(boot.ws) as Workspace
      if (w && w.v === 1) {
        w.settings = { ...defaultSettings, ...w.settings, keys: { ...(w.settings?.keys ?? {}) } }
        // Usage limits once had a switch of their own. Off now means every row hidden.
        const old = w.settings as Settings & { claudeUsage?: boolean }
        if (old.claudeUsage === false) old.hide = [...new Set([...(old.hide ?? []), ...USAGE_ROWS])]
        delete old.claudeUsage
        // Sessions could be archived once. Those are ordinary ones again, to keep or to remove.
        for (const s of Object.values(w.sessions) as (Session & { archived?: number })[]) {
          const r = s.archived && s.runs.at(-1)
          if (r && !r.ended) r.ended = s.archived // or it would be started again
          delete s.archived
        }
        w.explorer ??= {}
        w.hiddenRecent ??= []
        return w
      }
    }
  } catch (e) {
    console.error('workspace unreadable', e)
  }
  untaken = !!boot.ws && !mobile
  return fresh()
}

export const ws: Workspace = load()
speak(ws.settings.language) // before anything says anything

export const shown = (key: string): boolean => !ws.settings.hide?.includes(key)
/** Whether any of an agent's limits show in the sidebar. With none, Still doesn't read them. */
export const usageOn = (who: Agent): boolean => shown(`usage.${who}.session`) || shown(`usage.${who}.week`)
export function setShown(key: string, on: boolean): void {
  const rest = (ws.settings.hide ?? []).filter(k => k !== key)
  ws.settings.hide = on ? rest : [...rest, key]
}

// ------------------------------------------------------------ ids

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
export function uid(n = 12): string {
  const b = crypto.getRandomValues(new Uint8Array(n))
  let s = ''
  for (const x of b) s += alphabet[x % 36]
  return /^[a-z]/.test(s) ? s : 'r' + s.slice(1)
}
export const uuid = (): string => crypto.randomUUID()

// ------------------------------------------------------------ persistence

/** Called on every save: what changed may be someone else's to hear of. */
export const onSave: (() => void)[] = []
let saveTimer = 0, unsaved = false
function write(): Promise<unknown> {
  clearTimeout(saveTimer)
  saveTimer = 0
  return rpc('ws.save', { json: JSON.stringify(ws) }).then(() => { unsaved = false }, e => {
    // It didn't reach the disk (a full one, say), so what changed is in memory only. That is said once, and the
    // save is tried again every few seconds until it lands: nothing else may change meanwhile to try it.
    if (!unsaved) toast(tr('Still couldn’t save your workspaces and layout: {why}', { why: String((e as Error)?.message ?? e) }), true)
    unsaved = true
    if (!saveTimer) saveTimer = window.setTimeout(write, 5000)
  })
}
/** Saves at once, and says whether it is on the disk now. */
export async function kept(): Promise<boolean> {
  for (const f of onSave) f()
  if (untaken) return false
  await write()
  return !unsaved
}
export function save(now = false): Promise<unknown> | void {
  for (const f of onSave) f()
  if (untaken) return now ? Promise.resolve() : undefined
  if (now) return write()
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(write, 250)
}
// A save that still waits is made at once when the page goes out of sight or away, since a phone or a browser may
// never come back from that, and when the app says it is about to close (`flush`).
native.flush = () => { if (saveTimer) void write() }
document.addEventListener('visibilitychange', () => { if (document.hidden) native.flush() })
window.addEventListener('pagehide', native.flush)

// ------------------------------------------------------------ lookups

export const proj = (id: string | null | undefined): Project | undefined => ws.projects.find(p => p.id === id)
export const sess = (id: string): Session | undefined => ws.sessions[id]
export function rootById(id: string | null | undefined): { root: Root; project: Project } | undefined {
  if (!id) return
  for (const p of ws.projects) for (const r of p.roots) if (r.id === id) return { root: r, project: p }
}
export const cv = (): Canvas | undefined => (ws.active ? ws.canvases[ws.active] : undefined)
/** Whether a project is out of sight: it lives on a server that is switched off. */
export const hidden = (p: Project | undefined): boolean => !!p?.shared && !p.own && !!ws.hosts?.[p.shared.host]?.off
/** A computer of the account whose server was joined by link as well: that connection is the one used, and shows. */
export const reachedTwice = (h: Host): boolean => !!h.cloud && !!h.pin && !!ws.hosts?.[h.pin] && !ws.hosts[h.pin].off
/** A computer whose projects show: this one (`host` is '') or a server that is on. */
/** Whether a project is what a person calls a workspace: no connector, no automation. */
export const isWorkspace = (p: Project): boolean => !p.connector && !p.auto && !p.autos && !p.chats
export interface Device { host: string; projects: Project[] }
/** The computers whose projects show, each with its projects: this one first, then the servers that are on, by name.
 *  A server that runs on this computer shows this app's own projects, and a computer reached twice shows once. */
export function devices(): Device[] {
  const hosts = ws.hosts ?? {}
  const vis = ws.projects.filter(p => isWorkspace(p) && !hidden(p))
  const where = (p: Project) => (p.shared && !p.own ? p.shared.host : '')
  const ids = new Set([...Object.values(hosts).filter(h => !h.off && !h.self && !reachedTwice(h)).map(h => h.id), ...vis.map(where).filter(Boolean)])
  const name = (id: string) => hosts[id]?.name ?? ''
  const there = [...ids].sort((a, b) => name(a).localeCompare(name(b)) || a.localeCompare(b)).map(host => ({ host, projects: vis.filter(p => where(p) === host) }))
  const here = vis.filter(p => !where(p))
  return boot.web && !here.length ? there : [{ host: '', projects: here }, ...there]
}
/** The projects that show, in the list's order: this Mac's, then those of each server that is on. */
export const visibleProjects = (): Project[] => (ws.hosts ? devices().flatMap(d => d.projects) : ws.projects.filter(isWorkspace))
/** The workspace that is opened at a folder, here or on another computer: a folder somebody named may be one. */
export const workspaceAt = (path: string, host?: string): Project | undefined => visibleProjects().find(p => p.roots.some(r => r.path === path && r.host === host))
/** The canvas to show when the one in front goes away. */
export const fallbackCanvas = (): string | null => visibleProjects()[0]?.canvas ?? Object.values(ws.canvases).find(c => !c.project)?.id ?? null
/** The servers that answer right now. */
export const online = new Set<string>()
/** Whether a folder is on this Mac: Finder and other apps can open what is in it. A browser has none. */
export const local = (rootId: string | null | undefined): boolean => !boot.web && !rootById(rootId)?.root.host
/** The server a folder is on, to send its file and Git requests there. Nothing for one on this Mac. */
export const hostOf = (rootId: string | null | undefined): string | undefined => rootById(rootId)?.root.host
/** Whether a session is yours to answer for: any on this Mac, and on a server those you started. */
export const mine = (s: Session | undefined): boolean => !!s && (!s.host || s.owner === ws.hosts?.[s.host]?.person)
/** Whether you are the owner of a server: the one who makes its accounts and projects. */
export const isAdmin = (host: string | undefined): boolean => {
  const h = host ? ws.hosts?.[host] : undefined
  return !!h?.people?.[h.person]?.admin
}
/** Whether a session can be started, renamed and removed from here: any but one that somebody else's Still app keeps on
 *  the server's computer. Stopping and typing into that one work like any other. Your own app there is asked to do it. */
export const canRun = (s: Session | undefined): boolean => !!s && (!s.appsOwn || (mine(s) && !!ws.hosts?.[s.host ?? '']?.asks))
/** A person of a server, by name. */
export const person = (host: string | undefined, id: string | undefined): string => (host && id && ws.hosts?.[host]?.people?.[id]?.name) || tr('Someone')
export const lastRun = (s: Session): RunRec | undefined => s.runs[s.runs.length - 1]

export function tildify(p: string): string {
  return p === boot.home ? '~' : p.startsWith(boot.home + '/') ? '~' + p.slice(boot.home.length) : p
}
export function basename(p: string): string {
  const i = p.replace(/\/+$/, '').lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}
export function dirname(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '' : p.slice(0, i)
}

// ------------------------------------------------------------ runtime state

export type RunState = 'none' | 'starting' | 'live' | 'exited' | 'lost' | 'unreachable'
export type AgentState = 'working' | 'needs' | 'ready' | 'unknown'
/** A session calls for its user. `use` is the tool call that asks (a question, a plan), `by` the subagent that
 *  wants a permission (none: the main conversation): what tells the answer from other work going on. */
export interface Attn { kind: 'input' | 'question' | 'failed'; since: number; msg: string; short?: string; acked?: boolean; use?: string; by?: string }
export interface Rt {
  state: RunState; agent: AgentState; attn?: Attn; unseen?: boolean; stopAt?: number; note?: string
  /** What to tell the agent as its conversation resumes, after closing Still cut it off. */
  say?: string
  /** What to tell a new agent as it starts for the first time. */
  first?: string
  /** A rename made in Still that the agent hasn't been told about yet. */
  pendingName?: string; idle?: boolean
  /** When it was told the name. */
  namedAt?: number
  /** Antigravity is starting and hasn't its tools yet: nothing else is typed for its person until then. */
  warming?: boolean
  /** A model or effort chosen in Still for a running agent: it waits for the agent to be idle, then restarts it. */
  pendingModel?: 'wait' | 'restart'
  /** The effort the agent's status line last reported for this run, and its model, by name. */
  effort?: string; model?: string
  /** Something started the current work: a prompt, Enter, a tool, a background task ending. */
  turn?: boolean
  /** The limits this run's status line last reported, to tell news from a figure said again. Empty for a run
   *  started here that has reported none yet; not set for one that was already going, whose first may be old. */
  limits?: string
  /** Something typed or pasted into its terminal hasn't been sent with Return. */
  draft?: boolean
  /** Antigravity's last word on where it is (OSC 7501), and since when. Unset until it has said something. */
  said?: { state: string; at: number }
  /** How many commands Antigravity says it left running, and what was found running below the agent (below.ts). */
  commands?: number; below?: BgTask[]
  /** Its agent isn't installed where it runs, or was installed from here a moment ago. */
  setup?: 'missing' | 'fresh'
}
const rts = new Map<string, Rt>()
export function rt(sid: string): Rt {
  let r = rts.get(sid)
  if (!r) rts.set(sid, (r = { state: 'none', agent: 'unknown' }))
  return r
}

export const isLive = (sid: string): boolean => {
  const s = rt(sid).state
  return s === 'live' || s === 'starting'
}

// ------------------------------------------------------------ invalidation

/** `presence` is who is where on a server: the lists that show faces repaint, and read nothing again. */
export type Topic = 'sidebar' | 'canvas' | 'headers' | 'toolbar' | 'explorer' | 'changes' | 'usage' | 'presence'
/** Checkouts an agent has just finished a turn in: their Git status is read again. */
export const touched = new Set<string>()
const listeners = new Map<Topic, Set<() => void>>()
const dirty = new Set<Topic>()
let raf = 0
export function on(t: Topic, f: () => void): void {
  let s = listeners.get(t)
  if (!s) listeners.set(t, (s = new Set()))
  s.add(f)
}
export function invalidate(...ts: Topic[]): void {
  for (const t of ts) dirty.add(t)
  if (!raf) raf = requestAnimationFrame(flush)
}
const after = new Set<() => void>()
/** Runs once the pending render has happened. Asked for again before that, the same function still runs once:
 *  a window out of sight renders nothing, for hours, while what happens goes on asking. */
export function afterRender(f: () => void): void {
  after.add(f)
  if (!raf) raf = requestAnimationFrame(flush)
}
function flush(): void {
  raf = 0
  const ts = [...dirty]
  dirty.clear()
  // One that throws doesn't take the rest of the frame with it.
  const run = (f: () => void) => { try { f() } catch (e) { console.error(e) } }
  for (const t of ts) listeners.get(t)?.forEach(run)
  syncSpin()
  const fs = [...after]
  after.clear()
  fs.forEach(run)
}

/**
 * Re-rendered rows and tabs get new icons. Every spark keeps one shared clock, so none restarts; a settling
 * spark plays the rest of its turn and ends at 360°, at the time its row carries in data-until.
 */
export function syncSpin(): void {
  for (const a of document.getAnimations()) {
    if (!(a instanceof CSSAnimation) || !a.animationName.startsWith('spark-')) continue
    const el = (a.effect as KeyframeEffect | null)?.target
    const until = Number(el?.closest('[data-until]')?.getAttribute('data-until'))
    const start = until ? until - (a.effect?.getTiming().duration as number) : 0
    if (a.startTime !== start) a.startTime = start
  }
}

// ------------------------------------------------------------ attention

export function attention(): { sid: string; a: Attn }[] {
  const out: { sid: string; a: Attn }[] = []
  // A teammate's session calls for them, not for you.
  for (const [sid, r] of rts) if (r.attn && !r.attn.acked && ws.sessions[sid] && !ws.sessions[sid].muted && mine(ws.sessions[sid])) out.push({ sid, a: r.attn })
  const rank = (a: Attn) => (a.kind === 'failed' ? 1 : 0)
  return out.sort((x, y) => rank(x.a) - rank(y.a) || x.a.since - y.a.since)
}

/** What a session has running behind it: the tasks it tells of, and what was found below it. */
export const runningTasks = (s: Session): BgTask[] => [...(s.tasks ?? []).filter(t => t.state === 'running'), ...(rt(s.id).below ?? [])]

/** The agents that this one had Still start. */
export const childrenOf = (sid: string): Session[] => Object.values(ws.sessions).filter(s => s.parent === sid)
/** Whether its person holds on to one of those: then no other agent ends it. */
export const heldChild = (s: Session): boolean => s.stays ?? (!!s.opened && ws.settings.crewDone !== 'close')
/** Whether one of those is left alone once it is done. */
export const keptChild = (s: Session): boolean => s.stays ?? (!!s.keep || ws.settings.crewDone === 'keep' || heldChild(s))
/** Sessions as a list shows them: each with those it had started right under it, and how deep they stand. */
export function nested(list: Session[]): [Session, number][] {
  const out: [Session, number][] = [], has = new Set(list.map(s => s.id))
  const add = (s: Session, deep: number) => { out.push([s, deep]); if (deep < 9) for (const c of list) if (c.parent === s.id) add(c, deep + 1) }
  for (const s of list) if (!s.parent || !has.has(s.parent)) add(s, 0)
  return out
}
/** Whether its agent is given the tools for that: not one that keeps to limits of its own, nor one that no app of its
 *  person's is there to answer. */
export const hasCrew = (s: Session): boolean => { const p = proj(s.project); return ws.settings.crew !== false && !s.host && !s.run && isAgent(s.kind) && !!p && isWorkspace(p) }

/** What runs in the session is the installer of its agent. */
export const isInstalling = (sid: string): boolean => { const s = sess(sid); return !!s && isLive(sid) && lastRun(s)?.mode === 'install' }

/** A live agent session is busy: on its own turn, or (Claude, Antigravity) with a subagent it started still
 *  running in the background. It isn't while it asks you something, whatever else of it runs on: a question
 *  waits for you, and the Mac is not kept awake for it. */
export function isWorking(sid: string): boolean {
  const s = sess(sid), r = rt(sid)
  if (!isAgent(s?.kind) || !isLive(sid) || r.state === 'starting' || r.agent === 'needs' || (r.attn && !r.attn.acked)) return false
  return r.agent === 'working' || isInstalling(sid) || runningTasks(s!).some(t => t.kind === 'agent')
}

/** A live agent is done and waits, with nothing of its own running behind it: ending it cuts nothing off. */
export function isIdle(sid: string): boolean {
  const r = rt(sid), s = sess(sid)
  return r.agent !== 'unknown' && r.agent !== 'needs' && !isWorking(sid) && !(r.attn && !r.attn.acked) && !(s && runningTasks(s).length)
}

/** The programs that run with no session of their own, by their ids at the worker (`runAlone`). */
export const alone = new Set<string>()

/** The server this app runs beside itself, for whoever this computer is shared with (Link This Mac). What they
 *  started there runs on this computer, and ends with Still. */
export const beside = { host: '' }
const elsewhere = (s: Session): boolean => !!s.host && s.host !== beside.host

/** Whether closing Still and opening it again would cost nothing: every agent here is done and waits, with nothing
 *  of its own running behind it, no process runs, and nothing typed waits to be sent. `shells` gets the shells'
 *  programs, which may be running something. With `anyway`, only what is typed and what is just starting count:
 *  the rest is cut off and brought back, as on any quit. */
export function atRest(shells: Record<string, number>, anyway = false): boolean {
  if (alone.size) return false // a script started over may do a thing twice
  for (const id in ws.sessions) {
    const s = ws.sessions[id], r = rt(id)
    if (elsewhere(s) || !isLive(id)) continue
    if (r.state === 'starting' || r.draft) return false
    if (anyway) continue
    if (s.host || s.kind === 'process') return false // someone else's doesn't come back with Still
    const child = s.runs[s.runs.length - 1]?.child
    if (s.kind === 'shell') { if (!child) return false; shells[id] = child }
    else if (!isIdle(id)) return false
  }
  return true
}

// The native side is told only when a value changes: this is called on every change of state. A page that has
// just loaded has told it nothing, and the app may be older than the page (a reload): it could still be holding
// the Mac awake for the page before, so the first word always goes out.
let badgeSent = -1, busySent = -1, othersSent = 0, awakeSent = -1
/** How many agents closing Still would cut off, `others` of them someone else's, with the words to ask about it in. */
function sayBusy(n: number, others: number): void {
  othersSent = others
  send('busy', { n: (busySent = n), words: n ? {
    title: tr('{n} {n#agent is|agents are} still working', { n }),
    text: others ? tr('Closing Still stops {n#it|them}, and what others are running on this {computer}.', { n }) : tr('Closing Still stops {n#it. It picks|them. They pick} up again when you open Still, but a command that is running now is cut off.', { n }),
    quit: pc ? tr('Close Still') : tr('Quit'), cancel: tr('Cancel'), again: tr('Don’t ask again'),
  } : undefined })
}
/** After a change of language. */
export const sayAgain = (): void => { if (busySent > 0) sayBusy(busySent, othersSent) }
/** Whether the Mac is being kept awake right now: the toolbar's cup steams. */
export const keptAwake = (): boolean => awakeSent > 0
export function syncBadge(): void {
  const n = attention().filter(x => x.a.kind !== 'failed').length
  if (n !== badgeSent) send('badge', { n: (badgeSent = n) })
  let busy = 0, others = 0, working = false, changed = false
  // What runs on another computer's server needs nothing of this Mac: it is neither kept awake for it nor asked about it on quitting.
  // Closing Still cuts off an agent in the middle of a turn, working or asking: it asks first, and the run keeps
  // which it was, for the next launch.
  for (const id in ws.sessions) if (isLive(id) && !elsewhere(ws.sessions[id])) {
    const s = ws.sessions[id], r = rt(id), on = isWorking(id)
    const now = on ? 'working' : r.agent === 'needs' || (r.attn && !r.attn.acked && r.attn.kind !== 'failed') ? 'asking' : undefined
    working ||= on
    if (now) busy++
    if (s.host) { if (now) others++; continue }
    // One just attached hasn't said yet where it is: what was last known stands.
    const rec = s.runs[s.runs.length - 1]
    if (rec && rec.mode !== 'install' && isAgent(s.kind) && r.state !== 'starting' && (now || r.agent !== 'unknown') && rec.busy !== now) { rec.busy = now; changed = true }
  }
  if (busy !== busySent || others !== othersSent) sayBusy(busy, others)
  if (changed) save()
  // Work that ends lets go of the Mac a little later (`linger`); the switch does at once.
  // What is held, as bits: awake, the display too, with the lid closed too.
  const st = ws.settings, awake = !st.awake || !(st.awakeWhen === 'always' || working) ? 0 : 1 | (st.awakeDisplay ? 2 : 0) | (st.awakeLid ? 4 : 0)
  if (awake !== awakeSent) { send('awake', { on: (awakeSent = awake) > 0, display: !!(awake & 2), lid: !!(awake & 4), linger: !!st.awake }); invalidate('toolbar') }
}
