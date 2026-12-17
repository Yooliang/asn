import { guideByKey } from '../settings/guides.mjs'
import { SETTING_SHEET_KEYS, settingIcon } from './mobile-settings.mjs'
import { ADVANCED_KEY, ADVANCED_TEXT, advancedVendorOf } from '../settings/advanced.mjs'
import { AVATAR_STYLE_PAGE, AVATAR_STYLE_TEXT } from '../avatar/avatar-styles.mjs'

export const PAGE_TAB = 'page'   // 第四格是內頁、正在看它時 nav.tab 的值
export const FOURTH_KEEP_MS = 180000   // 離開內頁後保留多久（3 分鐘），用絕對時間判斷：App 在背景時照樣算

// ---------- 內頁的描述：{ kind, ... } ----------
// 設定的某一項：cat＝分類鍵（設備與帳號不算，它有自己的內頁），進階設定的某一家是 advanced:<家>、頭像風格是 me:avatar-style；沒有這個分類回 null
export const settingPage = key => (SETTING_SHEET_KEYS.includes(key) || advancedVendorOf(key) || key === AVATAR_STYLE_PAGE ? { kind: 'setting', cat: key } : null)
// 第四格的分頁字跟內頁標題不同的情況（回空字串＝照標題）：底下那一層的頁（進階設定的某一家、頭像風格），分頁字維持上一層的名字
export function pageTabName(raw) {
  const p = normalizePage(raw)
  if (p?.kind !== 'setting') return ''
  if (p.cat === AVATAR_STYLE_PAGE) return AVATAR_STYLE_TEXT.parent
  return advancedVendorOf(p.cat) ? ADVANCED_TEXT.title : ''
}
// 使用指引：guide＝正在看哪一篇（空字串＝篇目列表）
export const guidePage = (key = '') => ({ kind: 'guide', guide: guideByKey(key) ? key : '' })
// 設備與帳號：node＝正在看哪一台的細部（空字串＝設備列表）
export const ACCT_NODE_MAX = 200
export const acctPage = (node = '') => ({ kind: 'acct', node: typeof node === 'string' && node.length <= ACCT_NODE_MAX ? node : '' })
export const launchPage = step => ({ kind: 'launch', step: step === 2 || step === 3 ? step : 1 })
// 瀏覽記錄裡讀回來的內頁描述可能是任何東西：整理成合法的描述，不合法回 null
export function normalizePage(raw) {
  switch (raw?.kind) {
    case 'setting': return settingPage(raw.cat)
    case 'guide': return guidePage(raw.guide)
    case 'acct': return acctPage(raw.node)
    case 'launch': return launchPage(raw.step)
    default: return null
  }
}
// 分頁列第四格的圖示（line-icons.mjs 的 key）：設定的某一項和設定清單同一個圖；設備與帳號依上方切換（acctTab）；使用指引、開新夥伴各用自己的
export function pageIcon(raw, acctTab = 'devices') {
  const p = normalizePage(raw)
  if (!p) return ''
  if (p.kind === 'setting') return settingIcon(p.cat)
  if (p.kind === 'acct') return settingIcon(acctTab === 'accounts' ? 'accounts' : 'devices')
  return p.kind === 'guide' ? 'guide' : 'plus'
}
export const samePage = (a, b) => JSON.stringify(normalizePage(a)) === JSON.stringify(normalizePage(b))
export function pageLayers(raw) {
  const p = normalizePage(raw)
  if (!p) return []
  if (p.kind === 'guide' && p.guide) return [guidePage(), p]
  if (p.kind === 'setting' && advancedVendorOf(p.cat)) return [settingPage(ADVANCED_KEY), p]
  if (p.kind === 'setting' && p.cat === AVATAR_STYLE_PAGE) return [settingPage('me'), p]
  if (p.kind === 'acct' && p.node) return [acctPage(), p]
  if (p.kind === 'launch') return Array.from({ length: p.step }, (_, i) => launchPage(i + 1))
  return [p]
}

export const fourthExpired = (fourth, now, keep = FOURTH_KEEP_MS) => !!fourth && fourth.leftAt > 0 && now - fourth.leftAt >= keep
export const fourthMsLeft = (fourth, now, keep = FOURTH_KEEP_MS) => (fourth?.leftAt > 0 ? Math.max(0, keep - (now - fourth.leftAt)) : Infinity)
export const fourthOnNotice = fourth => (fourth?.leftAt > 0 ? null : fourth ?? null)
