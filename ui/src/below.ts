// What runs below an agent and isn't told of: another agent that it started (and one that that one did), and the
// commands Antigravity left running, of which its status line gives the number alone. It is seen from the outside, by
// the processes under the session's own (the `procs.below` rpc), so it holds for whatever starts whatever.

import { mobile, rpc } from './bridge'
import { type Agent, type BgTask, type Kind, type Session, invalidate, isAgent, isInstalling, isLive, isWorking, lastRun, online, rt, runningTasks, syncBadge, ws } from './store'

export interface Proc { pid: number; up: number; /** It has a terminal to itself. */ own?: boolean; argv: string[] }
export interface Found { pid: number; /** It, and what it runs as itself: an installed agent is often a small program that starts the real one. */ pids: number[]; up: number; kind: 'agent' | 'shell'; by?: Agent; label: string; detail: string; /** The command of the shell that it was started in, which the session may list as a task of its own. */ shell?: string }

const base = (p = ''): string => (p.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|ps1|[cm]?js)$/i, '').toLowerCase()
const RUNS = /^(sh|bash|zsh|dash)$/, JS = /^(node|bun|deno)$/
/** What an agent's program also does without being an agent at work: serving tools or an app, or answering a question. */
const ASIDE = /^(mcp|[a-z]+-server|server|serve|acp|daemon|remote-control|login|logout|update|usage|models|sandbox|version|help|bg-[a-z-]+)$|^--?([\w-]+-)?(mcp|version|help)$|^--codex-run-as-/

/** Whose program this is. Claude's is a file named by its version where it starts itself, and a script of its package
 *  elsewhere; Codex's may have the kind of computer in its name. */
function maker(path = ''): Agent | null {
  const name = base(path)
  if (name === 'claude' || name === 'codex' || name === 'agy') return name
  if (name === 'claude-code' || /[\\/]claude[\\/]versions[\\/][\d.]+$/.test(path) || (name === 'cli' && /[\\/]claude-code[\\/]/.test(path))) return 'claude'
  return /^codex-(aarch64|arm64|x86_64|x64)\b/.test(name) ? 'codex' : null
}

/** The agent a program is, if it is one, and what it was given. */
export function agentIn(argv: string[]): { by: Agent; args: string[] } | null {
  const first = base(argv[0]), script = argv.findIndex((a, i) => i > 0 && !a.startsWith('-'))
  const at = (JS.test(first) && script > 0) || (RUNS.test(first) && script === 1) ? script : 0, by = maker(argv[at])
  return by && { by, args: argv.slice(at + 1) }
}

/** What an agent was told to be: its first word, for Codex after the settings it takes in front of it. */
function role(by: Agent, args: string[]): string {
  if (by !== 'codex') return args[0] ?? ''
  for (let i = 0; i < args.length; i++) {
    if (/^(-[cmspPCai]|--(config|model|sandbox|profile|permission-profile|cd|ask-for-approval|image|add-dir|enable|disable))$/.test(args[i])) i++
    else if (!args[i].startsWith('-') || ASIDE.test(args[i])) return args[i]
  }
  return ''
}

/** The agents that a command line sets to work, as far as its words tell. Asking one for its version, or for help, sets
 *  none to work. */
export function startsIn(text: string): Agent[] {
  const out = new Set<Agent>(), vars = new Map<string, string>()
  const inner = (t: string) => { for (const a of startsIn(t)) out.add(a) }
  let t = text.replace(/\\\r?\n/g, ' ').replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|$)|$)/g, '$3\n') // what a command is fed isn't one
  for (const [, name, value] of t.matchAll(/(?:^|[\s;&(])(\w+)=("[^"\n]*"|'[^'\n]*'|[^\s;&|)]*)/g)) {
    const by = maker(value.replace(/^["']|["']$/g, ''))
    if (by) vars.set(name, by)
  }
  t = t.replace(/"\$\{?(\w+)\}?"|\$\{?(\w+)\}?/g, (all, a, b) => vars.get(a ?? b) ?? all)
  for (const m of t.matchAll(/\b(?:ba|z|da)?sh\s+-\w*c\s+(?:'([^']*)'|"((?:\\.|[^"\\])*)")/g)) inner(m[1] ?? m[2])
  t = t.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|(^|\s)#[^\n]*/g, (_, one, two, gap) => {
    if (gap !== undefined) return ' '
    if (two?.includes('$(')) inner(two.slice(two.indexOf('$(')))
    return maker(one ?? two) ?? '""'
  })
  for (const part of t.replace(/\d?>&\d?/g, ' ').split(/[;&|\n(){}`]|\b(?:do|then|else)\s/)) {
    const words = part.trim().replace(/^(?:(?:\w+=\S*|time|nohup|exec|command|env|sudo|caffeinate(?: -\w+)*|npx(?: -\S+)*|timeout(?: -\S+)* \S+|nice(?: -n)?(?: -?\d+)?|!)\s+)+/, '').split(/\s+/)
    const by = maker(words[0]), args = words.slice(1)
    if (by && !args.some(a => /^(-h|--help|--version)$/.test(a)) && (by === 'codex' ? /^(exec|e|review)$/.test(role(by, args)) : args.some(a => /^(-p|--print|--prompt)(=|$)/.test(a)))) out.add(by)
  }
  return [...out]
}

/** What it was asked, where that stands among its arguments: the longest of several words. */
const asked = (args: string[]): string => args.filter(a => /\s/.test(a.trim()) && !/^[-{[]/.test(a)).sort((a, b) => b.length - a.length)[0] ?? ''
const line = (s: string, max = 80): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t }

/** What a shell was told to run, or the program with its words. */
function command(argv: string[]): string {
  const i = argv.findIndex((a, n) => n > 0 && /^(-\w*c|-command|\/c)$/i.test(a))
  return i > 0 && /^(sh|bash|zsh|dash|fish|cmd|powershell|pwsh)$/.test(base(argv[0])) ? argv.slice(i + 1).join(' ') : [base(argv[0]), ...argv.slice(1)].join(' ')
}

/** What a shell was given to run, where this is one. */
const given = (argv: string[]): string | undefined => { const i = argv.findIndex((a, n) => n > 0 && /^(-\w*c|-command|\/c)$/i.test(a)); return i > 0 ? argv.slice(i + 1).join(' ') : undefined }
/** Whether a shell runs that command: both may be cut, and the one is quoted as the other isn't. */
export function isShellOf(ran: string, command: string): boolean {
  const bare = (t: string) => t.replace(/^eval\s+/, '').replace(/[^\p{L}\p{N}]/gu, '')
  const a = bare(ran), b = bare(command), n = Math.min(a.length, b.length)
  return n > 0 && a.slice(0, n) === b.slice(0, n) && (n > 12 || a.startsWith(b))
}

/** What of a session's processes (`list`: its program first) shows under it, each after what it is under (`up`, 0 for
 *  the session). `commands` is how many Antigravity says it left running. */
export function readBelow(kind: Kind, list: Proc[], commands = 0): Found[] {
  const root = list[0], out: Found[] = []
  if (!root) return out
  const kids = new Map<number, Proc[]>()
  for (const p of list.slice(1)) kids.set(p.up, [...(kids.get(p.up) ?? []), p])
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
  let self = agentIn(root.argv), top = root.pid
  const agents = (pid: number, up: number, of: typeof self, found?: Found, shell?: string): void => {
    for (const p of kids.get(pid) ?? []) {
      const a = agentIn(p.argv)
      // An installed agent is often a small program that starts the real one with the same words.
      if (a && up === 0 && !self && a.by === kind) { self = a; top = p.pid; agents(p.pid, 0, a); continue }
      const sh = shell ?? (!a && up === 0 ? given(p.argv) : undefined)
      const it = !!a && !!of && a.by === of.by && same(a.args, of.args)
      if (it) found?.pids.push(p.pid)
      if (!a || it || ASIDE.test(role(a.by, a.args))) { agents(p.pid, up, of, found, sh); continue } // what runs in Codex's sandbox may be one
      const f: Found = { pid: p.pid, pids: [p.pid], up, kind: 'agent', by: a.by, label: line(asked(a.args)), detail: line([a.by, ...a.args].join(' '), 400), ...(sh && { shell: sh }) }
      out.push(f)
      agents(p.pid, p.pid, a, f)
    }
  }
  agents(root.pid, 0, self)
  if (kind === 'agy' && commands > 0) {
    // Each command has a terminal of its own, which its MCP servers don't. What it waits for isn't among those it
    // counts, and came after them. Where terminals don't tell (Windows), its servers were there first.
    const all = (kids.get(top) ?? []).filter(p => !/^(conhost|openconsole)$/.test(base(p.argv[0])) && p.argv.length), own = all.filter(p => p.own)
    const has = (pid: number): boolean => (kids.get(pid) ?? []).some(p => out.some(f => f.pid === p.pid) || has(p.pid))
    for (const p of own.length ? own.slice(0, commands) : all.slice(-commands)) {
      if (out.some(f => f.pid === p.pid) || has(p.pid)) continue // the agent that it runs says it all
      const c = command(p.argv)
      out.push({ pid: p.pid, pids: [p.pid], up: 0, kind: 'shell', label: line(c), detail: line(c, 400) })
    }
  }
  return out
}

// ------------------------------------------------------------ looking

const EVERY = 3000
/** A server from before this was there isn't asked again for a while. */
const dumb = new Map<string, number>()
/** When each process was first seen: an agent that is gone by the next look (asked for its version) never shows. */
const since = new Map<string, Map<number, number>>()
/** What can be read of each agent found, by the session and its process: its conversation, or where it keeps none, the
 *  file it prints to. */
const read = new Map<string, { talk?: string; out?: string; tries: number }>()
/** Agents write their conversation down a moment after they start, and one that was told to keep none never does. */
const TRIES = 40
let asking = false
/** Computers whose Still is from before it could be asked whose conversation is whose. */
export const cantTell = new Set<string>()

/** Only an agent that is at something, or has something under it, can have started anything. */
const worth = (s: Session): boolean => {
  const r = rt(s.id)
  return isAgent(s.kind) && isLive(s.id) && !isInstalling(s.id) && !!lastRun(s)?.child && ((since.get(s.id)?.size ?? 1) > 0 || r.agent === 'working' || isWorking(s.id) || !!r.commands || runningTasks(s).length > 0)
}

/** Asks whose conversation the agent at a process has. That one of `s` is there already says so by `had`. */
async function whose(s: Session, f: Found): Promise<void> {
  const key = `${s.id} ${f.pid}`, r = read.get(key) ?? { tries: 0 }
  if (r.talk || r.tries >= TRIES) return
  r.tries++
  read.set(key, r)
  const got = await rpc<{ id?: string; out?: string }>('procs.talk', { ...(s.host ? { host: s.host } : {}), session: s.id, pid: lastRun(s)?.child, kind: f.by, pids: f.pids }).catch((e: any) => { if (s.host && /doesn.t know/.test(String(e?.said ?? e?.message))) cantTell.add(s.host); return null })
  if (!got) return
  if (s.host) cantTell.delete(s.host)
  r.talk = got.id
  r.out = got.out
}

async function look(): Promise<void> {
  if (asking) return
  const by = new Map<string, Session[]>()
  for (const id in ws.sessions) {
    const s = ws.sessions[id], host = s.host ?? ''
    if (!isLive(id)) { for (const pid of since.get(id)?.keys() ?? []) read.delete(`${id} ${pid}`); since.delete(id); continue }
    // Its server may have started anew when it is back, and hands out only what it found since.
    if (host && !online.has(host)) { for (const pid of since.get(id)?.keys() ?? []) read.delete(`${id} ${pid}`); continue }
    if ((mobile && id !== only) || !worth(s) || (host && (document.hidden || (dumb.get(host) ?? 0) > Date.now()))) continue
    by.set(host, [...(by.get(host) ?? []), s])
  }
  if (!by.size) return
  asking = true
  let changed = false
  try {
    await Promise.all([...by].map(async ([host, list]) => {
      const pids = Object.fromEntries(list.map(s => [s.id, lastRun(s)!.child!]))
      const got = await rpc<Record<string, Proc[]>>('procs.below', host ? { host, pids } : { pids }).catch((e: any) => { if (host && /doesn.t know/.test(String(e?.said ?? e?.message))) dumb.set(host, Date.now() + 600_000); return null })
      if (!got) return // out of reach for a moment: asked again at the next look
      for (const s of list) {
        if (lastRun(s)?.child !== pids[s.id]) continue
        const found = readBelow(s.kind, got[s.id] ?? [], rt(s.id).commands), had = since.get(s.id)
        await Promise.all(found.filter(f => f.kind === 'agent' && had?.has(f.pid)).map(f => whose(s, f)))
        if (note(s, found)) changed = true
      }
    }))
  } finally { asking = false }
  if (changed) { invalidate('sidebar', 'headers'); syncBadge() }
}

function note(s: Session, found: Found[]): boolean {
  const r = rt(s.id), had = since.get(s.id) ?? new Map<number, number>(), seen = new Map<number, number>(), now = Date.now()
  for (const f of found) seen.set(f.pid, had.get(f.pid) ?? now)
  since.set(s.id, seen)
  for (const pid of had.keys()) if (!seen.has(pid)) read.delete(`${s.id} ${pid}`)
  const tasks: BgTask[] = found.filter(f => f.kind === 'shell' || had.has(f.pid)).map(f => ({
    id: `p${f.pid}`, up: f.up ? `p${f.up}` : undefined, kind: f.kind, by: f.by, label: f.label, detail: f.detail, state: 'running', started: seen.get(f.pid)!,
    shell: f.shell, talk: read.get(`${s.id} ${f.pid}`)?.talk, out: read.get(`${s.id} ${f.pid}`)?.out,
  }))
  const was = JSON.stringify(r.below ?? []), is = JSON.stringify(tasks)
  if (is === was) return false
  r.below = tasks.length ? tasks : undefined
  return true
}

/** A phone lists what the open session has running, and looks for no other. */
let only: string | null = null, timer = 0
export function watchBelow(sid: string | null): void {
  if (only === sid) return
  if (only) rt(only).below = undefined // nobody would say when it is over
  only = sid
  clearInterval(timer)
  if (!sid) return
  timer = window.setInterval(() => void look(), EVERY)
  void look()
}

if (!mobile) setInterval(() => void look(), EVERY)
