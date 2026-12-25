export const ORDER_WAIT_MS = 5_000

export function createSendOrder({ waitMs = ORDER_WAIT_MS } = {}) {
  const tails = new Map()
  return async function inOrder(key, run) {
    const before = tails.get(key)
    let release
    const mine = new Promise(resolve => { release = resolve })
    tails.set(key, mine)
    if (before) await before
    const giveUp = setTimeout(release, waitMs)
    try { return await run() } finally {
      clearTimeout(giveUp)
      release()
      if (tails.get(key) === mine) tails.delete(key)
    }
  }
}
