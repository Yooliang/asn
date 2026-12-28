import { SETTING_CATS, catByKey, catSummary } from '../settings/settings-cats.mjs'
import { ADVANCED_KEY, advancedVendorOf } from '../settings/advanced.mjs'
import { AVATAR_STYLE_PAGE } from '../avatar/avatar-styles.mjs'
import { playUpdateSummary } from '../update/play-update.mjs'
import { capsAndroid } from '../../shells/caps-android.mjs'
import { catsFor } from '../settings/setting-needs.mjs'

export const MOBILE_SETTING_KEYS = catsFor(capsAndroid, SETTING_CATS.map(c => c.key))
export const MOBILE_CAT_TITLE = {}
const catOf = key => { const c = catByKey(key); return c && MOBILE_CAT_TITLE[key] ? { ...c, title: MOBILE_CAT_TITLE[key] } : c }
export const ACCT_SETTING_KEYS = ['devices', 'accounts']
export const settingIcon = key => {
  const k = advancedVendorOf(key) ? ADVANCED_KEY : key === AVATAR_STYLE_PAGE ? 'me' : key
  return MOBILE_SETTING_KEYS.includes(k) ? k : ''
}
export const SETTING_SHEET_KEYS = MOBILE_SETTING_KEYS.filter(k => !ACCT_SETTING_KEYS.includes(k))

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
