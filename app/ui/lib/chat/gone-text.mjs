import { STATUS_TEXT } from '../core/ui-kit.mjs'
import { isRoomChat } from '../mobile/mobile-rooms.mjs'

export const GONE_TEXT = Object.freeze({
  loading: STATUS_TEXT.loading,
  room: '你已經不在這個群組了，可以關掉這扇視窗。',
  partner: '名單上找不到這位夥伴了。',
})

export const goneText = (id, rosterHere = true) => (rosterHere ? (isRoomChat(id) ? GONE_TEXT.room : GONE_TEXT.partner) : GONE_TEXT.loading)
