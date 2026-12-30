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

// The sessions: project, agent, name, and a question that only reads. work() then gives acme-web's more to do.
const PLAN = [
  ['acme-web', 'claude', 'Checkout flow', 'Read src/pages/Checkout.tsx and suggest three improvements to how it handles payment errors. Show the most important one as a short code snippet. Do not change any files.'],
  ['acme-web', 'codex', 'Price formatting', 'Explain what src/lib/format.ts does and point out one edge case in formatDiscount. Keep it short. Do not change any files.'],
  ['acme-web', 'claude', 'Dark mode', 'In five short bullets, how would you add a dark mode toggle to src/components/Header.tsx? Do not change any files.'],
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

// Scrolls the conversation in `el` to its card of subagents, `gap` points under the top.
function toHelpers(el, gap) {
  const card = el?.querySelector('.m-agents'), chat = card?.closest('.m-chat')
  if (chat) chat.scrollTop += card.getBoundingClientRect().top - chat.getBoundingClientRect().top - gap
}

// Codex says in its terminal how much of the account's own limits is left. Those lines go, here on the screen alone.
async function noLimits(id) {
  const { term } = S.terms.get(id), b = term.buffer.active
  const rows = Array.from({ length: term.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '')
  const from = rows.findIndex(r => /\blimit\b.*|less than \d+%/i.test(r) && /⚠|heads up/i.test(r))
  if (from >= 0) {
    let n = 1
    while (rows[from + n]?.trim()) n++ // the rest of a line that wraps
    if (rows[from + n] === '') n++
    await new Promise(r => term.write(`\x1b7\x1b[${from + 1};1H\x1b[${n}M\x1b8`, r))
  }
  const left = Array.from({ length: term.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '')
  for (const [i, r] of left.entries()) if (/\d+% left|\blimit\b.*%/i.test(r)) await new Promise(d => term.write(`\x1b7\x1b[${i + 1};1H\x1b[2K\x1b8`, d))
}

// What every picture has: the made-up limits, two sessions that finished unseen, the glow at its brightest.
async function dress() {
  const x = ids()
  for (const id of Object.values(x)) rt(id).unseen = id === x['Price formatting'] || id === x['Rate limiting']
  demoUsage()
  S.store.invalidate('headers', 'sidebar')
  await sleep(500)
  document.querySelectorAll('.win.needs').forEach(w => { w.style.animation = 'none' })
  await sleep(200)
}

const shots = {
  async setup(dirs) {
    for (const d of dirs) { await S.actions.openFolder(d); await sleep(300) }
    S.store.ws.settings.claudeArgs = '--model haiku --permission-mode default' // so it asks before running a command
    S.store.ws.settings.codexEffort = 'medium'
    S.store.ws.settings.hide = ['cloud'] // the line about Still Cloud, for a quieter sidebar
    S.store.save()
    S.setTheme('midnight') // before Claude starts: it keeps the theme it starts in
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

  // One Claude applies its first fix, one stops to ask for permission, and a new one sends off two subagents.
  async work() {
    const x = ids(), say = async (id, text) => { const { term } = S.terms.get(id); term.input(text); await sleep(600); term.input('\r') }
    await say(x['Checkout flow'], 'Apply the first fix to Checkout.tsx, and nothing else.')
    await say(x['Dark mode'], 'Run `npm test` now, with no other steps.')
    const id = x['Release check'] = await S.actions.newSession('claude', { rootId: proj('acme-web').roots[0].id, name: 'Release check' })
    await until(() => /❯/.test(screen(id)), 30000)
    await sleep(2000)
    await say(id, 'Before we ship: send off two subagents in parallel, one to review src/lib/cart.ts for rounding mistakes and one to review src/components/Header.tsx for accessibility. Read-only, no file changes. Then give me the single most important finding of each, in one line.')
    await until(() => rt(x['Checkout flow']).attn && rt(x['Dark mode']).attn, 60000)
    S.terms.get(x['Checkout flow']).term.input('1') // yes to the edit
    await sleep(2000)
    await until(() => [x['Checkout flow'], id].every(i => rt(i).agent === 'ready' && !rt(i).attn), 90000)
    await sleep(9000) // the last subagent's report, and what Claude suggests to write next
    return [x['Checkout flow'], x['Dark mode'], id].map(i => `${S.store.ws.sessions[i].name}: ${rt(i).attn ? 'asks' : rt(i).agent}`).join('\n')
  },

  // The tiles view in a custom layout: one Claude waits and glows, one Codex counts as finished and not looked at.
  async hero() {
    const x = ids(), p = proj('acme-web'), c = S.store.ws.canvases[p.canvas], root = p.roots[0].id
    S.actions.activate(p.canvas)
    if (!c.grid) S.runCommand('toggleWindows')
    await sleep(1000)
    S.actions.openView({ t: 'd', root, path: 'src/pages/Checkout.tsx', kind: 'unstaged' }) // a tile of its own, now selected
    await sleep(900)
    // [columns, rows, column, row] on the board's 48 by 32 grid. The dev server lies below what shows.
    const at = { 'Checkout flow': [18, 32, 1, 1], 'Dark mode': [15, 15, 19, 1], 'Release check': [15, 20, 34, 1], 'Price formatting': [15, 12, 34, 21], dev: [15, 6, 34, 33] }
    c.gridCustom = { n: 48, def: [15, 16], by: { ...Object.fromEntries(Object.entries(at).map(([name, v]) => [x[name], v])), [c.gridFocus]: [15, 17, 19, 16] } }
    c.gridFocus = x['Checkout flow']
    S.store.invalidate('canvas', 'sidebar')
    await sleep(2500)
    document.querySelector('.board').scrollTop = 0
    toHelpers([...document.querySelectorAll('.win')].find(w => w.innerText.startsWith('Release check')), 60)
    await dress()
    return `${document.querySelectorAll('.win').length} tiles`
  },

  // One view after another in the standard layout, for the close-ups.
  async one(...names) {
    const x = ids(), p = proj('acme-web'), c = S.store.ws.canvases[p.canvas], root = p.roots[0].id
    if (c.grid) { S.runCommand('toggleWindows'); await sleep(300) }
    const tab = n => n === 'diff' ? { t: 'd', root, path: 'src/pages/Checkout.tsx', kind: 'unstaged' } : { t: 's', sid: x[n] }
    const kids = names.map((n, i) => ({ t: 'g', id: 'g' + i, tabs: [tab(n)], active: 0 }))
    c.tree = kids.length > 1 ? { t: 'split', dir: 'row', sizes: kids.map(() => 1 / kids.length), kids } : kids[0]
    c.focus = 'g0'
    S.store.ws.sessions[x['Price formatting']].asTerminal = true // Codex as its terminal, beside a conversation
    S.runCommand(names[0] === 'diff' ? 'modeChanges' : 'modeSessions')
    S.store.invalidate('canvas', 'sidebar')
    await sleep(2500)
    toHelpers(document, 108)
    if (names.includes('Price formatting')) await noLimits(x['Price formatting'])
    await dress()
    return names.join(', ')
  },

  // Codex's usage, open. The first time, Still fills the chart from the account's own Codex records. Let that
  // happen and close it, so the made-up week is what the picture shows.
  async usage() {
    S.runCommand('modeSessions')
    await sleep(500)
    const group = () => document.querySelector('.usage-group[data-who="codex"]')
    group().click(); await sleep(2500); group().click(); await sleep(300)
    demoUsage(); await sleep(300)
    group().click(); await sleep(1200)
    return document.querySelector('.upop') ? 'open' : 'no popup'
  },

  // One conversation in a theme, for the picture of them all.
  async theme(id) {
    if (document.querySelector('.upop')) document.querySelector('.usage-group[data-who="codex"]').click()
    S.setTheme(id)
    S.actions.activate(proj('pixel-notes').canvas)
    await sleep(1200)
    await dress()
    return id
  },

  async cleanup() {
    const live = Object.keys(S.store.ws.sessions).filter(id => S.terms.get(id)?.live)
    for (const id of live) await S.actions.stop(id)
    await until(() => live.every(id => !S.terms.get(id)?.live), 15000)
    return `stopped ${live.length}`
  },
}
