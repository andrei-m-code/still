// Still on the Home Screen, or in the Dock. Where a browser offers to install a page (Chrome, Edge) a press of ours
// asks for it. On an iPhone or iPad only the person can, from the Share menu, so there the page says how.

/** Chrome's offer, held until somebody asks for it. */
let offer: any

addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e })
addEventListener('appinstalled', () => { offer = undefined })

export const installed = (): boolean => matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone

/** How Still gets there from here: the browser asks (`ask`), the person does it from the Share menu (`share`), or not
 *  at all, as when it is there already. */
export const canInstall = (): 'ask' | 'share' | '' => installed() ? '' : offer ? 'ask' : 'standalone' in navigator ? 'share' : ''

/** Has the browser ask. Says whether the person wanted it. */
export async function install(): Promise<boolean> {
  const e = offer
  if (!e) return false
  offer = undefined // each is good for one question
  await e.prompt()
  return (await e.userChoice).outcome === 'accepted'
}
