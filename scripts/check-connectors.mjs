// Checks what is read of a connector and of what an agent asks (ui/src/connector.ts), on a table.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'esbuild'

const { outputFiles: [out] } = await build({ entryPoints: [join(import.meta.dirname, '../ui/src/connector.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const { USING, FOLLOW, REVIEW, LOOKS, gist, OPENING, apart, sessionNote, folderFor, fits, free, readAbout, answered, named, readAsked, readBelongs, whichPlace, whichSession, wordFor, spoken, linked, note, caller, SECRET } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))

for (const [said, word, taken = []] of [
  ['Telegram, to send myself messages', 'telegram'], ['my Telegram', 'telegram'], ['connect to my work Exchange mailbox', 'work-exchange'], ['Gmail', 'gmail-3', ['gmail', 'gmail-2']],
  ['The bookkeeping API of Föö & Co', 'bookkeeping-api-of'], ['Телеграм', 'connector'], ['', 'connector'], ['../../etc', 'connector'], ['Notion so I can take notes', 'notion'], ['x'.repeat(80), 'x'.repeat(30)],
]) assert.equal(wordFor(said, taken), word, said)

{ // which agent a message is for
  const all = [{ id: 'p1', name: 'still', sessions: [{ id: 's1', name: 'Indexer', used: 1 }, { id: 's2', name: 'Fix a/b', used: 9 }, { id: 's3', name: 'indexer 2', used: 3 }] },
    { id: 'p2', name: 'a/b', sessions: [{ id: 's4', name: 'x', used: 1 }, { id: 's5', name: 'X', used: 2 }] }, { id: 'p3', name: 'empty', sessions: [] }, { id: 'p4', name: 'Twin', sessions: [] }, { id: 'p5', name: 'twin', sessions: [] }]
  for (const [where, want] of [['still', 's2'], [' STILL ', 's2'], ['still/indexer', 's1'], ['Still/ Fix a/b', 's2'], ['s4', 's4'], ['a/b', 's5']]) assert.equal(whichSession(where, all).session, want, where)
  for (const [where, why] of [['', /no workspace/], ['nope', /"still", "a\/b"/], ['still/nope', /"Indexer"/], ['a/b/x', /s4, s5/], ['empty', /no agent yet/], ['twin', /several/], ['p1', /no workspace/]]) assert.throws(() => whichSession(where, all), why, where)
  assert.equal(whichSession('Empty', all, true).space, 'p3')
  assert.equal(whichSession('w/x', [{ id: 'w', name: 'w', sessions: [{ id: '1', name: 'x', used: 5 }, { id: '2', name: 'X', used: 1, live: true }] }]).session, '2') // of two by one name, the one that runs
  assert.throws(() => whichSession('s1', all, true), /no workspace/)
}
{ // a message that says itself where it goes
  const all = [{ id: 'p1', name: 'still', sessions: [{ id: 's1', name: 'Indexer', used: 1 }, { id: 's2', name: 'x', used: 9 }] }, { id: 'p2', name: 'my api', sessions: [] }, { id: 'p3', name: 'twin', sessions: [] }, { id: 'p4', name: 'Twin', sessions: [] }]
  for (const [text, want] of [['still: fix it: now', { session: 's2', text: 'fix it: now' }], ['Still/indexer:\ntry\nagain', { session: 's1', text: 'try\nagain' }], ['still new: add dark mode', { space: 'p1', text: 'add dark mode' }],
    ['MY API: hello', { space: 'p2', text: 'hello' }], ['note: call Anna', undefined], ['still', undefined], ['still:', undefined], ['fix the login in still: it hangs', undefined], ['https://still: x', undefined], ['s1: x', undefined], ['still://x', undefined]]) assert.deepEqual(named(text, all), want, text)
  for (const text of ['still/nope: x', 'twin: x', 'my api/x: y']) assert.throws(() => named(text, all), undefined, text)
}
{ // what an agent was asked last, and what it said to that
  const u = t => ({ r: 'u', t }), a = t => ({ r: 'a', t })
  assert.deepEqual(answered([u('hi'), a('hello'), u('one'), u('two'), a('1'), { r: 't' }, a('2')]), { asked: ['one', 'two'], answer: '1\n\n2' })
  assert.deepEqual(answered([u('hi'), a('hello'), u('one')]), { asked: ['one'], answer: '' })
  assert.deepEqual(answered([]), { asked: [], answer: '' })
}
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
// The folder of one goes by its name, and an old name of it is its own.
for (const [name, want] of [['Mailbox Blue Harbor', 'mailbox-blue-harbor'], ['  Почта ', ''], ['Почта 2', '2'], ['Café & Co.', 'cafe-co'], ['a'.repeat(40), 'a'.repeat(30)], ['Work in Berlin', 'work-in-berlin']]) assert.equal(folderFor(name), want)
assert.equal(free('mail', ['mail', 'mail-2']), 'mail-3')
assert.ok(fits('mail', 'mail') && fits('mail-2', 'mail') && !fits('mail-x', 'mail') && !fits('mailbox', 'mail'))
for (const [text, want] of [['Reads mail', 'Reads mail'], ['', ''], ['Reads\n\n## How\nx', 'Reads'], ['## What for\nReads\n\n## How\nx', 'Reads'], ['- one\n- #2 of them', '- one\n- #2 of them']]) assert.equal(gist(text), want)
assert.ok(LOOKS.test(`Read CONNECTOR.md in this folder, then ${REVIEW}`) && !LOOKS.test(`Read CONNECTOR.md in this folder, then ${FOLLOW}`))
assert.equal(USING('mail', 'what is new?\nWhat I want: x').replace(OPENING, ''), 'what is new?\nWhat I want: x')
assert.equal('This is about my connector and what I want: x'.replace(OPENING, ''), 'This is about my connector and what I want: x')
assert.deepEqual([apart(), apart(['a']), apart([], ['a']), apart(['a'], ['a', 'b']), apart(['a'], ['b'])], [false, false, false, false, true])
{
  const about = readAbout(JSON.stringify({ name: 'Mail', can: { recent: 'Lists', send: 'Sends' }, reads: ['recent'] }))
  const t = sessionNote([{ id: 'mail', name: 'Mail', about, readme: 'x', accounts: ['work'], ready: true, instructions: '# Mail\n\nOnly invoices\n\n## How it gets in\n\nBy IMAP', workspaces: [{ name: 'Harbor', path: '/w/harbor', note: 'A customer' }] }, { id: 'chat', name: 'Chat', accounts: [], ready: false, workspaces: [] }], '/s/still-session')
  assert.ok(!t.includes('IMAP'), 'how it is built is not told to sessions')
  for (const x of ['`/s/still-session use mail <word> …`', '`recent`: Lists (only looks)', '`send`: Sends (Still asks me first)', '`work`', '> Only invoices', '- Harbor (/w/harbor): A customer', '`chat`\nBelongs to no workspace', 'isn’t finished']) assert.ok(t.includes(x), x)
}
for (const [args, want] of [
  [['workspaces'], { what: 'list' }], [['workspaces', 'add', 'harbor'], { what: 'add', where: 'harbor', note: undefined }],
  [['workspaces', 'add', 'harbor', ''], { what: 'add', where: 'harbor', note: '' }],
  [['workspaces', 'add', '/w/harbor', 'a', 'customer'], { what: 'add', where: '/w/harbor', note: 'a customer' }], [['workspaces', 'remove', 'harbor'], { what: 'remove', where: 'harbor', note: undefined }],
]) assert.deepEqual(readBelongs(args), want)
for (const args of [[], ['sessions'], ['workspaces', 'add'], ['workspaces', 'add', ' '], ['workspaces', 'remove', 'a', 'b'], ['workspaces', 'drop', 'a']]) assert.equal(readBelongs(args).what, 'nothing', args.join(' '))
{
  const all = [{ key: 'a', name: 'Harbor', path: '/w/harbor' }, { key: 'b', name: 'Books', path: '/w/books' }, { key: 'c', name: 'books', path: '/x/books' }]
  assert.deepEqual(['harbor', '/w/harbor', 'a', 'b', '/x/books', 'gone'].map(w => whichPlace(w, all)?.key), ['a', 'a', 'a', 'b', 'c', undefined])
  assert.throws(() => whichPlace('Books', all), /several/)
}
console.log('connectors: ok')
