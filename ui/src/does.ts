// What Spotlight can do anywhere, on a desktop, in a browser and on a phone: with sessions, people, sharing and Git.
// Each tool takes what an agent wrote and gives a plan: what it comes to in a line, whether that has to be asked first,
// and how it is done, by the functions behind the buttons. What only a desktop has is in desk.ts.

import {
  archive, effortNow, modelNow, modelOf, models, newSession, promptText, refreshCodexUsage, refreshUsage, rename, resume, setLaunch, start, stop, stopAndRemove, unarchive, follow,
} from './actions'
import { type Model } from './agy'
import { type Args, type Ask, type Plan, Slip, type Tool, describeBy, teachTools } from './ask'
import { boot, mobile, rpc } from './bridge'
import { insideRepo, readStatus, uncommitted } from './changes'
import { type CloudComputer, cloudHere, cloudNow, cloudShared, followCloud, hereName, isOnline, pauseProject, renameComputer, renameHere, shareHere, shareThis, sharedOn, through, typist, whereabouts } from './connect'
import { locale } from './lang'
import { currentView } from './layout'
import { readMenu } from './menu'
import { parse } from './porcelain'
import { type Kind, type Project, type Root, type Session, type Usage, agentName, canRun, cv, devices, invalidate, isAdmin, isAgent, isIdle, isLive, isWorking, lastRun, mine, person, proj, rt, runningTasks, save, sess, touched, visibleProjects, ws } from './store'
import { terms } from './term'
import { THEMES } from './themes'
import { timeAgo } from './ui'
import { tr } from './words'

const q = (s: string): string => JSON.stringify(s)
/** Without control characters: in a terminal those are keys. */
const text = (v: unknown, most = 4000): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\t\n]/gu, '').trim().slice(0, most) : '')
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

// ------------------------------------------------------------ what is there

/** The session in front, which “this session” means. */
export function current(): Session | undefined {
  const c = cv(), v = c && currentView(c)
  return v?.t === 's' ? sess(v.sid) : undefined
}

const stateOf = (s: Session): string => {
  const r = rt(s.id)
  if (s.archived) return 'archived'
  if (r.state === 'unreachable') return 'out of reach'
  if (r.attn && !r.attn.acked) return r.attn.kind === 'failed' ? 'failed' : r.attn.kind === 'question' ? 'asks the person a question' : 'waits for the person' // not in its words, which may be anybody's
  if (!isLive(s.id)) return lastRun(s) ? 'stopped' : 'not started'
  if (r.state === 'starting') return 'starting'
  if (!isAgent(s.kind)) return 'running'
  return isWorking(s.id) ? 'working' : isIdle(s.id) ? (r.unseen ? 'idle, finished and not looked at yet' : 'idle') : r.agent === 'needs' ? 'waits for the person' : 'running'
}
const usedAt = (s: Session): number => { const r = lastRun(s); return s.archived ?? r?.ended ?? r?.started ?? s.created }

function limits(who: string, u: Pick<Usage, 'session' | 'week'> | undefined): string {
  const one = (name: string, w?: { pct: number; resets: number }) => w ? `${name} ${Math.round(w.resets && w.resets < Date.now() ? 0 : w.pct)}% used${w.resets > Date.now() ? `, resets ${new Date(w.resets).toLocaleString(locale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}` : ''
  const all = [one('five-hour session', u?.session), one('week', u?.week)].filter(Boolean)
  return all.length ? `- ${who}: ${all.join('; ')}` : ''
}

describeBy(async () => {
  const out: string[] = [], here = cv(), computers = cloudNow().computers
  let others = false
  out.push(`Now: ${new Date().toLocaleString('en', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. The person uses Still ${mobile ? 'on a phone' : boot.web ? 'in a browser' : 'on their computer'}.`)
  out.push('## Computers')
  const people = (c?: CloudComputer) => c?.people?.length ? `; invited: ${c.people.map(g => `${q(g.name || g.email)} <${g.email}> (person ${g.id}${g.paused ? ', paused' : ''}${g.in ? '' : ', hasn’t come yet'})`).join(', ')}` : ''
  for (const d of devices()) {
    const id = d.host || cloudHere(), c = computers.find(x => x.id === id)
    out.push(d.host ? `- computer ${d.host}: ${q(ws.hosts?.[d.host]?.name || 'Server')}, ${isOnline(d.host) ? 'connected' : 'out of reach'}${c && !c.guest ? ', the person’s own' : c ? ', somebody else’s' : ''}${people(c)}`
      : `- computer here: ${q(hereName() || 'this computer')}, the one the person is at; ${id ? `linked to Still Cloud, sharing is ${cloudShared() ? 'on' : 'off'}` : 'not linked to Still Cloud, so it can’t be shared'}${people(c)}`)
  }
  for (const c of computers) if (!c.guest && c.id !== cloudHere() && !ws.hosts?.[c.id]) out.push(`- computer ${c.id}: ${q(c.name)}, ${c.online ? 'on' : 'off'}, the person’s own${people(c)}`)
  if (!cloudNow().account && !boot.web) out.push('Not signed in to Still Cloud.')
  out.push('## Workspaces')
  for (const p of visibleProjects()) {
    const c = ws.canvases[p.canvas], at = p.roots.find(r => r.host)?.host
    const roots = p.roots.map(r => `${p.roots.length > 1 ? `folder ${r.id} ` : ''}${q(r.path)}${r.git ? ` on branch ${q(r.git.branch ?? '?')}, ${uncommitted(r.id)} uncommitted files` : ', no Git'}`).join('; ')
    if (at && !isAdmin(at)) others = true
    out.push(`- workspace ${p.id}: ${q(p.name)}, on computer ${at ?? 'here'}, ${roots}${p.shared ? p.paused ? ', shared but paused' : ', shared' : ''}${c?.id === here?.id ? ', IN FRONT' : ''}`)
    const there = whereabouts(p)
    if (there.length) out.push(`  people there now: ${there.map(w => `${q(w.name.slice(0, 40))} (${w.what.slice(0, 80)})`).join(', ')}`)
  }
  out.push('## Sessions')
  const shows = visibleProjects().flatMap(p => p.sessions.map(id => ws.sessions[id])).filter(Boolean)
  const live = shows.filter(s => !s.archived && isLive(s.id)), rest = shows.filter(s => !live.includes(s)).sort((a, b) => usedAt(b) - usedAt(a))
  for (const s of [...live, ...rest.slice(0, 80)]) {
    const p = proj(s.project)
    if (!mine(s)) others = true
    const agent = isAgent(s.kind) ? `, model ${q(s.kind === 'agy' ? rt(s.id).model ?? modelOf(s) : modelNow(s) || modelOf(s) || 'default')}, effort ${s.kind === 'agy' ? s.effort ?? 'default' : effortNow(s) || 'default'}` : s.command ? `, runs ${q(s.command.slice(0, 120))}` : ''
    const tasks = runningTasks(s).length
    out.push(`- session ${s.id}: ${q(s.name)}, ${isAgent(s.kind) ? agentName(s.kind) : s.kind}, workspace ${p?.id}, ${stateOf(s)}${agent}${tasks ? `, ${tasks} background tasks` : ''}${s.muted ? ', muted' : ''}${mine(s) ? '' : `, started by ${q(person(s.host, s.owner))}`}${live.includes(s) ? '' : `, last used ${timeAgo(usedAt(s))}`}`)
  }
  if (rest.length > 80) out.push(`(${rest.length - 80} older ones that don’t run are left out)`)
  const f = current()
  if (f) out.push(`The current session is ${f.id}, ${q(f.name)}: it is the one in front of the person, and what “this session”, “here”, “it” or “say …” with nobody named means.`)
  const all = [limits('Claude', ws.usage), limits('Codex', ws.codexUsage), limits('Antigravity, Google’s models', ws.agyUsage?.gemini), limits('Antigravity, other models', ws.agyUsage?.other)].filter(Boolean)
  out.push('## Usage limits', ...(all.length ? all : ['Not known.']))
  out.push('## Models (id: name; efforts)')
  for (const k of ['claude', 'codex', 'agy'] as const) {
    const list = await modelsOf(k)
    if (list.length) out.push(`- ${agentName(k)}: ${list.map(m => `${m.id}: ${q(m.name)}${m.efforts ? ` (${m.efforts.join(', ')})` : ''}`).join('; ')}${k === 'claude' ? '. Efforts: low, medium, high, xhigh, max' : ''}`)
  }
  return { text: out.join('\n'), others }
})
/** Antigravity's are the ones Still knows already: asking for them starts it. */
const modelsOf = (k: Kind): Promise<Model[]> => k === 'agy' ? Promise.resolve(ws.agyModels?.list ?? []) : models(k)

// ------------------------------------------------------------ what is meant

export function sessionsIn(a: Args, any = false): Session[] {
  const ids: unknown[] = Array.isArray(a.sessions) ? a.sessions : a.session !== undefined ? [a.session] : []
  const all = [...new Set(ids)].map(id => { const s = sess(String(id)); if (!s) throw new Slip(`There is no session ${q(String(id))}.`); return s })
  if (!all.length) throw new Slip('Name the sessions, by id.')
  if (!any) for (const s of all) if (!canRun(s)) throw new Error(tr('{name} runs this one in the Still app on that computer.', { name: person(s.host, s.owner) }))
  return all
}
export function projectIn(id: unknown): Project {
  const p = visibleProjects().find(x => x.id === String(id))
  if (!p) throw new Slip(`There is no workspace ${q(String(id))}.`)
  return p
}
/** Sessions in a line: by name up to three, else how many. */
export const named = (all: Session[]): string => all.length > 3 ? tr('{n} {n#session|sessions}', { n: all.length }) : all.map(s => tr('“{name}”', { name: s.name })).join(', ')
const lines = (all: Session[]): string[] | undefined => all.length > 1 ? all.map(s => `${s.name} · ${proj(s.project)?.name ?? ''}`) : undefined

/** Gives a session words, and Return, once they get there whole: with nobody else typing, no question open and nothing
 *  unsent on its prompt (as the conversation's own box does, `pump` in reader.ts). Gives up after a while and says why, or without a word once `off`. */
export async function tell(sid: string, words: string, off: () => boolean, patience = 45_000): Promise<void> {
  const until = Date.now() + patience
  while (!off()) {
    const why = await once(sid, words)
    if (!why) return
    if (Date.now() > until) throw new Error(why)
    await sleep(400)
  }
  throw new Error('stopped')
}
async function once(sid: string, words: string): Promise<string> {
  const s = sess(sid), run = s && lastRun(s), r = rt(sid)
  if (!s || !run || (!isLive(sid) && r.state !== 'unreachable')) throw new Error(tr('Not running'))
  let t = terms.get(sid)
  if (!t?.live && s.host && isOnline(s.host)) { follow(sid); t = terms.get(sid) } // a phone follows only what it shows
  if (!t?.live || t.replaying || r.state === 'starting') return tr('It didn’t come up in time.')
  if (isAgent(s.kind)) {
    if (readMenu(t.term, s.kind) || r.attn && !r.attn.acked && r.attn.kind !== 'failed') return tr('It is asking you something. Answer that first.')
    const there = promptText(t)
    if (there == null) return tr('It isn’t ready for a message.')
    if (there) return tr('There is unsent text in its terminal.')
  }
  const other = typist(sid), host = isAgent(s.kind) ? through(s) : undefined, busy = (id: string) => tr('{name} is typing there.', { name: person(sharedOn(s), id) })
  if (other) return busy(other)
  if (host) try {
    const a = await rpc<{ held?: string }>('session.say', { host, session: sid, run: run.id, text: words })
    if (a.held) return busy(a.held)
    r.turn = true
    return ''
  } catch (e) { if (s.host && !/doesn.t know/.test(String((e as { said?: string }).said))) throw e }
  t.term.paste(words)
  await sleep(150)
  t.term.input('\r', true)
  const on = s.host ? undefined : through(s)
  if (on && isAgent(s.kind)) void rpc('session.said', { host: on, session: sid, run: run.id, text: words }).catch(() => {})
  r.turn = true
  return ''
}

// ------------------------------------------------------------ Git

function rootIn(a: Args): Root {
  const p = projectIn(a.workspace), r = a.folder ? p.roots.find(x => x.id === a.folder) : p.roots.find(x => x.git) ?? p.roots[0]
  if (!r) throw new Slip('There is no such folder.')
  if (!r.git) throw new Error(tr('{name} isn’t a Git repository.', { name: p.name }))
  return r
}
async function act(r: Root, op: string, more: Record<string, unknown> = {}): Promise<string> {
  const x = await rpc<{ text?: string; note?: string; error?: string }>('git.act', { root: r.path, op, ...more, host: r.host })
  if (x.error) throw new Error(x.error)
  return [x.text, x.note].filter(Boolean).join('\n').trim()
}
/** After what changes a checkout, its status is read again, and what shows it. */
async function changedIn(r: Root): Promise<void> { touched.delete(r.id); await readStatus(r.id); invalidate('changes', 'sidebar', 'toolbar') }

async function statusOf(r: Root): Promise<string> {
  const st = await readStatus(r.id)
  if (!st || st.error) throw new Error(st?.error || tr('No answer came. Try again.'))
  return [`Branch ${q(st.branch)}, ${st.upstream ? `${st.ahead} commits to push, ${st.behind} to pull` : 'not published yet'}.`, st.items.length ? '' : 'Nothing uncommitted.', ...st.items.slice(0, 300).map(i => `${i.kind} ${i.kind === 'staged' ? i.x : i.y} ${i.path}`)].filter(Boolean).join('\n')
}
async function diffOf(r: Root, only: string): Promise<string> {
  const st = await readStatus(r.id), out: string[] = []
  let room = 50_000
  for (const i of (st?.items ?? []).filter(x => !only || x.path === only || x.path.startsWith(only.replace(/\/?$/, '/')))) {
    if (room <= 0) { out.push(`(${i.kind} ${i.path}: left out, the rest is too long)`); continue }
    const d = await rpc<{ text?: string; error?: string }>('git.diff', { root: r.path, path: i.path, kind: i.kind === 'conflict' ? 'unstaged' : i.kind, host: r.host })
    const t = (d.text ?? d.error ?? '').slice(0, Math.min(room, 12_000))
    room -= t.length
    out.push(`${i.kind} ${i.path}\n${t}`)
  }
  return out.join('\n\n') || 'Nothing uncommitted there.'
}

const paths = (v: unknown): string[] => { const l = (Array.isArray(v) ? v : []).map(x => text(x, 1000)).filter(Boolean); if (l.some(x => /^([/\\]|[a-z]:[/\\])/i.test(x) || x.split(/[/\\]/).includes('..'))) throw new Slip('Name files from the workspace’s folder.'); return l }
async function git(a: Args): Promise<Plan> {
  const r = rootIn(a), op = String(a.op), name = projectIn(a.workspace).name, branch = r.git?.branch ?? ''
  const read = (says: string, run: () => Promise<string>): Plan => ({ says, looks: true, reads: true, run: async () => ({ text: await run() }) })
  const does = (says: string, title: string, ok: string, run: () => Promise<unknown>, more: Partial<Ask> = {}): Plan => ({ says, ask: { title, ok, ...more }, run: async () => { try { await run() } finally { await changedIn(r) } } })
  switch (op) {
    case 'status': return read(tr('Read the status of {name}', { name }), () => statusOf(r))
    case 'diff': return read(tr('Read the changes in {name}', { name }), () => diffOf(r, text(a.path)))
    case 'log': return read(tr('Read the history of {name}', { name }), async () => (await act(r, 'log', { max: 30 })).split('\n').map(l => { const [, h, who, at, s] = l.split('\t'); return h ? `${h} ${new Date(+at * 1000).toISOString().slice(0, 10)} ${q(s)} by ${who}` : l }).join('\n'))
    case 'branches': return read(tr('Read the branches of {name}', { name }), async () => (await act(r, 'branches')).split('\n').map(l => { const [ref, , head] = l.split('\t'); return ref.replace(/^refs\/(heads|remotes)\//, '') + (head === '*' ? ' (current)' : '') }).join('\n'))
    case 'fetch': return { says: tr('Fetch in {name}', { name }), looks: true, reads: true, run: async () => { await act(r, 'fetch'); return { text: await statusOf(r) } } }
    case 'stage': case 'unstage': {
      const l = paths(a.paths)
      if (op === 'unstage' && !l.length) throw new Slip('Name the files.')
      return { says: op === 'stage' ? tr('Stage changes in {name}', { name }) : tr('Unstage changes in {name}', { name }), lines: l.length ? l : undefined, run: async () => { await act(r, op, { paths: l }); await changedIn(r) } }
    }
    case 'commit': {
      const message = text(a.message, 8000), l = paths(a.paths)
      if (!message) throw new Slip('A commit needs a message.')
      // As the Changes panel does: what is staged, or with nothing staged everything. Git commits all that is staged in the
      // repository, also outside the folder that is open: that is named too.
      const look = async () => {
        const x = await rpc<{ raw?: string; error?: string }>('git.status', { path: r.path, host: r.host })
        if (x.raw === undefined) throw new Error(x.error || tr('No answer came. Try again.'))
        const under = insideRepo(r), up = '../'.repeat(under.split('/').length - 1), every = parse(x.raw, under).items, staged = every.filter(i => i.kind === 'staged')
        const beside = under ? parse(x.raw).items.filter(i => i.kind === 'staged' && !i.path.startsWith(under)).map(i => up + i.path) : []
        const all = !l.length && (!!a.all || !staged.length)
        return { all, files: [...new Set([...(all ? every : staged).map(i => i.path), ...l, ...beside])].sort() }
      }
      const { all, files: takes } = await look()
      if (!takes.length) throw new Slip('There is nothing to commit there.')
      return does(tr('Commit in {name}', { name }), tr('Commit {n} {n#file|files} in {name} on {branch}', { n: takes.length, name, branch }), tr('Commit'), async () => {
        const now = await look()
        if (now.all !== all || now.files.join('\n') !== takes.join('\n')) throw new Error(tr('Other files would be committed by now. Look at them again.'))
        if (l.length) await act(r, 'stage', { paths: l })
        await act(r, 'commit', { message, all })
      }, { quote: message, lines: takes })
    }
    case 'push': { const st = await readStatus(r.id); return does(tr('Push {name}', { name }), st?.upstream ? tr('Push {branch} of {name}', { branch, name }) : tr('Publish {branch} of {name}', { branch, name }), tr('Push'), () => act(r, 'push'), { final: true }) }
    case 'pull': return does(tr('Pull {branch} of {name}', { branch, name }), tr('Pull {branch} of {name}', { branch, name }), tr('Pull'), () => act(r, 'pull'))
    case 'switch': case 'branch': {
      const to = text(a.name, 200)
      if (!to) throw new Slip('Name the branch.')
      return op === 'switch' ? does(tr('Switch {name} to {branch}', { name, branch: to }), tr('Switch {name} to {branch}', { name, branch: to }), tr('Switch Branch'), () => act(r, 'switch', { name: to }))
        : does(tr('New branch {branch} in {name}', { name, branch: to }), tr('New branch {branch} in {name}', { name, branch: to }), tr('Create'), () => act(r, 'branch', { name: to }))
    }
    case 'undo_commit': return does(tr('Undo the last commit in {name}', { name }), tr('Undo the last commit in {name}', { name }), tr('Undo Commit'), () => act(r, 'undo'), { lines: [tr('Its changes stay, staged.')] })
  }
  throw new Slip('There is no such op.')
}

// ------------------------------------------------------------ the tools

/** What was said in a session last, for an agent to read. */
async function lately(s: Session): Promise<string> {
  if (isAgent(s.kind)) {
    const ask = (host?: string) => rpc<{ entries?: { r: string; t?: string; n?: string; a?: string }[]; error?: string }>('session.chat', { host, session: s.id, kind: s.kind, id: s.claudeId, from: 0, tail: 256 << 10 })
    const r = await ask(s.host)
    if (r.error) return 'Nothing has been said there yet.'
    return (r.entries ?? []).filter(e => e.r === 'u' || e.r === 'a' || e.r === 'tool').slice(-40).map(e => e.r === 'tool' ? `[used ${e.n}: ${(e.a ?? '').slice(0, 160)}]` : `${e.r === 'u' ? 'Asked' : 'Agent'}: ${(e.t ?? '').slice(0, 3000)}`).join('\n').slice(-24_000)
  }
  const b = terms.get(s.id)?.term.buffer.active, out: string[] = []
  for (let y = Math.max(0, (b?.length ?? 0) - 200); b && y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? '')
  return out.join('\n').trim() || 'It has printed nothing.'
}

/** The computer of the account that is meant: its id at Still Cloud. */
function computerIn(id: unknown): CloudComputer {
  const c = cloudNow().computers.find(x => x.id === (id === 'here' || id === undefined ? cloudHere() : String(id)))
  if (!c) throw new Error(tr('That computer isn’t linked to Still Cloud.'))
  if (c.guest) throw new Error(tr('Only the owner can do that.'))
  return c
}
const cloudPeople = async (what: Record<string, unknown>): Promise<{ link?: string }> => { const r = await rpc<{ link?: string } | null>('cloud.people', what); await followCloud(true); return r ?? {} }

const tools: Record<string, Tool> = {
  show_usage: {
    takes: '{}: shows the usage limits of the agents, with bars. Use it when the person asks about usage or limits, and say in a sentence what matters.',
    plan: () => ({ says: '', looks: true, run: async () => { if (!boot.web && !mobile) await Promise.race([Promise.all([refreshUsage(false), refreshCodexUsage()]), sleep(4000)]); return { show: 'usage' } } }),
  },
  set_model: {
    takes: '{"sessions": [ids], "model": id from the list, "effort": level}: either or both; "" goes back to the default. A session that works takes it after its turn.',
    async plan(a) {
      const all = sessionsIn(a).filter(s => isAgent(s.kind)), want: { model?: string; effort?: string } = {}
      if (!all.length) throw new Slip('Only agents have a model.')
      for (const k of new Set(all.map(s => s.kind))) {
        const list = await modelsOf(k)
        if (typeof a.model === 'string') {
          const m = list.find(x => x.id === a.model || x.name.toLowerCase() === a.model.toLowerCase())
          if (a.model && !m && (list.length || k === 'claude')) throw new Slip(`${agentName(k)} has no model ${q(a.model)}: give each agent its own, in calls of their own.`)
          want.model = m?.id ?? a.model
        }
        if (typeof a.effort === 'string') {
          const known = list.find(x => x.id === want.model)?.efforts ?? (k === 'claude' ? ['low', 'medium', 'high', 'xhigh', 'max'] : undefined)
          if (a.effort && known && !known.includes(a.effort)) throw new Slip(`The efforts are ${known.join(', ')}.`)
          if (!/^[a-z]*$/.test(a.effort)) throw new Slip('There is no such effort.')
          want.effort = a.effort
        }
      }
      if (want.model === undefined && want.effort === undefined) throw new Slip('Give a model or an effort.')
      const name = want.model ? (await modelsOf(all[0].kind)).find(m => m.id === want.model)?.name ?? want.model : want.model === '' ? tr('Default') : ''
      const to = [name, want.effort ? tr('{level} effort', { level: want.effort }) : ''].filter(Boolean).join(', ') || tr('Default')
      const tasks = () => all.reduce((n, s) => n + (isLive(s.id) ? runningTasks(s).length : 0), 0)
      const says = tr('Switch {sessions} to {model}', { sessions: named(all), model: to })
      return {
        says,
        lines: lines(all),
        get ask() { const n = tasks(); return n ? { title: says, lines: [...(lines(all) ?? []), tr('{n} background {n#task stops|tasks stop}.', { n })], ok: tr('Switch Model') } : undefined },
        run: async () => {
          const was = all.map(s => ({ s, model: s.model ?? '', effort: s.effort ?? '' }))
          for (const s of all) await setLaunch(s.id, want, true)
          return { undo: { holds: () => was.every(w => sess(w.s.id) && (w.s.model ?? '') === (want.model ?? w.model) && (w.s.effort ?? '') === (want.effort ?? w.effort)),
            run: () => { for (const w of was) void setLaunch(w.s.id, { model: w.model, effort: w.effort }) } } }
        },
      }
    },
  },
  edit_sessions: {
    takes: `{"sessions": [ids], "name": text (one session), "muted": bool, "archived": bool, "theme": id or "" for the app's}: any of them. Themes: ${THEMES.map(t => t.id).join(', ')}, light, dark.`,
    plan(a) {
      const all = sessionsIn(a), name = text(a.name, 120), says: string[] = []
      if (name && all.length > 1) throw new Slip('Name one session at a time.')
      if (name) says.push(tr('Rename {session} to “{name}”', { session: named(all), name }))
      if (typeof a.muted === 'boolean') says.push(a.muted ? tr('Mute {sessions}', { sessions: named(all) }) : tr('Unmute {sessions}', { sessions: named(all) }))
      if (typeof a.archived === 'boolean') says.push(a.archived ? tr('Archive {sessions}', { sessions: named(all) }) : tr('Unarchive {sessions}', { sessions: named(all) }))
      if (typeof a.theme === 'string') {
        if (a.theme && !['light', 'dark', ...THEMES.map(t => t.id)].includes(a.theme)) throw new Slip('There is no such theme.')
        says.push(tr('Change the theme of {sessions}', { sessions: named(all) }))
      }
      if (!says.length) throw new Slip('Say what to change.')
      const live = () => a.archived === true ? all.filter(s => isLive(s.id)).length : 0, line = says.join(', ')
      return {
        says: line,
        mild: true,
        get ask() { const n = live(); return n ? { title: line, lines: [...(lines(all) ?? []), tr('{n} running {n#session stops|sessions stop}.', { n })], ok: tr('Stop and Archive') } : undefined },
        run: async () => {
          const was = all.map(s => ({ s, name: s.name, muted: s.muted, theme: s.theme, archived: s.archived }))
          for (const s of all) {
            if (name) rename(s.id, name)
            if (typeof a.muted === 'boolean') s.muted = a.muted || undefined
            if (typeof a.theme === 'string') { s.theme = a.theme || undefined; terms.get(s.id)?.applySettings() }
            if (a.archived === true && !s.archived) await archive(s.id, true)
            if (a.archived === false) unarchive(s.id)
          }
          save()
          invalidate('sidebar', 'headers', 'canvas')
          const now = all.map(s => [s.name, s.muted, s.theme, !!s.archived].join('\n'))
          return { undo: { holds: () => all.every((s, i) => sess(s.id) && [s.name, s.muted, s.theme, !!s.archived].join('\n') === now[i]), run: () => {
            for (const w of was) {
              if (w.s.name !== w.name) rename(w.s.id, w.name)
              w.s.muted = w.muted; w.s.theme = w.theme; w.s.archived = w.archived
              terms.get(w.s.id)?.applySettings()
            }
            save()
            invalidate('sidebar', 'headers', 'canvas')
          } } }
        },
      }
    },
  },
  send_message: {
    takes: '{"sessions": [ids], "text": the message}: writes to agents, as the person would. Write it as the person’s own words to that agent, in full. To a shell the text is a command that runs. A session has to be running: resume it first, in the same answer.',
    plan(a) {
      const all = sessionsIn(a, true), words = text(a.text, 20_000)
      if (!words) throw new Slip('There is no text.')
      const own = all.length === 1 && mine(all[0]) && isAgent(all[0].kind)
      return {
        says: tr('Message {sessions}', { sessions: named(all) }),
        quote: words,
        ask: own ? undefined : { title: isAgent(all[0].kind) ? tr('Send this to {sessions}', { sessions: named(all) }) : tr('Run this in {name}', { name: named(all) }), lines: lines(all), quote: words, ok: isAgent(all[0].kind) ? tr('Send') : tr('Run'), final: true },
        run: async off => {
          const went = await Promise.allSettled(all.map(s => tell(s.id, words, off))), bad = went.flatMap((w, i) => w.status === 'rejected' ? [`${all.length > 1 ? all[i].name + ': ' : ''}${String(w.reason?.message ?? w.reason)}`] : [])
          if (bad.length) throw new Error(bad.join(' '))
        },
      }
    },
  },
  new_session: {
    takes: `{"kind": "claude" | "codex" | "agy" (Antigravity)${mobile ? '' : ' | "shell" | "process"'}, "workspace": id, "name": text, "message": what to ask the agent first${mobile ? '' : ', "command": what the process runs'}}`,
    plan(a) {
      const kind = String(a.kind) as Kind, p = projectIn(a.workspace), r = p.roots[0], message = text(a.message, 20_000), command = text(a.command), name = text(a.name, 120)
      if (!isAgent(kind) && (mobile || (kind !== 'shell' && kind !== 'process')) || !r) throw new Slip('There is no such kind of session.')
      if (kind === 'process' && !command) throw new Slip('A process needs its command.')
      if (kind === 'shell' && message) throw new Slip('Use a process for a command, or send_message to a shell.')
      const what = isAgent(kind) ? agentName(kind) : kind === 'shell' ? tr('Shell') : tr('Process')
      return {
        says: tr('Start {what} in {name}', { what: name ? `${what} “${name}”` : what, name: p.name }),
        quote: message || undefined,
        ask: kind === 'process' ? { title: tr('Run this in {name}', { name: p.name }), quote: command, ok: tr('Run') } : undefined,
        run: async off => {
          const sid = await newSession(kind, { rootId: r.id, name: name || (kind === 'process' ? command.split(/\s+/).slice(0, 3).join(' ') : undefined), command: command || undefined, quiet: true })
          if (!sid) throw new Error(tr('It didn’t start.'))
          if (message) await tell(sid, message, off, 60_000)
          return { away: !mobile }
        },
      }
    },
  },
  resume: {
    takes: '{"sessions": [ids]}: starts sessions that aren’t running, an agent in its conversation.',
    plan(a) {
      const all = sessionsIn(a).filter(s => !isLive(s.id)), cmd = all.filter(s => s.kind === 'process')
      if (!all.length) throw new Slip('They run already.')
      const says = tr('Start {sessions}', { sessions: named(all) })
      return { says, ask: cmd.length ? { title: says, lines: cmd.map(s => `${s.name}: ${s.command ?? ''}`), ok: tr('Start') } : undefined, run: async () => {
        for (const s of all) await (isAgent(s.kind) ? resume(s.id, true) : start(s.id))
        const not = all.filter(s => !isLive(s.id))
        if (not.length) throw new Error(tr('Didn’t start: {sessions}', { sessions: named(not) }))
      } }
    },
  },
  stop: {
    takes: '{"sessions": [ids]}: ends what runs in them. They stay, and can be resumed.',
    plan(a) {
      const all = sessionsIn(a, true).filter(s => isLive(s.id))
      if (!all.length) throw new Slip('None of them runs.')
      return { says: tr('Stop {sessions}', { sessions: named(all) }), ask: { title: tr('Stop {sessions}', { sessions: named(all) }), lines: lines(all), ok: tr('Stop') }, run: async () => { for (const s of all) await stop(s.id) } }
    },
  },
  remove: {
    takes: '{"sessions": [ids]}: takes sessions out of Still for good, stopping them first. Archiving them keeps them.',
    plan(a) {
      const all = sessionsIn(a)
      return { says: tr('Remove {sessions}', { sessions: named(all) }), ask: { title: tr('Remove {sessions}', { sessions: named(all) }), lines: [...(lines(all) ?? []), tr('Their history goes with them.')], ok: tr('Remove'), final: true }, run: async () => { await Promise.all(all.map(s => stopAndRemove(s.id, true))) } }
    },
  },
  read_session: {
    takes: '{"session": id}: brings back the end of its conversation, or of what a shell or process printed. Use it to say what an agent is at or came to.',
    plan(a) { const [s] = sessionsIn(a, true); return { says: tr('Read “{name}”', { name: s.name }), looks: true, reads: true, run: async () => ({ text: await lately(s) }) } },
  },
  git: {
    takes: '{"workspace": id, "op": one of status, diff (with "path" for less), log, branches, fetch, stage or unstage ("paths"), commit ("message", and "paths" or "all"), push, pull, switch or branch ("name"; branch makes a new one), undo_commit, "folder": id when there are several}. Before a commit without a message from the person, read the diff and the log, and write the message as those before it are written. A commit and a push can go in one answer. Discarding changes can’t be done here.',
    plan: git,
  },
  invite: {
    takes: '{"computer": "here" or id, "email": address}: invites somebody to one of the person’s own computers.',
    plan(a) {
      const c = computerIn(a.computer), email = text(a.email, 200)
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw new Slip('That is no email address.')
      return { says: tr('Invite {email} to {name}', { email, name: c.name }), ask: { title: tr('Invite {email} to {name}', { email, name: c.name }), lines: [tr('That is close to handing over the whole computer: they can use every shared workspace and its agents.')], ok: tr('Invite'), final: true }, run: async () => {
        const r = await cloudPeople({ act: 'invite', id: c.id, email })
        if (r.link) { await rpc('clip.write', { text: r.link }); return { text: 'There is no account with that address yet: an invite link was copied to the clipboard, for the person to send. It works once, within a week.' } }
      } }
    },
  },
  person: {
    takes: '{"person": id, "act": "pause" | "unpause" | "remove"}: keeps somebody who was invited out for now, lets them back in, or ends their access.',
    plan(a) {
      const g = cloudNow().computers.flatMap(c => c.guest ? [] : c.people ?? []).find(x => x.id === String(a.person)), act = String(a.act)
      if (!g || !['pause', 'unpause', 'remove'].includes(act)) throw new Slip('There is no such person, or act.')
      const name = g.name || g.email, says = act === 'pause' ? tr('Pause {name}’s access', { name }) : act === 'unpause' ? tr('Let {name} back in', { name }) : tr('Remove {name}', { name })
      return { says, ask: { title: says, lines: act === 'remove' ? [tr('What they have open closes at once, and the sessions they started stop.')] : undefined, ok: act === 'pause' ? tr('Pause') : act === 'unpause' ? tr('Let Back In') : tr('Remove'), final: act === 'remove' },
        run: async () => { await cloudPeople(act === 'remove' ? { act, id: g.id } : { act: 'pause', id: g.id, on: act === 'pause' }) } }
    },
  },
  share: {
    takes: `{"workspace": id, "on": bool}: shares a workspace of this computer with the person's other devices and whoever is invited, or, for one that is shared, pauses it for others or lets them back.${boot.web || mobile ? '' : ' Or {"computer": "here", "on": bool}: switches sharing this computer on or off for everyone.'}`,
    plan(a) {
      const on = a.on !== false
      if (a.workspace === undefined) {
        if (boot.web || mobile || !cloudHere()) throw new Error(tr('That computer isn’t linked to Still Cloud.'))
        return { says: on ? tr('Share this {computer}') : tr('Stop sharing this {computer}'), ask: { title: on ? tr('Share this {computer}') : tr('Stop sharing this {computer}'), lines: on ? undefined : [tr('Nobody can reach it then, your other devices included.')], ok: on ? tr('Share') : tr('Stop Sharing') },
          run: async () => { await shareThis(on); if (cloudShared() !== on) throw new Error(tr('That didn’t go through.')) } }
      }
      const p = projectIn(a.workspace)
      if (!p.shared && !on) throw new Slip('It isn’t shared.')
      if (p.shared && !!p.paused === !on) throw new Slip(on ? 'It is shared already.' : 'It is paused already.')
      if (!p.shared && !cloudHere()) throw new Error(tr('That computer isn’t linked to Still Cloud.'))
      const says = on ? tr('Share {name}', { name: p.name }) : tr('Pause {name} for others', { name: p.name })
      return { says, ask: { title: says, lines: on ? [tr('Your other devices and everyone you invited can use it and its agents.')] : undefined, ok: on ? tr('Share') : tr('Pause') }, run: async () => {
        const now = (): boolean => { const x = proj(p.id); return !!x?.shared && !x.paused }
        await (p.shared ? pauseProject(p) : shareHere(p))
        for (let i = 0; i < 30 && now() !== on; i++) await sleep(100)
        if (now() !== on) throw new Error(tr('That didn’t go through.'))
      } }
    },
  },
  rename_computer: {
    takes: '{"computer": "here" or id, "name": text}',
    plan(a) {
      const name = text(a.name, 80), c = cloudNow().computers.find(x => !x.guest && x.id === (a.computer === 'here' ? cloudHere() : a.computer))
      if (!name || (!c && (a.computer !== 'here' || boot.web || mobile))) throw new Slip('There is no such computer of the person’s own, or no name.')
      const was = c?.name ?? hereName()
      return { says: tr('Name the computer “{name}”', { name }), run: async () => {
        const call = (to: string) => c ? renameComputer(c, to) : Promise.resolve(renameHere(to))
        await call(name)
        return was ? { undo: { holds: () => (c ? cloudNow().computers.find(x => x.id === c.id)?.name : hereName()) === name, run: () => void call(was) } } : undefined
      } }
    },
  },
  open_web: {
    takes: '{"page": "app" | "account"}: opens Still on the web, or the account’s page, in the browser.',
    plan(a) { return { says: a.page === 'account' ? tr('Open your account on the web') : tr('Open Still on the web'), looks: true, run: async () => { await rpc('open.url', { url: (cloudNow().url || 'https://stilldesk.dev') + (a.page === 'account' ? '/account' : '/app/') }); return { away: true } } } },
  },
}
teachTools(tools)
