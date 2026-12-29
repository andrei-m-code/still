// What a list says of each session beside its name: where its conversation is, and whether its agent works or
// waits. The server reads that from the conversation itself, so it costs a line per session, not a terminal.

import { rpc } from '../../../ui/src/bridge'
import { isOnline } from '../../../ui/src/connect'
import { type Session, isWorking, ws } from '../../../ui/src/store'
import { tr } from './words'

export interface Glance {
  state?: 'working' | 'asking'
  who?: 'u' | 'a' | 'tool'
  tool?: string
  text?: string
  at?: number
  model?: string
}

/** Whether a session's conversation can be read: Claude's and Antigravity's. Codex has its terminal alone. */
export const told = (s: Session | undefined): boolean => s?.kind === 'claude' || s?.kind === 'agy'

const known = new Map<string, Glance>()
/** Servers too old to tell. */
const old = new Set<string>()

export const glance = (sid: string): Glance | undefined => known.get(sid)

/** Keeps the glances of what a screen lists while it shows: asked every 3 s while an agent among them works, and
 *  four times less often while all rest, when each would only say what it said before. `news` hears of a change.
 *  Returns what stops it. */
export function followGlances(list: () => Session[], news: () => void): () => void {
  let asked = 0
  const ask = () => {
    const all = list()
    const moving = all.some(s => told(s) && (isWorking(s.id) || known.get(s.id)?.state === 'working'))
    if (document.hidden || (!moving && Date.now() - asked < 12_000)) return
    asked = Date.now()
    void readGlances(all).then(any => { if (any) news() })
  }
  ask()
  const timer = setInterval(ask, 3000)
  return () => clearInterval(timer)
}

/** Asks each server about its sessions among these, and says whether anything is new. */
async function readGlances(list: Session[]): Promise<boolean> {
  let news = false
  await Promise.all(Object.keys(ws.hosts ?? {}).map(async host => {
    if (!isOnline(host)) { old.delete(host); return } // it may come back newer
    const sessions = list.filter(s => s.host === host && told(s)).map(s => s.id)
    if (old.has(host) || !sessions.length) return
    try {
      const r = await rpc<Record<string, Glance>>('session.glance', { host, sessions })
      for (const id of sessions) {
        const next = r[id] ?? {}
        if (JSON.stringify(known.get(id) ?? {}) === JSON.stringify(next)) continue
        known.set(id, next)
        news = true
      }
    } catch (e) {
      if (/doesn.t know/.test(String((e as { said?: string }).said))) old.add(host)
    }
  }))
  return news
}

const short = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')

/** A tool call in words: its icon, what is being done, what was done, and to what. */
export function doing(tool: string, arg: string): { icon: string; now: string; did: string; what: string } {
  const say = (icon: string, now: string, did: string, what = arg) => ({ icon, now, did, what })
  switch (tool) {
    // A command that came with a description ("Run the tests") is said in those words alone.
    case 'Bash': case 'PowerShell': return /^[A-Z][a-z]+ /.test(arg) ? say('shell', arg, arg, '') : say('shell', tr('Running~do'), tr('Ran'))
    case 'Read': return say('file', tr('Reading'), tr('Read~done'), short(arg))
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return say('pencil', tr('Editing'), tr('Edited~done'), short(arg))
    case 'Write': return say('pencil', tr('Writing'), tr('Wrote'), short(arg))
    case 'Grep': case 'Glob': return say('search', tr('Searching for'), tr('Searched for'))
    case 'WebFetch': case 'WebSearch': return say('open', tr('Looking up'), tr('Looked up'))
    case 'Task': case 'Agent': return say('agent', tr('Delegating'), tr('Delegated'))
    case 'AskUserQuestion': return say('people', tr('Asking:'), tr('Asked:'))
    case 'ExitPlanMode': return say('file', tr('Proposing a plan'), tr('Proposed a plan'), '')
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return say('check', tr('Planning'), tr('Updated the tasks'), '')
    default: return say('gear', tool.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' '), tool.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' '))
  }
}
