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

export function evaluateTable(rule, table) {
  if (rule.op !== 'notMatch' && rule.op !== 'hasNot') return [{ key: '', reason: `規則寫錯：字串表來源只給不准出現類，收到「${rule.op}」` }]
  if (rule.zhPrefix !== undefined && (typeof rule.zhPrefix !== 'string' || rule.zhPrefix === '')) return [{ key: '', reason: '規則寫錯：zhPrefix 必須是非空字串' }]
  const skip = rule.zhSkip ?? []
  const stale = skip.filter(key => !(key in table) || evaluate(rule, String(table[key])).ok)
  if (stale.length) return stale.map(key => ({ key, reason: 'zhSkip 列了用不到的鍵：字串表沒有它，或那句已經不會被擋，把它從規則拿掉' }))
  const entries = Object.entries(table).filter(([key]) => !skip.includes(key) && (rule.zhPrefix === undefined || key.startsWith(rule.zhPrefix)))
  if (!entries.length) return [{ key: '', reason: rule.zhPrefix === undefined ? '字串表是空的：不准出現類的規則會空過' : `zhPrefix「${rule.zhPrefix}」對不到字串表任何鍵：這條規則沒有掃到東西` }]
  if (!entries.some(([, text]) => typeof text === 'string' && text.trim() !== '')) return [{ key: '', reason: rule.zhPrefix === undefined ? '字串表的值全是空的：不准出現類的規則會空過' : `zhPrefix「${rule.zhPrefix}」掃到的值全是空的：這條規則沒有掃到東西` }]
  const failures = []
  for (const [key, text] of entries) {
    if (typeof text !== 'string') { failures.push({ key, reason: '字串表的值不是字串' }); continue }
    const res = evaluate(rule, text)
    if (!res.ok) failures.push({ key, reason: res.reason })
  }
  return failures
}
