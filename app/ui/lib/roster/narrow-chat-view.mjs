import { t } from '../i18n/t.mjs'
import { MOBILE_FIXED_LOOK } from '../settings/look-info.mjs'
import { headTone } from '../call/head-tone.mjs'
import { nameplateView, chatGroupItems, barSlots } from '../chat/actionbar.mjs'
import { plateWaiting } from '../notice/ask-box.mjs'
import { friendStatusText } from '../partner/partner-status.mjs'
import { buildPartnerMenu } from '../partner/partner-menu.mjs'
import { DISMISS_PENDING_KEY, DISMISS_PENDING_LABEL } from '../partner/partner.mjs'
import { sharedWhy, partnerEngine } from '../partner/partner-ops.mjs'

export const NARROW_CHAT_PANE_PROPS = Object.freeze({
  noBar: true, camera: true, phone: true, winMode: 'merged', hideBusyWarn: true,
  dpMode: MOBILE_FIXED_LOOK.dpMode, bubble: MOBILE_FIXED_LOOK.bubble, toolbar: MOBILE_FIXED_LOOK.toolbar,
})

const PHONE_INPUT_PROPS = Object.freeze({ enterSends: false, active: false })

export const narrowChatPaneProps = ({ isPhone = false, touchKeyboard = false } = {}) => Object.freeze({
  ...NARROW_CHAT_PANE_PROPS,
  ...(touchKeyboard ? { enterSends: false } : {}),
  ...(isPhone ? { active: false } : {}),
})

export const widePhoneChatPaneProps = () => Object.freeze({
  ...PHONE_INPUT_PROPS, camera: true, phone: true, voice: null, shotApi: null,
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
    plate: { ...plate, aria: hasOps ? t('narrow_chat.more', { title: plate.aria }) : plate.aria, disabled: !hasOps, busyTag: line && plate.busy === true, count: line && room ? text(friend.psm) : '' },
    status: room ? { kind: 'room', text: text(friend.psm), psm: '' } : ask ? { kind: 'ask', text: ask, psm: '' } : { kind: 'friend', text: friendStatusText(friend), psm: text(friend.psm) },
    more: hasOps === true,
    term: term ?? null,
    offline: room ? offline : null,
    call: line && call?.show === true && call.displayOnly !== true && !wake ? { disabled: call.disabled === true } : null,
    wake: line && !room && wake === true,
  }
}

const isOwnClaudeWindow = (friend, selfNode) => selfNode !== '' && friend.node === selfNode && partnerEngine(friend) === 'claude'

function narrowOpsRows(friend, ctx, isPhone, selfNode) {
  const rows = buildPartnerMenu(friend, { ...ctx, phone: isPhone }, 'phone')
  const wide = !isPhone && isOwnClaudeWindow(friend, selfNode)
    ? barSlots(friend, { ...ctx, selfNode, api: true, phone: false }).find(s => s.key === 'model')
    : null
  const withModel = wide ? rows.map(row => (row.key === 'model' ? { ...row, ok: wide.ok, reason: wide.ok ? '' : wide.reason } : row)) : rows
  if (isPhone || friend?.pending !== true) return withModel
  return [...withModel, { key: DISMISS_PENDING_KEY, label: DISMISS_PENDING_LABEL, ok: true, reason: '' }]
}

export function narrowOpsView({ friend, ctx = {}, usage = null, isPhone = false, selfNode = '' } = {}) {
  if (!friend) return { title: '', usage: null, notes: [], rows: [], groups: [] }
  const shared = sharedWhy(narrowOpsRows(friend, ctx, isPhone, selfNode))
  return { title: text(friend.nick), usage: usage ?? null, notes: shared.notes, rows: shared.rows, groups: chatGroupItems(friend) }
}

export const narrowHasOps = view => !!view && (view.rows.length > 0 || view.groups.length > 0)
