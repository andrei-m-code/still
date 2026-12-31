// Checks what is read of a connector and of what an agent asks (ui/src/connector.ts), on a table.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'esbuild'

const { outputFiles: [out] } = await build({ entryPoints: [join(import.meta.dirname, '../ui/src/connector.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const { readAbout, readAsked, wordFor, spoken, linked, note, caller, SECRET } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))

for (const [said, word, taken = []] of [
  ['Telegram, to send myself messages', 'telegram'], ['my Telegram', 'telegram'], ['connect to my work Exchange mailbox', 'work-exchange'], ['Gmail', 'gmail-3', ['gmail', 'gmail-2']],
  ['The bookkeeping API of Föö & Co', 'bookkeeping-api-of'], ['Телеграм', 'connector'], ['', 'connector'], ['../../etc', 'connector'], ['Notion so I can take notes', 'notion'], ['x'.repeat(80), 'x'.repeat(30)],
]) assert.equal(wordFor(said, taken), word, said)

for (const [words, want] of [
  [['use', 'telegram', 'send', 'hi there', '--why'], { what: 'use', id: 'telegram', args: ['send', 'hi there', '--why'] }],
  [['secret', 'A_TOKEN', '--why', 'From the site'], { what: 'secret', names: ['A_TOKEN'], why: 'From the site', account: undefined }],
  [['secret', '--why=a=b\nc', 'ID', 'KEY', 'ID', '--account', 'work'], { what: 'secret', names: ['ID', 'KEY'], why: 'a=b\nc', account: 'work' }],
]) assert.deepEqual(readAsked(words), want)
for (const words of [['use'], ['use', '../x', 'y'], ['secret'], ['secret', '123456:AAbb'], ['secret', 'A', '--account', '../x'], ['secret', 'PATH=x'], ['drop'], null, 'use x']) assert.equal(readAsked(words).what, 'nothing', String(words))

const about = readAbout('{"name":" Tele\\ngram ","icon":"✈️","can":{"send":"Send","../x":"no","read":3},"reads":["read","toString","gone",4],"needs":[{"secret":"A_B","why":"x"},{"secret":"lower"},null]}')
assert.deepEqual(about, { name: 'Tele gram', icon: '✈️', can: { send: 'Send', read: 'read' }, reads: ['read'], needs: [{ secret: 'A_B', why: 'x' }] })
for (const bad of ['', '{', '[]', 'null', '{"name":3}', null]) assert.equal(readAbout(bad), undefined)
assert.equal(readAbout('{"name":"x","can":[],"needs":{}}').needs.length, 0)

assert.equal(spoken('TELEGRAM_BOT_TOKEN'), 'Telegram bot token')
assert.equal(spoken('CLIENT_ID'), 'Client ID')
assert.deepEqual(linked('Open https://a.b/c?d=e. Then (https://x.y/z)').filter(x => x.url).map(x => x.url), ['https://a.b/c?d=e', 'https://x.y/z'])

// The example in the note is one that can be read.
for (const win of [false, true]) {
  const said = readAbout(note('telegram', win, caller(win ? 'C:/Users/A B/still-session.exe' : '/Applications/Still.app/Contents/MacOS/still-session')).match(/^      \{\n[^]*?^      \}\n/m)[0])
  assert.equal(said.name, 'Telegram')
  assert.deepEqual(said.reads, ['last'])
  assert.ok(said.can.send && SECRET.test(said.needs[0].secret))
}
console.log('connectors: ok')
