// The phone's page of a demo server, as an iPhone shows it: the list, and a session that asks something.
//
//   node scripts/phone.mjs <address> <login> <password> <folder>
//
// It writes raw/phone-home.png and raw/phone-dark.png into the folder, by way of a Chrome or Edge with no window.
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'

const [url, login, password, dir] = process.argv.slice(2)
const PORT = 9377
const sleep = ms => new Promise(r => setTimeout(r, ms))
const browser = ['Google Chrome', 'Microsoft Edge'].map(n => `/Applications/${n}.app/Contents/MacOS/${n}`).find(existsSync)
if (!browser) throw new Error('This needs Google Chrome or Microsoft Edge')
const child = spawn(browser, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}/browser`, '--hide-scrollbars', '--force-prefers-color-scheme=dark', 'about:blank'], { stdio: 'ignore' })
try {
  let page
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250)
    page = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => undefined)
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map()
  await new Promise(r => { ws.onopen = r })
  ws.onmessage = e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m.result); waiting.delete(m.id) }
  let n = 0
  const cdp = (method, params = {}) => new Promise(r => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const run = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true })).result?.value
  const until = async (expression, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await run(expression)) return
    throw new Error(`Not there: ${expression}`)
  }
  const snap = async name => writeFileSync(`${dir}/raw/${name}.png`, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

  await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', platform: 'iPhone' })
  await cdp('Emulation.setDeviceMetricsOverride', { width: 393, height: 780, deviceScaleFactor: 3, mobile: true })
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp('Page.navigate', { url })
  await until(`document.querySelectorAll('input').length === 2`)
  await run(`(() => {
    const [a, b] = document.querySelectorAll('input')
    for (const [e, v] of [[a, ${JSON.stringify(login)}], [b, ${JSON.stringify(password)}]]) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })) }
    document.querySelector('button').click()
  })()`)
  const row = `[...document.querySelectorAll('.m-session')].find(e => e.innerText.trim().startsWith('Dark mode'))`
  await until(row + ' && true')
  await sleep(4000) // the theme and the limits, which come from the app
  await snap('phone-home')
  await run(row + '.click()')
  await sleep(4000)
  await snap('phone-dark')
  console.log('phones: done')
} finally { child.kill() }
