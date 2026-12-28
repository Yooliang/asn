import { sinceMs } from '../core/paced-query.mjs'

export const JUMP_KEEP_MS = 60_000

export function createJumpPost({ now = () => Date.now() } = {}) {
  const waiting = new Map()
  let n = 0
  return {
    put(id, spot) { waiting.set(id, { ...spot, token: `${now()}-${++n}`, asked: now() }) },
    of(id) {
      const jump = waiting.get(id)
      if (jump && sinceMs(jump.asked, now()) <= JUMP_KEEP_MS) return { jump }
      waiting.delete(id)
      return {}
    },
    taken(id, token) { if (waiting.get(id)?.token === token) waiting.delete(id) },
  }
}

export function createJumpTake({ pane, tell }) {
  let want = null, last = ''
  return {
    hear(p) { if (p?.jump && !p.unread && p.jump.token !== last) want = p.jump },
    async land() {
      const el = pane()
      if (!want || !el) return
      const jump = want
      want = null
      last = jump.token
      tell(jump.token)
      await el.goMessage(jump)
    },
  }
}
