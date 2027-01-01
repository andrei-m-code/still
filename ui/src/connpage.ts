// A connector's page: what it is called, what it is wanted for, what it can do, which passwords Still keeps for it, and
// which automations use it. The conversation that built it is a button away.

import { rpc } from './bridge'
import { automations, open as openAuto } from './autos'
import { gist } from './connector'
import { type Connector, replaced, callConnector, connectorBy, connectorMenu, describeWorkspace, giveIcon, lookAgain, setWorkspaces, workspaceMenu, workspacesOf, readConnectors, reviewConnector, standsAs, takeBack, talkTo, setInstructions, unlock } from './connectors'
import { hear } from './lang'
import { markdown } from './markdown'
import { OwnPage } from './ownpage'
import { on } from './store'
import { h, ibtn, icon, menuAt, timeAgo, toast } from './ui'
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
  protected readonly what = 'connector'
  protected instructions(): string { return this.now()?.project.connector!.instructions?.trim() ?? '' }
  protected rewrite(t: string): void { const c = this.now(); if (c) void setInstructions(c, t) }
  /** What it is for shows, and how it is built once asked for. */
  private whole = false
  protected shown(text: string): Node[] { return [h('div', { class: 'own-md' }, ...markdown(this.whole ? text : gist(text) || text))] }
  protected under(): HTMLElement | null {
    const c = this.now(), text = this.instructions(), more = !!text && !!gist(text) && gist(text) !== text, b = c && replaced(c)
    if (!more && !b) return null
    return h('p', { class: 'foot own-under' }, more ? h('button', { class: 'au-link', onclick: () => { this.whole = !this.whole; this.draw() } }, this.whole ? tr('Show Less') : tr('Show All')) : null,
      b ? h('span', null, tr('An agent brought this up to date: {when}', { when: timeAgo(b.at) })) : null, b ? h('button', { class: 'au-link', onclick: () => { const c = this.now(); if (c) takeBack(c).catch(e => toast(String((e as Error)?.message ?? e), true)) } }, tr('Undo')) : null)
  }

  protected show(): (HTMLElement | null)[] {
    const c = this.now()
    if (!c) return [h('p', { class: 'foot' }, tr('This connector is gone.'))]
    const how = standsAs(c), now = () => this.now() ?? c
    const more: HTMLButtonElement = ibtn('more', tr('More'), () => void menuAt(more, connectorMenu(now())))
    const says = how === 'ready' ? tr('Connected') : how === 'locked' ? tr('Needs a password') : tr('Not finished')
    return [
      h('header', { class: 'au-top' }, this.face(c.icon, 'plug', x => giveIcon(now(), x)), this.title(c.project.name, x => callConnector(now(), x)), h('span', { class: 'grow' }),
        how === 'building' ? null : h('button', { class: 'btn', title: tr('An agent changes it with you, or takes a new password'), onclick: () => void talkTo(now()) }, tr('Editor Session')), more),
      h('p', { class: 'au-sub' }, h('span', { class: 'own-state ' + how }, h('i'), says), h('button', { class: 'own-at', title: tr('Reveal in {fileManager}'), onclick: () => void rpc('reveal', { path: now().project.roots[0].path }) }, icon('folder'), c.id)),
      how === 'building' ? h('section', { class: 'au-card' }, h('p', null, tr('Its agent is still building it.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => void talkTo(now()) }, tr('Go On')))) : null,
      how === 'locked' ? h('section', { class: 'au-card' }, h('p', null, tr('It can’t get in without its password.')), h('div', { class: 'au-acts' }, h('button', { class: 'btn primary', onclick: () => unlock(now()) }, tr('Enter Password…')))) : null,
      this.told(tr('Instructions'), tr('Say what you want from it. An agent can then check it against that.'), c.about ? { hint: tr('An agent brings the instructions up to date, tries whether the connector still gets in, and tells you what differs'), run: () => void reviewConnector(now()) } : null),
      this.linked(c), this.can(c), this.users(c),
    ]
  }

  private linked(c: Connector): HTMLElement {
    const all = workspacesOf(c), now = () => this.now() ?? c, set = (l: string[]) => setWorkspaces(now(), l), keys = all.map(x => x.key)
    return this.workspaces(all, {
      none: tr('Keeps customers and projects apart. Leave it empty if it’s for anything.'), hint: tr('What it is, and what this connector is there for'),
      menu: () => workspaceMenu(keys, set), remove: key => set(keys.filter(k => k !== key)), describe: (key, note) => describeWorkspace(now(), key, note),
    })
  }

  private can(c: Connector): HTMLElement | null {
    const all = Object.entries(c.about?.can ?? {})
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('What it can do')), h('ul', { class: 'au-list own-can' }, ...all.map(([k, says]) => {
      const looks = c.about!.reads.includes(k)
      return h('li', null, icon(looks ? 'eye' : 'pencil'), h('span', { class: 'grow' }, hear(says)), h('small', null, looks ? tr('only looks') : tr('makes changes')))
    })))
  }

  private users(c: Connector): HTMLElement | null {
    const all = automations().filter(a => a.about?.may.use.some(u => u.split('.')[0] === c.id))
    if (!all.length) return null
    return h('section', null, h('h4', null, tr('Used by')), h('div', { class: 'au-chips' }, ...all.map(a => h('button', { class: 'au-chip', onclick: () => openAuto(a) }, h('span', { class: 'conn-icon' }, a.about?.icon || icon('clock')), h('span', null, a.project.name)))))
  }
}
on('sidebar', () => { for (const p of pages) p.draw() })
setConnectorPage((id, key) => new ConnectorPage(id, key))
