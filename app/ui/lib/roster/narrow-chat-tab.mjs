import { ROOM_GROUP_KEY, ROOM_GROUP_LABEL } from '../mobile/mobile-rooms.mjs'
import { roomListRow } from './unread-group.mjs'

export const lastConversation = ({ active, last, tabs, isChat }) => [active, last, ...[...tabs].reverse()].find(id => Boolean(id) && isChat(id)) ?? ''

export function createNarrowChatTab({ column, active, tabs, tab, isChat, goTop, openChat, backToList }) {
  let last = ''
  const target = () => lastConversation({ active: active(), last, tabs: tabs(), isChat })
  const showing = () => column() === 'chat' && isChat(active())
  const remember = id => { if (id && isChat(id)) last = id }
  function open() {
    goTop('chats')
    const id = target()
    if (!id) { if (column() === 'chat') backToList(); return }
    if (column() !== 'chat' || active() !== id) openChat(id)
  }
  function columnChanged(now, before) {
    if (before === 'chat' && now === 'list' && tab() === 'chats' && target()) goTop('partners')
  }
  return { open, remember, showing, columnChanged }
}

export function withRoomsGroup(groups, rooms) {
  if (!rooms.length) return groups
  const items = rooms.map(r => roomListRow(r, r.at))
  return [{ key: ROOM_GROUP_KEY, kind: ROOM_GROUP_KEY, label: ROOM_GROUP_LABEL, items }, ...groups]
}
