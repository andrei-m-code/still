// Every action reachable by keyboard and palette.

import { openAbout } from './about'
import {
  focusActive, goBack, goForward, hideView, newCanvas, newSession, nextAttention, openFolder, rename, reopenHidden, resume, setAwake, setWindows, stop,
} from './actions'
import { cycleTab, focusDir, moveActive, stepGridSize } from './canvas'
import { asText } from './chat'
import { newAutomation } from './autopage'
import { newConnector } from './connectors'
import { activeView, currentView, focusedGroup, groups, redoLayout, undoLayout, vkey } from './layout'
import { openPalette } from './palette'
import { launchSession, turnSession } from './reader'
import { openSettings } from './settings'
import { showSidebar, sidebarShows, slim } from './fit'
import { setMode } from './sidebar'
import { talkShortcut } from './talkpanel'
import { type View, cv, invalidate, local, save, sess, ws } from './store'
import { terms } from './term'
import { exportProjects, importProjects } from './transfer'
import { prompt } from './ui'
import { rpc } from './bridge'
import { tr } from './words'

/** The session in the focused pane, or in the selected window of the tiles view. */
function focusedSession(): string | undefined {
  const c = cv()
  const v = c && currentView(c)
  return v?.t === 's' && sess(v.sid) ? v.sid : undefined
}

/** The file or diff in the focused pane, or in the selected window of the tiles view. */
function focusedDoc(): Exclude<View, { t: 's' }> | undefined {
  const c = cv()
  const v = c && currentView(c)
  return v && v.t !== 's' ? v : undefined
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
    case 'toggleTalk': talkShortcut(); break
    case 'exportProjects': void exportProjects(); break
    case 'importProjects': void importProjects(); break
    case 'about': openAbout(); break
    case 'checkUpdates': openAbout(true); break
    case 'toggleAwake': setAwake(!ws.settings.awake); break
    case 'modeSessions': setMode('sessions'); break
    case 'modeFiles': setMode('files'); break
    case 'modeChanges': setMode('changes'); break
    case 'toggleSidebar': showSidebar(!sidebarShows()); break
    case 'newShell': void newSession('shell'); break
    case 'newClaude': void newSession('claude'); break
    case 'newCodex': void newSession('codex'); break
    case 'newAgy': void newSession('agy'); break
    case 'addProcess': void newSession('process'); break
    case 'newAutomation': newAutomation(); break
    case 'newConnector': newConnector(); break
    case 'openFolder': void openFolder(); break
    case 'hidePane': {
      const v = c && activeView(focusedGroup(c))
      if (v) hideView(vkey(v))
      break
    }
    case 'reopenHidden': reopenHidden(); break
    case 'toggleWindows': { const c = cv(); if (c?.project && !slim()) setWindows(c, !c.grid); break }
    case 'windowsLarger': case 'windowsSmaller': { const c = cv(); if (c?.grid) stepGridSize(c, id === 'windowsLarger' ? 1 : -1); break }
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
      const v = focusedDoc()
      if (v) import('./views').then(m => m.docFor(v).openFind())
      else if (sid) terms.get(sid)?.openFind()
      break
    }
    case 'editFile': {
      const v = focusedDoc()
      if (v) import('./views').then(m => m.docFor(v).edit?.())
      break
    }
    case 'openInEditor': {
      const v = focusedDoc()
      if (v && (local(v.root) || v.root === '/')) import('./views').then(m => rpc('open.file', { path: m.absPath(v.root, v.path), app: ws.settings.editor }))
      break
    }
    case 'clearTerminal': if (sid) terms.get(sid)?.term.clear(); break
    case 'toggleText': if (sid) turnSession(sid, asText(sess(sid))); break
    case 'chooseModel': if (sid) launchSession(sid); break
    case 'stopSession': if (sid) void stop(sid); break
    case 'resumeSession': if (sid) void resume(sid); break
    case 'renameSession': {
      if (!sid) break
      const s = sess(sid)!
      prompt(tr('Rename session'), '', [{ value: s.name }], tr('Rename')).then(v => {
        if (v?.[0].trim()) rename(s.id, v[0])
      })
      break
    }
    case 'newCanvas':
      prompt(tr('New canvas'), tr('A canvas arranges sessions from any workspace.'), [{ placeholder: tr('Checkout') }], tr('Create')).then(v => { if (v?.[0].trim()) newCanvas(v[0].trim()) })
      break
  }
}
