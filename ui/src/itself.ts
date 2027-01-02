// What an automation may do in Still itself, beside its connectors: see its person's agents, write to them, start one
// and read what one answered. It is asked for as a connector is (`still-session use still say …`, connectors.ts), and
// answered here. Whoever has automations has all of these sessions already, so none is agreed to by itself.

import { newSession, resume } from './actions'
import { rpc } from './bridge'
import { answered, named, type Space, whichSession } from './connector'
import { stateOf, tell, usedAt } from './does'
import { type Agent, type Session, isAgent, isLive, mine, proj, rt, sess, visibleProjects } from './store'

export const STILL = 'still'
/** As the person reads them where they agree to an automation (`hear`). */
export const CAN: Record<string, string> = {
  sessions: 'See your workspaces and agents', route: 'Hand a message to the agent it names', say: 'Write to your agents', start: 'Start agents', answer: 'Read what your agents answered',
}
export const READS = ['sessions', 'answer']
export const README = `\`sessions\` prints the workspaces, each with its agents: id, name, state, when it was last used.
\`say <where> <text>\` writes to an agent as the person would, and starts it first if it was stopped. It fails after 15 seconds, with why, where the agent is asking its person something or somebody is typing there. \`where\` is \`workspace\` (the agent used there last), \`workspace/session\`, or a session's id.
\`route <text>\` hands over a message that says itself where it goes: \`workspace: …\`, \`workspace/session: …\` or, for a new agent, \`workspace new: …\`. It prints JSON: \`routed\`, and with it the agent's \`id\`, \`workspace\` and the \`text\` it was given, or \`why\` not. Any text is safe to try.
\`start <workspace> [claude|codex|agy] <text>\` starts a new agent there with that as its task, and prints its id.
\`answer <where>\` prints JSON: \`done\` (true once it has finished and asks nothing), \`state\`, \`asked\` (a list: the messages it answers now, more than one where it read several together) and \`answer\`, one text to all of those. Use the id that \`say\` printed as \`where\`: which agent was used last changes.
Names are taken in any case. One that fits nothing, or several, fails and says what there is.

Where the instructions want messages brought to the agents they are for: look with \`sessions\` what there is, and hand each one over with \`say\`, whole and in its own words, without an address in front. Don't carry out what it asks, and don't add to it. Start a new agent only where the message asks for a new one, or a workspace that fits has none. One that names its workspace or session goes there and nowhere else: if it couldn't be delivered, try once more, and else say why. Where nothing fits, or several do, don't guess: ask back where the message came from, if a connector can, and say so in the summary, which names what went where.`

const spaces = (): Space[] => visibleProjects().map(p => ({ id: p.id, name: p.name, sessions: p.sessions.flatMap(id => { const s = sess(id); return s && isAgent(s.kind) && mine(s) ? [{ id, name: s.name, used: usedAt(s), live: isLive(id) }] : [] }) }))

/** What was written to an agent and its conversation doesn't have yet: until then its last answer is to something else. */
const told = new Map<string, { text: string; at: number }>()
const plain = (t: string): string => t.replace(/\s+/g, ' ').trim()

/** That it was told something by another way. */
export const began = (sid: string, text: string): void => { told.set(sid, { text: plain(text), at: Date.now() }) }

async function sayTo(sid: string, text: string): Promise<{ id: string; session: string; workspace?: string }> {
  const s = sess(sid)!
  if (!isLive(sid)) await resume(sid, true)
  await tell(sid, text, () => false, 15_000) // a check has a minute for all it does
  told.set(sid, { text: plain(text), at: Date.now() })
  return { id: sid, session: s.name, workspace: proj(s.project)?.name }
}

async function startIn(space: string, kind: Agent, text: string): Promise<{ id: string; workspace?: string }> {
  const p = proj(space), root = p?.roots[0]
  const sid = root && await newSession(kind, { rootId: root.id, quiet: true, behind: true, first: text })
  if (!sid) throw new Error('It didn’t start.')
  told.set(sid, { text: plain(text), at: Date.now() })
  return { id: sid, workspace: p!.name }
}

export async function asItself(word: string, args: string[]): Promise<string> {
  const all = spaces()
  if (word === 'sessions') return JSON.stringify(all.map(p => ({ workspace: p.name, agents: p.sessions.sort((a, b) => b.used - a.used).map(x => ({ id: x.id, name: x.name, agent: sess(x.id)!.kind, state: stateOf(sess(x.id)!), used: new Date(x.used).toISOString() })) })), null, 1)
  if (word === 'start') {
    const p = whichSession(args[0] ?? '', all, true), kind = /^(claude|codex|agy)$/.test(args[1] ?? '') && args.length > 2 ? args[1] as Agent : 'claude'
    const said = args.slice(kind === args[1] && args.length > 2 ? 2 : 1).join(' ').trim()
    if (!said) throw new Error('Say what it is to do.')
    return JSON.stringify(await startIn(p.space, kind, said))
  }
  if (word === 'route') { // that it couldn't is an answer too: the message is then for the run's agent
    try {
      const to = named(args.join(' '), all)
      if (!to) return JSON.stringify({ routed: false, why: 'It names no workspace.' })
      return JSON.stringify({ routed: true, ...await (to.session ? sayTo(to.session, to.text) : startIn(to.space!, 'claude', to.text)), text: to.text })
    } catch (e) { return JSON.stringify({ routed: false, why: String((e as { said?: string }).said ?? (e as Error)?.message ?? e) }) }
  }
  const at = whichSession(args[0] ?? '', all), s = sess(at.session)!
  if (word === 'say') {
    const said = args.slice(1).join(' ').trim()
    if (!said) throw new Error('There is no text.')
    return JSON.stringify(await sayTo(s.id, said))
  }
  return JSON.stringify(await answerOf(s))
}

/** What an agent answered last, and whether it is done with what it was told. */
export async function answerOf(s: Session): Promise<{ id: string; session: string; done: boolean; state: string; asks?: string; asked: string[]; answer: string }> {
  // Back to what it was asked, which may lie far behind: what an agent reads and notes for itself is most of its file.
  let said: { r: string; t?: string }[] = []
  for (const tail of [256 << 10, 4 << 20, 32 << 20]) {
    const r = await rpc<{ entries?: { r: string; t?: string }[]; more?: boolean }>('session.chat', { host: s.host, session: s.id, kind: s.kind, id: s.claudeId, from: 0, tail })
    said = r.entries ?? []
    if (!r.more || said.some((e, i) => e.r === 'u' && i > 0 && said[i - 1].r !== 'u')) break
  }
  const { asked, answer } = answered(said), a = rt(s.id).attn, state = stateOf(s)
  const last = told.get(s.id)
  if (last && (asked.some(t => plain(t) === last.text) || Date.now() - last.at > 120_000)) told.delete(s.id) // one that reads otherwise there isn't waited for long
  return { id: s.id, session: s.name, done: /^idle/.test(state) && !!answer && !told.has(s.id), state, ...(a && !a.acked && { asks: a.msg }), asked, answer }
}
