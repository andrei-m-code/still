// The commands an agent takes, offered over its message box as one types them: a slash and a name, and a dollar sign for a
// skill in Codex. The agent is asked for what it knows of the project and the person (the `agent.commands` rpc), which
// leaves out what only its own screen has, so those stand here, in its words. They stay English, as the agent has them.

import { rpc } from './bridge'
import { type Session, sess } from './store'
import { h } from './ui'
import { tr } from './words'

export interface Command { name: string; about?: string; /** What it takes. */ hint?: string }

const OWN: Record<string, string> = {
  claude: `compact [what to keep] Free up context by summarizing the conversation so far
clear Start a new session with empty context
model Switch the model
effort Set the model’s effort level
plan Turn on plan mode or view the plan
context Show what fills the context
usage Show session cost and plan usage
resume Resume a previous session
rewind Restore earlier code, conversation, or both
diff Show uncommitted changes
code-review [low|medium|high] Review the current changes
btw <question> Ask a side question without interrupting
goal <goal> Set a goal Claude checks before stopping
init Write a CLAUDE.md for this project
memory Edit CLAUDE.md files and memory settings
permissions Manage allow and deny tool permission rules
mcp Manage MCP servers
hooks View hook configurations for tool events
skills List available skills
plugin Manage Claude Code plugins
tasks View and manage background tasks
fast [on|off] Toggle fast mode
output-style [style] List output styles or switch to one
add-dir <path> Add a working directory
branch [name] Create a branch of the current conversation
rename [name] Rename the current conversation
export [file] Export this session to a file or clipboard
copy Copy the last response to the clipboard
status Show version, account, model and connections
config Open settings
login Sign in with your Anthropic account
help Show help and available commands`,
  codex: `compact Summarize the conversation to free up context
new Start a new chat
clear Clear the terminal and start a new chat
model Choose what model and reasoning effort to use
plan Switch to Plan mode
review Review my current changes and find issues
status Show session configuration and token usage
usage View account usage
resume Resume a saved chat
fork Fork the current chat
diff Show git diff, including untracked files
permissions Choose what Codex is allowed to do
goal [goal] Use persistent mode for a long-running task
side Start a side conversation
recap Summarize the current conversation now
init Create an AGENTS.md file with instructions for Codex
skills Use skills to improve how Codex performs specific tasks
mcp List MCP tools
hooks View and manage lifecycle hooks
memories Configure memory use and generation
plugins Browse plugins
subagents Switch between this session’s subagents
ps List background terminals
stop Stop all background terminals
rename [name] Rename the current thread
export Export the conversation as Markdown
copy Copy the last response or part of it
fast 2x speed, increased usage
config Configure Codex preferences
experimental Toggle experimental features`,
  agy: `compact Summarize the conversation to free up context
clear Clear the conversation and start a new one
model [model] Set the model
effort [level] Set the reasoning effort
plan Plan carefully before executing a task
context Show what fills the context
usage View model quota usage
resume Browse and resume past conversations
rewind Rewind the conversation to a previous message
fork Create a branch of the current conversation
diff View uncommitted changes and per-turn diffs
btw <question> Ask a side question without interrupting the current task
goal <goal> Run until the goal is completely finished
schedule <when and what> Run an instruction on a schedule or once later
browser <task> Use a browser agent for a web task
teamwork <task> Have a team of agents take on a large project
grill-me Interview me to align on a plan
learn Turn recent corrections into skills or rules
agents Inspect subagents and list custom agents
tasks View background tasks
artifact View and review artifacts
skills List available skills
permissions Manage tool permissions
mcp Manage MCP servers
hooks Manage hook configurations for tool events
plugin Manage plugins
add-dir <path> Add a directory to the workspace
rename [name] Rename the current conversation
copy Copy the last response to the clipboard
config Open the settings panel
help Show available commands and keybindings`,
}

const own = (kind: string): Command[] => (OWN[kind] ?? '').split('\n').filter(Boolean).map(l => {
  const [, name, hint, about] = /^(\S+)(?: (<[^>]+>|\[[^\]]+\]))? (.*)$/.exec(l)!
  return { name: '/' + name, about, hint }
})

/** What each agent said in each folder, and when. */
const told = new Map<string, { at: number; list: Command[] }>()
const FRESH = 5 * 60_000

/** A session's commands: its agent's own, then what it adds by name. `news` comes when it has said more. */
function commands(s: Session, ask: boolean, news: () => void): Command[] {
  const key = [s.kind, s.host ?? '', s.cwd].join('\n'), had = told.get(key)
  if (ask && (!had || Date.now() - had.at > FRESH)) {
    told.set(key, { at: Date.now(), list: had?.list ?? [] })
    void rpc<Command[]>('agent.commands', { kind: s.kind, cwd: s.cwd, session: s.id, ...s.host ? { host: s.host } : {} }).then(list => {
      told.set(key, { at: Date.now(), list })
      news()
    }, () => { /* an older server: what stands here is offered */ })
  }
  const all = own(s.kind), names = new Set(all.map(c => c.name))
  return [...all, ...(had?.list ?? []).filter(c => !names.has(c.name) && names.add(c.name)).sort((a, b) => a.name.localeCompare(b.name))]
}

/** How well a name answers what is typed: from its start, from one of its words, somewhere in it, or not at all. */
function fits(name: string, typed: string): number {
  const n = name.toLowerCase(), t = typed.toLowerCase()
  return n === t ? 0 : n.startsWith(t) ? 1 : n.slice(1).split(/[:_-]/).some(w => w.startsWith(t.slice(1))) ? 2 : n.includes(t.slice(1)) ? 3 : 4
}

let ids = 0

/** The list over a message box. It takes no focus: the box goes on being typed in, and hands over its keys. */
export class Offer {
  readonly el = h('div', { class: 'offer', id: `offer-${++ids}`, role: 'listbox', 'aria-label': tr('Commands'), hidden: true })
  private found: Command[] = []
  private at = 0
  private typed = ''
  private from = 0
  private closed = '' // what stood there when Esc closed it

  /** `take` puts a command where it was typed, from `from` on; with `go` it may be sent at once. `asks` says whether the
   *  agent is there to be asked. */
  constructor(private sid: string, private box: HTMLTextAreaElement, private asks: () => boolean, private take: (c: Command, from: number, go: boolean) => void) {
    // The box keeps the keyboard, and the row under the pointer is the one that is meant once the pointer moves.
    this.el.addEventListener('mousedown', e => e.preventDefault())
    this.el.addEventListener('mousemove', e => { const i = this.rows().indexOf((e.target as Element).closest('button')!); if (i >= 0 && i !== this.at) this.mark(i) })
    this.el.addEventListener('click', e => { e.stopPropagation(); if ((e.target as Element).closest('button')) this.pick(true) })
    box.addEventListener('blur', () => this.shut())
  }

  get open(): boolean { return !this.el.hidden }

  /** Looks at what is typed before the caret, and offers what fits it. */
  look(): void {
    const s = sess(this.sid), at = this.box.selectionStart, before = this.box.value.slice(0, at)
    // At the end of a word, with nothing marked: a slash starts a message, a skill of Codex's stands anywhere in it.
    const ends = at === this.box.selectionEnd && !/^\S/.test(this.box.value.slice(at))
    const typed = !ends ? '' : /^\/[\w:.-]*$/.exec(before)?.[0] ?? (s?.kind === 'codex' ? /(?:^|\s)(\$[\w:.-]*)$/.exec(before)?.[1] : '') ?? ''
    if (!s || !typed) { this.closed = ''; this.shut(); return }
    if (this.closed === typed) return
    this.closed = ''
    this.from = at - typed.length
    const found = commands(s, this.asks(), () => { if (this.open || document.activeElement === this.box) this.look() })
      .filter(c => c.name[0] === typed[0]).map(c => ({ c, n: typed.length > 1 ? fits(c.name, typed) : 1 })).filter(f => f.n < 4).sort((a, b) => a.n - b.n).map(f => f.c)
    const same = typed === this.typed && this.open ? this.found[this.at]?.name : undefined
    this.typed = typed
    this.found = found
    if (!found.length) { this.shut(); return }
    this.el.replaceChildren(...found.map((c, i) => h('button', { id: `${this.el.id}-${i}`, role: 'option', tabindex: '-1', title: c.about && c.about.length > 60 ? c.about : '' },
      h('b', null, c.name), c.hint ? h('i', null, c.hint) : null, h('span', null, c.about ?? ''))))
    this.el.style.maxHeight = `${Math.max(66, Math.min(308, this.box.getBoundingClientRect().top - (this.el.closest('.reader')?.getBoundingClientRect().top ?? 0) - 34))}px`
    this.el.hidden = false
    this.box.setAttribute('aria-controls', this.el.id)
    this.mark(Math.max(0, found.findIndex(c => c.name === same)), true)
  }

  shut(): void {
    if (!this.open) return
    this.el.hidden = true
    this.box.removeAttribute('aria-controls')
    this.box.removeAttribute('aria-activedescendant')
  }

  /** Takes a key of the box's, if the list is open and it is for the list. */
  key(e: KeyboardEvent): boolean {
    if (!this.open || e.shiftKey) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') this.mark((this.at + (e.key === 'ArrowDown' ? 1 : -1) + this.found.length) % this.found.length, true)
    else if (e.key === 'Tab' || e.key === 'Enter') this.pick(e.key === 'Enter')
    else if (e.key === 'Escape') { this.closed = this.typed; this.shut() }
    else return false
    return true
  }

  private pick(go: boolean): void {
    const c = this.found[this.at]
    this.shut()
    if (c) this.take(c, this.from, go)
  }

  private rows(): HTMLElement[] { return [...this.el.children] as HTMLElement[] }

  private mark(i: number, show = false): void {
    const rows = this.rows()
    rows.forEach((r, n) => { r.classList.toggle('on', n === i); r.setAttribute('aria-selected', String(n === i)) })
    this.at = i
    this.box.setAttribute('aria-activedescendant', rows[i].id)
    if (show) rows[i].scrollIntoView({ block: 'nearest' })
  }

  /** What a command that has just been written takes, for the box to show after it. */
  hint(text: string): string {
    const s = sess(this.sid)
    return s && /^\/\S+ $/.test(text) ? commands(s, false, () => {}).find(c => c.name === text.trim())?.hint ?? '' : ''
  }
}
