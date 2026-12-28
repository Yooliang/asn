import { sinceMs } from '../core/paced-query.mjs'
import { getLocal, removeLocal, setLocal } from '../settings/local-prefs.mjs'
import { HANDOVER_GIVE_UP_MS } from './partner-ops.mjs'

export const OP_SENDING_MS = 25_000
export const OPS_GOING_KEY = 'asnOpsGoing'
const WAIT_STEP_MS = 200

const isText = v => typeof v === 'string' && v !== ''
const entryOf = ({ friendId, what, opId, sentAt, ask }) => ({ friendId, what, opId, sentAt, ...(isText(ask) ? { ask } : {}) })
const stillFresh = (list, t) => (Array.isArray(list) ? list : [])
  .filter(x => x && isText(x.friendId) && isText(x.what) && isText(x.opId) && Number.isFinite(x.sentAt) && sinceMs(x.sentAt, t) < HANDOVER_GIVE_UP_MS)
  .map(entryOf)
function readSaved(storage, t) {
  try { return stillFresh(JSON.parse(getLocal(OPS_GOING_KEY, storage) ?? '[]'), t) } catch (e) { console.info('[ASN]', OPS_GOING_KEY, String(e?.message ?? e)); return [] }
}

export function createOpShare({ now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), persist = false, storage } = {}) {
  let going = persist ? readSaved(storage, now()) : []
  const save = () => { if (persist) void (going.length ? setLocal(OPS_GOING_KEY, JSON.stringify(going), storage) : removeLocal(OPS_GOING_KEY, storage)) }
  const same = (a, b) => a.friendId === b.friendId && a.what === b.what
  const find = (friendId, what) => going.find(x => same(x, { friendId, what })) ?? null
  const share = {
    onTell: null,
    list: () => going,
    load: list => { going = Array.isArray(list) ? list : [] },
    hear: e => {
      const { friendId, what, opId, done } = e
      if (done && find(friendId, what)?.opId !== opId) return
      going = [...going.filter(x => !same(x, { friendId, what })), ...(done ? [] : [entryOf(e)])]
      save()
    },
    tell: e => { share.hear(e); share.onTell?.(e) },
    find,
    sentOne: async (friendId, what) => {
      for (;;) {
        const e = find(friendId, what), age = now() - e?.sentAt
        if (!e || e.opId) return e
        if (!(age >= 0 && age < OP_SENDING_MS)) return null
        await sleep(WAIT_STEP_MS)
      }
    },
  }
  return share
}

export const opShare = createOpShare({ persist: true })
