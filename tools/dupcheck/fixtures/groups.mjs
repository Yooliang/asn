// 對照組樣本：凍住的函式原始碼，只給 calibration.json 用。不是正式碼，不要 import，也不要跟著主線改。

export const roomInitial = name => (Array.from(String(name ?? '').trim())[0] ?? '群')
export function roomHue(name) {
  let h = 0
  for (const ch of String(name ?? '')) h = (h * 31 + ch.codePointAt(0)) % 360
  return h
}
