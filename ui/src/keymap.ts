// Remappable shortcuts. macOS defaults; every binding can be changed in Settings.

import { ws } from './store'

export interface Cmd { id: string; label: string; key?: string; group: string }

export const commands: Cmd[] = [
  { id: 'palette', label: 'Command Palette', key: 'Cmd+Shift+P', group: 'General' },
  { id: 'findSession', label: 'Find Session', key: 'Cmd+K', group: 'General' },
  { id: 'quickOpen', label: 'Quick Open File', key: 'Cmd+P', group: 'General' },
  { id: 'nextAttention', label: 'Next Needing Input', key: 'Cmd+J', group: 'General' },
  { id: 'back', label: 'Back', key: 'Cmd+[', group: 'General' },
  { id: 'forward', label: 'Forward', key: 'Cmd+]', group: 'General' },
  { id: 'settings', label: 'Settings', key: 'Cmd+,', group: 'General' },
  { id: 'toggleAwake', label: 'Keep Mac Awake', group: 'General' },
  { id: 'exportProjects', label: 'Export Projects', group: 'General' },
  { id: 'importProjects', label: 'Import Projects', group: 'General' },
  { id: 'modeSessions', label: 'Show Sessions', key: 'Cmd+1', group: 'Sidebar' },
  { id: 'modeFiles', label: 'Show Files', key: 'Cmd+2', group: 'Sidebar' },
  { id: 'modeChanges', label: 'Show Changes', key: 'Cmd+3', group: 'Sidebar' },
  { id: 'toggleSidebar', label: 'Toggle Sidebar', key: 'Cmd+B', group: 'Sidebar' },
  { id: 'newShell', label: 'New Shell', key: 'Cmd+T', group: 'Sessions' },
  { id: 'newClaude', label: 'New Claude', key: 'Cmd+Shift+T', group: 'Sessions' },
  { id: 'newCodex', label: 'New Codex', key: 'Cmd+Shift+X', group: 'Sessions' },
  { id: 'addProcess', label: 'Add Process', group: 'Sessions' },
  { id: 'openFolder', label: 'Open Folder', key: 'Cmd+O', group: 'Sessions' },
  { id: 'joinShared', label: 'Join Shared Project', group: 'Sessions' },
  { id: 'hidePane', label: 'Hide Pane', key: 'Cmd+W', group: 'Canvas' },
  { id: 'reopenHidden', label: 'Reopen Hidden Pane', key: 'Cmd+Shift+H', group: 'Canvas' },
  { id: 'toggleWindows', label: 'Show Sessions as Windows', key: 'Cmd+Alt+G', group: 'Canvas' },
  { id: 'windowsLarger', label: 'Larger Windows', key: 'Cmd+Alt+=', group: 'Canvas' },
  { id: 'windowsSmaller', label: 'Smaller Windows', key: 'Cmd+Alt+-', group: 'Canvas' },
  { id: 'splitRight', label: 'New Shell to the Right', key: 'Cmd+D', group: 'Canvas' },
  { id: 'splitDown', label: 'New Shell Below', key: 'Cmd+Shift+D', group: 'Canvas' },
  { id: 'focusLeft', label: 'Focus Pane Left', key: 'Cmd+Alt+Left', group: 'Canvas' },
  { id: 'focusRight', label: 'Focus Pane Right', key: 'Cmd+Alt+Right', group: 'Canvas' },
  { id: 'focusUp', label: 'Focus Pane Above', key: 'Cmd+Alt+Up', group: 'Canvas' },
  { id: 'focusDown', label: 'Focus Pane Below', key: 'Cmd+Alt+Down', group: 'Canvas' },
  { id: 'moveLeft', label: 'Move Pane Left', key: 'Cmd+Alt+Shift+Left', group: 'Canvas' },
  { id: 'moveRight', label: 'Move Pane Right', key: 'Cmd+Alt+Shift+Right', group: 'Canvas' },
  { id: 'moveUp', label: 'Move Pane Up', key: 'Cmd+Alt+Shift+Up', group: 'Canvas' },
  { id: 'moveDown', label: 'Move Pane Down', key: 'Cmd+Alt+Shift+Down', group: 'Canvas' },
  { id: 'nextTab', label: 'Next Tab', key: 'Cmd+Shift+]', group: 'Canvas' },
  { id: 'prevTab', label: 'Previous Tab', key: 'Cmd+Shift+[', group: 'Canvas' },
  { id: 'undoLayout', label: 'Undo Layout Change', key: 'Cmd+Z', group: 'Canvas' },
  { id: 'redoLayout', label: 'Redo Layout Change', key: 'Cmd+Shift+Z', group: 'Canvas' },
  { id: 'returnToTerminal', label: 'Return to Terminal', key: 'Cmd+Escape', group: 'Canvas' },
  { id: 'find', label: 'Find in Pane', key: 'Cmd+F', group: 'Pane' },
  { id: 'editFile', label: 'Edit File', key: 'Cmd+E', group: 'Pane' },
  { id: 'openInEditor', label: 'Open File in Editor', key: 'Cmd+Shift+E', group: 'Pane' },
  { id: 'clearTerminal', label: 'Clear Scrollback', group: 'Pane' },
  { id: 'stopSession', label: 'Stop Session', group: 'Pane' },
  { id: 'resumeSession', label: 'Resume Conversation', group: 'Pane' },
  { id: 'renameSession', label: 'Rename Session', group: 'Pane' },
  { id: 'newCanvas', label: 'New Canvas', group: 'Canvas' },
  { id: 'stopAll', label: 'Stop All Sessions and Quit', group: 'General' },
]

export const bindingOf = (id: string): string | undefined => {
  const custom = ws.settings.keys[id]
  if (custom !== undefined) return custom || undefined
  return commands.find(c => c.id === id)?.key
}

/** Normalizes a keyboard event into a binding string like "Cmd+Shift+P". */
export function eventKey(e: KeyboardEvent): string {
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

const glyphs: Record<string, string> = { Cmd: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Enter: '↩', Escape: '⎋', Left: '←', Right: '→', Up: '↑', Down: '↓', Space: '␣', Backspace: '⌫' }
export function prettyKey(b: string | undefined): string {
  if (!b) return ''
  const parts = canonical(b).split('+')
  const key = parts.pop()!
  const order = ['Ctrl', 'Alt', 'Shift', 'Cmd']
  return order.filter(m => parts.includes(m)).map(m => glyphs[m]).join('') + (glyphs[key] ?? key)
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
