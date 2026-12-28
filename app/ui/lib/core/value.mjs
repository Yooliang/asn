export const trimmed = v => (typeof v === 'string' ? v.trim() : '')
export const textOrNull = v => (typeof v === 'string' && v ? v : null)
export const isPositive = n => typeof n === 'number' && Number.isFinite(n) && n > 0
export const uniqueStrings = list => [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x))]
export const oldestGone = (rows, isGone, need) => (need > 0 ? rows.filter(isGone).sort((a, b) => a.at - b.at).slice(0, need) : [])
export const cutText = (text, max) => String(text ?? '').slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
const nameOrder = new Intl.Collator('zh-Hant', { numeric: true })
export const byName = (a, b) => nameOrder.compare(String(a ?? ''), String(b ?? ''))
