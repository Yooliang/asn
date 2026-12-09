import { MOBILE_FIXED_LOOK } from '../settings/look-info.mjs'
import { headTone } from '../call/head-tone.mjs'
import { nameplateView, chatGroupItems } from '../chat/actionbar.mjs'
import { plateWaiting } from '../notice/ask-box.mjs'
import { friendStatusText } from '../partner/partner-status.mjs'
import { buildPartnerMenu } from '../partner/partner-menu.mjs'
import { sharedWhy } from '../partner/partner-ops.mjs'

export const NARROW_CHAT_PANE_PROPS = Object.freeze({
  noBar: true, camera: true, phone: true, winMode: 'merged', hideBusyWarn: true,
  dpMode: MOBILE_FIXED_LOOK.dpMode, bubble: MOBILE_FIXED_LOOK.bubble, toolbar: MOBILE_FIXED_LOOK.toolbar,
})

export const narrowChatPaneProps = ({ isPhone = false } = {}) => Object.freeze({
  ...NARROW_CHAT_PANE_PROPS,
  ...(isPhone ? { enterSends: false, active: false } : {}),
})

const text = v => String(v ?? '')

export function narrowHeadView({ friend, skin = 'aero', askLine = '', hasOps = false, wake = false, call = null, term = null, offline = null } = {}) {
  if (!friend) return null
  const line = skin === 'line'
  const room = friend.room === true
  const tone = headTone(friend.status, friend)
  const plate = plateWaiting(nameplateView(friend), askLine)
  const ask = text(askLine)
  return {
    room,
    rootClass: { 'is-busy': tone === 'busy', 'is-offline': !room && tone === 'offline', 'm-plate-head': true },
    plate: { ...plate, aria: hasOps ? `${plate.aria}，更多操作` : plate.aria, disabled: !hasOps, busyTag: line && plate.busy === true, count: line && room ? text(friend.psm) : '' },
    status: room ? { kind: 'room', text: text(friend.psm), psm: '' } : ask ? { kind: 'ask', text: ask, psm: '' } : { kind: 'friend', text: friendStatusText(friend), psm: text(friend.psm) },
    more: hasOps === true,
    term: term ?? null,
    offline: room ? offline : null,
    call: line && call?.show === true && call.displayOnly !== true && !wake ? { disabled: call.disabled === true } : null,
    wake: line && !room && wake === true,
  }
}

export function narrowOpsView({ friend, ctx = {}, usage = null, isPhone = false } = {}) {
  if (!friend) return { title: '', usage: null, notes: [], rows: [], groups: [] }
  const shared = sharedWhy(buildPartnerMenu(friend, { ...ctx, phone: isPhone }, 'phone'))
  return { title: text(friend.nick), usage: usage ?? null, notes: shared.notes, rows: shared.rows, groups: chatGroupItems(friend) }
}

export const narrowHasOps = view => !!view && (view.rows.length > 0 || view.groups.length > 0)
