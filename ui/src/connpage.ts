// A connector's page: what it is called, what it is wanted for, what it can do, which passwords Still keeps for it, and
// which automations use it. The conversation that built it is a button away.

import { rpc } from './bridge'
import { automations, open as openAuto } from './autos'
import { gist, spoken } from './connector'
import { type Connector, type Place, ME, before, callConnector, connectorBy, connectorMenu, describePlace, editing, giveIcon, keyOf, lookAgain, placeMenu, placesFor, setPlaces, readConnectors, recall, replace, reviewConnector, standsAs, takeBack, talkTo, wantFor } from './connectors'
import { hear } from './lang'
import { markdown } from './markdown'
import { OwnPage } from './ownpage'
import { isAgent, isLive, isWorking, lastRun, on, rt, sess, type Session } from './store'
import { openView, wake } from './actions'
import { sessionMenu } from './sidebar'
import { h, ibtn, icon, kindIcon, menuAt, popup, timeAgo, toast } from './ui'
import { setConnectorPage } from './views'
import { tr } from './words'

const pages = new Set<ConnectorPage>()

class ConnectorPage extends OwnPage {
  private readonly id: string
  constructor(id: string, key: string) { super(key); this.id = id.slice('connector:'.length); pages.add(this) }
  private now(): Connector | undefined { return connectorBy(this.id) }
  label(): string { return this.now()?.project.name ?? tr('Connector') }
  dispose(): void { pages.delete(this); super.dispose() }
  protected read(now: boolean): void { const c = this.now(); if (now) void readConnectors(); else lookAgain(); if (now && c) void recall(c) }
  protected readonly what = 'connector'
  protected words(): string { return this.now()?.project.connector!.words?.trim() ?? '' }
  protected rewrite(t: string): void { const c = this.now(); if (c) void wantFor(c, t) }
  /** What it is for shows, and how it is built once asked for. */
  private whole = false
  protected shown(text: string): Node[] { return [h('div', { class: 'own-md' }, ...markdown(this.whole ? text : gist(text) || text))] }
  protected under(): HTMLElement | null {
    const c = this.now(), text = this.words(), more = !!text && !!gist(text) && gist(text) !== text, b = c && before(c)
    if (!more && !b) return null
    return h('p', { class: 'foot own-under' }, more ? h('button', { class: 'au-link', onclick: () => { this.whole = !this.whole; this.draw() } }, this.whole ? tr('Show Less') : tr('Show All')) : null,
      b ? h('span', null, tr('An agent brought this up to date: {when}', { when: timeAgo(b.at) })) : null, b ? h('button', { class: 'au-link', onclick: () => { const c = this.now(); if (c) takeBack(c).catch(e => toast(String((e as Error)?.message ?? e), true)) } }, tr('Undo')) : null)
  }

  draw(): void {
    super.draw()
    const c = this.now()
    if (c && editing.key === keyOf(c) && this.el.isConnected) { editing.key = ''; this.edit() }
  }

  protected show(): (HTMLElement | null)[] {
    const c = this.now()
    if (!c) return [h('p', { class: 'foot' }, tr('This connector is gone.'))]
    const how = standsAs(c), now = () => this.now() ?? c
    const more: HTMLButtonElement = ibtn('more', tr('More'), () => void menuAt(more, connectorMenu(now())))
    const says = how === 'ready' ? tr('Connected') : how === 'locked' ? tr('Needs a password') : tr('Not finished')
    return [
      h('header', { class: 'au-top' }, this.face(c.icon, 'plug', x => giveIcon(now(), x)), this.title(c.project.name, x => callConnector(now(), x)), h('span', { class: 'grow' }),
        how === 'building' ? null : h('button', { class: 'btn', title: tr('An agent changes it with you'), onclick: () => void talkTo(now()) }, tr('Change Connector')), more),
      h('p', { class: 'au-sub' }, h('span', { class: 'own-state ' + how }, h('i'), says), h('button', { class: 'own-at', title: tr('Reveal in {fileManager}'), onclick: () => void rpc('reveal', { path: now().project.roots[0].path }) }, icon('folder'), c.id)),
      how === 'building' ? h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still building it.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void talkTo(now()) }, tr('Go On')))) : null,
      this.told(tr('Instructions'), tr('Say what you want from it. An agent can then check it against that.'), c.about ? { hint: tr('An agent brings the instructions up to date, tries whether the connector still gets in, and tells you what differs'), run: () => void reviewConnector(now()) } : null),
      this.places(c), this.can(c), this.secrets(c), this.users(c), this.talks(c),
    ]
  }

  /** The conversations in its folder: the one that built it, and the review. */
  private talks(c: Connector): HTMLElement | null {
    const at = (s: Session) => lastRun(s)?.ended ?? lastRun(s)?.started ?? s.created
    const all = c.project.sessions.map(sess).filter((s): s is Session => !!s).sort((a, b) => Number(isLive(b.id)) - Number(isLive(a.id)) || at(b) - at(a))
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('Conversations')), h('div', { class: 'au-runs' }, ...all.map(s => {
      const asks = rt(s.id).attn && !rt(s.id).attn!.acked, go = () => { openView({ t: 's', sid: s.id }); wake(s.id) }
      const el = h('div', { class: 'au-run to' + (asks ? ' asks' : ''), role: 'button', tabindex: '0', 'data-talk': s.id }, isWorking(s.id) ? h('i', { class: 'spinner' }) : icon(isAgent(s.kind) ? kindIcon(s.kind) : 'shell'),
        h('span', { class: 'grow' }, s.name), h('small', null, asks ? tr('Needs input') : isLive(s.id) ? '' : timeAgo(at(s))))
      el.addEventListener('click', go)
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === el) go() })
      el.addEventListener('contextmenu', async e => { e.preventDefault(); void popup(await sessionMenu(s), e.clientX, e.clientY) })
      return el
    })))
  }

  /** What it belongs to, each with a line on what it is, written in its place. */
  private places(c: Connector): HTMLElement {
    const all = placesFor(c), now = () => this.now() ?? c, set = (l: string[]) => setPlaces(now(), l), keys = all.map(x => x.key)
    const plus: HTMLButtonElement = h('button', { class: 'au-link', onclick: () => void menuAt(plus, placeMenu(keys, set)) }, tr('Add'))
    return h('section', null, h('h4', null, tr('Belongs to'), h('span', { class: 'grow' }), plus),
      all.length ? h('ul', { class: 'own-rows' }, ...all.map(x => h('li', null, icon('folder'),
        h('div', { class: 'grow' }, h('b', { title: x.path }, x.name), this.noting?.key === x.key ? this.noting.field : h('button', { class: 'own-note' + (x.note ? '' : ' none'), onclick: () => this.describe(x) }, x.note || tr('Add a description…'))),
        ibtn('close', tr('Take out {name}', { name: x.name }), () => set(keys.filter(k => k !== x.key))))))
        : h('p', { class: 'foot' }, tr('Keeps customers and projects apart. Leave it empty if it’s for anything.')))
  }
  private noting: { key: string; field: HTMLInputElement } | undefined
  private describe(x: Place): void {
    const field = h('input', { class: 'own-note', maxlength: '500', value: x.note, placeholder: tr('What it is, and what this connector is there for'), 'aria-label': tr('What it is, and what this connector is there for') })
    const end = (keep: boolean) => {
      if (this.noting?.field !== field) return
      this.noting = undefined
      const c = this.now()
      if (keep && c && field.value.trim() !== x.note) describePlace(c, x.key, field.value)
      this.draw()
    }
    field.addEventListener('keydown', e => { e.stopPropagation(); if (!e.isComposing && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); end(e.key === 'Enter') } })
    field.addEventListener('blur', () => { if (document.hasFocus()) end(true) })
    this.noting = { key: x.key, field }
    this.draw()
    field.focus()
  }

  private can(c: Connector): HTMLElement | null {
    const all = Object.entries(c.about?.can ?? {})
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('What it can do')), h('ul', { class: 'au-list own-can' }, ...all.map(([k, says]) => {
      const looks = c.about!.reads.includes(k)
      return h('li', null, icon(looks ? 'eye' : 'pencil'), h('span', { class: 'grow' }, hear(says)), h('small', null, looks ? tr('only looks') : tr('makes changes')))
    })))
  }

  /** What Still keeps for it, by name: never what it is. */
  private secrets(c: Connector): HTMLElement | null {
    const needs = c.about?.needs.map(n => n.secret) ?? [], accounts = [...new Set([ME, ...Object.keys(c.has)])]
    const rows = accounts.flatMap(a => [...new Set([...(a === ME ? needs : []), ...(c.has[a] ?? [])])].map(name => {
      const there = !!c.has[a]?.includes(name)
      return h('li', null, icon('key'), h('span', { class: 'grow' }, spoken(name) + (a === ME ? '' : ` (${a})`)), h('small', { class: there ? '' : 'warn' }, there ? tr('Saved') : tr('Missing')),
        h('button', { class: 'au-link', onclick: () => replace(this.now() ?? c, [name], a) }, there ? tr('Replace…') : tr('Enter…')))
    }))
    if (!rows.length) return null
    return h('section', null, h('h4', null, tr('Passwords and tokens')),
      h('ul', { class: 'au-list own-can' }, ...rows),
      h('p', { class: 'foot' }, tr('Kept in secrets.env in the connector’s folder, which only your account can read.')))
  }

  private users(c: Connector): HTMLElement | null {
    const all = automations().filter(a => a.about?.may.use.some(u => u.split('.')[0] === c.id))
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('Used by')), h('div', { class: 'au-chips' }, ...all.map(a => h('button', { class: 'au-chip', onclick: () => openAuto(a) }, h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock')), h('span', null, a.project.name)))))
  }
}
on('sidebar', () => { for (const p of pages) p.draw() })
setConnectorPage((id, key) => new ConnectorPage(id, key))
