// 對照組樣本：凍住的函式原始碼，只給 calibration.json 用。不是正式碼，不要 import，也不要跟著主線改。

export const plain = (s = '') => String(s ?? '').replace(emoRe, m => emoMap[m.toLowerCase()])

export const initial = s => (plain(s).match(/\p{Script=Han}|\p{L}|\p{N}/u) || ['?'])[0]

export function hueOf(id) {
  let h = 0
  for (const ch of String(id)) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return h % 360
}
