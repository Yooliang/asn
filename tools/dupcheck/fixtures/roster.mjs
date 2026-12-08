// 對照組樣本：凍住的函式原始碼，只給 calibration.json 用。不是正式碼，不要 import，也不要跟著主線改。

const usageNum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const usageStamp = v => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) && t > 0 ? t : null }
