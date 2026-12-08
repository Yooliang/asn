// 對照組樣本：凍住的函式原始碼，只給 calibration.json 用。不是正式碼，不要 import，也不要跟著主線改。

export function fmtTokens(n) {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(2)} 億`
  if (v >= 100_000) return `${(v / 10_000).toFixed(1)} 萬`
  return v.toLocaleString('en-US')
}
