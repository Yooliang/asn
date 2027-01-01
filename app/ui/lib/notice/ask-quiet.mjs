import { QUIET_MS, waitsListed } from './ask-box.mjs'
import { SENT_MS } from './desk-ask-api.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export function createAskQuiet({ tell = () => {} } = {}) {
  const shown = globalThis.Vue.shallowRef(new Set())
  const kept = new Map()
  const listed = new Map()
  const paint = () => { shown.value = new Set(kept.keys()) }

  function end(id) {
    if (!kept.has(id)) return
    clearTimeout(kept.get(id).timer)
    kept.delete(id)
    paint()
    tell({ id, on: false })
  }

  function start(id, ask = '') {
    if (!id) return
    clearTimeout(kept.get(id)?.timer)
    kept.set(id, { ask, at: Date.now(), timer: setTimeout(() => end(id), QUIET_MS) })
    paint()
    tell({ id, on: true, ask })
  }

  function asked(id, ask) {
    const was = kept.get(id)
    if (was && !(was.ask === ask && sinceMs(was.at, Date.now()) < SENT_MS)) end(id)
  }

  function follow(rows) {
    for (const f of rows ?? []) {
      if (f.status === 'offline') continue
      const now = waitsListed(f)
      if (listed.get(f.id) && !now) end(f.id)
      listed.set(f.id, now)
    }
  }

  return { has: id => shown.value.has(id), start, end, asked, follow }
}
