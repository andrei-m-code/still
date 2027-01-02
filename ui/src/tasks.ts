// What an agent's session has running behind it: its own subagents, commands in the background, and other agents that
// it started. Which of them show, under what, and what there is to read of each, the same in the Sessions list of a
// computer and on a phone.

import { rpc } from './bridge'
import { cantTell, isShellOf, startsIn } from './below'
import type { Entry } from './chat'
import { type Agent, type BgTask, type Session, type View, agentName, isAgent, isLive, online, rt, runningTasks, sess, ws } from './store'
import { tr } from './words'

/** A view of something to read: a conversation, or what a command prints. */
export type Doc = Extract<View, { t: 'f' }>

/** Shells that had several: the last of them keeps the name it had beside the others. */
const several = new Set<string>()

/** They as they show. A shell in which agents run is no row of its own: they are what it is there for. One alone goes
 *  by what the shell was said to be for, and with its output; of several each goes by its own. */
export function tasksOf(s: Session): BgTask[] {
  let out = runningTasks(s)
  const taken = new Set<string>(), shells = out.filter(t => t.kind === 'shell' && !t.by && t.detail)
  // Which shell an agent runs in is told by that shell's command, or by both printing to the same file.
  const same = (sh: BgTask, t: BgTask): boolean => (!!t.shell && isShellOf(t.shell, sh.detail!)) || (!!sh.out && !!t.out && tail(sh.out) === tail(t.out))
  for (const sh of shells) {
    const by = startsIn(sh.detail!), free = out.filter(t => t.by && !t.up && !taken.has(t.id)), sure = free.filter(t => same(sh, t))
    // By its words alone only where nothing says more: a script of its own may start them, and names none.
    const in_ = sure.length ? sure : free.filter(t => by.includes(t.by!) && !shells.some(x => x !== sh && same(x, t)))
    for (const t of in_) taken.add(t.id)
    if (in_.length > 1) several.add(sh.id)
    if (in_.length === 1 && by.length <= 1 && !several.has(sh.id)) out = out.filter(t => t !== sh).map(t => t === in_[0] ? { ...t, label: sh.label && sh.label !== sh.detail ? sh.label : t.label || sh.label, detail: sh.detail, out: sh.out ?? t.out, started: sh.started } : t)
    else if (in_.length) out = out.filter(t => t !== sh).map(t => in_.includes(t) ? { ...t, out: t.out ?? sh.out } : t)
  }
  return out
}
/** The end of a path: a folder on the way to it may be a link (/tmp on a Mac). */
const tail = (path: string): string => path.split(/[\\/]/).slice(-3).join('/')

/** They in the order they show, each with how deep it stands under others. */
export function inOrder(s: Session): { t: BgTask; deep: number }[] {
  const all = tasksOf(s), upOf = (t: BgTask) => all.find(x => x.id === t.up)
  const under = (up: BgTask | undefined, deep: number): { t: BgTask; deep: number }[] => all.filter(t => upOf(t) === up).flatMap(t => [{ t, deep }, ...under(t, deep + 1)])
  return under(undefined, 0)
}

/** One of them as it stands now. A row stays while it looks the same, and what there is to read may be found later. */
export const nowOf = (s: Session, t: BgTask): BgTask => tasksOf(s).find(x => x.id === t.id) ?? t

/** Whose it is, which always shows: a session's own subagents are its agent's. */
export const makerOf = (s: Session, t: BgTask): Agent | undefined => t.by ?? (t.kind === 'agent' && isAgent(s.kind) ? s.kind as Agent : undefined)

export const talks = (t: BgTask): boolean => t.kind === 'agent' && (!t.by || !!t.talk)

/** What it prints. */
export const outputOf = (s: Session, t: BgTask): Doc | undefined => {
  const by = makerOf(s, t)
  // The shell it runs in may go on printing there when the agent is done.
  const shell = runningTasks(s).find(x => x.kind === 'shell' && !x.by && !!x.out && x.out === t.out)
  return t.out ? { t: 'f', root: '/', path: t.out.replace(/^\/+/, ''), name: t.label || (by && agentName(by)), of: s.host && s.id, task: on(s, shell ?? t) } : undefined
}

/** What it says and does: that of another agent by the conversation it was found to have, of a subagent by its own. */
export async function talkOf(s: Session, t: BgTask): Promise<Doc | undefined> {
  if (t.by) return t.talk ? { t: 'f', root: '/', path: t.talk, name: t.label || agentName(t.by), chat: t.by, of: s.host && s.id, task: on(s, t) } : undefined
  if (t.kind !== 'agent') return undefined
  if (t.out && !s.host) return { t: 'f', root: '/', path: t.out.replace(/^\/+/, ''), name: t.label, chat: true, task: on(s, t) }
  const id = s.kind === 'agy' ? await agyHelper(s, t) : t.id
  return id ? helperOf(s.id, id, t.label) : undefined
}

/** Why there is nothing to read of it, where that isn't plain. */
export function whyNot(s: Session, t: BgTask): string {
  if (s.host && cantTell.has(s.host)) return tr('{name} needs a newer Still for this. It gets it when Still opens there.', { name: ws.hosts?.[s.host]?.name ?? tr('Server') })
  return t.by ? tr('There is nothing to read of this {agent} yet. It may have been told to keep no conversation.', { agent: agentName(t.by) }) : ''
}

/** A subagent's own conversation. Claude keeps those in a folder beside the session's, of the same name. */
export async function helperOf(sid: string, id: string, name: string): Promise<Doc | undefined> {
  const s = sess(sid), kind = s?.kind
  // Antigravity's tasks go by what they are for, which a card may have cut shorter or not at all.
  const bare = (x: string) => x.replace(/…$/, '').trim()
  const own = s && runningTasks(s).find(t => t.kind === 'agent' && !t.by && (t.id === id || (kind === 'agy' && !!bare(name) && (bare(t.label).startsWith(bare(name)) || bare(name).startsWith(bare(t.label)))))), task = s && own && on(s, own)
  if (kind === 'codex' || kind === 'agy' || s?.host) return { t: 'f', root: '/', path: id, name, chat: kind === 'codex' || kind === 'agy' ? kind : true, of: s?.host && s.id, task }
  const path = await rpc<string | null>('claude.transcript', { id: s?.claudeId }).catch(() => null)
  return path ? { t: 'f', root: '/', path: `${path.replace(/^\/+|\.jsonl$/g, '')}/subagents/agent-${id}.jsonl`, name, chat: true, task } : undefined
}

/** Which conversation is that of a subagent Antigravity lists. Its list has no ids: a task's is its place among those
 *  of the same name, and that name, which is what the conversation says it was made for. */
async function agyHelper(s: Session, t: BgTask): Promise<string | undefined> {
  const r = await rpc<{ entries?: Entry[] }>('session.chat', { host: s.host, session: s.id, kind: s.kind, id: s.claudeId, from: 0, tail: 8 << 20 }).catch(() => null)
  const name = (x = '') => x.replace(/…$/, '').trim(), want = name(t.label.split('\n')[0]), all = r?.entries ?? []
  const calls = all.filter(e => e.r === 'tool' && e.n === 'Agent' && want && name(e.a).startsWith(want))
  const ids = calls.flatMap(c => all.filter(e => e.r === 'res' && e.id === c.id && e.agent?.id).map(e => e.agent!.id)), nth = Number(t.id.split(' ')[0]) || 0
  return ids[nth] ?? ids.at(-1)
}

// ------------------------------------------------------------ once it is over

const on = (s: Session, t: BgTask): [string, string] | undefined => runningTasks(s).some(x => x.id === t.id) ? [s.id, t.id] : undefined

/** Whether it still runs; undefined where that can't be told now, its computer being out of reach. */
function runs([sid, id]: [string, string]): boolean | undefined {
  const s = sess(sid)
  if (!s) return false
  if ((s.host && !online.has(s.host)) || rt(sid).state === 'unreachable') return undefined
  // Of several that Antigravity has for the same, the number says only how many are left, not which.
  const name = (x: string) => s.kind === 'agy' ? x.replace(/^\d+ /, '') : x
  return isLive(sid) && runningTasks(s).some(t => name(t.id) === name(id))
}

/** When each was last seen running, or first missed by a page that never saw it run. */
const last = new Map<string, { at: number; seen: boolean }>()
/** Long enough to see how it ended, and for a look that missed it. */
const LINGER = 2500
/** As Still opens it takes a while to know what runs under a session. */
const UNSEEN = 20_000

/** Whether what a view was opened to follow is over, and has been for a moment. Asked about once a second. */
export function isOver(task: [string, string]): boolean {
  const key = task.join(' '), now = Date.now(), r = runs(task), was = last.get(key)
  if (r !== false || !was) { last.set(key, { at: now, seen: !!r || !!was?.seen }); return false }
  return now - was.at > (was.seen ? LINGER : UNSEEN)
}
