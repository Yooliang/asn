// 用量列的數字與日期寫法（#2731）：純函式，條上、電腦的明細浮層、手機抽屜共用同一套。
// 數字（規則 ⑦）：不到 1 萬照寫加千分位；1 萬起寫「萬」，滿 1 萬萬（1 億）換「億」，再滿一萬換「兆」；
// 單位內小於 100 多一位小數（1.2 萬、12.3 億），100 以上取整數（168 萬、1,234 億），小數是 .0 就不寫；兆是最後一級，頂多寫「9,999 兆+」。
// 日期一律用這台電腦的時區、24 小時制；現在的時間由呼叫端傳進來（測試不用真時鐘）。
import { t } from '../i18n/t.mjs'
import { currentLang } from '../i18n/lang.mjs'
import { isPositive as validMs } from '../core/value.mjs'

const UNIT_CARRY = { 'zh-Hant': 10_000, en: 1000 }   // 單位內進位後到了這個數，就換下一個單位
const UNIT_TEXT = [n => t('usage_count.unit_1', { n }), n => t('usage_count.unit_2', { n }), n => t('usage_count.unit_3', { n })]
export const countCapText = () => t('usage_count.cap')
const withCommas = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
/** 單位內的數字：小於 100 取一位小數，其餘取整數（四捨五入；先乘 10 再除，避免小數的浮點誤差把剛好 .5 的進位算錯） */
const roundIn = (whole, size) => (whole / size < 100 ? Math.round((whole * 10) / size) / 10 : Math.round(whole / size))

/** 用量列的數字寫法。不是有限的非負數字（負數、NaN、字串、無限大）回空字串，不寫 0 */
export function formatTokenCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return ''
  const whole = Math.floor(n)
  const carry = UNIT_CARRY[currentLang()]
  if (whole < carry) return withCommas(whole)
  for (let i = 0; i < UNIT_TEXT.length; i++) {
    const x = roundIn(whole, carry ** (i + 1))
    if (x >= carry && i < UNIT_TEXT.length - 1) continue // 四捨五入後滿一萬：換下一個單位（9,999.5 萬 → 1 億）
    return x > carry - 1 ? countCapText() : UNIT_TEXT[i](withCommas(x))
  }
  return countCapText()
}

/** 後台給的次數、token 數：有限且不小於 0 的數字取整數，其餘一律當沒有（null）。用量的資料整理（usage-model、usage-since-view）共用這一份（#2785） */
export const countOf = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)
const pad2 = n => String(n).padStart(2, '0')
const partsOf = ms => { const d = new Date(ms); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), hh: pad2(d.getHours()), mm: pad2(d.getMinutes()) } }

/** 幾點幾分，例如「14:10」 */
export const clockText = ms => (validMs(ms) ? `${partsOf(ms).hh}:${partsOf(ms).mm}` : '')

/** 明細與停住提示用的起算時間：今年寫「12/5 14:10」，跨年只寫日期「2025/11/20」 */
export function stampFull(ms, now) {
  if (!validMs(ms)) return ''
  const t = partsOf(ms), n = partsOf(validMs(now) ? now : Date.now())
  return t.y !== n.y ? `${t.y}/${t.m}/${t.d}` : `${t.m}/${t.d} ${t.hh}:${t.mm}`
}

/** 只有日期：今年寫「11/20」，跨年寫「2025/11/20」（從沒按過重新起算的夥伴，寫有記錄的第一天） */
export function dayText(ms, now) {
  if (!validMs(ms)) return ''
  const t = partsOf(ms), n = partsOf(validMs(now) ? now : Date.now())
  return t.y !== n.y ? `${t.y}/${t.m}/${t.d}` : `${t.m}/${t.d}`
}
