import { noticePeer } from './toast-notify.mjs'
import { messageText } from './notify.mjs'

export const LOGIN_EACH_MAX = 3

const noticeOf = (friend, line, more = {}) => ({ kind: 'login', friend, line, sound: 'login', toast: true, ...more })

export function loginNotices(friends) {
  if (friends.length <= LOGIN_EACH_MAX) return friends.map(f => noticeOf(f, messageText('login_ok', { peer: noticePeer(f) })))
  const [first, ...rest] = friends
  return [noticeOf(first, messageText('login_many', { peer: noticePeer(first), n: rest.length }), { others: rest.length })]
}
