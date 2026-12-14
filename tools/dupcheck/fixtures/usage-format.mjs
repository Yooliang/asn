// 對照組樣本：凍住的函式原始碼，只給 calibration.json 用。不是正式碼，不要 import，也不要跟著主線改。

const UNITS = Object.freeze([{ name: '萬', size: 1e4 }, { name: '億', size: 1e8 }, { name: '兆', size: 1e12 }])
const UNIT_CARRY = 10_000   // 單位內進位後到了這個數，就換下一個單位
export const COUNT_CAP_TEXT = '9,999 兆+'
const withCommas = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const roundIn = (whole, size) => (whole / size < 100 ? Math.round((whole * 10) / size) / 10 : Math.round(whole / size))

export function fmtCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return ''
  const whole = Math.floor(n)
  if (whole < UNIT_CARRY) return withCommas(whole)
  for (let i = 0; i < UNITS.length; i++) {
    const x = roundIn(whole, UNITS[i].size)
    if (x >= UNIT_CARRY && i < UNITS.length - 1) continue // 四捨五入後滿一萬：換下一個單位（9,999.5 萬 → 1 億）
    return x > UNIT_CARRY - 1 ? COUNT_CAP_TEXT : `${withCommas(x)} ${UNITS[i].name}`
  }
  return COUNT_CAP_TEXT
}

export const countOf = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)
