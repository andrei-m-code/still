// Automations: work that an agent does by itself, when it is time or when it is asked to. Here is what sets them off, what
// waits, and when a run is over; auto.ts decides what can be decided from texts and times, autopage.ts draws them, and
// the native side keeps their folders (native/Automations.swift, desktop/automations.go). Each is a project that the
// lists of workspaces leave out (`Project.auto`), its runs and the conversation it was set up in are its sessions.

import { uuid, type AutoRun, type AutoState, type Agent, type Project, type Session, invalidate, isIdle, isLive, isWorking, lastRun, rt, save, sess, uid, visibleProjects, ws } from './store'
import { activate, dropProject, forget, lacking, newSession, openView, raise, runAlone, setLeave, start, stop } from './actions'
import { type Auto, type Dir, type When, type With, claudeRules, codexProfile, isDue, mayUse, nextAt, readAuto, readResult, runPrompt, setupNote, writeAuto } from './auto'
import { boot, rpc, windows } from './bridge'
import { caller, wordFor } from './connector'
import { connectors, readConnectors, setUses } from './connectors'
import { newGroup } from './layout'
import { readMenu } from './menu'
import { terms } from './term'
import { toast } from './ui'
import { hear } from './lang'
import { tr } from './words'

interface There { id: string; path: string; about: string | null; instructions: string | null }
export interface Automation { id: string; path: string; project: Project; state: AutoState; about?: Auto; instructions: string }

const WEEK = 7 * 864e5, MOST = 3, LIMIT = 30 * 60e3, CHECK = 60e3
let there: There[] = [], read = 0
const projects = (): Project[] => ws.projects.filter(p => p.auto)
const made = (project: Project, x = there.find(t => t.id === project.auto!.id)): Automation =>
  ({ id: project.auto!.id, path: x?.path ?? project.roots[0].path, project, state: project.auto!, about: readAuto(x?.about), instructions: x?.instructions ?? '' })
export const automations = (): Automation[] => projects().map(p => made(p))
export const automation = (id: string): Automation | undefined => automations().find(a => a.id === id)
const ofRun = (s: Session | undefined): { a: Automation; run?: AutoRun } | undefined => {
  const p = s && ws.projects.find(p => p.id === s.project && p.auto)
  return p && { a: made(p), run: p.auto!.runs.find(r => r.id === s.run) }
}
const changed = (): void => { save(); invalidate('sidebar', 'canvas', 'headers') }
const said = (e: unknown): string => String((e as { said?: string })?.said ?? (e as Error)?.message ?? e)

/** Reads the folders again, and takes over what they are called. */
export async function readAutos(): Promise<void> {
  if (boot.web || !projects().length) return
  read = Date.now()
  const now = await rpc<There[]>('auto.list').catch(() => null)
  if (!now || JSON.stringify(now) === JSON.stringify(there)) return
  there = now
  for (const a of automations()) if (a.about && a.project.name !== a.about.name) {
    a.project.name = a.about.name
    const c = ws.canvases[a.project.canvas]
    if (c) c.name = a.about.name
  }
  changed()
}
export const lookAgain = (): void => { if (Date.now() - read > 3000) void readAutos() }

// ------------------------------------------------------------ how one stands

export const active = (a: Automation): AutoRun | undefined => a.state.runs.find(r => r.stage === 'check' || r.stage === 'running')
/** `setup`: it isn't ready, or was never agreed to. */
export const standsAs = (a: Automation): 'setup' | 'paused' | 'on' | 'off' => (!a.about?.ready || !a.state.agreed ? 'setup' : a.state.paused ? 'paused' : a.state.on ? 'on' : 'off')
export const nextOf = (a: Automation): number | undefined => (standsAs(a) === 'on' && a.about!.when ? Math.max(Date.now(), nextAt(a.about!.when, a.state.from ?? Date.now())) : undefined)
/** The connectors it wants that aren't there, or can't do it yet, by name. */
export function missing(a: Automation): string[] {
  const all = connectors()
  return [...new Set((a.about?.may.use ?? []).filter(u => { const p = u.split('.'), c = all.find(x => x.id === p[0]); return !c?.about || !(p.at(-1)! in c.about.can) || !c.project.connector!.ok }).map(u => u.split('.')[0]))]
}

/** The folders it works with, or the name of one that is gone. A workspace is known by its id, and by its name where an
 *  agent wrote that. */
export function dirsOf(list: With[]): { dirs: Dir[]; gone?: string } {
  const dirs: Dir[] = []
  for (const w of list) {
    if (w.workspace) {
      const p = visibleProjects().find(p => !p.roots[0]?.host && (p.id === w.workspace || p.name === w.workspace))
      if (!p) return { dirs, gone: w.workspace }
      dirs.push(...p.roots.map(r => ({ path: r.path, change: w.change, name: p.name })))
    } else {
      const path = w.folder!.replace(/^~(?=\/|$)/, boot.home).replace(/(.)\/+$/, '$1')
      dirs.push({ path, change: w.change, name: path.split('/').pop() || path })
    }
  }
  return { dirs }
}
/** Folders that hold everything, or Still's own: none that an automation is given. */
export const tooWide = (path: string): boolean => {
  const p = path.replace(/\/+$/, ''), own = ownFolder()
  return !p || /^[A-Za-z]:$/.test(p) || boot.home === p || boot.home.startsWith(p + '/') || p === own || p.startsWith(own + '/') || own.startsWith(p + '/')
}
const ownFolder = (): string => boot.runs.replace(/\/runs\/?$/, '')

// ------------------------------------------------------------ what its sessions may do

setLeave(s => {
  const x = ofRun(s)
  if (!x?.a.about) return
  const { dirs } = dirsOf(x.a.about.with), ok = dirs.filter(d => !tooWide(d.path)).map(d => x.run?.by === 'test' ? { ...d, change: false } : d)
  if (!s.run) return { dirs: ok.map(d => d.path) }
  const about = x.a.about
  return {
    dirs: [], rules: claudeRules(about, ok, caller(boot.worker)),
    profile: s.kind === 'codex' ? socket => codexProfile(about, ok, [`${ownFolder()}/automations/accounts`, `${ownFolder()}/automations/connectors`], socket) : undefined,
  }
})
const checks = new Map<string, string>() // a check's program, by its run at the worker: whose it is
setUses((sid, run) => {
  const x = sid ? ofRun(sess(sid)) : undefined, a = sid ? x?.a : checks.has(run) ? automation(checks.get(run)!) : undefined
  const test = (sid ? x?.run : a && active(a))?.by === 'test'
  return a && ((id, account, word) => mayUse(a.about?.may.use ?? [], id, account, word) && (!test || (sid ? 'test' : 'check')))
})

// ------------------------------------------------------------ a new one

export interface Wish { words: string; when?: When; with?: With[]; use?: string[]; agent?: 'claude' | 'codex'; asIs?: boolean }
/** What it is called until its agent names it: the first words of what was said. */
const titled = (words: string): string => {
  const first = words.trim().split(/\n|[.!?;:](?=\s|$)/)[0].trim(), s = first.length <= 40 ? first : first.slice(0, 41).replace(/\s+\S*$/, '').replace(/[\s,–-]+$/, '') + '…'
  return s ? s[0].toUpperCase() + s.slice(1) : tr('Automation')
}

export async function make(w: Wish): Promise<Automation> {
  const has = await rpc<There[]>('auto.list')
  const id = wordFor(w.words, [...has.map(x => x.id), ...projects().map(p => p.auto!.id), 'connectors', 'accounts', 'connector'])
  const about: Auto = { name: titled(w.words), icon: '', when: w.when, check: false, may: { run: [], use: w.use ?? [], web: [] }, with: w.with ?? [], ready: !!w.asIs }
  const { path } = await rpc<{ path: string }>('auto.make', { id, note: noteFor(id) })
  await rpc('auto.write', { id, name: 'automation.json', text: writeAuto(about) })
  await rpc('auto.write', { id, name: 'instructions.md', text: w.words.trim() + '\n' })
  const g = newGroup(), p: Project = { id: uid(), name: about.name, canvas: uid(), sessions: [], open: true, auto: { id, runs: [], agent: w.agent }, roots: [{ id: uid(), path, name: id, git: null }] }
  ws.projects.push(p)
  ws.canvases[p.canvas] = { id: p.canvas, name: about.name, project: p.id, tree: g, focus: g.id }
  save()
  await readAutos()
  const a = automation(id)!
  if (w.asIs) open(a)
  else await setUp(a, `set up this automation together with me. What I want: ${w.words}`)
  return a
}
const noteFor = (id: string): string => setupNote(id, windows, caller(boot.worker), connectors().filter(c => c.about).map(c => {
  const more = Object.keys(c.has).filter(x => x !== 'me')
  return `- ${c.id}: ${c.about!.name}${more.length ? ` (accounts: ${more.join(', ')})` : ''}. ${Object.entries(c.about!.can).map(([k, v]) => `\`${k}\`: ${v}`).join('; ')}`
}).join('\n'))

/** Opens the conversation it is set up in, with something to say where that is new. */
export async function setUp(a: Automation, say = 'look at how this automation is set up, and ask me what to change'): Promise<void> {
  const sid = a.state.setup
  if (sid && sess(sid)) { openView({ t: 's', sid }); return }
  await rpc('auto.make', { id: a.id, note: noteFor(a.id) }) // as this Still has it
  a.state.setup = await newSession(agentOf(a), { rootId: a.project.roots[0].id, name: tr('Setup'), first: `Read SETUP.md in this folder, then ${say}` })
  changed()
}
export const agentOf = (a: Automation): 'claude' | 'codex' => a.state.agent ?? (lacking('claude') && !lacking('codex') ? 'codex' : 'claude')

/** Its page, in the canvas of its own. */
export function open(a: Automation): void {
  activate(a.project.canvas)
  openView({ t: 'f', root: a.project.roots[0].id, path: 'automation.json', name: a.project.name, auto: a.id })
}

// ------------------------------------------------------------ on, off, and changes

const print = (a: Automation): Promise<string> => rpc<string>('auto.print', { id: a.id, use: [...new Set((a.about?.may.use ?? []).map(u => u.split('.')[0]))] })
const complain = (e: unknown): void => toast(hear(said(e)), true)

/** Agrees to it as it stands, and switches it on. */
export async function turnOn(a: Automation): Promise<void> {
  try { a.state.agreed = await print(a) } catch (e) { complain(e); return }
  Object.assign(a.state, { on: true, from: Date.now(), paused: undefined, failed: undefined })
  changed()
}
/** Switches it on as it was agreed to before. Where its files have changed since, its next run says so and pauses it. */
export function switchOn(a: Automation): void {
  if (standsAs(a) !== 'off') return
  Object.assign(a.state, { on: true, from: Date.now() })
  changed()
}
export function turnOff(a: Automation): void {
  a.state.on = false
  a.state.runs = a.state.runs.filter(r => !(r.stage === 'waiting' && r.by === 'time'))
  changed()
}
function pause(a: Automation, why: string): void {
  if (a.state.paused === why) return
  a.state.paused = why
  if (ws.settings.notifications) void rpc('notify', { title: a.project.name, body: tr('Paused: {why}', { why: hear(why) }), sid: '' }).catch(() => {})
  changed()
}

/** Changes it by its page: what a person changes there needs no second yes, if all else is as it was agreed to. */
export async function change(a: Automation, about: Auto | null, instructions?: string): Promise<void> {
  try {
    const same = !!a.state.agreed && await print(a) === a.state.agreed
    if (about) await rpc('auto.write', { id: a.id, name: 'automation.json', text: writeAuto(about) })
    if (instructions !== undefined) await rpc('auto.write', { id: a.id, name: 'instructions.md', text: instructions.trim() + '\n' })
    await readAutos()
    const now = automation(a.id)
    if (same && now) now.state.agreed = await print(now)
    if (about && now) now.state.from = Date.now()
  } catch (e) { complain(e) }
  changed()
}

export async function removeAuto(a: Automation): Promise<void> {
  a.state.on = false
  a.state.runs = a.state.runs.filter(r => r.stage !== 'waiting')
  const live = a.project.sessions.filter(isLive), runs = a.project.sessions.flatMap(sid => sess(sid)?.runs.map(r => r.id) ?? [])
  await gone(live)
  try { await rpc('auto.remove', { id: a.id }) } catch (e) { complain(e); return }
  dropProject(a.project)
  await rpc('run.delete', { ids: runs }).catch(() => {})
  void readAutos()
}
async function gone(live: string[]): Promise<void> {
  await Promise.all(live.map(sid => stop(sid)))
  for (let i = 0; i < 40 && live.some(isLive); i++) await new Promise(done => setTimeout(done, 100))
  await Promise.all(live.filter(isLive).map(sid => stop(sid, true)))
}

// ------------------------------------------------------------ runs

/** Runs it by hand, or as a test, with a few words more if there are any. */
export function runNow(a: Automation, words = '', test = false): AutoRun {
  const run: AutoRun = { id: uid().toLowerCase(), at: Date.now(), by: test ? 'test' : 'hand', words: words.trim() || undefined, stage: 'waiting' }
  a.state.runs.push(run)
  changed()
  void tick()
  return run
}
export async function stopRun(a: Automation, run: AutoRun): Promise<void> {
  if (run.stage === 'over') return
  const sid = run.sid
  over(a, run, 'stopped', '')
  if (sid) await gone([sid].filter(isLive))
}

const worked = new Set<string>(), still = new Map<string, number>() // runs whose agent was seen at work, and since when one rests
let ticking = false, last = 0
/** Looks what is due, starts what can start, and ends what is done. Every few seconds; out of sight, once a minute. */
export async function tick(): Promise<void> {
  if (ticking || boot.web) return
  ticking = true
  const now = Date.now(), since = last ? Math.min(now - last, 60e3) : 0
  last = now
  try {
    for (const a of automations()) {
      for (const run of a.state.runs) if (run.stage === 'running') await watch(a, run, since)
      if (standsAs(a) === 'on' && a.about!.when && isDue(a.about!.when, a.state.from ?? now, now)) {
        a.state.from = now
        const going = a.state.runs.filter(r => r.stage !== 'over')
        if (!going.some(r => r.stage === 'waiting' && r.by === 'time') && !(going.length && a.state.meet === 'skip')) a.state.runs.push({ id: uid().toLowerCase(), at: now, by: 'time', stage: 'waiting' })
        save()
      }
      tidy(a, now)
    }
    for (const a of automations()) {
      const run = a.state.runs.find(r => r.stage === 'waiting')
      if (!run || active(a) || settling.has(a.id) || automations().filter(active).length >= MOST) continue
      if (run.by === 'time' && (standsAs(a) !== 'on' || spare(agentOf(a)))) continue
      const mine = dirsOf(a.about?.with ?? []).dirs.filter(d => d.change).map(d => d.path)
      if (automations().some(b => active(b) && dirsOf(b.about?.with ?? []).dirs.some(d => d.change && mine.some(p => p === d.path || p.startsWith(d.path + '/') || d.path.startsWith(p + '/'))))) continue
      run.stage = 'check'
      run.began = now
      changed()
      void begin(a.id, run.id).catch(e => { const x = automation(a.id), r = x?.state.runs.find(r => r.id === run.id); if (x && r) over(x, r, 'failed', said(e)) })
    }
  } finally { ticking = false }
}

/** Whether what is left of an agent's limits is kept for its person: a run by time waits then. */
export function spare(agent: Agent): boolean {
  const u = agent === 'claude' ? ws.usage : agent === 'codex' ? ws.codexUsage : undefined
  return [u?.session, u?.week].some(w => !!w && w.resets > Date.now() && w.pct >= 80)
}

async function begin(id: string, runId: string): Promise<void> {
  await readAutos()
  const a = automation(id), run = a?.state.runs.find(r => r.id === runId)
  if (!a || !run || run.stage !== 'check') return
  if (!a.about) throw new Error('Its automation.json can’t be read.')
  if (run.by !== 'test' && await print(a) !== a.state.agreed) {
    pause(a, 'Its files have changed.')
    throw new Error('Its files have changed.')
  }
  const { dirs, gone: lost } = dirsOf(a.about.with), wide = dirs.find(d => tooWide(d.path))
  if (lost || wide) {
    const why = lost ? 'A workspace it works with is gone.' : 'It can’t be given a folder that holds everything.'
    pause(a, why)
    throw new Error(why)
  }
  await rpc('auto.state', { id })
  await rpc('auto.begin', { id, run: runId, input: '' })
  let found = ''
  if (a.about.check) {
    const file = `${a.path}/runs/${runId}/found.txt`
    const argv = windows
      ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference="Stop"; $LASTEXITCODE=0; & ./check.ps1 | Out-File -Encoding utf8 $env:STILL_FOUND; exit $LASTEXITCODE']
      : ['/bin/sh', '-c', 'exec ./check > "$STILL_FOUND" 2> "$STILL_FOUND.err"']
    const code = await runAlone(argv, a.path, { STILL_FOUND: file, ...Object.fromEntries(dirs.map((d, i) => [`STILL_WITH_${i + 1}`, d.path])) }, CHECK, at => { checks.set(at, id) })
    const text = async (p: string) => (await rpc<{ text?: string }>('fs.read', { path: p, max: 200_000 }).catch(() => null))?.text?.replace(/^\uFEFF/, '').trim() ?? ''
    found = await text(file)
    a.state.checked = Date.now()
    if ((run.stage as string) === 'over') return // stopped meanwhile
    if (code) throw new Error(code === 124 ? 'Its check took longer than a minute.' : (await text(file + '.err')).split('\n').pop() || 'Its check failed.')
    if (!found && run.by === 'time') { // nothing to do: no run, and no row in the history
      a.state.runs = a.state.runs.filter(r => r !== run)
      a.state.failed = undefined
      changed()
      return
    }
    if (!found && run.by === 'hand' && !run.words) { over(a, run, 'nothing', tr('There was nothing to do.')); return }
  }
  const ways = await Promise.all(a.about.may.use.map(async use => {
    const c = connectors().find(c => c.id === use.split('.')[0])
    return { use, what: c?.about?.can[use.split('.').at(-1)!], readme: c && (await rpc<{ text?: string }>('fs.read', { path: `${c.project.roots[0].path}/README.md`, max: 6000 }).catch(() => null))?.text }
  }))
  const agent = agentOf(a), prompt = runPrompt(a.about, a.instructions, { by: run.by, words: run.words, found }, runId, run.by === 'test' ? dirs.map(d => ({ ...d, change: false })) : dirs, caller(boot.worker), ways)
  await rpc('auto.begin', { id, run: runId, input: prompt })
  const s: Session = { id: uid(), project: a.project.id, root: a.project.roots[0].id, kind: agent, name: a.about.name, cwd: a.path, created: Date.now(), runs: [], named: true, run: runId, model: a.state.model, effort: a.state.effort,
    claudeId: agent === 'claude' ? uuid() : undefined }
  ws.sessions[s.id] = s
  a.project.sessions.push(s.id)
  run.sid = s.id
  run.stage = 'running'
  rt(s.id).first = prompt
  changed()
  if (!await start(s.id, 'new')) throw new Error(lastRun(s)?.error || 'It didn’t start.')
}

/** Looks after a run whose agent is on, or was. */
async function watch(a: Automation, run: AutoRun, since: number): Promise<void> {
  const sid = run.sid ?? '', s = sess(sid)
  if (!s) { over(a, run, 'stopped', ''); return }
  const r = rt(sid)
  if (r.state === 'starting' || r.state === 'none') return
  if (isLive(sid)) {
    if (isWorking(sid)) {
      worked.add(run.id)
      still.delete(run.id)
      run.spent = (run.spent ?? 0) + since
      if (run.spent > LIMIT) { over(a, run, 'failed', 'It took longer than 30 minutes.'); await gone([sid]) }
      return
    }
    if (!isIdle(sid)) { // it asks, or hasn't said where it is
      still.delete(run.id)
      // A question that comes before its agent says anything, as whether to trust a folder.
      const t = terms.get(sid)
      if (!r.attn && t && Date.now() - (run.began ?? 0) > 5000 && readMenu(t.term, s.kind)) { raise(sid, 'question', tr('Needs input')); changed() }
      return
    }
    const at = still.get(run.id) ?? Date.now()
    still.set(run.id, at)
    if (Date.now() - at < (worked.has(run.id) ? 4000 : 60_000)) return
  }
  const text = (await rpc<{ text?: string }>('fs.read', { path: `${a.path}/runs/${run.id}/result.json`, max: 100_000 }).catch(() => null))?.text
  if ((run.stage as string) === 'over') return
  const said = readResult(text), ended = lastRun(s)
  if (said) over(a, run, said.outcome, said.summary)
  else if (isLive(sid) && worked.has(run.id)) over(a, run, 'done', '')
  else over(a, run, 'failed', ended?.error || 'Its agent ended before it was done.')
  if (isLive(sid)) await gone([sid])
}

function over(a: Automation, run: AutoRun, outcome: NonNullable<AutoRun['outcome']>, summary: string): void {
  if (run.stage === 'over') return
  const early = run.stage === 'waiting'
  Object.assign(run, { stage: 'over', ended: Date.now(), outcome, summary: summary || undefined })
  worked.delete(run.id)
  still.delete(run.id)
  if ((outcome === 'failed' || outcome === 'stopped') && !early) void putBack(a, run.sid)
  if (outcome === 'failed' && run.by !== 'test') {
    const f = a.state.failed = [...a.state.failed ?? [], Date.now()]
    if (ws.settings.notifications) void rpc('notify', { title: a.project.name, body: tr('Failed: {why}', { why: hear(summary) }), sid: run.sid ?? '' }).catch(() => {})
    // Three in a row, over an hour at least: a train in a tunnel doesn't count as three.
    if (f.length >= 3 && f.at(-1)! - f[0] > 3600e3) pause(a, 'It failed three times in a row.')
  } else if (outcome !== 'stopped') a.state.failed = undefined
  changed()
}

/** What a run came to nothing with is forgotten, once its agent is gone, so the next one finds the same again. */
const settling = new Set<string>()
async function putBack(a: Automation, sid = ''): Promise<void> {
  settling.add(a.id)
  try {
    for (let i = 0; i < 100 && isLive(sid); i++) await new Promise(done => setTimeout(done, 100))
    await rpc('auto.state', { id: a.id, back: true }).catch(() => {})
  } finally { settling.delete(a.id) }
}

/** History is kept for a week. */
function tidy(a: Automation, now: number): void {
  const old = a.state.runs.filter(r => r.stage === 'over' && now - (r.ended ?? r.at) > WEEK && !(r.sid && isLive(r.sid)))
  if (!old.length) return
  const ids = old.flatMap(r => (r.sid && sess(r.sid)?.runs.map(x => x.id)) || [])
  for (const r of old) if (r.sid) forget(r.sid)
  a.state.runs = a.state.runs.filter(r => !old.includes(r))
  void rpc('run.delete', { ids }).catch(() => {})
  void rpc('auto.clear', { id: a.id, keep: a.state.runs.map(r => r.id) }).catch(() => {})
  changed()
}

/** Once Still is up and what it closed on is back: what was cut off before its agent began waits its turn again. */
export async function startAutos(): Promise<void> {
  if (boot.web) return
  await Promise.all([readAutos(), readConnectors()])
  for (const a of automations()) for (const r of a.state.runs) if (r.stage === 'check') { r.stage = 'waiting'; await rpc('auto.state', { id: a.id, back: true }).catch(() => {}) }
  setInterval(() => void tick(), 5000)
  void tick()
}
