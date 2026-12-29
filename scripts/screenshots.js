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
const rt = id => S.store.rt(id)

// The sessions: project, agent, name, and a question that only reads. acme-web's six are the windows.
const PLAN = [
  ['acme-web', 'claude', 'Checkout flow', 'Read src/pages/Checkout.tsx and suggest three improvements to how it handles payment errors. Show the most important one as a short code snippet. Do not change any files.'],
  ['acme-web', 'codex', 'Price formatting', 'Explain what src/lib/format.ts does and point out one edge case in formatDiscount. Keep it short. Do not change any files.'],
  ['acme-web', 'claude', 'Dark mode', 'In five short bullets, how would you add a dark mode toggle to src/components/Header.tsx? Do not change any files.'],
  ['acme-web', 'codex', 'Free shipping', 'Does src/lib/cart.ts duplicate the threshold in src/lib/constants.ts? Answer briefly with the fix as a two-line diff. Do not change any files.'],
  ['acme-web', 'claude', 'Cart totals', 'In src/lib/cart.ts, what does shipping() return for an empty cart, and is that right? Answer in three sentences. Do not change any files.'],
  ['acme-web', 'codex', 'Header links', 'Read src/components/Header.tsx and name two accessibility problems, each with a one-line fix. Do not change any files.'],
  ['orbit-api', 'claude', 'Rate limiting', 'Review internal/limit/limit.go for memory growth over time and suggest a fix in a few sentences. Do not change any files.'],
  ['orbit-api', 'codex', 'Limiter review', 'Review internal/limit/limit.go: is the limit off by one? Answer in a few sentences with the fix as a short diff. Do not change any files.'],
  ['pixel-notes', 'claude', 'Sync conflicts', 'What happens in merge() in Sources/PixelNotes/Sync.swift when two devices edit the same note at the same second? Keep it brief. Do not change any files.'],
]
const done = new Set() // Codex sessions seen working and then ready again
const finished = ([, kind, name]) => kind === 'codex' ? done.has(ids()[name]) : answered(ids()[name])
const ids = () => (window.__shots ??= {})

// Usage limits for the pictures, in place of the account's own.
function demoUsage() {
  const now = Date.now(), H = 3600e3, D = 24 * H, ws = S.store.ws
  const resets = now + 3.2 * D
  ws.usage = { at: now, session: { pct: 38, resets: now + 2.4 * H }, week: { pct: 46, resets: now + 2.6 * D } }
  ws.codexUsage = { at: now, session: { pct: 22, resets: now + 3.1 * H }, week: { pct: 31, resets } }
  const start = resets - 7 * D, all = []
  for (let i = 0; i <= 40; i++) { const f = i / 40; all.push([start + f * (now - start), Math.round(31 * (0.55 * f + 0.45 * f * f * f) * 10) / 10]) }
  ws.codexUsageLog = { resets, all }
  S.store.invalidate('usage')
}

const shots = {
  async setup(dirs) {
    for (const d of dirs) { await S.actions.openFolder(d); await sleep(300) }
    S.store.ws.settings.claudeArgs = '--model haiku --permission-mode default' // so it asks before running a command
    S.store.ws.settings.codexArgs = '-c model_reasoning_effort="low"'
    S.store.save()
    S.setTheme('paper') // before Claude starts: it keeps the theme it starts in
    return S.store.ws.projects.map(p => p.name).join(', ')
  },

  async ask() {
    for (const [p, kind, name, question] of PLAN) {
      const id = await S.actions.newSession(kind, { rootId: proj(p).roots[0].id, name })
      ids()[name] = id
      const t = S.terms.get(id)
      const prompt = kind === 'codex' ? /Ask Codex|\? for shortcuts/ : /❯/
      await until(() => /Trust this folder/.test(screen(id)) || prompt.test(screen(id)), 30000)
      await sleep(1500) // let the screen settle before typing
      if (/Trust this folder/.test(screen(id))) { // once per new folder: Claude has No selected, Codex has Trust
        if (kind === 'claude') { t.term.input('\x1b[B'); await sleep(400) }
        t.term.input('\r')
        await until(() => !/Trust this folder/.test(screen(id)) && prompt.test(screen(id)), 30000)
        await sleep(1500)
      }
      if (kind === 'codex') { await until(() => !rt(id).pendingName, 15000); await sleep(2500) } // Still names the thread first
      t.term.input(question); await sleep(500); t.term.input('\r')
      if (kind === 'codex') void until(() => rt(id).agent === 'working', 20000).then(() => until(() => rt(id).agent === 'ready', 170000)).then(ok => { if (ok) done.add(id) })
    }
    await until(() => PLAN.every(finished), 180000)
    return PLAN.map(p => `${p[2]}: ${finished(p) ? 'answered' : 'no answer'}`).join('\n')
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
      { t: 'g', id: 'ga', tabs: [{ t: 's', sid: x['Checkout flow'] }, { t: 's', sid: x['Price formatting'] }], active: 0 },
      { t: 'split', dir: 'col', sizes: [0.6, 0.4], kids: [
        { t: 'g', id: 'gb', tabs: [{ t: 'f', root, path: 'src/pages/Checkout.tsx' }, { t: 'f', root, path: 'src/lib/format.ts' }], active: 0 },
        { t: 'g', id: 'gc', tabs: [{ t: 's', sid: x.dev }], active: 0 }] }] }
    c.focus = 'ga'
    S.store.save()
    S.actions.activate(p.canvas)
    S.store.invalidate('canvas', 'sidebar')
    await sleep(1500)
    demoUsage()
    return 'ready'
  },

  // Harbor: Claude and Codex side by side on orbit-api, with Codex's usage open.
  async harbor() {
    S.setTheme('harbor')
    const p = proj('orbit-api'), c = S.store.ws.canvases[p.canvas], x = ids()
    c.grid = undefined
    c.tree = { t: 'split', dir: 'row', sizes: [0.5, 0.5], kids: [
      { t: 'g', id: 'ga', tabs: [{ t: 's', sid: x['Rate limiting'] }], active: 0 },
      { t: 'g', id: 'gb', tabs: [{ t: 's', sid: x['Limiter review'] }], active: 0 }] }
    c.focus = 'ga'
    S.store.save()
    S.actions.activate(p.canvas)
    S.store.invalidate('canvas', 'sidebar')
    await sleep(1500)
    // The first time it opens, Still fills the chart from the account's own Codex records. Let that happen
    // and close it, so the made-up week below is what the picture shows.
    const usage = () => document.querySelector('.usage-group[data-who="codex"]')
    demoUsage()
    await sleep(300)
    usage().click()
    await sleep(1500)
    usage().click()
    await sleep(300)
    demoUsage()
    await sleep(300)
    usage().click()
    await sleep(1200)
    return document.querySelector('.upop') ? 'ready' : 'no popup'
  },

  // Midnight: the windows view in a custom layout. The agents restart (Resume) so they draw in the dark theme. Then one Claude
  // asks to run a command, which makes its window glow, and one Codex counts as finished and not looked at.
  async midnight() {
    if (document.querySelector('.upop')) document.querySelector('.usage-group[data-who="codex"]').click()
    S.setTheme('midnight')
    const plan = PLAN.filter(([p]) => p === 'acme-web'), acme = plan.map(p => ids()[p[2]])
    for (const id of acme) await S.actions.stop(id)
    await until(() => acme.every(id => !S.terms.get(id)?.live), 15000)
    // Two windows get a color theme of their own. Set before they restart, so the agents draw in it.
    S.store.ws.sessions[ids()['Free shipping']].theme = 'forest'
    S.store.ws.sessions[ids()['Cart totals']].theme = 'plum'
    for (const id of acme) { await S.actions.resume(id); await sleep(300) }
    await until(() => plan.every(([, kind, name]) => S.terms.get(ids()[name])?.live && (kind === 'codex' ? /\? for shortcuts|Ask Codex/.test(screen(ids()[name])) && !/Trust this folder/.test(screen(ids()[name])) : answered(ids()[name]))), 60000)
    await sleep(2000)
    const asks = ids()['Dark mode']
    S.terms.get(asks).term.input('Run `npm test` now, with no other steps.'); await sleep(500); S.terms.get(asks).term.input('\r')
    await until(() => !!rt(asks).attn, 45000)
    const p = proj('acme-web'), c = S.store.ws.canvases[p.canvas]
    S.actions.activate(p.canvas)
    if (!c.grid) S.runCommand('toggleWindows')
    await sleep(1000)
    // A file opens as a window of its own. openView selects it, which is where its key comes from.
    S.actions.openView({ t: 'f', root: p.roots[0].id, path: 'src/lib/cart.ts' })
    await sleep(800)
    const file = c.gridFocus
    // The custom layout: [columns, rows, column, row] on the board's 48 by 32 grid. One tall window, and seven around it.
    const at = { 'Checkout flow': [22, 32, 1, 1], 'Price formatting': [13, 10, 23, 1], 'Dark mode': [13, 10, 36, 1],
      'Free shipping': [13, 10, 23, 11], 'Cart totals': [13, 10, 36, 11], 'Header links': [13, 6, 23, 21] }
    // The dev server is a window too, under the last agent.
    c.gridCustom = { n: 48, def: [13, 10], by: { ...Object.fromEntries(Object.entries(at).map(([name, v]) => [ids()[name], v])), [ids().dev]: [13, 6, 23, 27], [file]: [13, 12, 36, 21] } }
    c.gridFocus = ids()['Checkout flow']
    S.store.invalidate('canvas')
    await sleep(2500)
    for (const id of acme) rt(id).unseen = id === ids()['Price formatting']
    demoUsage()
    S.store.invalidate('headers', 'sidebar')
    await sleep(600)
    document.querySelectorAll('.win.needs').forEach(w => { w.style.animation = 'none' }) // the glow at its brightest
    await sleep(300)
    return rt(asks).attn ? 'ready' : 'ready, but Claude asked for nothing'
  },

  async cleanup() {
    const live = Object.keys(S.store.ws.sessions).filter(id => S.terms.get(id)?.live)
    for (const id of live) await S.actions.stop(id)
    await until(() => live.every(id => !S.terms.get(id)?.live), 15000)
    return `stopped ${live.length}`
  },
}
