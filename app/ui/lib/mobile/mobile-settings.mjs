import { OLD_PHONE_CLOUD_CAT, SETTING_CATS, catByKey, catSummary } from '../settings/settings-cats.mjs'
import { ADVANCED_KEY, advancedVendorOf } from '../settings/advanced.mjs'
import { AVATAR_STYLE_PAGE } from '../avatar/avatar-styles.mjs'
import { PLAY_LATEST_TEXT, playNewText } from '../update/play-update.mjs'
import { capsAndroid } from '../../shells/caps-android.mjs'
import { catsFor } from '../settings/setting-needs.mjs'

export const MOBILE_SETTING_KEYS = catsFor(capsAndroid, SETTING_CATS.map(c => c.key)).flatMap(k => (k === ADVANCED_KEY ? [k, OLD_PHONE_CLOUD_CAT.key] : [k]))
export const MOBILE_CAT_TITLE = {}
const catOf = key => { const c = catByKey(key); return c && MOBILE_CAT_TITLE[key] ? { ...c, title: MOBILE_CAT_TITLE[key] } : c }
export const ACCT_SETTING_KEYS = ['devices', 'accounts']
export const settingIcon = key => {
  const k = advancedVendorOf(key) ? ADVANCED_KEY : key === AVATAR_STYLE_PAGE ? 'me' : key
  return MOBILE_SETTING_KEYS.includes(k) ? k : ''
}
export const SETTING_SHEET_KEYS = MOBILE_SETTING_KEYS.filter(k => !ACCT_SETTING_KEYS.includes(k))
// 這些分類點進去是內頁（內頁描述見 lib/mobile/mobile-fourth.mjs 的 settingPage）

// 手機由 Play 更新：「更新」列的摘要與更新頁讀同一個判斷（playUpdateView）；讀不到或沒有 Play 版本維持原句
function playUpdateSummary(v) {
  if (v?.kind === 'new' && v.version) return playNewText(v.version)
  return v?.kind === 'latest' ? PLAY_LATEST_TEXT : '這個版本不提供自動檢查'
}

// 一行目前值摘要：和電腦版同一個函式（catSummary，#1763-12），手機只多傳 { mobile: true }、名字前綴與 Play 三句由這裡組好傳進去。
// s＝目前設定的快照（欄位缺少時用保守的預設，不丟錯）
function mobileSummary(key, s = {}) {
  if (key === 'me') return [String(s.name ?? '').trim(), catSummary('me', { hasUpload: s.hasUpload }, { mobile: true })].filter(Boolean).join('、')
  const snap = { ...s, updateText: playUpdateSummary(s.playView) }
  return catSummary(key, snap, { mobile: true })
}

export const mobileSettingTitle = key => catOf(key)?.title ?? ''

// 畫面用的列：[{ key, title, icon, summary }]
export function mobileSettingRows(s = {}) {
  return MOBILE_SETTING_KEYS.map(key => {
    const c = catOf(key)
    return { key, title: c?.title ?? key, icon: c?.icon ?? '', lic: settingIcon(key), summary: mobileSummary(key, s) }
  })
}
