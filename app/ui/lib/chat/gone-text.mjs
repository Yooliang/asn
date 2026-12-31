import { STATUS_TEXT } from '../core/ui-kit.mjs'
import { isRoomChat, ROOM_LOAD_FAIL_TEXT, ROOMS_NEED_LOGIN_TEXT } from '../mobile/mobile-rooms.mjs'

export const GONE_TEXT = Object.freeze({
  loading: STATUS_TEXT.loading,
  room: '你已經不在這個群組了，可以關掉這扇視窗。',
  partner: '名單上找不到這位夥伴了。',
})

export function goneText(id, rosterHere = true, signedIn = null, roomsRead = true, roomsFail = false) {
  if (!rosterHere) return GONE_TEXT.loading
  if (!isRoomChat(id)) return GONE_TEXT.partner
  if (!roomsRead) return roomsFail ? ROOM_LOAD_FAIL_TEXT : GONE_TEXT.loading
  return signedIn === false ? ROOMS_NEED_LOGIN_TEXT : GONE_TEXT.room
}

export function holdRoom(id, now, was) {
  const row = now.roomsRead === false && isRoomChat(id) ? was?.friends.find(f => f.id === id) : null
  return row ? { ...now, friends: [...now.friends, row] } : now
}

export function createHeldLog() {
  let read = []
  return ({ log, unread }) => {
    if (unread) return [...read, ...log]
    read = log.filter(m => m.k !== 'unsent')
    return log
  }
}
