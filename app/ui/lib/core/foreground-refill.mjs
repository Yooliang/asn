import { isRoomChat } from '../mobile/mobile-rooms.mjs'
import { NOTICE_TAB } from '../notice/notice.mjs'
import { isPanelTab } from '../settings/panels.mjs'
import { createPacedQuery } from './paced-query.mjs'

export function viewingRefillPlan({ active = '', covered = false, narrow = true } = {}) {
  if (covered || !active || isPanelTab(active)) return null
  if (!narrow) return active === NOTICE_TAB || isRoomChat(active) ? null : { kind: 'wide-chat', id: active }
  if (active === NOTICE_TAB) return { kind: 'notice', id: active }
  if (isRoomChat(active)) return { kind: 'room', id: active }
  return { kind: 'chat', id: active }
}

export function createViewingRefill({ active, covered, narrow, markRead, syncHistory, syncReads, readRoom, pushLog, noticeId, now }) {
  const planNow = () => viewingRefillPlan({ active: active(), covered: covered(), narrow: narrow() })
  const network = createPacedQuery({
    now,
    run: () => {
      const plan = planNow()
      if (!plan) return
      if (plan.kind === 'room') { void readRoom(plan); return }
      if (plan.kind === 'wide-chat') { void syncHistory(plan.id); return }
      if (plan.kind === 'chat') { void syncHistory(plan.id); void syncReads() }
    },
  })
  return {
    async wake(force = false) {
      const plan = planNow()
      if (!plan) return
      if (plan.kind === 'notice') { markRead(noticeId); pushLog(noticeId); return }
      if (plan.kind === 'chat') markRead(plan.id)
      await network.wake(force)
    },
  }
}
