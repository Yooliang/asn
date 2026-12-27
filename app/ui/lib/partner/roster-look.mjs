import { isDeviceOnline } from '../device/device-order.mjs'
import { rawMessage } from '../notice/plain-errors.mjs'

export const rosterLook = { read: null }

export async function closedOnRoster(friend, look = rosterLook) {
  let s = null
  try { s = await look.read?.() } catch (e) { console.info('[ASN] close: no report, roster unreadable', rawMessage(e)) }
  if (s?.conn !== 'on' || !isDeviceOnline(friend.node, s.friends, { selfNode: s.selfNode, asn: s.asn })) return null
  const now = s.friends.find(f => f.id === friend.id)
  if (now?.status === 'stopped') return { kind: 'acp' }
  return !now || now.status === 'offline' ? {} : null
}
