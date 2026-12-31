// A connector's page: what it is called, what it is wanted for, what it can do, which passwords Still keeps for it, and
// which automations use it. The conversation that built it is a button away.

import { rpc } from './bridge'
import { automations, open as openAuto } from './autos'
import { spoken } from './connector'
import { type Connector, ME, callConnector, connectorMenu, connectors, giveIcon, lookAgain, readConnectors, recall, replace, reviewConnector, standsAs, talkTo, wantFor } from './connectors'
import { hear } from './lang'
import { OwnPage } from './ownpage'
import { on } from './store'
import { h, ibtn, icon, menuAt } from './ui'
import { setConnectorPage } from './views'
import { tr } from './words'

const pages = new Set<ConnectorPage>()

class ConnectorPage extends OwnPage {
  private readonly id: string
  constructor(id: string, key: string) { super(key); this.id = id.slice('connector:'.length); pages.add(this) }
  private now(): Connector | undefined { return connectors().find(c => c.id === this.id) }
  label(): string { return this.now()?.project.name ?? tr('Connector') }
  dispose(): void { pages.delete(this); super.dispose() }
  protected read(now: boolean): void { const c = this.now(); if (now) void readConnectors(); else lookAgain(); if (now && c) void recall(c) }
  protected words(): string { return this.now()?.project.connector!.words?.trim() ?? '' }
  protected rewrite(t: string): void { const c = this.now(); if (c) void wantFor(c, t) }

  protected show(): (HTMLElement | null)[] {
    const c = this.now()
    if (!c) return [h('p', { class: 'foot' }, tr('This connector is gone.'))]
    const how = standsAs(c), now = () => this.now() ?? c
    const more: HTMLButtonElement = ibtn('more', tr('More'), () => void menuAt(more, connectorMenu(now())))
    const says = how === 'ready' ? tr('Connected') : how === 'locked' ? tr('Needs a password') : tr('Not finished')
    return [
      h('header', { class: 'au-top' }, this.face(c.icon, 'plug', x => giveIcon(now(), x)), this.title(c.project.name, x => callConnector(now(), x)), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => void talkTo(now()) }, icon('chat'), tr('Conversation')), more),
      h('p', { class: 'au-sub' }, h('span', { class: 'own-state ' + how }, h('i'), says)),
      how === 'building' ? h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still building it.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void talkTo(now()) }, tr('Go On')))) : null,
      this.told(tr('What it’s for'), tr('Say what you want from it. An agent can then check it against that.'), c.about ? { hint: tr('An agent tries whether it still gets in, compares it with these words, and tells you what differs'), run: () => void reviewConnector(now()) } : null),
      this.can(c), this.secrets(c), this.users(c),
    ]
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
    const kept = accounts.find(a => c.has[a]?.length), file = kept && c.project.roots[0].path.replace(/([\\/])connectors([\\/][^\\/]+)[\\/]?$/, `$1accounts$2$1${kept}$1secrets.env`)
    return h('section', null, h('h4', null, tr('Passwords and tokens'), h('span', { class: 'grow' }), file ? h('button', { class: 'au-link', onclick: () => void rpc('reveal', { path: file }) }, tr('Reveal in {fileManager}')) : null),
      h('ul', { class: 'au-list own-can' }, ...rows),
      h('p', { class: 'foot' }, tr('Still keeps them on this {computer}, apart from the connector’s own folder, so that no agent working there comes across them. It hands them to the connector whenever it runs.')))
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
