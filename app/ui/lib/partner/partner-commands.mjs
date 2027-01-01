import { sinceMs } from '../core/paced-query.mjs'
import { partnerEngine } from './partner-ops.mjs'

export const COMMANDS_REASK_MS = 60_000
export const COMMANDS_NONE_REASK_MS = 3_000
export const COMMANDS_TIMEOUT_MS = 5_000

const listOf = v => (Array.isArray(v) ? v : [])

export function commandListOf(r) {
  const commands = listOf(r?.commands).filter(c => typeof c?.name === 'string' && c.name !== '')
  return commands.length ? { commands, models: listOf(r.models).filter(m => typeof m === 'string' && m !== '') } : null
}

export function createPartnerCommands({ api, selfNode, now = Date.now, timeoutMs = COMMANDS_TIMEOUT_MS, log = m => console.info('[ASN]', m) }) {
  const kept = new Map(), asking = new Map()

  function read(id) {
    const work = Promise.resolve().then(() => api.partnerCommandsLocal(id)).then(r => {
      const list = commandListOf(r)
      kept.set(id, { at: now(), list })
      return { list }
    })
    let timer
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('timed out')), timeoutMs) })
    return Promise.race([work, late]).catch(e => {
      log(`partner command list unreadable: ${String(e?.message ?? e)}`)
      return { error: e }
    }).finally(() => { clearTimeout(timer); asking.delete(id) })
  }
  const ask = id => { if (!asking.has(id)) asking.set(id, read(id)); return asking.get(id) }

  function commandsFor(friend) {
    const id = friend?.partnerId, mine = selfNode()
    if (!id || !mine || friend.node !== mine || friend.room === true || friend.modLoaded !== true || partnerEngine(friend) !== 'claude' || typeof api?.partnerCommandsLocal !== 'function') return null
    const old = kept.get(id)
    if (old && sinceMs(old.at, now()) < (old.list ? COMMANDS_REASK_MS : COMMANDS_NONE_REASK_MS)) return old.list
    const fresh = ask(id)
    if (old?.list) return old.list
    return fresh.then(r => { if (r.error) throw r.error; return r.list })
  }
  return { commandsFor }
}
