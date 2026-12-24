// 手機版「使用指引」：沿用電腦版的篇目（lib/settings/guides.mjs，內容一個字不複製），只多一層「手機上適不適用」的標示。
// 設定分頁的「使用指引」點進去是蓋在設定分頁上的內頁：先列篇目，點一篇看內文；內文用 guide-doc 元件，一律當純文字顯示（不用 v-html）。
// node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
import { t } from '../i18n/t.mjs'
import { GUIDES, guideByKey } from '../settings/guides.mjs'

export const GUIDE_ENTRY_LABEL = '使用指引'
export const GUIDE_ENTRY_SUB = '名字、群組、常見問題等各功能的說明'   // 手機、電腦設定裡的同一列（0.2.18 起電腦也用這兩個字）

// 每一篇在手機上的標示：desktop＝整篇講電腦上的操作；part＝一部分是電腦才有的；phone＝手機也適用
export const GUIDE_FIT = {
  start: { fit: 'part', get badge() { return t('phone_guide.part') }, get note() { return t('phone_guide.start') } },
  bridge: { fit: 'desktop', get badge() { return t('phone_guide.desktop') }, get note() { return t('phone_guide.bridge') } },
  cloud: { fit: 'part', get badge() { return t('phone_guide.part') }, get note() { return t('phone_guide.cloud') } },
  groups: { fit: 'phone', get badge() { return t('phone_guide.phone') }, get note() { return t('phone_guide.groups') } },
  faq: { fit: 'phone', badge: '', note: '' },
}
const FALLBACK = { fit: 'phone', badge: '', note: '' }

// 篇目列表（照電腦版的順序）
export const phoneGuideList = () => GUIDES.map(g => ({ key: g.key, title: g.title, sub: g.sub, ...(GUIDE_FIT[g.key] ?? FALLBACK) }))
// 某一篇（沒有這一篇回 null）：附上手機的標示
export function phoneGuide(key) {
  const g = guideByKey(key)
  return g ? { guide: g, ...(GUIDE_FIT[g.key] ?? FALLBACK) } : null
}
// 導覽：內頁（內頁描述見 lib/mobile/mobile-fourth.mjs 的 guidePage）
