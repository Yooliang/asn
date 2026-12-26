import { notify } from './notify.mjs'
import { plain } from '../chat/text.mjs'
import { markdownPlainText } from '../chat/markdown.mjs'
import { nickWithDevice } from '../roster/twin-device.mjs'

export const noticePeer = friend => plain(String(nickWithDevice(friend) ?? '')).trim() || '夥伴'

export const launchOkSlots = (name, label) => ({ peer: String(name ?? '').trim() || '夥伴', model: String(label ?? '').trim() })

export function notifyToast(n, look, more = {}) {
  const peer = noticePeer(n.friend)
  const ctx = { ...more, friendId: n.friend.id, toast: { cid: n.friend.id, status: n.friend.status, ...look } }
  if (n.digest) return notify('digest_msgs', { peer, n: n.count }, ctx)
  if (n.kind === 'nudge') return notify('nudge_in_toast', { peer }, ctx)
  if (n.kind === 'login' && n.others) return notify('login_many', { peer, n: n.others }, ctx)
  if (n.kind === 'login') return notify('login_ok', { peer }, ctx)
  if (n.kind === 'context') return notify('context_near_full', { peer, pct: n.pct }, ctx)
  return notify('new_msg', { peer, line: markdownPlainText(n.line, { ai: true }) }, ctx)
}

export const notifyLaunchOk = (name, label, toast) => notify('launch_ok', launchOkSlots(name, label), { friendId: toast.cid, toast })

export function toastView(q, { isAvatarDataUrl, autoAvatarDataUrl }) {
  const t = { cid: q.get('cid') ?? '', title: q.get('title') ?? '', line: q.get('line') ?? '', status: q.get('status') ?? 'online', hue: Number(q.get('hue')) || 210, dp: q.get('dp') ?? '?' }
  t.src = isAvatarDataUrl(q.get('av')) ? q.get('av') : autoAvatarDataUrl(t.cid)
  t.say = [t.title, t.line, '開啟對話'].filter(Boolean).join('，')
  return t
}
