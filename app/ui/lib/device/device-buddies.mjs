import { activeFriends } from '../partner/archive.mjs'
import { EMPTY_PINS } from '../chat/chat-pins.mjs'
import { rosterGroups } from '../mobile/mobile.mjs'

export const withDeviceBuddies = (rows, { friends = [], selfNode = '', pins = EMPTY_PINS } = {}) => {
  const groups = rosterGroups(activeFriends(friends), { selfNode, pins })
  return rows.map(d => ({ ...d, buddies: d.kind === '手機' ? null : groups.find(g => g.node === d.key)?.items ?? [] }))
}
