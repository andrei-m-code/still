// Keeps Still current on Still Cloud, with nobody asked. The service says with the list of computers which build of
// the page it has. Another than this one is fetched while Still runs, by the new service worker, and the page starts
// over into it when that costs nothing: at once while Still is only opening or out of sight, else after three quiet
// minutes, and never over something half written. A browser without workers starts over all the same: its files come
// from the service each time.

import { leave, touch } from './browser'

declare const BUILD: string

const IDLE = 3 * 60_000
const w = window as any

/** The build the service has when it is another than this page's, and whether it is here. */
let wanted = '', here = false
/** Not looked for again before this: a build that didn't arrive isn't fetched over and over. */
let after = 0
let touched = Date.now()

const workers = (): ServiceWorkerContainer | undefined => navigator.serviceWorker // none in some private windows
const mine = async (): Promise<ServiceWorkerRegistration | undefined> => workers()?.getRegistration().catch(() => undefined)

/** Has the worker keep the page's files from now on. Said once the page is up, which they are for as well. */
export function keep(): void {
  void workers()?.register(`sw.js?for=${touch() ? 'phone' : 'desk'}`, { updateViaCache: 'none' }).catch(() => {}) // then Still needs the network to open
  for (const e of ['keydown', 'pointerdown', 'wheel', 'touchmove']) addEventListener(e, () => { touched = Date.now() }, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => void slipIn())
  window.setInterval(() => void slipIn(), 20_000)
}

/** The new build's files, fetched and checked by its worker. Says whether they are here. */
async function fetched(): Promise<boolean> {
  const reg = await mine()
  if (!reg) return true
  try { await reg.update() } catch { return false }
  const next = reg.installing
  if (!next) return true // it is waiting already, or another tab has let it in
  return new Promise(done => next.addEventListener('statechange', () => { if (next.state !== 'installing') done(next.state !== 'redundant') }))
}

let coming: Promise<void> | undefined
/** Hears which build the service has. Resolves once a newer one is here, or can't be had for now. */
export function heard(theirs: string | undefined): Promise<void> {
  if (!theirs || theirs === BUILD || Date.now() < after) return Promise.resolve()
  if (theirs === wanted) return coming ?? Promise.resolve()
  wanted = theirs
  here = false
  return coming = fetched().then(ok => {
    if (wanted !== theirs) return
    if (ok) here = true
    else { wanted = ''; after = Date.now() + 60_000 }
  })
}

/** Somebody asks whether there is a newer build: fetched at once, however lately that failed. */
export async function asked(theirs: string | undefined): Promise<boolean> {
  after = 0
  await heard(theirs)
  if (theirs && theirs !== BUILD && !here) throw new Error('Still Cloud can’t be reached.')
  return here
}

const TRIED = 'still.build'
/** Starts over into the build that is here. Once for each: should this page come up again, it stays. */
export async function startOver(): Promise<boolean> {
  if (!here) return false
  try {
    if (sessionStorage.getItem(TRIED) === wanted) return false
    sessionStorage.setItem(TRIED, wanted)
  } catch { return false } // nothing to remember it by: the next time Still is opened, then
  const waiting = (await mine())?.waiting
  if (waiting) {
    const letIn = new Promise(done => workers()!.addEventListener('controllerchange', done, { once: true }))
    waiting.postMessage('take')
    await Promise.race([letIn, new Promise(done => setTimeout(done, 3000))])
  }
  leave()
  return true
}

/** As Still opens: a newer build is taken before anything shows, if it comes soon. Says whether the page starts over. */
export async function opened(theirs: string | undefined): Promise<boolean> {
  await Promise.race([heard(theirs), new Promise(done => setTimeout(done, 6000))])
  return startOver()
}

/** Starts over when nobody would notice. The page says whether anything is half written (`canReload`). */
async function slipIn(): Promise<void> {
  if (here && (document.hidden || Date.now() - touched > IDLE) && w.__still?.canReload?.()) await startOver()
}
