// Talks to a copy started with STILL_DEBUG=1, through the webview's debugging port:
//   node desktop/debug.mjs eval '<body of an async function>'
//   node desktop/debug.mjs snap <file.png>
// Development only. STILL_DEBUG_PORT names the port (9333).
import { writeFileSync } from 'node:fs'

const [command, arg] = process.argv.slice(2)
const port = process.env.STILL_DEBUG_PORT || 9333
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(t => t.type === 'page' && t.url.includes('wails.localhost'))
if (!page) throw new Error('No Still page on that port.')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
const call = (method, params) => new Promise((resolve, reject) => {
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.id !== 1) return
    d.error ? reject(new Error(d.error.message)) : resolve(d.result)
  }
  ws.send(JSON.stringify({ id: 1, method, params }))
})

if (command === 'eval') {
  const r = await call('Runtime.evaluate', { expression: `(async () => { ${arg} })()`, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) console.log('ERROR:', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  else console.log(typeof r.result.value === 'string' ? r.result.value : JSON.stringify(r.result.value))
} else if (command === 'snap') {
  const r = await call('Page.captureScreenshot', { format: 'png' })
  writeFileSync(arg, Buffer.from(r.data, 'base64'))
  console.log(arg)
} else {
  console.log('usage: debug.mjs eval <js> | snap <png>')
}
ws.close()
