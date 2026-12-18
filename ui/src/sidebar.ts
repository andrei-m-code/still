// Left column: Sessions, Files and Changes.

import {
  acknowledge, activate, archive, deleteSession, newCanvas, newConversation, newSession, openFolder, openView, refreshRootInfo,
  rename, restart, resume, start, stop, unarchive,
} from './actions'
import { rpc } from './bridge'
import { dragFrom } from './canvas'
import { changes } from './changes'
import { explorer } from './explorer'
import { keyLabel } from './keymap'
import { activeView, focusedGroup, locate } from './layout'
import {
  type Project, type Session, attention, cv, invalidate, isLive, lastRun, on, proj, rt, save, sess, tildify, ws,
} from './store'
import { type MenuItem, alert, h, ibtn, icon, kindIcon, menuAt, popup, prompt, timeAgo } from './ui'
import { openSettings } from './settings'

const sb = () => document.getElementById('sidebar')!
let bodyEl: HTMLElement
let sessionsEl: HTMLElement
let modesEl: HTMLElement

export function buildSidebar(): void {
  const s = sb()
  modesEl = h('div', { class: 'seg sb-modes', role: 'tablist' })
  sessionsEl = h('div', { class: 'sess-list' })
  bodyEl = h('div', { class: 'sb-body' })
  s.replaceChildren(
    h('div', { class: 'sb-head' }, h('div', { class: 'grow', 'data-drag': '1', style: { alignSelf: 'stretch' } }),
      ibtn('sidebar', `Hide Sidebar  ${keyLabel('toggleSidebar')}`, () => toggleSidebar())),
    modesEl,
    bodyEl,
    h('div', { class: 'sb-foot' },
      h('div', { class: 'grow' }, h('button', { class: 'tbtn', onclick: () => openFolder() }, icon('folder'), 'Open Folder…')),
      ibtn('gear', 'Settings', () => openSettings())),
  )
  renderModes()
  renderBody()
  resizer()
}

export function toggleSidebar(): void {
  ws.sidebar.hidden = !ws.sidebar.hidden
  document.body.classList.toggle('sb-hidden', ws.sidebar.hidden)
  save()
  invalidate('toolbar')
}

export function setMode(m: 'sessions' | 'files' | 'changes'): void {
  if (ws.sidebar.hidden) toggleSidebar()
  ws.sidebar.mode = m
  save()
  renderModes()
  renderBody()
}

function renderModes(): void {
  const mk = (m: 'sessions' | 'files' | 'changes', label: string, k: string) =>
    h('button', { class: ws.sidebar.mode === m ? 'on' : '', role: 'tab', 'aria-selected': String(ws.sidebar.mode === m), title: `${label}  ${keyLabel(k)}`, onclick: () => setMode(m) }, label)
  modesEl.replaceChildren(mk('sessions', 'Sessions', 'modeSessions'), mk('files', 'Files', 'modeFiles'), mk('changes', 'Changes', 'modeChanges'))
}

function renderBody(): void {
  const m = ws.sidebar.mode
  const want = m === 'sessions' ? sessionsEl : m === 'files' ? explorer.el : changes.el
  if (bodyEl.firstElementChild !== want) {
    bodyEl.replaceChildren(want)
    bodyEl.scrollTop = 0
  }
  if (m === 'sessions') renderSessions()
  else if (m === 'files') explorer.update()
  else changes.update(true)
}

function resizer(): void {
  const r = document.getElementById('sb-resize')!
  r.addEventListener('pointerdown', e => {
    e.preventDefault()
    r.setPointerCapture(e.pointerId)
    r.classList.add('on')
    document.body.classList.add('resizing-x')
    const move = (ev: PointerEvent) => {
      ws.sidebar.w = Math.max(208, Math.min(440, ev.clientX))
      document.documentElement.style.setProperty('--sbw', ws.sidebar.w + 'px')
    }
    const up = () => {
      r.removeEventListener('pointermove', move)
      r.removeEventListener('pointerup', up)
      r.classList.remove('on')
      document.body.classList.remove('resizing-x')
      save()
    }
    r.addEventListener('pointermove', move)
    r.addEventListener('pointerup', up)
  })
  r.addEventListener('dblclick', () => {
    ws.sidebar.w = 264
    document.documentElement.style.setProperty('--sbw', '264px')
    save()
  })
}

// ------------------------------------------------------------ sessions

function selectedSid(): string | undefined {
  const c = cv()
  const v = c && activeView(focusedGroup(c))
  return v?.t === 's' ? v.sid : undefined
}

function statusText(s: Session): HTMLElement | null {
  const r = rt(s.id)
  if (r.attn && !r.attn.acked) {
    if (r.attn.kind === 'failed') return h('span', { class: 'st failed', title: r.attn.msg }, h('i'), r.attn.msg.replace('Exited with code', 'Exit'))
    return h('span', { class: 'st input', title: r.attn.msg }, h('i'), r.attn.kind === 'question' ? 'Question' : 'Needs input')
  }
  if (r.state === 'starting') return h('span', { class: 'st starting' }, 'Starting…')
  if (r.state === 'unreachable') return h('span', { class: 'st dead', title: 'Its worker did not answer. It may still be running.' }, 'Unknown')
  if (isLive(s.id)) {
    const ports = r.ports?.length ? h('span', { class: 'port', title: 'Listening ports' }, r.ports.slice(0, 2).map(p => ':' + p).join(' ')) : null
    if (s.kind === 'claude') {
      if (r.agent === 'working') return h('span', { class: 'st working' }, h('i'), 'Working')
      if (r.unseen) return h('span', { class: 'st unseen', title: 'Finished while you were away' }, h('i'), 'Done')
      return ports
    }
    if (s.kind === 'process') return ports ?? h('span', { class: 'st dead' }, 'Running')
    return ports
  }
  const rec = lastRun(s)
  if (!rec) return null
  if (rec.error) return h('span', { class: 'st failed' }, 'Failed')
  return h('span', { class: 'st dead', title: rec.ended ? new Date(rec.ended).toLocaleString() : '' }, rec.lost ? 'Ended' : 'Exited')
}

function onCanvasAnywhere(sid: string): boolean {
  return Object.values(ws.canvases).some(c => !!locate(c, 's:' + sid))
}

function sessionMenu(s: Session): MenuItem[] {
  const live = isLive(s.id)
  const r = rt(s.id)
  const items: MenuItem[] = []
  if (r.attn && !r.attn.acked) items.push({ label: 'Acknowledge', run: () => acknowledge(s.id) }, { sep: true })
  items.push(
    { label: 'Open', run: () => openView({ t: 's', sid: s.id }) },
    { label: 'Open Here', run: () => openView({ t: 's', sid: s.id }, 'here') },
    { label: 'Open to the Right', run: () => { const c = cv(); if (c) openView({ t: 's', sid: s.id }, 'here', { gid: c.focus, side: 'right' }) } },
    { sep: true },
    { label: 'Rename…', run: () => beginRename(s.id) },
  )
  if (live) items.push({ label: 'Stop', run: () => stop(s.id) }, { label: 'Force Stop', run: () => stop(s.id, true) })
  else if (s.kind === 'claude') items.push({ label: 'Resume Conversation', run: () => resume(s.id) }, { label: 'New Conversation', run: () => newConversation(s.id) })
  else items.push({ label: s.kind === 'shell' ? 'New Shell' : 'Start', run: () => start(s.id) })
  items.push({ label: 'Restart…', run: () => restart(s.id) })
  if (s.kind === 'process') {
    items.push({ label: 'Edit Command…', run: async () => {
      const v = await prompt('Edit command', `Runs in ${tildify(s.cwd)}. The change applies on the next start.`, [{ label: 'Command', value: s.command, mono: true }], 'Save')
      if (v && v[0].trim()) { s.command = v[0].trim(); save() }
    } })
  }
  const ports = r.ports ?? []
  if (ports.length) items.push({ sep: true }, ...ports.map(p => ({ label: `Open http://localhost:${p}`, run: () => rpc('open.url', { url: `http://localhost:${p}` }) })))
  items.push({ sep: true }, { label: 'Reveal Folder in Finder', run: () => rpc('reveal', { path: s.cwd }) })
  if (s.claudeId) items.push({ label: 'Copy Conversation ID', run: () => rpc('clip.write', { text: s.claudeId }) })
  items.push({ sep: true })
  if (s.archived) items.push({ label: 'Unarchive', run: () => unarchive(s.id) })
  else items.push({ label: 'Archive', run: () => archive(s.id) })
  items.push({ label: 'Delete History…', disabled: live, run: () => deleteSession(s.id) })
  return items
}

let renaming: string | null = null
function beginRename(sid: string): void {
  if (ws.sidebar.mode !== 'sessions') setMode('sessions')
  renaming = sid
  renderSessions()
}

function sessionRow(s: Session, sel: string | undefined, nest = false): HTMLElement {
  const live = isLive(s.id)
  const row = h('div', {
    class: 'row sess' + (nest ? ' nest' : '') + (s.id === sel ? ' sel' : '') + (!live && !onCanvasAnywhere(s.id) ? ' off' : ''),
    role: 'button', tabindex: '-1', title: `${s.name} · ${tildify(s.cwd)}${s.command ? '\n' + s.command : ''}`,
  })
  const name = renaming === s.id
    ? (() => {
        const i = h('input', { class: 'rename', value: s.name, spellcheck: 'false' }) as HTMLInputElement
        const done = (ok: boolean) => { if (renaming !== s.id) return; renaming = null; if (ok) rename(s.id, i.value); renderSessions() }
        i.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false) })
        i.addEventListener('blur', () => done(true))
        requestAnimationFrame(() => { i.focus(); i.select() })
        return i
      })()
    : h('span', { class: 'name' }, s.name)
  const acts = h('span', { class: 'acts' })
  if (live) acts.append(ibtn('stop', 'Stop', () => stop(s.id)))
  else if (s.kind === 'claude' && lastRun(s)) acts.append(ibtn('play', 'Resume conversation', () => resume(s.id)))
  else acts.append(ibtn('play', s.kind === 'shell' ? 'New shell' : 'Start', () => start(s.id)))
  acts.append(ibtn('more', 'More', e => menuAt(e.currentTarget as Element, sessionMenu(s))))
  const st = statusText(s)
  row.append(h('span', { class: 'glyph' }, icon(kindIcon(s.kind))), name, st ? h('span', { class: 'meta hide-on-hover' }, st) : '', acts)
  if (renaming !== s.id) {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.acts')) return
      dragFrom(e, () => ({ view: { t: 's', sid: s.id }, label: s.name, icon: kindIcon(s.kind) }), () => openView({ t: 's', sid: s.id }))
    })
    row.addEventListener('dblclick', e => { if (!(e.target as HTMLElement).closest('.acts')) beginRename(s.id) })
  }
  row.addEventListener('contextmenu', e => { e.preventDefault(); void popup(sessionMenu(s), e.clientX, e.clientY) })
  return row
}

function projectMenu(p: Project): MenuItem[] {
  const root = p.roots[0]
  return [
    { label: 'New Claude', key: keyLabel('newClaude'), run: () => newSession('claude', { rootId: root?.id }) },
    { label: 'New Shell', key: keyLabel('newShell'), run: () => newSession('shell', { rootId: root?.id }) },
    { label: 'Add Process…', run: () => newSession('process', { rootId: root?.id }) },
    { sep: true },
    { label: 'Rename…', run: async () => { const v = await prompt('Rename project', '', [{ value: p.name }], 'Rename'); if (v?.[0].trim()) { p.name = v[0].trim(); const c = ws.canvases[p.canvas]; if (c) c.name = p.name; save(); invalidate('sidebar', 'toolbar') } } },
    { label: 'Reveal in Finder', run: () => root && rpc('reveal', { path: root.path }) },
    { label: 'Refresh Branch', run: () => p.roots.forEach(r => refreshRootInfo(r.id)) },
    { sep: true },
    { label: 'Remove from Still…', run: () => removeProject(p) },
  ]
}

async function removeProject(p: Project): Promise<void> {
  const live = p.sessions.filter(isLive)
  if (live.length) {
    await alert(`“${p.name}” has ${live.length} running session${live.length === 1 ? '' : 's'}`, 'Stop them before removing the project.', ['OK'])
    return
  }
  const r = await alert(`Remove “${p.name}” from Still?`, 'Its saved layout and session list are removed. Project files and saved terminal history on disk are not touched.', ['Remove', 'Cancel'], 0)
  if (r !== 0) return
  for (const sid of p.sessions) delete ws.sessions[sid]
  delete ws.canvases[p.canvas]
  ws.projects = ws.projects.filter(x => x !== p)
  if (ws.active === p.canvas) ws.active = ws.projects[0]?.canvas ?? Object.keys(ws.canvases)[0] ?? null
  save()
  invalidate('sidebar', 'canvas', 'toolbar', 'explorer', 'changes')
}

export function renderSessions(): void {
  if (ws.sidebar.mode !== 'sessions' || !sessionsEl) return
  const sel = selectedSid()
  const out: HTMLElement[] = []

  const attn = attention()
  if (attn.length) {
    const inputs = attn.filter(x => x.a.kind !== 'failed').length
    const head = inputs ? `${inputs} need${inputs === 1 ? 's' : ''} you` : `${attn.length} failed`
    out.push(h('div', { class: 'attn' + (inputs ? '' : ' failed-only'), role: 'region', 'aria-label': 'Needs attention' },
      h('div', { class: 'head' }, icon('warn'), head, h('span', { class: 'grow' }), h('span', { class: 'meta dim', style: { fontWeight: '400', fontSize: '11px' } }, keyLabel('nextAttention'))),
      attn.map(({ sid, a }) => {
        const s = sess(sid)!
        return h('div', { class: 'row', title: a.msg, onclick: () => openView({ t: 's', sid }) },
          h('span', { class: 'name' }, s.name),
          h('span', { class: 'meta hide-on-hover' }, proj(s.project)?.name ?? ''),
          h('span', { class: 'acts' }, ibtn('check', 'Acknowledge', () => acknowledge(sid))))
      })))
  }

  const mixed = Object.values(ws.canvases).filter(c => !c.project)
  if (mixed.length) {
    out.push(h('div', { class: 'sec' }, h('span', { class: 'grow' }, 'Canvases'), ibtn('plus', 'New Canvas', () => promptCanvas())))
    for (const c of mixed) {
      const row = h('div', { class: 'row' + (ws.active === c.id ? ' sel' : ''), onclick: () => activate(c.id) },
        h('span', { class: 'glyph' }, icon('canvas')), h('span', { class: 'name' }, c.name))
      row.addEventListener('contextmenu', e => {
        e.preventDefault()
        void popup([
          { label: 'Rename…', run: async () => { const v = await prompt('Rename canvas', '', [{ value: c.name }], 'Rename'); if (v?.[0].trim()) { c.name = v[0].trim(); save(); invalidate('sidebar', 'toolbar') } } },
          { label: 'Delete Canvas', run: () => { delete ws.canvases[c.id]; if (ws.active === c.id) ws.active = ws.projects[0]?.canvas ?? null; save(); invalidate('sidebar', 'canvas', 'toolbar') } },
        ], e.clientX, e.clientY)
      })
      out.push(row)
    }
  }

  out.push(h('div', { class: 'sec' }, h('span', { class: 'grow' }, 'Projects'),
    ibtn('canvas', 'New Canvas', () => promptCanvas()), ibtn('plus', 'Open Folder', () => openFolder())))

  if (!ws.projects.length) {
    out.push(h('div', { class: 'empty-side' }, h('b', null, 'No projects yet. '), 'Open a folder to start Claude, shells and processes in it.'))
  }

  const activeProject = cv()?.project
  for (const p of ws.projects) {
    const root = p.roots[0]
    const branch = root?.git?.branch
    const head = h('div', { class: 'row proj' + (p.open ? ' open' : '') + (activeProject === p.id ? ' cur' : ''), title: root ? tildify(root.path) : '' },
      h('span', { class: 'glyph', onclick: (e: MouseEvent) => { e.stopPropagation(); p.open = !p.open; save(); renderSessions() } }, icon('chev', 'chev')),
      h('span', { class: 'name' }, p.name),
      branch ? h('span', { class: 'meta hide-on-hover' }, h('span', { class: 'branch', title: branch }, root.git?.worktree ? 'worktree · ' : '', h('span', null, branch))) : null,
      h('span', { class: 'acts' },
        ibtn('plus', 'New…', e => menuAt(e.currentTarget as Element, projectMenu(p).slice(0, 3))),
        ibtn('more', 'More', e => menuAt(e.currentTarget as Element, projectMenu(p)))))
    head.addEventListener('click', () => { activate(p.canvas); p.open = true; renderSessions() })
    head.addEventListener('contextmenu', e => { e.preventDefault(); void popup(projectMenu(p), e.clientX, e.clientY) })
    out.push(head)
    if (!p.open) continue
    const list = p.sessions.map(id => ws.sessions[id]).filter((s): s is Session => !!s && !s.archived)
    const active = list.filter(s => isLive(s.id) || onCanvasAnywhere(s.id) || s.pinned || !lastRun(s))
    const history = list.filter(s => !active.includes(s))
    const kids = h('div', { class: 'kids' })
    for (const s of active) kids.append(sessionRow(s, sel))
    if (!active.length) {
      kids.append(h('div', { class: 'row sess off', onclick: () => newSession('claude', { rootId: root?.id }) },
        h('span', { class: 'glyph' }, icon('plus')), h('span', { class: 'name' }, 'New Claude')))
    }
    if (history.length) {
      kids.append(h('div', { class: 'row sess off', onclick: () => { p.historyOpen = !p.historyOpen; save(); renderSessions() } },
        h('span', { class: 'glyph' }, icon(p.historyOpen ? 'down' : 'chev')), h('span', { class: 'name' }, 'History'), h('span', { class: 'meta' }, h('span', { class: 'badge' }, history.length))))
      if (p.historyOpen) {
        for (const s of history.sort((a, b) => (lastRun(b)?.ended ?? 0) - (lastRun(a)?.ended ?? 0))) {
          const row = sessionRow(s, sel, true)
          const ended = lastRun(s)?.ended
          const meta = row.querySelector('.meta')
          if (meta && ended) meta.replaceChildren(h('span', { class: 'st dead' }, timeAgo(ended)))
          kids.append(row)
        }
      }
    }
    out.push(kids)
  }

  const archived = Object.values(ws.sessions).filter(s => s.archived)
  if (archived.length) {
    out.push(h('div', { class: 'row off', style: { marginTop: '10px' }, onclick: () => { showArchived = !showArchived; renderSessions() } },
      h('span', { class: 'glyph' }, icon(showArchived ? 'down' : 'chev')), h('span', { class: 'name' }, 'Archived'), h('span', { class: 'meta' }, h('span', { class: 'badge' }, archived.length))))
    if (showArchived) for (const s of archived) out.push(sessionRow(s, sel))
  }

  const scroll = bodyEl.scrollTop
  sessionsEl.replaceChildren(...out)
  bodyEl.scrollTop = scroll
}
let showArchived = false

async function promptCanvas(): Promise<void> {
  const v = await prompt('New canvas', 'A canvas arranges sessions from any project. Sessions stay owned by their project.', [{ placeholder: 'Checkout' }], 'Create')
  if (v?.[0].trim()) newCanvas(v[0].trim())
}

on('sidebar', () => { renderModes(); if (ws.sidebar.mode === 'sessions') renderSessions() })
on('explorer', () => { if (ws.sidebar.mode === 'files') explorer.update() })
on('changes', () => { if (ws.sidebar.mode === 'changes') changes.update(false) })

export { renderModes }
