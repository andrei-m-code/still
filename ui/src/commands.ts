// Every action reachable by keyboard and palette.

import {
  focusActive, goBack, goForward, hideView, newCanvas, newSession, nextAttention, openFolder, reopenHidden, restart, resume, stop,
} from './actions'
import { cycleTab, focusDir, moveActive, toggleZoom } from './canvas'
import { resolveRoot } from './explorer'
import { activeView, focusedGroup, groups, redoLayout, undoLayout, vkey } from './layout'
import { openPalette } from './palette'
import { openSettings } from './settings'
import { setMode, toggleSidebar } from './sidebar'
import { cv, invalidate, save, sess } from './store'
import { terms } from './term'
import { prompt } from './ui'
import { rpc } from './bridge'

function focusedSession(): string | undefined {
  const c = cv()
  const v = c && activeView(focusedGroup(c))
  return v?.t === 's' ? v.sid : undefined
}

export function runCommand(id: string): void {
  const c = cv()
  const sid = focusedSession()
  switch (id) {
    case 'palette': openPalette('commands'); break
    case 'findSession': openPalette('sessions'); break
    case 'quickOpen': openPalette('files'); break
    case 'nextAttention': nextAttention(); break
    case 'back': goBack(); break
    case 'forward': goForward(); break
    case 'settings': openSettings(); break
    case 'modeSessions': setMode('sessions'); break
    case 'modeFiles': setMode('files'); break
    case 'modeChanges': setMode('changes'); break
    case 'toggleSidebar': toggleSidebar(); break
    case 'newShell': void newSession('shell'); break
    case 'newClaude': void newSession('claude'); break
    case 'addProcess': void newSession('process'); break
    case 'openFolder': void openFolder(); break
    case 'hidePane': {
      const v = c && activeView(focusedGroup(c))
      if (v) hideView(vkey(v))
      break
    }
    case 'reopenHidden': reopenHidden(); break
    case 'zoom': toggleZoom(); break
    case 'splitRight': void newSession('shell', { place: 'right' }); break
    case 'splitDown': void newSession('shell', { place: 'bottom' }); break
    case 'focusLeft': focusDir('left'); break
    case 'focusRight': focusDir('right'); break
    case 'focusUp': focusDir('top'); break
    case 'focusDown': focusDir('bottom'); break
    case 'moveLeft': moveActive('left'); break
    case 'moveRight': moveActive('right'); break
    case 'moveUp': moveActive('top'); break
    case 'moveDown': moveActive('bottom'); break
    case 'nextTab': cycleTab(1); break
    case 'prevTab': cycleTab(-1); break
    case 'undoLayout': if (c && undoLayout(c)) { save(); invalidate('canvas', 'toolbar') } break
    case 'redoLayout': if (c && redoLayout(c)) { save(); invalidate('canvas', 'toolbar') } break
    case 'returnToTerminal': {
      if (!c) break
      if (sid) { focusActive(); break }
      const g = groups(c.tree).find(x => activeView(x)?.t === 's')
      if (g) { c.focus = g.id; invalidate('canvas'); requestAnimationFrame(() => requestAnimationFrame(focusActive)) }
      break
    }
    case 'find': {
      if (sid) terms.get(sid)?.openFind()
      else {
        const v = c && activeView(focusedGroup(c))
        if (v && v.t !== 's') import('./views').then(m => m.docFor(v).openFind())
      }
      break
    }
    case 'clearTerminal': if (sid) terms.get(sid)?.term.clear(); break
    case 'stopSession': if (sid) void stop(sid); break
    case 'restartSession': if (sid) void restart(sid); break
    case 'resumeSession': if (sid) void resume(sid); break
    case 'renameSession': {
      if (!sid) break
      const s = sess(sid)!
      prompt('Rename session', '', [{ value: s.name }], 'Rename').then(v => {
        if (v?.[0].trim()) { s.name = v[0].trim(); s.named = true; save(); invalidate('sidebar', 'headers', 'toolbar') }
      })
      break
    }
    case 'pinRoot': {
      if (!c) break
      const { rootId, pinned } = resolveRoot()
      c.pin = pinned ? null : rootId
      save()
      invalidate('explorer', 'changes')
      break
    }
    case 'newCanvas':
      prompt('New canvas', 'A canvas arranges sessions from any project.', [{ placeholder: 'Checkout' }], 'Create').then(v => { if (v?.[0].trim()) newCanvas(v[0].trim()) })
      break
    case 'stopAll': void rpc('app.stopAllAndQuit').catch(() => {}); break
  }
}
