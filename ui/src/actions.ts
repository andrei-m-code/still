// Session lifecycle, recovery, status and navigation.

import { b64, boot, native, rpc } from './bridge'
import { activeView, checkpoint, focusedGroup, insert, locate, newGroup, removeKey, splitWith, vkey } from './layout'
import {
  type BgTask, type Canvas, type Kind, type Project, type RunRec, type Session, type Side, type View,
  afterRender, attention, basename, cv, invalidate, isLive, lastRun, proj, rootById, rt, save, sess, syncBadge, tildify, uid, uuid, ws,
} from './store'
import { type RunInfo, type TermView, onInput, onTitle, terms, termFor } from './term'
import { alert, clock, h, icon, prompt, toast } from './ui'

const runToSid = new Map<string, string>()
const exitWaiters = new Map<string, () => void>()
let windowFocused = true

// ------------------------------------------------------------ environment

let envP: Promise<{ shell: string; claude: string | null; git: string | null; claudeTheme?: string | null }> | undefined
export const envInfo = () => (envP ??= rpc('env'))

/** Claude's own theme, flipped to match Still's appearance. Keeps a daltonized or ANSI variant if the user picked one. */
function claudeTheme(userTheme: string | null | undefined): string {
  const variant = userTheme?.match(/-(daltonized|ansi)$/)?.[0] ?? ''
  // Paper: Claude's ANSI theme draws with the terminal palette, so it picks up the warm colors.
  if (ws.settings.theme === 'paper' && !variant) return 'light-ansi'
  return (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') + variant
}

function claudeSettings(userTheme: string | null | undefined): string[] {
  const cfg: Record<string, unknown> = {}
  if (ws.settings.claudeTheme !== false) cfg.theme = claudeTheme(userTheme)
  if (ws.settings.claudeHooks) cfg.hooks = JSON.parse(hooksJson()).hooks
  return Object.keys(cfg).length ? ['--settings', JSON.stringify(cfg)] : []
}

function hooksJson(): string {
  const cmd = `'${boot.worker.replace(/'/g, `'\\''`)}' hook`
  const h = (matcher?: string) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd, timeout: 5 }] }]
  return JSON.stringify({
    hooks: {
      SessionStart: h(), UserPromptSubmit: h(), Notification: h(), Stop: h(), SessionEnd: h(),
      SubagentStart: h(), SubagentStop: h(),
      PostToolUse: h(), PreToolUse: h('AskUserQuestion|ExitPlanMode|Agent|Task'),
    },
  })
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
  ws.active = canvasId
  const c = ws.canvases[canvasId]
  if (c.project) { const p = proj(c.project); if (p) p.open = true }
  save()
  invalidate('canvas', 'sidebar', 'toolbar', 'explorer', 'changes')
}

export async function openFolder(path?: string): Promise<Project | undefined> {
  path ??= (await rpc<string | null>('dialog.folder', {})) ?? undefined
  if (!path) return
  for (const p of ws.projects) {
    if (p.roots.some(r => r.path === path)) { activate(p.canvas); return p }
  }
  let info = await rpc<any>('git.info', { path }).catch(() => ({ git: false }))
  let rootPath = path
  if (info.git && info.top !== path) {
    const r = await alert(
      `Open the whole repository?`,
      `“${basename(path)}” is inside the Git repository “${basename(info.top)}”. Files and Changes can show the whole repository, or only this folder.`,
      ['Only This Folder', 'Whole Repository', 'Cancel'],
    )
    if (r === 2) return
    if (r === 1) {
      rootPath = info.top
      for (const p of ws.projects) if (p.roots.some(x => x.path === rootPath)) { activate(p.canvas); return p }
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

export async function refreshRootInfo(rootId: string): Promise<void> {
  const r = rootById(rootId)?.root
  if (!r) return
  const info = await rpc<any>('git.info', { path: r.path }).catch(() => null)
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
  const v = activeView(focusedGroup(c))
  if (v?.t === 's') return sess(v.sid)?.root
  if (v) return v.root
  if (c.lastRoot && rootById(c.lastRoot)) return c.lastRoot
  return c.project ? proj(c.project)?.roots[0]?.id : undefined
}

// ------------------------------------------------------------ sessions

function defaultName(kind: Kind, p: Project): string {
  const base = kind === 'claude' ? 'Claude' : kind === 'shell' ? 'Shell' : 'Process'
  const used = new Set(p.sessions.map(id => ws.sessions[id]?.name))
  let n = 1
  while (used.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

export interface NewOpts { rootId?: string; place?: 'tab' | Side; gid?: string; command?: string; name?: string; cwd?: string }

/** Set by the sidebar: shows an inline name field for a session. False means it was cancelled. */
let askName: ((sid: string) => Promise<boolean>) | null = null
export function onAskName(fn: (sid: string) => Promise<boolean>): void { askName = fn }

export async function newSession(kind: Kind, o: NewOpts = {}): Promise<string | undefined> {
  let rootId: string | undefined = o.rootId ?? focusedRootId() ?? ws.projects[0]?.roots[0]?.id
  if (!rootId) rootId = (await openFolder())?.roots[0]?.id
  const at = rootById(rootId)
  if (!at) return
  const { root, project } = at
  if (kind === 'process' && !o.command) {
    const r = await prompt('Add a process', `Runs in ${tildify(o.cwd ?? root.path)} and keeps running when its view is closed.`, [
      { label: 'Command', placeholder: 'npm run dev', mono: true },
      { label: 'Name', placeholder: 'Optional, e.g. web server' },
    ], 'Start')
    if (!r || !r[0].trim()) return
    o.command = r[0].trim()
    o.name = r[1].trim() || o.command.split(/\s+/).slice(0, 3).join(' ')
  }
  const s: Session = {
    id: uid(), project: project.id, root: root.id, kind, name: o.name || defaultName(kind, project), cwd: o.cwd ?? root.path,
    created: Date.now(), runs: [], command: o.command, claudeId: kind === 'claude' ? uuid() : undefined, named: !!o.name,
  }
  ws.sessions[s.id] = s
  project.sessions.push(s.id)
  project.open = true
  let c = cv()
  if (!c || (c.project && c.project !== project.id)) { activate(project.canvas); c = cv() }
  if (c) {
    checkpoint(c)
    const view: View = { t: 's', sid: s.id }
    if (o.place && o.place !== 'tab') splitWith(c, o.gid ?? c.focus, o.place, view)
    else insert(c, o.gid ?? c.focus, view)
  }
  invalidate('canvas', 'sidebar', 'toolbar')
  await new Promise<void>(r => afterRender(r))
  // A new Claude asks for its name first, so Claude starts with the right one.
  // Escape cancels the new session, as Escape on a new file's name does in a code editor.
  if (kind === 'claude' && !o.name && askName && !ws.sidebar.hidden && ws.sidebar.mode === 'sessions' && !await askName(s.id)) {
    forget(s.id)
    focusActive()
    return
  }
  if (!sess(s.id)) return
  await start(s.id, 'new')
  afterRender(() => terms.get(s.id)?.focus())
  return s.id
}

export async function start(sid: string, mode: 'new' | 'resume' | 'bg' = 'new'): Promise<boolean> {
  const s = sess(sid)
  if (!s || isLive(sid)) return !!s
  const r = rt(sid)
  const t = termFor(sid)
  const env = await envInfo().catch(() => null)
  let argv: string[]
  let envKind = 'full'
  let titled = false
  if (s.kind === 'shell') {
    argv = [env?.shell || boot.shell, '-l']
    envKind = 'login'
  } else if (s.kind === 'process') {
    argv = [env?.shell || boot.shell, '-c', s.command || 'true']
  } else {
    const claude = env?.claude || 'claude'
    const hooks = claudeSettings(env?.claudeTheme)
    const extra = splitArgs(ws.settings.claudeArgs)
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
  const hadRuns = s.runs.length > 0
  const { cols, rows } = t.size()
  const rec: RunRec = { id: uid(), started: Date.now(), mode, titled: titled || undefined }
  s.runs.push(rec)
  s.tasks = undefined
  runToSid.set(rec.id, sid)
  r.state = 'starting'
  r.agent = 'unknown'
  r.idle = undefined
  if (r.attn?.kind === 'failed') r.attn = undefined
  r.stopAt = undefined
  await save(true) // the launch intent is durable before anything starts
  invalidate('sidebar', 'headers')
  if (hadRuns) {
    const label = mode === 'resume' ? `Resumed ${clock(rec.started)}` : mode === 'bg' ? `Attached to background session ${clock(rec.started)}` : s.kind === 'shell' ? `New shell ${clock(rec.started)}` : `Started ${clock(rec.started)}`
    t.writeNote(label)
  }
  try {
    const res = await rpc<{ pid: number; child: number }>('run.spawn', { id: rec.id, cwd: s.cwd, argv, cols, rows, env: envKind, extra: { STILL_SESSION: sid } })
    rec.child = res.child
    t.attach(rec.id, true)
    t.onSynced = undefined
    const ok = await rpc<boolean>('run.attach', { id: rec.id })
    if (!ok) throw new Error('The session started but could not be reached.')
    save()
    syncBadge()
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

export async function resume(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s || isLive(sid)) return
  if (s.kind !== 'claude') { await start(sid); return }
  if (!s.claudeId) { await start(sid, 'new'); return }
  const where = await rpc<any>('fs.stat', { path: s.cwd })
  if (!where?.exists) {
    toast(`The folder ${tildify(s.cwd)} no longer exists.`, true)
    return
  }
  const transcript = await rpc<string | null>('claude.transcript', { id: s.claudeId }).catch(() => null)
  if (!transcript) {
    const r = await alert(
      'This conversation can’t be found',
      `Claude Code has no saved transcript for conversation ${s.claudeId.slice(0, 8)}. It may have expired or been removed. The terminal history above stays readable.`,
      ['Start New Conversation', 'Try Anyway', 'Cancel'],
    )
    if (r === 2) return
    if (r === 0) { newConversation(sid); return }
  }
  await start(sid, 'resume')
}

export async function newConversation(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s || isLive(sid)) return
  if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
  s.claudeId = uuid()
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
    await rpc('run.signal', { id: rec.id, sig: 9 })
    return
  }
  await rpc('run.signal', { id: rec.id, sig: 1 }) // hangup, like closing a terminal window
  r.stopAt = Date.now()
  setTimeout(() => { if (isLive(sid) && rt(sid).stopAt) { invalidate('headers'); renderEnd(sid) } }, 5000)
}

function waitExit(runId: string, ms: number): Promise<boolean> {
  return new Promise(res => {
    const t = setTimeout(() => { exitWaiters.delete(runId); res(false) }, ms)
    exitWaiters.set(runId, () => { clearTimeout(t); res(true) })
  })
}

export async function restart(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s) return
  const what = s.kind === 'process' ? `Runs “${s.command}” in ${tildify(s.cwd)}.` : s.kind === 'shell' ? `Starts a new login shell in ${tildify(s.cwd)}.` : `Resumes conversation ${s.claudeId?.slice(0, 8)} in ${tildify(s.cwd)}.`
  if (isLive(sid)) {
    const r = await alert(`Restart “${s.name}”?`, `Stops what is running now, then ${what.charAt(0).toLowerCase()}${what.slice(1)}`, ['Restart', 'Cancel'])
    if (r !== 0) return
    const rec = lastRun(s)!
    const done = waitExit(rec.id, 5000)
    await stop(sid)
    if (!(await done)) {
      await stop(sid, true)
      await waitExit(rec.id, 3000)
    }
  }
  if (s.kind === 'claude') await resume(sid)
  else await start(sid)
}

export async function archive(sid: string): Promise<void> {
  const s = sess(sid)
  if (!s) return
  if (isLive(sid)) {
    const r = await alert(`Stop and archive “${s.name}”?`, 'Archived sessions keep their history and stay searchable. The running process is stopped first.', ['Stop and Archive', 'Cancel'], 0)
    if (r !== 0) return
    await stop(sid)
  }
  s.archived = Date.now()
  hideEverywhere(sid)
  save()
  invalidate('sidebar', 'canvas')
}

export function unarchive(sid: string): void {
  const s = sess(sid)
  if (!s) return
  s.archived = undefined
  save()
  invalidate('sidebar')
}

/** Removes a stopped session at once. Undo is offered briefly; then its saved output is deleted. */
export function removeSession(sid: string): void {
  const s = sess(sid)
  if (!s || isLive(sid)) return
  const p = proj(s.project)
  const at = p?.sessions.indexOf(sid) ?? -1
  const ids = s.runs.map(x => x.id)
  const shown = Object.values(ws.canvases).some(c => !!locate(c, 's:' + sid))
  ws.trash = [...ws.trash ?? [], ...ids]
  forget(sid)
  toast(`Removed “${s.name}”`, false, {
    label: 'Undo',
    run: () => {
      ws.trash = ws.trash?.filter(x => !ids.includes(x))
      ws.sessions[sid] = s
      const q = proj(s.project)
      if (q && !q.sessions.includes(sid)) q.sessions.splice(at < 0 ? q.sessions.length : Math.min(at, q.sessions.length), 0, sid)
      save()
      invalidate('sidebar')
      if (shown) openView({ t: 's', sid }, 'focus', undefined, false)
    },
    done: () => void emptyTrash(ids),
  })
}

/** Deletes removed sessions' saved output: the given runs, or everything left over from before a quit. */
export async function emptyTrash(ids = ws.trash ?? []): Promise<void> {
  const del = ids.filter(x => ws.trash?.includes(x))
  if (!del.length) return
  await rpc('run.delete', { ids: del }).catch(() => {})
  ws.trash = ws.trash?.filter(x => !del.includes(x))
  if (!ws.trash?.length) ws.trash = undefined
  save()
}

/** Takes a session out of Still. Its saved runs are left for the caller. */
function forget(sid: string): void {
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

function hideEverywhere(sid: string): void {
  for (const c of Object.values(ws.canvases)) removeKey(c, 's:' + sid)
}

export function rename(sid: string, name: string): void {
  const s = sess(sid)
  name = name.replace(/\s+/g, ' ').trim()
  if (!s || !name || name === s.name) return
  s.name = name
  s.named = true
  save()
  invalidate('sidebar', 'headers', 'toolbar')
  // A running Claude learns the new name with /rename, typed when it's idle with an empty prompt.
  const rec = lastRun(s)
  if (s.kind === 'claude' && rec?.titled && !rec.ended) { rt(sid).pendingName = name; tellClaudeName(sid) }
}

function tellClaudeName(sid: string): void {
  const r = rt(sid)
  const t = terms.get(sid)
  const name = r.pendingName
  if (!name || !t || !r.idle || (r.attn && !r.attn.acked) || !promptEmpty(t)) return
  r.pendingName = undefined
  t.term.input('/rename ' + name)
  setTimeout(() => t.term.input('\r'), 300)
}

/** Whether Claude's prompt line holds no typed text. Dim placeholder hints don't count. */
function promptEmpty(t: TermView): boolean {
  const b = t.term.buffer.active
  for (let y = b.length - 1; y >= Math.max(0, b.length - 60); y--) {
    const line = b.getLine(y)
    if (!line || !line.translateToString(true).startsWith('❯')) continue
    for (let x = 1; x < line.length; x++) {
      const c = line.getCell(x)
      if (c && c.getChars().trim() && !c.isDim()) return false
    }
    return true
  }
  return false
}

// Typing into a session that asks for you answers it: Claude sends no event when a prompt is declined.
onInput(sid => {
  const r = rt(sid)
  if (r.attn && !r.attn.acked && r.attn.kind !== 'failed') acknowledge(sid)
})

// Claude's title is "<status> <name>": ✳ when idle or waiting on you, a spinner while it works.
// It is the truth for Working: hooks miss an Esc interrupt, and background subagents fire tool hooks while idle.
onTitle((sid, title) => {
  const s = sess(sid)
  if (s?.kind !== 'claude') return
  const m = /^(\S)\s+(.+)$/u.exec(title.trim())
  if (!m || /[\p{L}\p{N}]/u.test(m[1])) return
  const r = rt(sid)
  const idle = m[1] === '✳'
  if (r.idle !== idle) {
    r.idle = idle
    if (!idle) r.agent = 'working'
    else if (r.agent === 'working') { r.agent = 'ready'; if (!isVisible(sid)) r.unseen = true }
    invalidate('sidebar', 'headers')
    syncBadge()
  }
  if (!lastRun(s)?.titled) return
  if (r.pendingName) { tellClaudeName(sid); return }
  const name = m[2].trim()
  if (name !== s.name) { s.name = name; s.named = true; save(); invalidate('sidebar', 'headers', 'toolbar') }
})

/** A live Claude session that is working and doesn't need you. */
export function isWorking(sid: string): boolean {
  const r = rt(sid)
  return sess(sid)?.kind === 'claude' && isLive(sid) && r.state !== 'starting' && r.agent === 'working' && !(r.attn && !r.attn.acked)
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
  const key = vkey(v)
  let c = cv()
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
  const sid = ws.hiddenRecent.find(id => ws.sessions[id] && !ws.sessions[id].archived)
  if (sid) openView({ t: 's', sid }, 'here')
}

export function isVisible(sid: string): boolean {
  const c = cv()
  if (!c || !windowFocused) return false
  const at = locate(c, 's:' + sid)
  return !!at && at.g.active === at.i && (!c.zoom || c.zoom === at.g.id)
}

export function nextAttention(): void {
  const list = attention()
  if (!list.length) { toast('Nothing needs your attention.'); return }
  const c = cv()
  const cur = c && activeView(focusedGroup(c))
  const curSid = cur?.t === 's' ? cur.sid : ''
  const i = list.findIndex(x => x.sid === curSid)
  const next = list[(i + 1) % list.length]
  openView({ t: 's', sid: next.sid })
}

// ------------------------------------------------------------ end-of-run chrome

export function renderEnd(sid: string): void {
  const s = sess(sid)
  const t = terms.get(sid)
  if (!s || !t) return
  const r = rt(sid)
  const rec = lastRun(s)
  if (isLive(sid)) {
    if (r.stopAt && Date.now() - r.stopAt >= 5000) {
      t.showEnd(h('div', { class: 'endbar' },
        h('span', { class: 'msg' }, h('b', null, 'Still stopping'), ' · not responding to hangup'),
        h('button', { class: 'btn primary', onclick: () => stop(sid, true) }, 'Force Stop')))
    } else t.clearEnd()
    return
  }
  if (!rec) {
    t.showEnd(h('div', { class: 'endbar' }, h('span', { class: 'msg' }, h('b', null, 'Not started')), startButtons(s)))
    return
  }
  const when = rec.ended ? clock(rec.ended) : ''
  let msg: (string | HTMLElement)[]
  if (rec.error) msg = [h('b', null, 'Couldn’t start'), ` · ${rec.error}`]
  else if (rec.lost) msg = [h('b', null, 'Ended while Still was closed'), ' · restart or crash · showing saved output']
  else {
    const how = rec.sig ? `signal ${rec.sig}` : `exit ${rec.code ?? 0}`
    const what = s.kind === 'claude' ? (rec.mode === 'bg' ? 'Detached from background session' : 'Claude ended') : s.kind === 'shell' ? 'Shell ended' : `${s.name} stopped`
    msg = [h('b', null, what), ` · ${how}${when ? ' · ' + when : ''}`]
  }
  t.showEnd(h('div', { class: 'endbar' }, h('span', { class: 'msg' }, ...msg), startButtons(s)))
}

function startButtons(s: Session): HTMLElement[] {
  const sid = s.id
  if (s.kind === 'claude') {
    const out: HTMLElement[] = []
    if (s.bg) out.push(h('button', { class: 'btn primary', onclick: () => start(sid, 'bg') }, 'Reattach'))
    out.push(h('button', { class: 'btn' + (s.bg ? '' : ' primary'), title: s.claudeId ? `claude --resume ${s.claudeId}` : '', onclick: () => resume(sid) }, 'Resume'))
    out.push(h('button', { class: 'btn', title: 'Start a new conversation in this session', onclick: () => newConversation(sid) }, 'Start New'))
    return out
  }
  if (s.kind === 'shell') return [h('button', { class: 'btn primary', title: tildify(s.cwd), onclick: () => start(sid) }, 'New Shell')]
  return [h('button', { class: 'btn primary', title: s.command, onclick: () => start(sid) }, icon('play'), 'Restart')]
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
  exitWaiters.get(runId)?.()
  exitWaiters.delete(runId)
  if (lastRun(s)?.id !== runId) { save(); return }
  const r = rt(sid)
  r.state = st.lost ? 'lost' : 'exited'
  r.agent = 'unknown'
  r.idle = undefined
  for (const k of s.tasks ?? []) if (k.state === 'running') { k.state = 'done'; k.ended = st.ended }
  r.stopAt = undefined
  const t = terms.get(sid)
  t?.markEnded()
  // Hangup, interrupt and terminate are ordinary ways to stop, whether as a signal or as the 128+n exit code a program reports.
  const stopped = st.sig === 1 || st.sig === 2 || st.sig === 15 || st.code === 129 || st.code === 130 || st.code === 143
  const failed = !rec.userStop && !st.lost && !!(st.sig || st.code) && s.kind !== 'shell' && !stopped
  if (failed && !quiet) r.attn = { kind: 'failed', since: st.ended, msg: st.sig ? `Ended by signal ${st.sig}` : `Exited with code ${st.code}` }
  else if (r.attn?.kind !== 'failed') r.attn = undefined
  renderEnd(sid)
  save()
  invalidate('sidebar', 'headers', 'toolbar')
  syncBadge()
  if (s.kind === 'claude' && !rec.userStop && rec.mode !== 'bg' && !st.lost && !quiet) void checkBackgrounded(sid)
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

function raise(sid: string, kind: 'input' | 'question', msg: string, at?: number): void {
  const r = rt(sid)
  if (r.attn && !r.attn.acked && r.attn.kind === kind) { r.attn.msg = msg; return }
  r.attn = { kind, since: at || Date.now(), msg }
  const s = sess(sid)
  if (s && ws.settings.notifications && !windowFocused) {
    rpc('notify', { title: `${s.name} · ${proj(s.project)?.name ?? ''}`, body: msg, sid }).catch(() => {})
  }
}

const lastEv = new Map<string, string>()
const pendingAgents = new Map<string, string[]>()
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Follows the background shells and subagents a Claude session starts. Returns whether anything changed. */
function trackTasks(s: Session, ev: any): boolean {
  const d = ev.data
  if (!d || typeof d !== 'object') return false
  const list = (s.tasks ??= [])
  const at: number = ev.at || Date.now()
  const find = (id: string) => (id ? list.find(t => t.id === id) : undefined)
  const add = (t: Omit<BgTask, 'state' | 'started'>) => {
    if (find(t.id)) return
    list.push({ ...t, state: 'running', started: at })
    if (list.length > 40) list.splice(0, list.length - 40)
  }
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
      return false
    case 'PostToolUse':
      if (ev.tool === 'Bash' && str(res.backgroundTaskId)) {
        add({ id: res.backgroundTaskId, kind: 'shell', label: str(inp.description) || str(inp.command) || 'Shell', detail: str(inp.command), out: str(res.backgroundOutputPath) || undefined })
        return true
      }
      if (agentTool && str(res.agentId)) {
        const t = find(res.agentId)
        if (t) {
          t.label = str(inp.description) || t.label
          t.out = str(res.outputFile) || t.out
          if (res.status && res.status !== 'async_launched') end(t, 'done')
        }
        return true
      }
      if (/^(TaskStop|KillShell|KillBash)$/.test(ev.tool)) { end(find(str(inp.task_id) || str(inp.shell_id) || str(res.task_id)), 'stopped'); return true }
      return false
    case 'SubagentStart': {
      const id = str(d.agent_id)
      if (!id) return false
      // Subagent transcripts sit next to the session's: <session>/subagents/agent-<id>.jsonl
      const parent = str(d.transcript_path).replace(/\.jsonl$/, '')
      add({ id, kind: 'agent', label: pendingAgents.get(s.id)?.shift() || str(d.agent_type) || 'Agent', detail: str(d.agent_type), out: parent ? `${parent}/subagents/agent-${id}.jsonl` : undefined })
      return true
    }
    case 'SubagentStop':
    case 'Stop': {
      // Both list every background task still running in the session: anything missing has finished.
      if (Array.isArray(d.background_tasks)) {
        const running = d.background_tasks.filter((b: any) => b?.status === 'running' && str(b.id))
        for (const b of running) add({ id: b.id, kind: b.type === 'subagent' ? 'agent' : 'shell', label: str(b.description) || str(b.command) || str(b.agent_type), detail: str(b.command) || str(b.agent_type) })
        const live = new Set(running.map((b: any) => b.id))
        for (const t of list) if (!live.has(t.id)) end(t, 'done')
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
  return false
}

function onEvent(sid: string, ev: any): void {
  const s = sess(sid)
  if (!s || typeof ev?.event !== 'string') return
  const key = `${ev.event}:${ev.at}:${ev.use ?? ev.agent ?? ''}`
  if (lastEv.get(sid) === key) return
  lastEv.set(sid, key)
  const r = rt(sid)
  const clear = () => { if (r.attn && r.attn.kind !== 'failed') r.attn = undefined }
  if (trackTasks(s, ev)) save()
  switch (ev.event) {
    case 'SessionStart':
      if (typeof ev.session === 'string' && /^[0-9a-f-]{36}$/.test(ev.session) && ev.session !== s.claudeId) {
        if (s.claudeId) (s.claudeIds ??= []).push(s.claudeId)
        s.claudeId = ev.session
        save()
      }
      r.agent = 'ready'
      break
    case 'UserPromptSubmit':
      r.agent = 'working'
      r.unseen = false
      clear()
      break
    case 'PreToolUse':
      if (ev.tool === 'AskUserQuestion') { r.agent = 'needs'; raise(sid, 'question', 'Has a question for you', ev.at) }
      else if (ev.tool === 'ExitPlanMode') { r.agent = 'needs'; raise(sid, 'input', 'Plan ready for review', ev.at) }
      else if (r.idle === undefined) r.agent = 'working'
      break
    case 'PostToolUse':
      if (r.idle === undefined || (r.agent === 'needs' && !r.idle)) r.agent = 'working'
      clear()
      break
    case 'Notification': {
      const type = String(ev.type ?? '')
      const m = String(ev.message ?? '')
      if (type === 'permission_prompt' || (!type && /permission/i.test(m))) { r.agent = 'needs'; raise(sid, 'input', m || 'Needs your permission', ev.at) }
      else if (type === 'elicitation_dialog') { r.agent = 'needs'; raise(sid, 'question', m || 'Has a question for you', ev.at) }
      else if (type === 'idle_prompt' || /waiting for your input/i.test(m)) { if (r.agent !== 'needs') r.agent = 'ready' }
      break
    }
    case 'Stop':
      if (r.pendingName) setTimeout(() => tellClaudeName(sid), 500)
      r.agent = 'ready'
      clear()
      if (!isVisible(sid)) r.unseen = true
      break
    case 'SessionEnd':
      r.agent = 'unknown'
      r.idle = undefined
      break
  }
  invalidate('sidebar', 'headers')
  syncBadge()
}

native.info = (id, json) => {
  const sid = runToSid.get(id)
  if (!sid) return
  let info: RunInfo
  try { info = JSON.parse(json) } catch { return }
  const s = sess(sid)
  const rec = s?.runs.find(r => r.id === id)
  if (rec) rec.child = info.child
  rt(sid).state = 'live'
  terms.get(sid)?.onInfo(info)
  invalidate('sidebar', 'headers')
  syncBadge()
}
native.replay = (id, data) => { const sid = runToSid.get(id); if (sid) void terms.get(sid)?.onReplay(b64(data)) }
native.d = (id, data) => { const sid = runToSid.get(id); if (sid) terms.get(sid)?.data(b64(data)) }
native.ev = (id, json) => {
  const sid = runToSid.get(id)
  if (!sid) return
  try { onEvent(sid, JSON.parse(json)) } catch { /* malformed event */ }
}
native.exit = (id, s) => {
  const sid = runToSid.get(id)
  if (!sid) return
  const [code, sig] = s.split(' ').map(Number)
  finishRun(sid, id, { code, sig, ended: Date.now() })
}
native.closed = async id => {
  const sid = runToSid.get(id)
  const s = sid && sess(sid)
  const rec = s && s.runs.find(r => r.id === id)
  if (!sid || !rec || rec.ended) return
  const st = (await rpc<any>('run.status', { ids: [id] }).catch(() => ({})))[id]
  if (st?.s === 'live') {
    // Our connection dropped but the worker is fine: reconnect.
    const t = termFor(sid)
    t.attach(id, false)
    await rpc('run.attach', { id })
  } else if (st?.s === 'exited') finishRun(sid, id, { code: st.code, sig: st.sig, ended: st.ended })
  else finishRun(sid, id, { ended: Date.now(), lost: true })
}
native.focus = on => {
  windowFocused = on
  if (on) {
    const c = cv()
    const v = c && activeView(focusedGroup(c))
    if (v?.t === 's' && rt(v.sid).unseen) { rt(v.sid).unseen = false; invalidate('sidebar', 'headers') }
    invalidate('changes')
  }
}
native.open = sid => { if (sess(sid)) openView({ t: 's', sid }) }

// ------------------------------------------------------------ startup reconciliation

/** Reattaches surviving runs before anything is launched. Dead runs show their saved output. */
export async function reconcile(): Promise<void> {
  void emptyTrash()
  const pending: string[] = []
  for (const s of Object.values(ws.sessions)) {
    for (const rec of s.runs) runToSid.set(rec.id, s.id)
    const rec = lastRun(s)
    if (rec && !rec.ended) pending.push(rec.id)
  }
  const st = pending.length ? await rpc<Record<string, any>>('run.status', { ids: pending }).catch(() => ({} as Record<string, any>)) : {}
  for (const s of Object.values(ws.sessions)) {
    const rec = lastRun(s)
    if (!rec) continue
    const r = rt(s.id)
    if (rec.ended) {
      r.state = rec.lost ? 'lost' : 'exited'
      continue
    }
    const x = st[rec.id]
    if (x?.s === 'live') {
      r.state = 'starting'
      const t = termFor(s.id)
      t.attach(rec.id, false)
      rpc('run.attach', { id: rec.id }).then(ok => { if (!ok) native.closed(rec.id) })
    } else if (x?.s === 'exited') {
      finishRun(s.id, rec.id, { code: x.code, sig: x.sig, ended: x.ended }, false)
    } else if (x) {
      r.state = 'lost'
      finishRun(s.id, rec.id, { ended: Date.now(), lost: true }, true)
    } else {
      r.state = 'unreachable'
    }
  }
  invalidate('sidebar', 'headers', 'canvas')
  syncBadge()
}

/** Called when a session's terminal is first shown: dead sessions replay their saved output. */
const historyShown = new Set<string>()
export function ensureHistory(sid: string): void {
  if (historyShown.has(sid)) return
  const s = sess(sid)
  if (!s) return
  const rec = lastRun(s)
  if (!rec || !rec.ended || isLive(sid)) { if (rec) historyShown.add(sid); return }
  historyShown.add(sid)
  const t = termFor(sid)
  t.showHistory(rec.id).then(found => {
    if (!found && !rec.error) t.writeNote('No saved output')
    renderEnd(sid)
  })
}

export { runToSid }
