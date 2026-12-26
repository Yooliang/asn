import { messageText } from '../notice/notify.mjs'
import { noticePeer } from '../notice/toast-notify.mjs'

export function quietTally({ log, show }) {
  let n = 0, friend = null
  return {
    started: () => n > 0,
    add: f => { if (f) { n++; friend = f } },
    flush() {
      if (!n) return
      log(`spool delivered ${n} message(s) quietly`)
      show({ kind: 'msg', friend, line: messageText('digest_msgs', { peer: noticePeer(friend), n }), count: n, sound: 'msg', toast: true, digest: true })
      n = 0
    },
  }
}
