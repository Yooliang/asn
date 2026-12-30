import { FRAME_LABEL, CLOSE_LABEL, notifySummary } from './prefs.mjs'
import { t } from '../i18n/t.mjs'
import { MODE_LABEL, DP_LABEL, TOOLBAR_LABEL, BUBBLE_LABEL } from '../roster/merge.mjs'
import { GROUP_DIMS, ROW_LINES, SORT_BYS, TAB_DIMS, normalizeSortBy, shownGroupDim } from '../roster/dims.mjs'
import { SKIN_SHORT, normalizeSkin } from './skin.mjs'
import { deviceSummary } from '../device/device-tree.mjs'
import { AUTO_LABEL } from '../voice/voice-prefs.mjs'
import { BROWSER_NOTIFY_TEXT } from '../notice/browser-notify.mjs'
import { ADVANCED_KEY, ADVANCED_TEXT, advancedVendor, advancedVendorOf } from './advanced.mjs'
import { AVATAR_STYLE_PAGE, AVATAR_STYLE_TEXT } from '../avatar/avatar-styles.mjs'
import { SECURITY_KEY, SECURITY_TEXT } from './security.mjs'
import { PLAY_UNKNOWN_TEXT } from '../update/play-update.mjs'
import { WEB_LOCK_TEXT } from './web-lock.mjs'

export const SETTING_CATS = [
  { key: 'me', title: '個人', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.4 3.6-7 8-7s8 2.6 8 7' },
  { key: 'devices', title: '設備', icon: 'M3 5h13v9H3zM1 18h17M19 8h3v11h-3z' },
  { key: 'accounts', title: '帳號', icon: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20c0-3.5 3.1-5.5 7-5.5s7 2 7 5.5' },
  { key: ADVANCED_KEY, title: ADVANCED_TEXT.title, icon: 'M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4' },
  { key: SECURITY_KEY, title: SECURITY_TEXT.title, icon: 'M12 3l7.5 2.8v5.7c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V5.8zM9 12l2.2 2.2L15.5 10' },
  { key: 'collab', title: '協作', icon: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c0-3 2.7-5 6-5s6 2 6 5M14 15.2c.6-.1 1.3-.2 2-.2 3.3 0 6 2 6 5' },
  { key: 'look', title: '外觀', icon: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a3 3 0 0 0 3-3c0-5-4-11-8-11z' },
  { key: 'notify', title: '提醒與聲音', icon: 'M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7zM10 19a2 2 0 0 0 4 0' },
  { key: 'notices', title: '通知設定', icon: 'M4 5h16v11H9l-5 4zM12 8v3M12 13.5v.4' },
  { key: 'window', title: '視窗與系統匣', icon: 'M3 5h18v14H3zM3 9h18' },
  { key: 'update', title: '更新', icon: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5' },
  { key: 'about', title: '關於', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5' },
]
export const SETTING_KEYS = SETTING_CATS.map(c => c.key)
export const UPDATE_RELOAD_SUMMARY = '重新整理就是最新版'
const CAT_ALIAS = { voice: 'notify', usage: 'devices', launch: ADVANCED_KEY }
export const normalizeCatKey = key => CAT_ALIAS[key] ?? key
export const catByKey = key => {
  const k = normalizeCatKey(key)
  const vendor = advancedVendorOf(k)
  if (vendor) return { ...SETTING_CATS.find(c => c.key === ADVANCED_KEY), key: k, title: advancedVendor(vendor).title }
  if (k === AVATAR_STYLE_PAGE) return { ...SETTING_CATS.find(c => c.key === 'me'), key: k, title: AVATAR_STYLE_TEXT.title }
  return SETTING_CATS.find(c => c.key === k) ?? null
}

export const LOOK_OPTIONS = ['skin', 'frame', 'uiScale', 'mode', 'dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim', 'sortBy', 'rowLine']
export const LOOK_HIDDEN_BY_SKIN = Object.freeze({ modern: ['toolbar'], line: ['dpMode', 'bubble', 'tabDim'] })
export const lookShows = (skin, key) => !(LOOK_HIDDEN_BY_SKIN[skin] ?? []).includes(key)
export const lookOptions = skin => LOOK_OPTIONS.filter(k => lookShows(skin, k))

const onOff = v => (v ? '開' : '關')
const dimLabel = (list, k) => list.find(d => d.key === k)?.label ?? ''
const join = parts => parts.filter(Boolean).join('、')

const ACCOUNTS_SUMMARY = '各家 AI 的帳號與額度'

function accountSummary(s) {
  const n = Number.isInteger(s.accountCount) ? s.accountCount : 0
  if (!n) return s.accountCurrent ? `使用中：${s.accountCurrent}（還沒加入帳號庫）` : '還沒有加入過帳號'
  return s.accountCurrent ? `${n} 個帳號，使用中：${s.accountCurrent}` : `${n} 個帳號`
}

export function catSummary(key, s = {}, opts) {
  const mobile = opts?.mobile === true
  const caps = opts?.caps ?? {}
  const ownWindow = caps.desktopWindow !== false
  switch (normalizeCatKey(key)) {
    case 'me':
      return (s.hasUpload ? '已上傳大頭貼' : '自動產生的大頭貼') + (!mobile && s.nowPlayingOn ? '、顯示正在聽的歌' : '')
    case 'devices':
      return deviceSummary(s.devices)
    case 'accounts':
      if (mobile) return Number.isInteger(s.accountCount) && s.accountCount ? accountSummary({ accountCount: s.accountCount }) : ACCOUNTS_SUMMARY
      return caps.accountRoster === false ? ACCOUNTS_SUMMARY : accountSummary(s)
    case ADVANCED_KEY:
      return ADVANCED_TEXT.summary
    case 'look': {
      if (mobile) return SKIN_SHORT[normalizeSkin(s.skin)]
      const sk = s.skin
      const show = k => lookShows(sk, k)
      return join([SKIN_SHORT[sk] ?? SKIN_SHORT.aero, ownWindow && (FRAME_LABEL[s.frame] ?? FRAME_LABEL.custom), ownWindow && MODE_LABEL[s.mode],
        show('dpMode') && `頭像${DP_LABEL[s.dpMode] ?? ''}`, show('toolbar') && `工具列${TOOLBAR_LABEL[s.toolbar] ?? ''}`, show('bubble') && `底色${BUBBLE_LABEL[s.bubble] ?? ''}`,
        show('tabDim') && `分頁依${dimLabel(TAB_DIMS, s.tabDim)}`, show('groupDim') && `分組依${dimLabel(GROUP_DIMS, shownGroupDim({ ...s, narrow: opts?.narrow === true }))}`, show('sortBy') && `排序依${dimLabel(SORT_BYS, normalizeSortBy(s.sortBy))}`,
        s.rowLine && show('rowLine') && t('row_line.title') + dimLabel(ROW_LINES, s.rowLine)])
    }
    case 'notify': {
      const read = s.voiceEnabled === false ? '念出訊息尚未啟用' : `自動念：${AUTO_LABEL[s.ttsAuto ? 'on' : 'off']}`
      if (mobile) return join([`對方傳震動時震動：${onOff(s.vibrateNudge)}`, `新訊息輕震：${onOff(s.vibrateMsg)}`, read])
      return join([notifySummary(s.notify, { toast: caps.desktopToast !== false, browser: caps.browserNotify === true && s.browserNotifyOn === true ? BROWSER_NOTIFY_TEXT.label : '' }), read])
    }
    case 'notices':
      return opts?.noticesLocked === true ? WEB_LOCK_TEXT.notice : '系統通知要不要跳鎖屏'
    case 'window': {
      const closeTo = s.trayOk === false ? '結束程式' : (CLOSE_LABEL[s.closeTo] ?? CLOSE_LABEL.tray)
      return s.autostartSupported ? `關閉時${closeTo}、開機啟動：${onOff(s.autostartOn)}` : `關閉時${closeTo}`
    }
    case SECURITY_KEY:
      return SECURITY_TEXT.summary
    case 'collab':
      return '別人用你的 AI 的可用額度、用完了需要補的人'
    case 'update':
      if (mobile) return s.updateText || PLAY_UNKNOWN_TEXT
      if (s.reloadOnly === true) return UPDATE_RELOAD_SUMMARY
      return `自動檢查：${onOff(s.autoCheck)}`
    case 'about':
      return s.version ? `版本 ${s.version}` : '版本'
    default:
      return ''
  }
}
