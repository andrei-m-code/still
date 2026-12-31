// Remappable shortcuts, with defaults for macOS and for Windows; every binding can be changed in Settings.

import { TALK, boot, pc } from './bridge'
import { ws } from './store'
import { tr, type Constant } from './words'

/** `key` is the Mac's default and `win` Windows', where Ctrl alone mostly belongs to the program in the terminal. */
export interface Cmd { id: string; label: string; key?: string; win?: string; group: string }

type Named = Omit<Cmd, 'label' | 'group'> & { label: Constant; group: Constant }
const EVERY: Named[] = [
  { id: 'palette', label: 'Command Palette', key: 'Cmd+Shift+P', win: 'Ctrl+Shift+P', group: 'General' },
  { id: 'findSession', label: 'Search or Ask', key: 'Cmd+K', win: 'Ctrl+Shift+K', group: 'General' },
  { id: 'quickOpen', label: 'Quick Open File', key: 'Cmd+P', win: 'Ctrl+P', group: 'General' },
  { id: 'nextAttention', label: 'Next Needing Input', key: 'Cmd+J', win: 'Ctrl+Shift+J', group: 'General' },
  { id: 'back', label: 'Back', key: 'Cmd+[', win: 'Ctrl+Shift+[', group: 'General' },
  { id: 'forward', label: 'Forward', key: 'Cmd+]', win: 'Ctrl+Shift+]', group: 'General' },
  { id: 'settings', label: 'Settings', key: 'Cmd+,', win: 'Ctrl+,', group: 'General' },
  { id: 'toggleTalk', label: 'Chat About This Session', key: 'Cmd+Shift+M', win: 'Ctrl+Shift+M', group: 'General' },
  { id: 'toggleAwake', label: 'Keep {computer} Awake', group: 'General' },
  { id: 'exportProjects', label: 'Export Workspaces', group: 'General' },
  { id: 'importProjects', label: 'Import Workspaces', group: 'General' },
  { id: 'checkUpdates', label: 'Check for Updates', group: 'General' },
  { id: 'about', label: 'About Still', group: 'General' },
  { id: 'modeSessions', label: 'Show Sessions', key: 'Cmd+1', win: 'Ctrl+1', group: 'Sidebar' },
  { id: 'modeFiles', label: 'Show Files', key: 'Cmd+2', win: 'Ctrl+2', group: 'Sidebar' },
  { id: 'modeChanges', label: 'Show Changes', key: 'Cmd+3', win: 'Ctrl+3', group: 'Sidebar' },
  { id: 'toggleSidebar', label: 'Toggle Sidebar', key: 'Cmd+B', win: 'Ctrl+Shift+B', group: 'Sidebar' },
  { id: 'newShell', label: 'New Shell', key: 'Cmd+T', win: 'Ctrl+Shift+T', group: 'Sessions' },
  { id: 'newClaude', label: 'New Claude', key: 'Cmd+Shift+T', win: 'Ctrl+Shift+N', group: 'Sessions' },
  { id: 'newCodex', label: 'New Codex', key: 'Cmd+Shift+X', win: 'Ctrl+Shift+X', group: 'Sessions' },
  { id: 'newAgy', label: 'New Antigravity', key: 'Cmd+Shift+A', win: 'Ctrl+Shift+A', group: 'Sessions' },
  { id: 'addProcess', label: 'Add Process', group: 'Sessions' },
  { id: 'newAutomation', label: 'New Automation', group: 'Sessions' },
  { id: 'newConnector', label: 'New Connector', group: 'Sessions' },
  { id: 'openFolder', label: 'Open Workspace', key: 'Cmd+O', win: 'Ctrl+Shift+O', group: 'Sessions' },
  { id: 'hidePane', label: 'Hide Pane', key: 'Cmd+W', win: 'Ctrl+Shift+W', group: 'Canvas' },
  { id: 'reopenHidden', label: 'Reopen Hidden Pane', key: 'Cmd+Shift+H', win: 'Ctrl+Shift+H', group: 'Canvas' },
  { id: 'toggleWindows', label: 'Show Sessions as Tiles', key: 'Cmd+Alt+G', win: 'Ctrl+Shift+G', group: 'Canvas' },
  { id: 'windowsLarger', label: 'Larger Tiles', key: 'Cmd+Alt+=', win: 'Ctrl+Alt+=', group: 'Canvas' },
  { id: 'windowsSmaller', label: 'Smaller Tiles', key: 'Cmd+Alt+-', win: 'Ctrl+Alt+-', group: 'Canvas' },
  { id: 'splitRight', label: 'New Shell to the Right', key: 'Cmd+D', win: 'Alt+Shift+=', group: 'Canvas' },
  { id: 'splitDown', label: 'New Shell Below', key: 'Cmd+Shift+D', win: 'Alt+Shift+-', group: 'Canvas' },
  { id: 'focusLeft', label: 'Focus Pane Left', key: 'Cmd+Alt+Left', win: 'Ctrl+Alt+Left', group: 'Canvas' },
  { id: 'focusRight', label: 'Focus Pane Right', key: 'Cmd+Alt+Right', win: 'Ctrl+Alt+Right', group: 'Canvas' },
  { id: 'focusUp', label: 'Focus Pane Above', key: 'Cmd+Alt+Up', win: 'Ctrl+Alt+Up', group: 'Canvas' },
  { id: 'focusDown', label: 'Focus Pane Below', key: 'Cmd+Alt+Down', win: 'Ctrl+Alt+Down', group: 'Canvas' },
  { id: 'moveLeft', label: 'Move Pane Left', key: 'Cmd+Alt+Shift+Left', win: 'Ctrl+Alt+Shift+Left', group: 'Canvas' },
  { id: 'moveRight', label: 'Move Pane Right', key: 'Cmd+Alt+Shift+Right', win: 'Ctrl+Alt+Shift+Right', group: 'Canvas' },
  { id: 'moveUp', label: 'Move Pane Up', key: 'Cmd+Alt+Shift+Up', win: 'Ctrl+Alt+Shift+Up', group: 'Canvas' },
  { id: 'moveDown', label: 'Move Pane Down', key: 'Cmd+Alt+Shift+Down', win: 'Ctrl+Alt+Shift+Down', group: 'Canvas' },
  { id: 'nextTab', label: 'Next Tab', key: 'Cmd+Shift+]', win: 'Ctrl+Tab', group: 'Canvas' },
  { id: 'prevTab', label: 'Previous Tab', key: 'Cmd+Shift+[', win: 'Ctrl+Shift+Tab', group: 'Canvas' },
  { id: 'undoLayout', label: 'Undo Layout Change', key: 'Cmd+Z', win: 'Ctrl+Shift+Z', group: 'Canvas' },
  { id: 'redoLayout', label: 'Redo Layout Change', key: 'Cmd+Shift+Z', win: 'Ctrl+Shift+Y', group: 'Canvas' },
  { id: 'returnToTerminal', label: 'Return to Terminal', key: 'Cmd+Escape', win: 'Ctrl+`', group: 'Canvas' },
  { id: 'find', label: 'Find in Pane', key: 'Cmd+F', win: 'Ctrl+Shift+F', group: 'Pane' },
  { id: 'toggleText', label: 'Switch Between Terminal and Text', key: 'Cmd+Shift+C', win: 'Ctrl+Shift+U', group: 'Pane' },
  { id: 'chooseModel', label: 'Model and Effort', key: 'Cmd+Shift+L', win: 'Ctrl+Shift+L', group: 'Pane' },
  { id: 'editFile', label: 'Edit File', key: 'Cmd+E', win: 'Ctrl+E', group: 'Pane' },
  { id: 'openInEditor', label: 'Open File in Editor', key: 'Cmd+Shift+E', win: 'Ctrl+Shift+E', group: 'Pane' },
  { id: 'clearTerminal', label: 'Clear Scrollback', group: 'Pane' },
  { id: 'stopSession', label: 'Stop Session', group: 'Pane' },
  { id: 'resumeSession', label: 'Resume Conversation', group: 'Pane' },
  { id: 'renameSession', label: 'Rename Session', group: 'Pane' },
  { id: 'newCanvas', label: 'New Canvas', group: 'Canvas' },
]
const ALL = EVERY.filter(c => TALK || c.id !== 'toggleTalk')

/** What there is nothing to do for in a browser, which has no computer of its own behind it. */
const NOT_IN_A_BROWSER = ['toggleAwake', 'exportProjects', 'importProjects', 'openInEditor', 'newAutomation', 'newConnector']
const all: Named[] = !boot.web ? ALL
  : ALL.filter(c => !NOT_IN_A_BROWSER.includes(c.id))
/** Named in the language of the moment, whenever they are read. */
export const commands: Cmd[] = all.map(c => ({ ...c, get label(): string { return tr(c.label) }, get group(): string { return tr(c.group) } }))

export const bindingOf = (id: string): string | undefined => {
  const custom = ws.settings.keys[id]
  if (custom !== undefined) return custom || undefined
  const c = commands.find(c => c.id === id)
  return pc ? c?.win : c?.key
}

/** On Windows a default of Ctrl and a letter waits while a terminal has the keyboard: the program there gets it. One
 *  chosen in Settings is Still's everywhere. */
export const leftToTerminal = (id: string): boolean =>
  pc && ws.settings.keys[id] === undefined && /^Ctrl\+[A-Z]$/.test(bindingOf(id) ?? '')

/** Normalizes a keyboard event into a binding string like "Cmd+Shift+P", or "" for one that is typing a character. */
export function eventKey(e: KeyboardEvent): string {
  // AltGr reads as Ctrl+Alt on Windows, and types @, €, ł and the like.
  if (pc && e.getModifierState('AltGraph')) return ''
  let k = e.key
  if (e.code.startsWith('Key')) k = e.code.slice(3)
  else if (e.code.startsWith('Digit')) k = e.code.slice(5)
  else if (e.code === 'BracketLeft') k = '['
  else if (e.code === 'BracketRight') k = ']'
  else if (e.code === 'Comma') k = ','
  else if (e.code === 'Period') k = '.'
  else if (e.code === 'Slash') k = '/'
  else if (e.code === 'Backslash') k = '\\'
  else if (e.code === 'Backquote') k = '`'
  else if (e.code === 'Equal') k = '='
  else if (e.code === 'Minus') k = '-'
  else if (k.startsWith('Arrow')) k = k.slice(5)
  else if (k === ' ') k = 'Space'
  else if (k.length === 1) k = k.toUpperCase()
  const mods = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.metaKey) mods.push('Cmd')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  return [...mods, k].join('+')
}

const canonical = (b: string): string => {
  const parts = b.split('+')
  const key = parts.pop()!
  const order = ['Ctrl', 'Cmd', 'Alt', 'Shift']
  return [...order.filter(m => parts.includes(m)), key].join('+')
}

let table: Map<string, string> | null = null
export function resetTable(): void { table = null }
export function commandFor(e: KeyboardEvent): string | undefined {
  if (!table) {
    table = new Map()
    for (const c of commands) { const b = bindingOf(c.id); if (b) table.set(canonical(b), c.id) }
  }
  return table.get(eventKey(e))
}

// The Mac writes a shortcut in symbols, Windows in words.
const glyphs: Record<string, string> = pc ? { Cmd: 'Win', Escape: 'Esc' }
  : { Cmd: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Enter: '↩', Escape: '⎋', Left: '←', Right: '→', Up: '↑', Down: '↓', Space: '␣', Backspace: '⌫' }
export function prettyKey(b: string | undefined): string {
  if (!b) return ''
  const parts = canonical(b).split('+')
  const key = parts.pop()!
  const order = pc ? ['Cmd', 'Ctrl', 'Alt', 'Shift'] : ['Ctrl', 'Alt', 'Shift', 'Cmd']
  return [...order.filter(m => parts.includes(m)), key].map(p => glyphs[p] ?? p).join(pc ? '+' : '')
}
export const keyLabel = (id: string): string => prettyKey(bindingOf(id))

export function conflicts(): Set<string> {
  const seen = new Map<string, string>()
  const out = new Set<string>()
  for (const c of commands) {
    const b = bindingOf(c.id)
    if (!b) continue
    const k = canonical(b)
    if (seen.has(k)) { out.add(c.id); out.add(seen.get(k)!) }
    seen.set(k, c.id)
  }
  return out
}
