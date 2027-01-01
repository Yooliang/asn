import { MENU_GROUPS, MENU_KEYS, REASON, CLOSED_REASONS, isNotPairedYetText, opNeverWorks } from './partner-ops.mjs'
import { modernPageNames } from './partner-launch-ui.mjs'
import { manageItems } from './archive.mjs'
import { WHEN_FITS_OPS, phoneOpApplies, phoneOpsRows } from '../mobile/mobile-ops.mjs'
import { DISMISS_PENDING_KEY, DISMISS_PENDING_LABEL } from './partner.mjs'
import { NOTE_KEY } from './partner-note.mjs'

export const WHY_MAX = 20
const BRIEF = new Map([
  [REASON.closed, '這台電腦沒開放遠端管理'],
  [CLOSED_REASONS.noConsent, '那台沒勾開新夥伴的允許'],
  [CLOSED_REASONS.noProfile, '那台還找不到 Claude'],
  [CLOSED_REASONS.noCwd, '那台白名單是空的'],
  [CLOSED_REASONS.headlessNoConsent, '那台沒開遠端管理'],
  [CLOSED_REASONS.headlessNoCwd, '那台白名單是空的'],
  [CLOSED_REASONS.inboxMode, '那台是收件匣模式，不能管理'],
  [CLOSED_REASONS.respondMode, '那台是自動回信模式，不能管理'],
  [REASON.deviceOffline, '電腦不在線，叫不醒'],
  [REASON.cloud, '雲端代理，沒有視窗可管'],
  [REASON.otherEngine, '這個引擎暫不開放管理'],
  [REASON.restartOnlyAcp, '只用在背景夥伴'],
])
const OFFLINE_RE = [/^這(位背景夥伴|個內建通道的工作者)已離線/, '背景夥伴已離線']
const BRIEF_RE = [
  [/^這個 pi 視窗已離線/, 'pi 視窗已離線'],
  OFFLINE_RE,
  [/^這個視窗已離線，要先喚醒/, '視窗已離線，要先喚醒'],
  [/^查不到這台電腦的設定/, '查不到這台電腦的設定'],
  [/^查不到登入狀態/, '查不到登入狀態'],
  [/不需要喚醒；要重新啟動/, '不用喚醒，請用「重開」'],
]
export function briefWhy(reason) {
  const s = modernPageNames(String(reason ?? '').trim())
  const brief = BRIEF_RE.find(([re]) => re.test(s))?.[1]
  if (brief === OFFLINE_RE[1]) return brief
  if (s.length <= WHY_MAX || isNotPairedYetText(s)) return s
  const hit = BRIEF.get(s) ?? brief
  return hit ?? `${s.slice(0, WHY_MAX - 1)}…`
}

export const MENU_SURFACES = Object.freeze(['context', 'panel', 'more', 'phone'])

const NO_DOTS = ['close', 'archive', 'unarchive', 'resume']

function moreRow(item, slots) {
  const key = `p:${item.key}`
  if (item.key === 'model' && slots.model) return { key, label: item.label, ok: slots.model.ok, reason: slots.model.ok ? '' : briefWhy(slots.model.reason) }
  if (item.key === 'resume') {
    const w = slots.window
    const ok = Boolean(item.ok && w?.wake && w.ok)
    return { key, label: item.label, ok, reason: ok ? '' : briefWhy(item.reason || w?.reason || '現在不能喚醒') }
  }
  return { key, label: item.label, ok: item.ok !== false, reason: item.ok === false ? briefWhy(item.reason) : '' }
}

function deskRows(friend, ctx, surface) {
  const rows = manageItems(friend, ctx)
    .filter(i => i.key !== 'model' && !opNeverWorks(i.key, friend, ctx) && (!WHEN_FITS_OPS.includes(i.key) || phoneOpApplies(i.key, friend, ctx)))
    .map(i => ({ key: `p:${i.key}`, label: `${i.label}${NO_DOTS.includes(i.key) ? '' : '…'}`, ok: i.ok, reason: i.ok ? '' : briefWhy(i.reason) }))
  if (surface === 'context' && friend?.pending === true) rows.push({ key: `p:${DISMISS_PENDING_KEY}`, label: DISMISS_PENDING_LABEL, ok: true, reason: '' })
  return rows
}

const lastIfMissing = (i, list) => (i < 0 ? list.length : i)
const bareKey = row => String(row.key).replace(/^p:/, '')
const standsBy = row => (bareKey(row) === NOTE_KEY ? 'info' : bareKey(row))
const placeOf = row => lastIfMissing(MENU_KEYS.indexOf(standsBy(row)), MENU_KEYS)
const groupOf = row => Math.min(lastIfMissing(MENU_GROUPS.findIndex(g => g.includes(standsBy(row))), MENU_GROUPS), MENU_GROUPS.length - 1)
export function arrangeMenu(rows, { afterChat = false } = {}) {
  const sorted = [...rows].sort((a, b) => placeOf(a) - placeOf(b))
  return sorted.map((row, n) => {
    const before = n > 0 ? groupOf(sorted[n - 1]) : afterChat ? 0 : groupOf(row)
    return before === groupOf(row) ? row : { ...row, sep: true }
  })
}

export function buildPartnerMenu(friend, ctx = {}, surface, opts = {}) {
  if (surface === 'context') return deskRows(friend, ctx, surface)
  if (surface === 'panel') return arrangeMenu(deskRows(friend, ctx, surface).filter(i => i.key !== 'p:resume'))
  if (surface === 'phone') return arrangeMenu(phoneOpsRows(manageItems(friend, { ...ctx, phone: ctx.phone !== false }), friend, ctx))
  if (surface === 'more') return arrangeMenu(phoneOpsRows(manageItems(friend, ctx), friend, ctx).map(i => moreRow(i, opts.slots ?? {})))
  throw new Error(`不認得的選單入口：${surface}`)
}
