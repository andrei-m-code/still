// The page side of scripts/screenshots.sh. Each step runs in the hidden Still through still-dbg eval:
// this file, then `return await shots.<step>`. State between steps lives on window.__shots.
const sleep = ms => new Promise(r => setTimeout(r, ms))
const S = window.__s
const proj = name => S.store.ws.projects.find(p => p.name === name)
const screen = id => {
  const t = S.terms.get(id), b = t.term.buffer.active
  let s = ''
  for (let i = 0; i < t.term.rows; i++) s += (b.getLine(b.viewportY + i)?.translateToString(true) ?? '') + '\n'
  return s
}
const until = async (ok, ms) => { for (const end = Date.now() + ms; Date.now() < end && !ok();) await sleep(250); return ok() }
const answered = id => /\bfor \d+s\b/.test(screen(id)) // Claude's "✻ Cooked for 7s · done 12:45 AM"

// The Claude sessions: project, name, and a question that only reads. acme-web's four are the windows.
const PLAN = [
  ['acme-web', 'Checkout flow', 'Read src/pages/Checkout.tsx and suggest three improvements to how it handles payment errors. Show the most important one as a short code snippet. Do not change any files.'],
  ['acme-web', 'Dark mode', 'In five short bullets, how would you add a dark mode toggle to src/components/Header.tsx? Do not change any files.'],
  ['acme-web', 'Price formatting', 'Explain what src/lib/format.ts does and point out one edge case in formatDiscount. Keep it short. Do not change any files.'],
  ['acme-web', 'Free shipping', 'Does src/lib/cart.ts duplicate the threshold in src/lib/constants.ts? Answer briefly with the fix as a two-line diff. Do not change any files.'],
  ['orbit-api', 'Rate limiting', 'Review internal/limit/limit.go for memory growth over time and suggest a fix in a few sentences. Do not change any files.'],
  ['pixel-notes', 'Sync conflicts', 'What happens in merge() in Sources/PixelNotes/Sync.swift when two devices edit the same note at the same second? Keep it brief. Do not change any files.'],
]
const ids = () => (window.__shots ??= {})

const shots = {
  async setup(dirs) {
    for (const d of dirs) { await S.actions.openFolder(d); await sleep(300) }
    S.store.ws.settings.claudeArgs = '--model haiku'
    S.store.save()
    S.setTheme('paper') // before Claude starts: it keeps the theme it starts in
    return S.store.ws.projects.map(p => p.name).join(', ')
  },

  async ask() {
    for (const [p, name, question] of PLAN) {
      const id = await S.actions.newSession('claude', { rootId: proj(p).roots[0].id, name })
      ids()[name] = id
      const t = S.terms.get(id)
      await until(() => /Trust this folder|❯/.test(screen(id)), 30000)
      if (/Trust this folder/.test(screen(id))) { // once per new folder, with No selected
        t.term.input('\x1b[B'); await sleep(400); t.term.input('\r')
        await until(() => !/Trust this folder/.test(screen(id)) && /❯/.test(screen(id)), 30000)
        await sleep(1500)
      }
      t.term.input(question); await sleep(500); t.term.input('\r')
    }
    await until(() => PLAN.every(([, name]) => answered(ids()[name])), 180000)
    return PLAN.map(([, name]) => `${name}: ${answered(ids()[name]) ? 'answered' : 'no answer'}`).join('\n')
  },

  async server(port) {
    ids().dev = await S.actions.newSession('process', { rootId: proj('acme-web').roots[0].id, name: 'dev server', command: `python3 -u -m http.server ${port} --bind 127.0.0.1` })
    await sleep(2000)
    return 'started'
  },

  // Paper: Claude on the left, the file it talks about and the dev server on the right.
  async paper() {
    const p = proj('acme-web'), c = S.store.ws.canvases[p.canvas], root = p.roots[0].id, x = ids()
    c.grid = undefined
    c.tree = { t: 'split', dir: 'row', sizes: [0.56, 0.44], kids: [
      { t: 'g', id: 'ga', tabs: [{ t: 's', sid: x['Checkout flow'] }, { t: 's', sid: x['Dark mode'] }], active: 0 },
      { t: 'split', dir: 'col', sizes: [0.6, 0.4], kids: [
        { t: 'g', id: 'gb', tabs: [{ t: 'f', root, path: 'src/pages/Checkout.tsx' }, { t: 'f', root, path: 'src/lib/format.ts' }], active: 0 },
        { t: 'g', id: 'gc', tabs: [{ t: 's', sid: x.dev }], active: 0 }] }] }
    c.focus = 'ga'
    S.store.save()
    S.actions.activate(p.canvas)
    S.store.invalidate('canvas', 'sidebar')
    await sleep(1500)
    return 'ready'
  },

  // Midnight: the windows view. Claude restarts (Resume) so it draws in its dark theme.
  async midnight() {
    S.setTheme('midnight')
    const acme = PLAN.filter(([p]) => p === 'acme-web').map(([, name]) => ids()[name])
    for (const id of acme) await S.actions.stop(id)
    await until(() => acme.every(id => !S.terms.get(id)?.live), 15000)
    for (const id of acme) { await S.actions.resume(id); await sleep(300) }
    await until(() => acme.every(id => S.terms.get(id)?.live && answered(id)), 60000)
    const p = proj('acme-web'), c = S.store.ws.canvases[p.canvas]
    S.actions.activate(p.canvas)
    if (!c.grid) S.runCommand('toggleWindows')
    await sleep(1000)
    ;[...document.querySelectorAll('.board-head button')].find(b => b.textContent.trim() === 'Medium')?.click()
    c.gridFocus = ids()['Checkout flow']
    S.store.invalidate('canvas')
    await sleep(2500)
    return 'ready'
  },

  async cleanup() {
    const live = Object.keys(S.store.ws.sessions).filter(id => S.terms.get(id)?.live)
    for (const id of live) await S.actions.stop(id)
    await until(() => live.every(id => !S.terms.get(id)?.live), 15000)
    return `stopped ${live.length}`
  },
}
