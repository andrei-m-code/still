// Agents that an agent has Still start: sessions of their own that stand under its own (`Session.parent`). It asks by
// tools it has from Still (`still-session tools`, which passes its words on), so nothing of it runs in a shell of the
// agent's, and its person can open one, answer it and go on with it. One that is done is ended once its answer was taken
// and the other's turn is over, unless it was asked to stay or its person has opened it: then it is theirs.

import { type Agent, type Session, agentName, childrenOf, hasCrew, heldChild, invalidate, isIdle, isLive, keptChild, lastRun, rt, save, sess, ws } from './store'
import { drop, newSession, onPrompt, removingSince, resume, setWarm, stop } from './actions'
import { boot, mobile, rpc, send, windows } from './bridge'
import { places } from './connect'
import { stateOf, tell } from './does'
import { answerOf, began } from './itself'
import { readMenu, trustKeys } from './menu'
import { terms } from './term'

const MOST = 8, DEEP = 3, LONG = 100_000
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const plain = (e: unknown): string => String((e as { said?: string })?.said ?? (e as Error)?.message ?? e)

/** What is being waited for, by the question: a worker says when the one that asked is gone. */
const waits = new Map<string, { sid: string; ids: string[] }>()
const handled = new Set<string>()

/** Takes a question if it is one of these. */
export function crew(sid: string, run: string, ev: any): boolean {
  const ask = String(ev.ask ?? '')
  if (ev.event === 'AskGone') return waits.delete(ask)
  if (!Array.isArray(ev.words) || ev.words[0] !== 'tool') return false
  if (handled.has(ask)) return true // a worker says again what is open to whoever attaches
  handled.add(ask)
  const answer = (code: number, out: string) => send('answer', { id: run, ask, code, out, err: '' })
  void (async () => {
    try {
      const s = sess(sid)
      if (!s || !hasCrew(s)) throw new Error('This session can’t start agents. Its person can allow it in Settings of Still, under General.')
      const { name, arguments: a } = JSON.parse(String(ev.words[1])) as { name?: string; arguments?: Record<string, unknown> }
      answer(0, await does(s, ask, String(name), a ?? {}))
    } catch (e) { answer(1, plain(e)) }
  })()
  return true
}

const text = (v: unknown, most: number): string => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\t\n]/gu, '').trim().slice(0, most) : ''
const line = (c: Session): Record<string, unknown> => ({ id: c.id, name: c.name, agent: agentName(c.kind as Agent), state: stateOf(c), ...(keptChild(c) && { stays: true }) })
function one(s: Session, id: unknown): Session {
  const c = childrenOf(s.id).find(c => c.id === id)
  if (!c) throw new Error(`You started no agent ${JSON.stringify(id ?? '')} that is still there.`)
  return c
}
const depth = (s: Session): number => { let n = 0; for (let p = s.parent && sess(s.parent); p && n < 9; p = p.parent && sess(p.parent)) n++; return n }

async function does(s: Session, ask: string, name: string, a: Record<string, unknown>): Promise<string> {
  if (name === 'list_agents') return JSON.stringify(childrenOf(s.id).map(line), null, 1)
  if (name === 'start_agent') {
    // Still went down and came back while this was open: it was done already.
    const was = childrenOf(s.id).find(c => c.made === ask)
    const c = was ?? await begin(s, ask, a)
    return JSON.stringify({ ...line(c), next: 'wait_for_agents gives its answer.' })
  }
  if (name === 'message_agent') {
    const c = one(s, a.id), words = text(a.text, 60_000)
    if (!words) throw new Error('There is no text.')
    if (!isLive(c.id)) await resume(c.id, true)
    await tell(c.id, words, () => !sess(c.id))
    began(c.id, words)
    delete c.over
    save()
    return JSON.stringify(line(c))
  }
  if (name === 'stop_agent') {
    const c = one(s, a.id)
    c.over = true
    save()
    if (heldChild(c)) return `${c.name} stays: its person has opened it, and ends it when they like.`
    await end(c)
    return `${c.name} has ended.`
  }
  if (name === 'wait_for_agents') return wait(s, ask, a)
  throw new Error(`There is no tool ${name}.`)
}

async function begin(s: Session, ask: string, a: Record<string, unknown>): Promise<Session> {
  const kind = ({ claude: 'claude', codex: 'codex', antigravity: 'agy', agy: 'agy' } as Record<string, Agent>)[String(a.agent)], task = text(a.task, 60_000)
  if (!kind) throw new Error('agent is claude, codex or antigravity.')
  if (!task) throw new Error('Say what it is to do, in task.')
  if (childrenOf(s.id).filter(c => isLive(c.id)).length >= MOST) throw new Error(`${MOST} agents of yours run already. Wait for one, or end one.`)
  if (depth(s) >= DEEP) throw new Error('You were started by an agent that was started by others: do this one yourself.')
  let cwd = s.cwd
  const folder = text(a.folder, 1000)
  if (folder) {
    cwd = /^([/\\]|[a-z]:[/\\])/i.test(folder) ? folder : `${s.cwd.replace(/[/\\]$/, '')}/${folder}`
    const at = await rpc<{ exists?: boolean; dir?: boolean }>('fs.stat', { path: cwd }).catch(() => null)
    if (!at?.exists || at.dir === false) throw new Error(`There is no folder ${folder}.`)
  }
  const sid = await newSession(kind, { rootId: s.root, cwd, name: text(a.name, 120).replace(/\s+/g, ' ') || agentName(kind), quiet: true, behind: true, first: task,
    parent: s.id, made: ask, keep: a.keep === true, model: text(a.model, 80) || undefined, effort: typeof a.effort === 'string' && /^[a-z]+$/.test(a.effort) ? a.effort : undefined })
  const c = sid ? sess(sid) : undefined
  if (!c) throw new Error('It didn’t start.')
  if (!isLive(c.id)) {
    const why = rt(c.id).setup === 'missing' ? `${agentName(kind)} isn’t installed on this computer. Tell the person.` : rt(c.id).attn?.msg || lastRun(c)?.error || 'It didn’t start.'
    await drop(c.id)
    throw new Error(why)
  }
  began(c.id, task)
  void trust(s, c)
  invalidate('sidebar')
  return c
}

/** Where a system keeps what is only for now: an agent's own scratch folders are there. */
const SCRATCH = /^(?:(?:\/private)?(?:\/tmp|\/var\/folders\/[^/]+\/[^/]+\/T)|[a-z]:\/users\/[^/]+\/appdata\/local\/temp)(?=\/.)/i
/** What an agent takes settings from, which may run programs. */
const SETS = ['.claude', '.mcp.json', '.codex', '.agents', '.agent', '.gemini']

/** Whether one that an agent started may work in its folder without its person being asked: in the folder of the one that
 *  started it, which is trusted already, or in a scratch folder that brings no settings of its own. */
async function trusted(s: Session, c: Session): Promise<boolean> {
  const real = async (path: string) => { const p = (await rpc<string>('fs.real', { path })).replace(/\\/g, '/').replace(/\/+$/, ''); return windows ? p.toLowerCase() : p }
  const [at, own, home] = await Promise.all([c.cwd, s.cwd, boot.home].map(real))
  const holds = (a: string, b: string) => a === b || b.startsWith(a + '/')
  if (holds(at, home)) return false // all there is would be trusted with it
  if (holds(own, at) && !holds(own, home)) return true
  const top = SCRATCH.exec(at)?.[0]
  if (!top) return false
  for (let d = at; d.length >= top.length; d = d.slice(0, d.lastIndexOf('/')))
    for (const f of SETS) if ((await rpc<{ exists?: boolean }>('fs.stat', { path: `${d}/${f}` })).exists !== false) return false
  return true
}

/** Agents ask in each new folder whether it is trusted, and one that was started by another mostly has a new one. Still
 *  says yes where its person would have nothing to decide, and leaves the question to them anywhere else. */
async function trust(s: Session, c: Session): Promise<void> {
  for (const until = Date.now() + 60_000; Date.now() < until; await sleep(300)) {
    const t = terms.get(c.id), keys = () => t!.live && !t!.replaying ? trustKeys(readMenu(t!.term, c.kind)) : undefined
    if (!sess(c.id) || !isLive(c.id)) return
    if (!t || !keys()) continue
    if (!await trusted(s, c).catch(() => false)) return
    const yes = keys()
    if (yes) t.term.input(yes, true)
    return
  }
}

/** Antigravity loads its tools with the first message, and that one's turn goes by without them: it then looks for the
 *  others' programs all over the disk. Its page for tool servers loads them as well, so Still opens that once it is
 *  ready, and closes it as soon as they are there. What is typed meanwhile is held, and what it was started to do is
 *  told after. It is nothing it says itself (1.6.7), so a page that never comes only costs the wait. */
setWarm((s, run, then, say) => void (async () => {
  const gone = () => !sess(s.id) || lastRun(s)?.id !== run || !isLive(s.id)
  for (; !gone(); await sleep(200)) {
    const t = terms.get(s.id), r = rt(s.id)
    if (!t?.live || t.replaying || !r.idle || r.attn || readMenu(t.term, s.kind) || onPrompt(t) !== '') continue
    const key = (d: string) => send('w', { id: run, d })
    const until = async (is: () => boolean, ms: number) => { for (const end = Date.now() + ms; Date.now() < end && !gone(); await sleep(40)) if (is()) return true; return false }
    const shows = (what: string) => { const b = t.term.buffer.active; for (let y = Math.max(0, b.length - t.term.rows); y < b.length; y++) if (b.getLine(y)?.translateToString(true).includes(what)) return true; return false }
    t.hold = []
    try {
      key('/mcp')
      await until(() => onPrompt(t) === '/mcp', 1000)
      key('\r')
      if (await until(() => onPrompt(t) === null, 2000)) await until(() => shows('start_agent'), 5000)
      key('\x1b')
      if (!await until(() => onPrompt(t) === '', 1500)) key('\x15')
    } finally {
      const held = t.hold
      t.hold = undefined
      if (!gone()) for (const d of held) t.term.input(d, true)
    }
    break
  }
  if (gone()) return
  then()
  while (say && !gone()) try { return await tell(s.id, say, gone) } catch { await sleep(1000) }
})())

/** One that rests with no answer has nothing more to say: it met its limit, or an error that only its screen tells of. */
const stood = new Map<string, { text: string; since: number }>()
function stuck(c: Session): string {
  const t = terms.get(c.id), r = rt(c.id)
  if (!t?.live || t.replaying || r.warming || !r.idle) { stood.delete(c.id); return '' }
  const b = t.term.buffer.active, lines: string[] = []
  for (let y = Math.max(0, b.length - t.term.rows); y < b.length; y++) lines.push(b.getLine(y)?.translateToString(true).trimEnd() ?? '')
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), was = stood.get(c.id)
  if (was?.text !== text) stood.set(c.id, { text, since: Date.now() }) // Codex draws the same again and again
  if (was?.text !== text || Date.now() - was.since < 20_000) return ''
  return `It stopped without an answer, and goes on only if its person or you write to it. Its screen says:\n${text.slice(-3000)}`
}

/** What one answered, once it has; '' while it is at it. */
async function outcome(id: string): Promise<string> {
  const c = sess(id)
  if (!c) return 'Its person removed it. Go on without it.'
  const live = isLive(id)
  if (live && !isIdle(id)) return ''
  const a = await answerOf(c).catch(() => null)
  if (live && !a?.done) return a && !a.answer ? stuck(c) : ''
  const said = a?.answer ?? ''
  return (live ? '' : 'It was ended before it was done. What it said last:\n') + (said.length > LONG ? said.slice(0, LONG) + '\n(cut here)' : said || 'Nothing.')
}

async function wait(s: Session, ask: string, a: Record<string, unknown>): Promise<string> {
  const ids = Array.isArray(a.ids) && a.ids.length ? a.ids.map(id => one(s, id).id) : childrenOf(s.id).filter(c => !c.over).map(c => c.id)
  if (!ids.length) return 'There is none whose answer you don’t have.'
  const names = new Map(ids.map(id => [id, sess(id)!.name])), done = new Map<string, string>()
  waits.set(ask, { sid: s.id, ids })
  try {
    while (waits.has(ask)) {
      for (const id of ids) if (!done.has(id)) { const o = await outcome(id); if (o) done.set(id, o) }
      if (done.size === ids.length || (a.any === true && done.size)) break
      await sleep(1000)
    }
    if (!waits.has(ask)) return '' // nobody hears it
    for (const id of done.keys()) { const c = sess(id); if (c) c.over = true }
    save()
    const rest = ids.filter(id => !done.has(id))
    return [...[...done].map(([id, o]) => `## ${names.get(id)} (${id})\n${o}`), ...(rest.length ? [`Still at it: ${rest.map(id => `${names.get(id)} (${id})`).join(', ')}`] : [])].join('\n\n')
  } finally { waits.delete(ask) }
}

// ------------------------------------------------------------ once one is done

const ending = new Set<string>(), telling = new Set<string>()
async function end(c: Session): Promise<void> {
  if (ending.has(c.id)) return
  ending.add(c.id)
  // Ended by Still and not by its person: what they hold on to of those it started goes on by itself.
  for (const x of childrenOf(c.id)) if (keptChild(x)) delete x.parent
  stood.delete(c.id)
  try { await drop(c.id) } finally { ending.delete(c.id) }
}
const rests = (sid: string): boolean => !isLive(sid) || (isIdle(sid) && !rt(sid).attn)

/** Whether what runs is from before the one that had it started ended. That one may only be starting over, to change its
 *  model, and one that its person brought back since is theirs. */
function outlives(c: Session, p: Session): boolean {
  const ended = lastRun(p)?.ended
  return isLive(c.id) && !isLive(p.id) && !!ended && Date.now() - ended > 1500 && (lastRun(c)?.started ?? 0) < ended
}

/** Stops one, and if it hasn't ended five seconds later, kills it. */
function halt(c: Session): void {
  if (!lastRun(c)?.userStop) void stop(c.id)
  else if (Date.now() - (rt(c.id).stopAt ?? Infinity) > 5000) void stop(c.id, true)
}

/** Whoever of this account has it in front on another device has opened it too. */
function openElsewhere(): void {
  for (const host in ws.hosts) for (const t of places(host)) { const c = t.session && !t.away ? sess(t.session) : undefined; if (c?.parent && !c.host && !c.opened) { c.opened = true; save(); invalidate('sidebar') } }
}

function sweep(): void {
  openElsewhere()
  for (const c of Object.values(ws.sessions)) {
    if (!c.parent || c.host) continue
    const p = sess(c.parent)
    if (ending.has(c.id) || removingSince(c.id) !== undefined) continue
    if (!p) { if (!keptChild(c)) void end(c); else if (isLive(c.id)) halt(c); else { delete c.parent; save(); invalidate('sidebar', 'canvas') } continue }
    // Whoever stops an agent stops all it had started, those they hold on to as well: these stay, and can be resumed.
    if (outlives(c, p)) { halt(c); continue }
    if (c.over) { if (!keptChild(c) && rests(c.id) && rests(p.id)) void end(c); continue }
    // Started, and not waited for: the one that did is told, as it would be of work of its own in the background.
    if (telling.has(c.id) || !isLive(p.id) || !isIdle(p.id) || rt(p.id).attn || [...waits.values()].some(w => w.ids.includes(c.id))) continue
    const ended = lastRun(c)?.ended
    if (isLive(c.id) ? !isIdle(c.id) : !ended || ended < (lastRun(p)?.started ?? 0)) continue // stopped along with the other, before it was resumed
    telling.add(c.id)
    void (async () => {
      try {
        const o = await outcome(c.id)
        if (!o) return
        await tell(p.id, `The agent ${c.name} (${c.id}), which you started, is done. It answered:\n\n${o}`, () => !sess(c.id) || !!c.over || !isIdle(p.id), 5000)
        c.over = true
        save()
      } catch { /* somebody types there: at the next look */ } finally { telling.delete(c.id) }
    })()
  }
}
if (!mobile && !boot.web) setInterval(sweep, 2000)
