export const LOCK_POLL_MS = 3000

export function createKeyringLock({ api, onLocked, onOpen, every = setInterval, cancel = clearInterval, ms = LOCK_POLL_MS }) {
  let timer = null
  const locked = async () => (await api.locked().catch(e => { console.info('[ASN] keyring lock state unknown', e?.message ?? e); return false })) === true
  const look = async () => {
    if (timer === null || await locked() || timer === null) return
    cancel(timer)
    timer = null
    await onOpen()
  }
  const check = async () => {
    if (timer !== null) return true
    if (!await locked()) return false
    if (timer === null) timer = every(() => void look(), ms)
    onLocked()
    return true
  }
  const unlock = async () => {
    try { await api.unlock() } finally { await look() }
    return timer === null
  }
  return { check, unlock }
}
