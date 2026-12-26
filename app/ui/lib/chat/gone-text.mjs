import { STATUS_TEXT } from '../core/ui-kit.mjs'
import { isRoomChat, ROOMS_NEED_LOGIN_TEXT } from '../mobile/mobile-rooms.mjs'

export const GONE_TEXT = Object.freeze({
  loading: STATUS_TEXT.loading,
  room: '你已經不在這個群組了，可以關掉這扇視窗。',
  partner: '名單上找不到這位夥伴了。',
})

export function goneText(id, rosterHere = true, signedIn = null) {
  if (!rosterHere) return GONE_TEXT.loading
  if (!isRoomChat(id)) return GONE_TEXT.partner
  return signedIn === false ? ROOMS_NEED_LOGIN_TEXT : GONE_TEXT.room
}
