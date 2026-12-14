// 文字規則的判斷：給一條規則和一份文字，回 { ok, reason }。只做判斷，不讀檔、不丟錯（寫錯的規則也用 ok:false 回報）。
// op 四種（跟原本測試裡的斷言一一對應）：
//   match    ＝ 正規式在文字裡找得到（原 assert.match／assert.ok(/re/.test(X))）
//   notMatch ＝ 正規式在文字裡找不到（原 assert.doesNotMatch／assert.ok(!/re/.test(X))）
//   has      ＝ 文字裡含這段字串（原 assert.ok(X.includes('…'))）
//   hasNot   ＝ 文字裡不含這段字串（原 assert.ok(!X.includes('…'))）
// 正規式若帶 g／y 旗標，每次判斷前把 lastIndex 歸零，避免上一次判斷的位置影響這一次。

const REGEX_OPS = new Set(['match', 'notMatch'])
const STRING_OPS = new Set(['has', 'hasNot'])

export function evaluate(rule, text) {
  const { op, pat } = rule
  if (REGEX_OPS.has(op)) {
    if (!(pat instanceof RegExp)) return { ok: false, reason: `規則寫錯：${op} 的被搜字必須是正規式` }
    pat.lastIndex = 0
    const found = pat.exec(text) !== null
    if (op === 'match') return found ? { ok: true, reason: '' } : { ok: false, reason: '應該找得到，但沒找到' }
    return found ? { ok: false, reason: '不該出現，卻找到了' } : { ok: true, reason: '' }
  }
  if (STRING_OPS.has(op)) {
    if (typeof pat !== 'string') return { ok: false, reason: `規則寫錯：${op} 的被搜字必須是字串` }
    const found = text.includes(pat)
    if (op === 'has') return found ? { ok: true, reason: '' } : { ok: false, reason: '應該含有，但沒有' }
    return found ? { ok: false, reason: '不該含有，卻含有' } : { ok: true, reason: '' }
  }
  return { ok: false, reason: `規則寫錯：不認得的 op「${op}」` }
}
