// 後台、存檔、事件帶來的值「能不能用」的小工具（#2785）。兩支取字串的結果不同，不要互換。
export const trimmed = v => (typeof v === 'string' ? v.trim() : '')                  // 不是字串給空字串；會去頭尾
export const textOrNull = v => (typeof v === 'string' && v ? v : null)               // 空字串與非字串給 null；不去頭尾
export const isPositive = n => typeof n === 'number' && Number.isFinite(n) && n > 0  // 有限的正數（毫秒時間戳也用這支判）
export const uniqueStrings = list => [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x))]  // 不重複的非空字串，順序照原本；不是陣列給空陣列
