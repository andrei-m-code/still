// Connectors: ways into a service (a mailbox, a messenger) that an agent builds together with its person, in a
// conversation in the connector's own folder. Still keeps what is secret and runs the program (native/Connectors.swift,
// desktop/connectors.go), so the agent that asks for either never has the secret. Each connector is a project that the
// lists of workspaces leave out (`Project.connector`), and its conversation is a session as any other.

import { agentName, basename, invalidate, isAgent, isLive, cv, lastRun, proj, rt, save, sess, uid, ws, type Agent, type Project } from './store'
import { dropProject, envInfo, lacking, newSession, onAsked, openView, raise, stop } from './actions'
import { boot, rpc, send, windows } from './bridge'
import { type About, caller, linked, note, readAbout, readAsked, spoken, wordFor } from './connector'
import { tell } from './does'
import { CAN, READS, STILL, asItself } from './itself'
import { currentView, newGroup } from './layout'
import { alert, h, ibtn, icon, kindIcon, menuAt, type MenuItem, toast } from './ui'
import { tr } from './words'

interface There { id: string; path: string; about: string | null; has: Record<string, string[]>; runs: boolean }
export interface Connector { id: string; project: Project; about?: About; has: Record<string, string[]>; /** Its program is there. */ runs: boolean }

let there: There[] = [], asked = 0
const ME = 'me'
const projects = (): Project[] => ws.projects.filter(p => p.connector)
export const connectors = (): Connector[] => projects().map(project => {
  const id = project.connector!.id, x = there.find(t => t.id === id)
  return { id, project, about: readAbout(x?.about), has: x?.has ?? {}, runs: !!x?.runs }
})

/** Reads the connectors' folders again, and takes over what they are called. */
export async function readConnectors(): Promise<void> {
  if (boot.web || !projects().length) return
  asked = Date.now()
  const now = await rpc<There[]>('connector.list').catch(() => null)
  if (!now || JSON.stringify(now) === JSON.stringify(there)) return
  there = now
  for (const c of connectors()) if (c.about && c.project.name !== c.about.name) {
    c.project.name = c.about.name
    const canvas = ws.canvases[c.project.canvas]
    if (canvas) canvas.name = c.about.name
    save()
  }
  invalidate('sidebar', 'toolbar')
}
/** The list is drawn whenever its agents get on with something, so that is when their folders are looked at. */
export const lookAgain = (): void => { if (Date.now() - asked > 3000) void readConnectors() }

/** How one stands: being built, waiting for a secret, or it has worked. */
export function standsAs(c: Connector): 'building' | 'locked' | 'ready' {
  if (c.about?.needs.some(n => !c.has[ME]?.includes(n.secret))) return 'locked'
  return c.about && c.runs && c.project.connector!.ok ? 'ready' : 'building'
}

// ------------------------------------------------------------ a new one

export function newConnector(words = ''): void {
  if (boot.web) return
  const text = h('textarea', { rows: 3, spellcheck: 'true', placeholder: tr('Telegram, to send myself messages'), 'aria-label': tr('What should it connect to?') })
  text.value = words
  const agents: Agent[] = ['claude', 'codex', 'agy']
  let agent: Agent = ws.settings.connectorAgent ?? 'claude'
  const by = h('button', { type: 'button', class: 'conn-by', title: tr('The agent that builds it'), onclick: () => void menuAt(by, agents.map(a => ({
    label: agentName(a), mark: kindIcon(a), checked: a === agent, note: lacking(a) ? tr('Not installed') : undefined, run: () => { ws.settings.connectorAgent = agent = a; save(); draw() } }))) })
  const go = h('button', { class: 'btn primary', type: 'submit' }, tr('Set Up'))
  const draw = () => { by.replaceChildren(icon(kindIcon(agent)), agentName(agent), icon('updown', 'dim')); go.disabled = !text.value.trim() }
  const { sheet, close } = dialog(tr('New Connector'), [
    h('p', { class: 'conn-ask' }, tr('What should it connect to?')), text,
    h('p', { class: 'foot' }, tr('An agent builds it with you: it finds out how to get in, leads you through it and tries it. Any automation can use it then.'))],
  [by, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => close() }, tr('Cancel')), go])
  sheet.addEventListener('submit', e => {
    e.preventDefault()
    if (go.disabled) return
    close()
    void begin(text.value.trim(), agent).catch(e => toast(String((e as Error)?.message ?? e), true))
  })
  text.addEventListener('input', draw)
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sheet.requestSubmit() } })
  void envInfo().then(() => { // the first that is there, unless one was chosen
    if (!ws.settings.connectorAgent && lacking(agent)) agent = agents.find(a => !lacking(a)) ?? agent
    draw()
  }, () => {})
  draw()
  text.focus()
}

/** Makes the folder and starts the conversation in it. */
export async function begin(words: string, agent: Agent): Promise<string | undefined> {
  const has = await rpc<There[]>('connector.list')
  const id = wordFor(words, [...has.map(x => x.id), ...projects().map(p => p.connector!.id), STILL])
  const { path } = await rpc<{ path: string }>('connector.make', { id, note: note(id, windows, caller(boot.worker)) })
  const g = newGroup(), name = id.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
  const p: Project = { id: uid(), name, canvas: uid(), sessions: [], open: true, connector: { id }, roots: [{ id: uid(), path, name: basename(path), git: null }] }
  ws.projects.push(p)
  ws.canvases[p.canvas] = { id: p.canvas, name, project: p.id, tree: g, focus: g.id }
  void readConnectors()
  return newSession(agent, { rootId: p.roots[0].id, name, first: `Read CONNECTOR.md in this folder, then build this connector together with me. What I want to connect: ${words}` })
}

/** Its conversation, or a new one where that was removed. */
export async function openConnector(c: Connector): Promise<void> {
  const sid = c.project.sessions.at(-1)
  if (sid) { openView({ t: 's', sid }); return }
  await rpc('connector.make', { id: c.id, note: note(c.id, windows, caller(boot.worker)) }) // as this Still has it
  await newSession(ws.settings.connectorAgent ?? 'claude', { rootId: c.project.roots[0].id, name: c.project.name, first: 'Read CONNECTOR.md in this folder. This connector is there already: look at what it does, and ask me what to change.' })
}

export function connectorMenu(c: Connector): MenuItem[] {
  const needs = c.about?.needs.map(n => n.secret) ?? [], names = needs.length ? needs : c.has[ME] ?? []
  return [
    { label: tr('Open'), run: () => void openConnector(c) },
    ...(names.length ? [{ label: tr('Replace Passwords…'), icon: 'key', run: () => replace(c, names) }] : []),
    { label: tr('Reveal in {fileManager}'), icon: 'folder', run: () => void rpc('reveal', { path: c.project.roots[0].path }) },
    { sep: true },
    { label: tr('Remove…'), icon: 'trash', run: () => void remove(c) },
  ]
}

async function remove(c: Connector): Promise<void> {
  if (await alert(tr('Remove the connector “{name}”?', { name: c.project.name }), tr('Its program, its passwords and its conversation are deleted from this {computer}. What you made at the service itself, such as a token, stays there.'), [tr('Remove'), tr('Cancel')], 0) !== 0) return
  await removeConnector(c)
}
export async function removeConnector(c: Connector): Promise<void> {
  const ids = [...c.project.sessions], live = ids.filter(isLive)
  await Promise.all(live.map(sid => stop(sid)))
  for (let i = 0; i < 30 && live.some(isLive); i++) await new Promise(done => setTimeout(done, 100))
  await Promise.all(live.filter(isLive).map(sid => stop(sid, true)))
  try { await rpc('connector.remove', { id: c.id }) } catch (e) { toast(String((e as Error)?.message ?? e), true); return }
  const runs = ids.flatMap(sid => sess(sid)?.runs.map(r => r.id) ?? [])
  dropProject(c.project)
  await rpc('run.delete', { ids: runs }).catch(() => {})
  void readConnectors()
}

// ------------------------------------------------------------ what an agent asks

/** A secret that a session waits for: its window shows while that session is in front, and only then. */
interface Wanted { sid: string; run: string; ask: string; names: string[]; why: string; account: string; connector: string; /** The command gave up waiting. */ late?: boolean; el?: HTMLElement }
const wanted = new Map<string, Wanted>()
const handled = new Set<string>() // a worker says again what is open to whoever attaches
let watch = 0, lastKey = 0
document.addEventListener('keydown', () => { lastKey = Date.now() }, true)

function answer(run: string, ask: string, code: number, out = '', err = ''): void { send('answer', { id: run, ask, code, out, err }) }

/** Set by autos.ts: what the automation that a run belongs to may use of the connectors, if it is one's. */
let usesOf: (sid: string, run: string) => May | undefined = () => undefined
/** Whether it may, or `test` and `check` for a test's agent and its check, which may only read. */
type May = (id: string, account: string, word: string) => boolean | 'test' | 'check'
export const setUses = (f: typeof usesOf): void => { usesOf = f }

onAsked((sid, run, ev) => {
  const ask = String(ev.ask ?? '')
  if (!ask) return
  if (ev.event === 'AskGone') {
    const w = wanted.get(sid)
    if (w?.ask === ask) w.late = true // the window stays: whoever is looking for the token goes on looking
    return
  }
  if (handled.has(ask)) return
  handled.add(ask)
  const c = connectors().find(x => x.project.id === sess(sid)?.project), a = readAsked(ev.words)
  if (a.what === 'nothing') return answer(run, ask, 2, '', a.why + '\n')
  const may = c ? undefined : usesOf(sid, run)
  if (may && a.what === 'use') { void useIn(may, run, ask, a.id, a.args); return }
  if (may) return answer(run, ask, 1, '', 'Passwords belong to connectors. Name what you need under may.use in automation.json: Still offers the person to connect it.\n')
  if (!c) return answer(run, ask, 1, '', 'This session has no connectors to use.\n')
  if (a.what === 'use') void use(c, run, ask, a.id, a.args)
  else {
    const was = wanted.get(sid)
    was?.el?.remove()
    if (was && !was.late) answer(was.run, was.ask, 1, '', 'Asked again since.\n')
    wanted.set(sid, { sid, run, ask, names: a.names, why: a.why, account: a.account ?? ME, connector: c.id })
    look()
  }
})

const notAgreed = (what: string): string => `Not agreed to for this automation: ${what}\n`
const onlyTest = (id: string, word: string): string => `This is a test, so Still did not do it: ${id} ${word}. Go on as if it had worked, and don’t try another way. Say in your summary that it was a test and what this would have done.\n`
const onlyReads = (id: string, word: string): string => `A test does only what a connector marks as reading, and ${id} doesn’t mark ${word}.\n`
/** A connector that an automation uses: only the abilities and the accounts that were agreed to for it. */
async function useIn(may: May, run: string, ask: string, id: string, args: string[]): Promise<void> {
  if (id === STILL) {
    const word = args[0] ?? '', ok = may(id, ME, word)
    if (!Object.hasOwn(CAN, word)) return answer(run, ask, 1, '', `Still can’t do ${word || 'nothing'}. It can: ${Object.keys(CAN).join(', ')}\n`)
    if (!ok) return answer(run, ask, 1, '', notAgreed(`${id} ${word}`))
    if (ok !== true && !READS.includes(word)) return ok === 'test' ? answer(run, ask, 0, onlyTest(id, word)) : answer(run, ask, 1, '', onlyReads(id, word))
    try { answer(run, ask, 0, await asItself(word, args.slice(1)) + '\n') } catch (e) { answer(run, ask, 1, '', String((e as { said?: string }).said ?? (e as Error)?.message ?? e) + '\n') }
    return
  }
  await readConnectors()
  const c = connectors().find(x => x.id === id)
  if (!c) return answer(run, ask, 1, '', `There is no connector ${id} yet.\n`)
  const account = args.length > 1 && args[0] in c.has ? args.shift()! : ME, word = args[0] ?? ''
  const ok = may(id, account, word)
  if (!ok) return answer(run, ask, 1, '', notAgreed(`${id}${account === ME ? '' : ' ' + account} ${word}`))
  if (!c.about || !(word in c.about.can)) return answer(run, ask, 1, '', `${id} can’t do ${word}. It can: ${Object.entries(c.about?.can ?? {}).map(([k, v]) => `${k} (${v})`).join(', ') || 'nothing yet'}\n`)
  // Not left to the agent: told not to send in a test, one sent all the same.
  if (ok !== true && !c.about.reads.includes(word)) return ok === 'test' ? answer(run, ask, 0, onlyTest(id, word)) : answer(run, ask, 1, '', onlyReads(id, word))
  try {
    const r = await rpc<{ code: number; out: string; err: string }>('connector.use', { id, account, args })
    answer(run, ask, r.code, r.out, r.err)
  } catch (e) { answer(run, ask, 126, '', String((e as { said?: string }).said ?? e) + '\n') }
}

async function use(c: Connector, run: string, ask: string, id: string, args: string[]): Promise<void> {
  if (id !== c.id) return answer(run, ask, 1, '', `This conversation is for the connector ${c.id} alone.\n`)
  const account = args.length > 1 && args[0] !== ME && args[0] in c.has ? args.shift()! : ME
  try {
    const r = await rpc<{ code: number; out: string; err: string }>('connector.use', { id, account, args })
    answer(run, ask, r.code, r.out, r.err)
    await readConnectors()
    const now = connectors().find(x => x.id === id)
    if (r.code === 0 && now?.about && args[0] in now.about.can) { now.project.connector!.ok = Date.now(); save(); invalidate('sidebar') }
  } catch (e) { answer(run, ask, 126, '', String((e as { said?: string }).said ?? e) + '\n') }
}

/** Whether a session is what its person looks at, with nothing over it. */
function inFront(sid: string): boolean {
  const c = cv(), v = c && currentView(c)
  return v?.t === 's' && v.sid === sid && !document.getElementById('overlay')!.childElementCount
}

/** Shows the window of the session in front, and has the others call for their person. */
function look(): void {
  for (const w of [...wanted.values()]) {
    const s = sess(w.sid)
    if (!s || !isLive(w.sid) || lastRun(s)?.id !== w.run) { w.el?.remove(); wanted.delete(w.sid); continue }
    const front = inFront(w.sid)
    if (!front && !rt(w.sid).attn) { raise(w.sid, 'question', tr('Needs a password or token')); invalidate('sidebar', 'headers') }
    if (front && !w.el) w.el = windowFor(w)
    if (w.el) w.el.hidden = !front
  }
  if (wanted.size && !watch) watch = window.setInterval(look, 300)
  else if (!wanted.size && watch) { clearInterval(watch); watch = 0 }
}

function windowFor(w: Wanted): HTMLElement {
  const c = connectors().find(x => x.id === w.connector), agent = sess(w.sid)!.kind
  const done = (saved: boolean) => {
    w.el?.remove()
    if (wanted.get(w.sid) === w) wanted.delete(w.sid)
    look()
    if (!w.late) answer(w.run, w.ask, saved ? 0 : 1, saved ? 'saved\n' : '', saved ? '' : 'cancelled: the person closed the window. Ask what they would like instead.\n')
    else if (saved) void tell(w.sid, `Saved: ${w.names.join(', ')}. Go on.`, () => !isLive(w.sid)).catch(e => toast(String((e as Error)?.message ?? e), true))
    if (saved) void readConnectors()
  }
  return secretWindow(c, w.names, w.why, tr('{agent} only hears that it’s saved.', { agent: isAgent(agent) ? agentName(agent) : tr('Session') }),
    set => rpc('connector.keep', { id: w.connector, account: w.account, set }), done)
}

function replace(c: Connector, names: string[]): void {
  document.querySelector('.secret.by-hand')?.remove()
  const why = c.about?.needs.filter(n => names.includes(n.secret)).map(n => n.why).filter(Boolean).join('\n') ?? ''
  const el = secretWindow(c, names, why, '', set => rpc('connector.keep', { id: c.id, account: ME, set }), saved => { el.remove(); if (saved) { toast(tr('Saved')); void readConnectors() } })
  el.classList.add('by-hand')
}

/** The window a secret is typed into. It lies over the conversation and holds nothing else up: the way to the token may
 *  lead through the rest of Still. */
function secretWindow(c: Connector | undefined, names: string[], why: string, foot: string, keep: (set: Record<string, string>) => Promise<unknown>, done: (saved: boolean) => void): HTMLElement {
  const fields = names.map(name => ({ name, el: h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': spoken(name) }) }))
  const go = h('button', { class: 'btn primary', type: 'submit', disabled: true }, tr('Save')), error = h('p', { class: 'foot warn', role: 'alert' })
  const title = tr('{name} asks for a password or token', { name: c?.project.name ?? tr('Connector') })
  const el = h('form', { class: 'sheet secret', role: 'dialog', 'aria-label': title },
    h('header', null, h('span', { class: 'conn-icon' }, c?.about?.icon || icon('plug')), h('span', null, title)),
    h('div', { class: 'secret-body' },
      why ? h('p', { class: 'secret-why' }, linked(why).map(x => (x.url ? h('a', { href: '#', title: x.url, onclick: (e: Event) => { e.preventDefault(); void rpc('open.url', { url: x.url }) } }, x.text) : x.text))) : null,
      fields.map(f => h('label', null, spoken(f.name), f.el)),
      error, h('p', { class: 'foot' }, tr('Still keeps it on this {computer}, in a file for your account alone.'), foot ? ' ' + foot : '')),
    h('footer', null, h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, tr('Cancel')), go))
  const value = (f: typeof fields[number]) => f.el.value.trim()
  el.addEventListener('input', () => { go.disabled = !fields.every(value) })
  el.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); done(false) }
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation() // typed here, it is no shortcut
  })
  el.addEventListener('submit', async e => {
    e.preventDefault()
    if (go.disabled) return
    go.disabled = true
    try { await keep(Object.fromEntries(fields.map(f => [f.name, value(f)]))); done(true) } catch (e) { error.textContent = String((e as Error)?.message ?? e); go.disabled = false }
  })
  document.getElementById('main')!.append(el) // over the conversation, and beside what redraws there
  if (Date.now() - lastKey > 1500) fields[0].el.focus() // never under somebody's fingers
  return el
}

/** A dialog in the middle, over everything. */
export function dialog(title: string, body: (Node | string)[], foot: (Node | string)[]): { sheet: HTMLFormElement; close: () => void } {
  const overlay = document.getElementById('overlay')!, before = document.activeElement as HTMLElement | null
  const close = () => { sheet.remove(); scrim.remove(); before?.focus() }
  const sheet = h('form', { class: 'sheet conn-new', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', null, title, h('span', { class: 'grow' }), ibtn('close', tr('Close'), close)), h('div', { class: 'conn-body' }, body), h('footer', null, foot))
  const scrim = h('div', { class: 'scrim', onclick: close })
  sheet.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close() } })
  overlay.replaceChildren(scrim, sheet)
  return { sheet, close }
}

export const connectorOf = (sid: string): Connector | undefined => { const p = proj(sess(sid)?.project); return p?.connector ? connectors().find(c => c.project === p) : undefined }
