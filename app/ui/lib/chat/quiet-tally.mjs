import { messageText } from '../notice/notify.mjs'
import { peerName } from '../notice/toast-notify.mjs'

export function quietTally({ log, notify }) {
  let n = 0, friend = null
  return {
    started: () => n > 0,
    add: f => { if (f) { n++; friend = f } },
    flush() {
      if (!n) return
      log(`spool delivered ${n} message(s) quietly`)
      notify({ kind: 'msg', friend, line: messageText('digest_msgs', { peer: peerName(friend.nick), n }), count: n, sound: 'msg', toast: true, digest: true })
      n = 0
    },
  }
}
