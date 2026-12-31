// A connector's page: what it is called, what it is wanted for, what it can do, which passwords Still keeps for it, and
// which automations use it. The conversation that built it is a button away.

import { rpc } from './bridge'
import { automations, open as openAuto } from './autos'
import { spoken } from './connector'
import { type Connector, ME, askConnector, asking, callConnector, connectorBy, connectorMenu, giveIcon, keyOf, lookAgain, placeChips, placesFor, setPlaces, readConnectors, recall, replace, reviewConnector, standsAs, talkTo, wantFor } from './connectors'
import { hear } from './lang'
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

  // The box is made once: drawn anew it would lose the cursor.
  private readonly text = h('textarea', { rows: 2, spellcheck: 'true', onkeydown: (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.go() } }, oninput: () => this.sized() })
  private readonly sends = ibtn('arrowUp', tr('Send'), () => this.go())
  private readonly box = h('section', null, h('div', { class: 'own-ask' }, this.text, this.sends))
  private sized(): void { this.dirty = !!this.text.value.trim(); this.sends.disabled = !this.dirty; this.text.style.height = 'auto'; this.text.style.height = `${Math.min(200, this.text.scrollHeight)}px` }
  private go(): void {
    const c = this.now(), words = this.text.value.trim()
    if (!c || !words) return
    this.text.value = ''
    this.sized()
    askConnector(c, words).catch(e => { this.text.value ||= words; this.sized(); toast(String((e as Error)?.message ?? e), true) })
  }
  draw(): void {
    super.draw()
    if (this.asked()) this.text.focus()
  }
  private asked(): boolean { const c = this.now(); return !!c && asking.key === keyOf(c) && this.text.isConnected }
  focus(): void { if (this.asked()) this.text.focus(); else super.focus() }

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
      how === 'ready' ? this.chat() : null, this.talks(c),
      this.told(tr('What it’s for'), tr('Say what you want from it. An agent can then check it against that.'), c.about ? { hint: tr('An agent tries whether it still gets in, compares it with these words, and tells you what differs'), run: () => void reviewConnector(now()) } : null),
      this.places(c), this.can(c), this.secrets(c), this.users(c),
    ]
  }

  private chat(): HTMLElement {
    const says = tr('Ask it something, or tell it what to do')
    if (this.text.placeholder !== says) { this.text.placeholder = says; this.text.setAttribute('aria-label', says); this.sized() }
    return this.box
  }
  /** Every conversation in its folder: chats with it, the one that built it, and the review. */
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

  private places(c: Connector): HTMLElement | null {
    const ids = placesFor(c).map(p => p.id), chips = placeChips(ids, l => setPlaces(this.now() ?? c, l))
    if (!chips.length) return null
    return h('section', null, h('h4', null, tr('Belongs to')), h('div', { class: 'au-chips' }, ...chips),
      h('p', { class: 'foot' }, ids.length ? tr('Still warns you before a session brings something here from another workspace.') : tr('Keeps customers and projects apart. Leave it empty if it’s for anything.')))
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
      h('p', { class: 'foot' }, tr('Still keeps them in secrets.env in the connector’s folder, for your account alone, and hands them to the connector whenever it runs. Agents that work on it are told not to read that file.')))
  }

  private users(c: Connector): HTMLElement {
    const all = automations().filter(a => a.about?.may.use.some(u => u.split('.')[0] === c.id))
    return h('section', null, h('h4', null, tr('Used by')), all.length
      ? h('div', { class: 'au-chips' }, ...all.map(a => h('button', { class: 'au-chip', onclick: () => openAuto(a) }, h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock')), h('span', null, a.project.name))))
      : h('p', { class: 'foot' }, tr('No automation uses it yet.')))
  }
}
on('sidebar', () => { for (const p of pages) p.draw() })
setConnectorPage((id, key) => new ConnectorPage(id, key))
