export const OP_SENDING_MS = 25_000
const WAIT_STEP_MS = 200

export function createOpShare({ now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let going = []
  const same = (a, b) => a.friendId === b.friendId && a.what === b.what
  const find = (friendId, what) => going.find(x => same(x, { friendId, what })) ?? null
  const share = {
    onTell: null,
    list: () => going,
    load: list => { going = Array.isArray(list) ? list : [] },
    hear: ({ friendId, what, opId, sentAt, done }) => {
      if (done && find(friendId, what)?.opId !== opId) return
      going = [...going.filter(x => !same(x, { friendId, what })), ...(done ? [] : [{ friendId, what, opId, sentAt }])]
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

export const opShare = createOpShare()
