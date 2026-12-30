// The service worker of Still on Still Cloud: it keeps the page's files, so that an installed Still opens at once,
// and also where the network doesn't. It keeps nothing of anybody's: who is signed in, their computers and their
// sessions are asked for each time.
//
// Each build has a worker of its own, with the name and the hash of every file in it (web/build.mjs writes them in).
// A new one fetches what has changed and then waits: the page that shows runs on files of one build until it starts
// over (fresh.ts), or until the next time Still is opened.

declare const BUILD: string
/** Every file by name, with its hash. */
declare const FILES: Record<string, string>

const w = self as any // TypeScript has one global scope a file, and here it is the page's
const store = 'still'
/** Who this worker is for, as fresh.ts registered it: the phone's page and the desktop's have files of their own. */
const phone = new URL(w.location.href).searchParams.get('for') === 'phone'
const android = /Android/.test(navigator.userAgent)
const PHONE = /^(phone\.js|mobile\.css|IBMPlexMono-.*\.woff2)$/, DESK = /^(app\.js|shim\.js|platform\.css)$/, NEVER = /^(index\.html|host\.js|sw\.js)$/

/** Whether a file is fetched ahead. Inter is for a phone without a font of Apple's. */
const wanted = (name: string): boolean => name in FILES && !NEVER.test(name) &&
  (PHONE.test(name) ? phone : DESK.test(name) ? !phone : name.startsWith('Inter') ? phone && android : !/^icon-/.test(name))

/** A file is kept under its name and its hash, so what a new build hasn't changed is there already. */
const key = (name: string): string => new URL(`${name}?${FILES[name]}`, w.registration.scope).href

/** Fetches a file of this build and no other: while the service is being replaced, the hash tells them apart. */
async function take(name: string): Promise<Response> {
  const got = await fetch(name, { integrity: FILES[name], cache: 'no-cache', credentials: 'same-origin' })
  if (!got.ok) throw new Error(`${name}: ${got.status}`)
  await (await caches.open(store)).put(key(name), got.clone())
  return got
}

w.addEventListener('install', (e: any) => e.waitUntil((async () => {
  const kept = await caches.open(store)
  await Promise.all(Object.keys(FILES).filter(wanted).map(async name => { if (!await kept.match(key(name))) await take(name) }))
})()))

w.addEventListener('activate', (e: any) => e.waitUntil((async () => {
  const kept = await caches.open(store), now = new Set(Object.keys(FILES).map(key))
  for (const r of await kept.keys()) if (!now.has(r.url)) await kept.delete(r)
  await w.clients.claim()
})()))

// The page is ready to start over (fresh.ts).
w.addEventListener('message', (e: any) => { if (e.data === 'take') void w.skipWaiting() })

w.addEventListener('fetch', (e: any) => {
  const at = new URL(e.request.url), base = new URL(w.registration.scope)
  if (e.request.method !== 'GET' || at.origin !== base.origin || !at.pathname.startsWith(base.pathname)) return
  const asked = at.pathname.slice(base.pathname.length), name = asked || 'cloud.html'
  if (!wanted(name)) return // the account's computers and the way to them, among others: the network's to answer
  e.respondWith(caches.open(store).then(kept => kept.match(key(name))).then(had => had ?? take(name)).catch(() => fetch(e.request)))
})

w.still = BUILD // two builds with the same files are two workers all the same
