// A connector's page: what it is called, its instructions and which automations use it. The
// conversation that built it is a button away.

import { automations, open as openAuto } from './autos'
import { type Connector, allow, allowed, callConnector, connectorBy, giveIcon, lookAgain, readConnectors, remove, standsAs, talkTo, setInstructions, unlock } from './connectors'
import { card, row } from './form'
import { OwnPage } from './ownpage'
import { on } from './store'
import { h, icon } from './ui'
import { setConnectorPage } from './views'
import { tr } from './words'

const pages = new Set<ConnectorPage>()

class ConnectorPage extends OwnPage {
  private readonly id: string
  constructor(id: string, key: string) { super(key); this.id = id.slice('connector:'.length); pages.add(this) }
  private now(): Connector | undefined { return connectorBy(this.id) }
  label(): string { return this.now()?.project.name ?? tr('Connector') }
  dispose(): void { pages.delete(this); super.dispose() }
  protected read(now: boolean): void { if (now) void readConnectors(); else lookAgain() }
  protected instructions(): string { return this.now()?.project.connector!.instructions?.trim() ?? '' }
  protected rewrite(t: string): void { const c = this.now(); if (c) void setInstructions(c, t) }

  protected show(): (HTMLElement | null)[] {
    const c = this.now()
    if (!c) return [h('p', { class: 'foot' }, tr('This connector is gone.'))]
    const how = standsAs(c), now = () => this.now() ?? c
    const says = how === 'ready' ? tr('Connected') : how === 'locked' ? tr('Needs a password') : tr('Not finished')
    return [
      this.top(this.face(c.icon, 'plug', x => giveIcon(now(), x)), this.title(c.project.name, x => callConnector(now(), x)),
        how === 'building' ? null : h('button', { class: 'btn', title: tr('An agent changes it with you, or takes a new password'), onclick: () => void talkTo(now()) }, tr('Editor Session')),
        h('button', { class: 'btn', onclick: () => void remove(now()) }, tr('Remove'))),
      h('p', { class: 'au-sub' }, h('span', { class: 'own-state ' + how }, h('i'), says)),
      how === 'building' ? h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still building it.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void talkTo(now()) }, tr('Go On')))) : null,
      how === 'locked' ? h('section', { class: 'au-card' }, h('p', null, tr('It can’t get in without its password.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => unlock(now()) }, tr('Enter Password…')))) : null,
      this.told(tr('Say what you want from it.')),
      this.users(c),
      this.unasked(c),
    ]
  }

  /** What its sessions do without asking, each with a way to be asked again. Nothing shows where there is none. */
  private unasked(c: Connector): HTMLElement | null {
    const all = allowed(c)
    return all.length ? card(tr('Always allowed'), ...all.map(a => row(a.what, null, h('button', { class: 'btn', onclick: () => { const now = this.now(); if (now) allow(now, a.key, false) } }, tr('Ask Again'))))) : null
  }
  private users(c: Connector): HTMLElement | null {
    const all = automations().filter(a => a.about?.may.use.some(u => u.split('.')[0] === c.id))
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('Used by')), h('div', { class: 'au-chips' }, ...all.map(a => h('button', { class: 'au-chip', onclick: () => openAuto(a) }, h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock')), h('span', null, a.project.name)))))
  }
}
on('sidebar', () => { for (const p of pages) p.draw() })
setConnectorPage((id, key) => new ConnectorPage(id, key))
