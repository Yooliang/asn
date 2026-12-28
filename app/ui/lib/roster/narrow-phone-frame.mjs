import { indicatorPos, tabDot, tabLabel, tabList } from '../mobile/mobile.mjs'
import { PAGE_TAB, pageIcon } from '../mobile/mobile-fourth.mjs'
import { tabIcon } from '../chat/line-icons.mjs'
import { restoreMobileTab } from '../chat/session.mjs'
import { NO_DIM, shownGroupDim } from './dims.mjs'

export const PHONE_TAB_OF_DESK = Object.freeze({ partners: 'list', chats: 'chats', settings: 'me', notice: 'notice' })
export const DESK_TAB_OF_PHONE = Object.freeze({ list: 'partners', chats: 'chats', me: 'settings', notice: 'notice', [PAGE_TAB]: 'notice' })

export const phoneTabOf = deskKey => PHONE_TAB_OF_DESK[deskKey] ?? 'list'
export const deskTabOf = phoneKey => DESK_TAB_OF_PHONE[phoneKey] ?? 'partners'
export const narrowPhoneTabs = fourth => tabList(fourth)
export const narrowPhoneCur = (topShown, fourthViewing) => (fourthViewing ? PAGE_TAB : phoneTabOf(topShown))
export const narrowPhoneIndicator = (tabs, cur, swipe) => indicatorPos(Math.max(0, tabs.indexOf(cur)), swipe?.dragging ? swipe.shift || 0 : 0, swipe?.width || 0, tabs.length)
export const narrowPhoneLabel = (t, fourthLabel) => tabLabel(t, fourthLabel || '')
const borrowedIcon = (page, acctTab) => pageIcon(page, acctTab) || (page?.kind === 'setting' ? page.cat : '')
export const narrowPhoneIcon = (t, fourthPage, acctTab) => (t === PAGE_TAB ? borrowedIcon(fourthPage, acctTab) : tabIcon(t))
export const narrowPhoneDot = (t, { chats = 0, partners = false, notice = 0, update = false } = {}) => tabDot(t, { chats: chats + (partners ? 1 : 0), notice, update })
export const narrowSaveTab = (chatShown, top) => phoneTabOf(chatShown ? 'chats' : top)
export const narrowRestoreTop = raw => (typeof raw === 'string' && raw ? deskTabOf(restoreMobileTab(raw)) : '')
export function rememberNarrowTab({ saved, now, pick, list, save, watch }) {
  const back = narrowRestoreTop(saved)
  if (back && back !== 'chats') list()
  if (back) pick(back)
  watch(now, key => { if (key) save(key) })
}
export const narrowPlusPick = op => (['create', 'join', 'launch', 'project'].includes(op) ? op : '')

export const ONLY_VIEW_ARIA = '只看哪些夥伴'
export const ONLY_ALL_LABEL = '全部'
export const onlyViewOptions = (tabDim, tabs, skin) => {
  const pages = tabDim === NO_DIM || skin === 'line' || !Array.isArray(tabs) ? [] : tabs.filter(t => t.key)
  return pages.length < 2 ? [] : [{ value: '', label: ONLY_ALL_LABEL }, ...pages.map(t => ({ value: t.key, label: t.label }))]
}
export const onlyEmptyText = label => `${label}目前沒有視窗。要看其他的，把搜尋框左邊的選單選「${ONLY_ALL_LABEL}」。`
export const searchEmptyText = label => (label ? `${label}沒有符合的聯絡人。要搜全部，把搜尋框左邊的選單選「${ONLY_ALL_LABEL}」。` : '沒有符合的聯絡人。')
export const keepOnlyView = (only, options) => (options.some(o => o.value === only) ? only : '')

export function narrowRosterPlan({ narrow, skin, tabDim, groupDim, groupPicked, tab, only = '' } = {}) {
  const flat = Boolean(narrow) || skin === 'line' || tabDim === NO_DIM
  const onlyKey = narrow && skin !== 'line' && tabDim !== NO_DIM && only ? only : null
  return { flat, tabKey: flat ? onlyKey : tab, groupDim: shownGroupDim({ narrow, skin, tabDim, groupDim, groupPicked }) }
}

export function narrowHeadKind({ paneOnly, fourthViewing, isDevice, tab } = {}) {
  if (paneOnly !== 'list' || fourthViewing) return ''
  if (isDevice) return 'partners'
  if (tab === 'settings') return 'settings'
  if (tab === 'chats') return 'chats'
  return ''
}

export const ROSTER_EMPTY_TEXT = '這一頁目前沒有視窗。'
const NOT_COMPUTER = new Set(['web', 'phone'])
export const noComputerYet = ({ hosts, rosterLoaded, nodeKinds, nodeNames }) => hosts !== true && rosterLoaded === true && Object.keys({ ...nodeNames, ...nodeKinds }).every(id => NOT_COMPUTER.has(nodeKinds?.[id]))
