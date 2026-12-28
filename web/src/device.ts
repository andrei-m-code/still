// This browser's key. A server knows its public half from the day it signed in. The private half is kept by
// the browser and can't be read out of it, only used.

export interface Device { keys: CryptoKeyPair; publicKey: string }

const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('still', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('keys', mode), req = run(tx.objectStore('keys'))
        tx.oncomplete = () => { db.close(); resolve(req.result) }
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error) }
      } catch (e) { // a browser that won't keep a key says so here: nobody is left waiting for it
        db.close()
        reject(e)
      }
    }
  })
}

let held: Promise<Device> | undefined

/** One key, however many ask at once: on Still Cloud the page signs in to every computer at the same moment. */
export function deviceKey(): Promise<Device> {
  return (held ??= make().catch(e => { held = undefined; throw e }))
}

async function make(): Promise<Device> {
  if (!crypto.subtle) throw new Error('This browser only makes keys for a secure address: open this page with https.')
  let keys: CryptoKeyPair | undefined
  try { keys = await store<CryptoKeyPair | undefined>('readonly', s => s.get('device')) } catch { /* a private window may keep nothing */ }
  if (!keys) {
    keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
    try { await store('readwrite', s => s.put(keys, 'device')) } catch { /* then it lasts as long as the page */ }
  }
  return { keys, publicKey: b64(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))) }
}

export async function forgetKey(): Promise<void> {
  held = undefined
  try { await store('readwrite', s => s.delete('device')) } catch { /* there was none */ }
}

/** Answers the server's challenge. The browser signs as two numbers side by side, the server reads DER. */
export async function sign(dev: Device, purpose: string, nonce: string, pin: string): Promise<string> {
  const message = new TextEncoder().encode(`still-connect/1 ${purpose} ${nonce} ${pin}`)
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, dev.keys.privateKey, message))
  const integer = (n: Uint8Array): number[] => {
    let i = 0
    while (i < n.length - 1 && n[i] === 0) i++
    const v = Array.from(n.subarray(i))
    if (v[0] & 0x80) v.unshift(0)
    return [2, v.length, ...v]
  }
  const body = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))]
  return b64(new Uint8Array([0x30, body.length, ...body]))
}
