import { isRoomChat } from '../mobile/mobile-rooms.mjs'
import { NOTICE_TAB } from '../notice/notice.mjs'
import { isPanelTab } from '../settings/panels.mjs'

export function viewingRefillPlan({ active = '', covered = false } = {}) {
  if (covered || !active || isPanelTab(active)) return null
  if (active === NOTICE_TAB) return { kind: 'notice', id: active }
  if (isRoomChat(active)) return { kind: 'room', id: active }
  return { kind: 'chat', id: active }
}
