import assert from 'node:assert/strict'
import fs from 'node:fs'

export const zh = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/zh-Hant.json', import.meta.url), 'utf8'))
export const en = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/en.json', import.meta.url), 'utf8'))
const STYLE = new Map([[zh, { sep: '、', open: '「', close: '」' }], [en, { sep: ', ', open: '“', close: '”' }]])

export function renderNotice(table, code, params, depth = 0) {
  assert.ok(depth < 4, `${code} 互相引用太多層`)
  assert.ok(table[code], `字串表沒有 ${code}`)
  const { sep, open, close } = STYLE.get(table)
  const part = v => (typeof v === 'string' && v.startsWith('@') && v.slice(1) in table ? renderNotice(table, v.slice(1), params, depth + 1) : String(v))
  return table[code].replace(/\{(\w+)\}/g, (_, k) => {
    assert.ok(k in params, `${code} 少了參數 ${k}`)
    if (k.endsWith('_text')) return String(params[k])
    if (k.endsWith('_list')) return String(params[k]).split('\n').map(part).join(sep)
    if (k.endsWith('_quoted')) return String(params[k]).split('\n').map(v => open + v + close).join(sep)
    return part(params[k])
  })
}

export function usedParams(table, code, params, seen = new Set()) {
  for (const [, k] of table[code].matchAll(/\{(\w+)\}/g)) {
    seen.add(k)
    if (k.endsWith('_text')) continue
    for (const v of String(params[k] ?? '').split('\n')) if (v.startsWith('@') && v.slice(1) in table) usedParams(table, v.slice(1), params, seen)
  }
  return seen
}

export function assertNotice({ body, code, params }) {
  assert.equal(renderNotice(zh, code, params), body)
  assert.doesNotMatch(renderNotice(en, code, params), /[{}]|@notice/)
  assert.deepEqual(Object.keys(params).sort(), [...usedParams(zh, code, params)].sort(), '多帶或少帶參數')
}
