// 來信歸屬：信上的寄件節點與寄件夥伴代號（from_partner_id）對到哪個好友；對不到就要新增一列。純函式。
// 信上沒有代號（寄件人後台認不出是哪一位夥伴）＝沒辦法歸到任何一位：回 id 空字串，由呼叫端收進「通知」並留一行說明，不拿名字猜。
import { friendId } from '../partner-id.mjs'

const NODE_RE = /^[A-Za-z0-9_-]{1,32}$/

export function routeMail(friendsById, mail) {
  const node = NODE_RE.test(String(mail?.from_node ?? '')) ? mail.from_node : '?'
  const agent = typeof mail?.from_agent === 'string' ? mail.from_agent : ''
  const id = friendId(node, mail?.from_partner_id)
  if (!id) return { id: '', node, agent, partnerId: '', isNew: false }
  const hit = friendsById.get ? friendsById.get(id) : friendsById[id]
  return { id, node, agent, partnerId: mail.from_partner_id, isNew: !hit }
}

// 新增好友（來信對不到名單時）
export const stubFriend = ({ id, node, agent, partnerId }) => ({ id, node, agent, partnerId, nick: agent || node, psm: agent ? '' : '總機', engine: null, onRoster: false, status: 'offline' })
