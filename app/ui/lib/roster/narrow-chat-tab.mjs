import { ROOM_GROUP_KEY, ROOM_GROUP_LABEL, isRoomChat } from '../mobile/mobile-rooms.mjs'
import { EMPTY_CHAT_TEXT, LOADING_CHAT_TEXT, normalizeLastChat } from '../mobile/mobile-ops.mjs'
import { ROSTER_LOAD_FAIL_TEXT } from '../account/relogin-bar.mjs'
import { roomListRow } from './unread-group.mjs'
import { sortPinned } from '../chat/chat-pins.mjs'

export const lastConversation = ({ active, last, tabs, isChat }) => [active, last, ...[...tabs].reverse()].find(id => Boolean(id) && isChat(id)) ?? ''

export function chatTabHint({ last, rosterReady, offline, miss = '', rooms }) {
  const id = normalizeLastChat(last)
  const room = isRoomChat(id)
  if (!id || (room ? rooms.loaded : rosterReady)) return EMPTY_CHAT_TEXT
  if (!room && miss) return miss
  return offline || (room && rooms.err) ? ROSTER_LOAD_FAIL_TEXT : LOADING_CHAT_TEXT
}

export function createNarrowChatTab({ column, active, tabs, tab, isChat, goTop, openChat, enterShown = openChat, backToList, memory = { value: '' }, save = () => {}, visible = () => true }) {
  let waiting = false
  const target = () => lastConversation({ active: active(), last: memory.value, tabs: tabs(), isChat })
  const showing = () => column() === 'chat' && isChat(active())
  function remember(id) {
    if (!id || !isChat(id) || id === memory.value) return
    memory.value = id
    if (normalizeLastChat(id)) save(id)
  }
  function open() {
    goTop('chats')
    const id = target()
    waiting = !id
    if (!id) { if (column() === 'chat') backToList(); return }
    if (active() !== id) openChat(id)
    else if (column() !== 'chat') enterShown(id)
  }
  const cancel = () => { waiting = false }
  const stillWaiting = () => waiting && tab() === 'chats' && column() === 'list'
  async function arrive() {
    if (!stillWaiting() || !target() || !(await visible())) return
    const id = target()
    if (!id || !stillWaiting()) return
    waiting = false
    openChat(id)
  }
  function columnChanged(now, before) {
    if (now === 'list' && before !== 'list' && tab() === 'chats' && target()) goTop('partners')
  }
  return { open, remember, showing, columnChanged, target, arrive, cancel }
}

export function withRoomsGroup(groups, rooms, pins = null) {
  if (!rooms.length) return groups
  const items = sortPinned(rooms, pins, r => r.chatId).map(r => roomListRow(r, r.at))
  return [{ key: ROOM_GROUP_KEY, kind: ROOM_GROUP_KEY, label: ROOM_GROUP_LABEL, items }, ...groups]
}
