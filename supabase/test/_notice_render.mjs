import assert from 'node:assert/strict'
import fs from 'node:fs'

export const zh = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/zh-Hant.json', import.meta.url), 'utf8'))
export const en = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/en.json', import.meta.url), 'utf8'))
const STYLE = new Map([[zh, { sep: '、', open: '「', close: '」' }], [en, { sep: ', ', open: '“', close: '”' }]])

const split = v => {
  const [head, ...own] = String(v).split('\t')
  return { key: head.startsWith('@') ? head.slice(1) : '', own: Object.fromEntries(own.map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])) }
}

export function renderNotice(table, code, params, depth = 0) {
  assert.ok(depth < 4, `${code} 互相引用太多層`)
  assert.ok(table[code], `字串表沒有 ${code}`)
  const { sep, open, close } = STYLE.get(table)
  const part = v => { const at = split(v); return at.key in table ? renderNotice(table, at.key, { ...params, ...at.own }, depth + 1) : String(v) }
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
    for (const v of String(params[k] ?? '').split('\n')) {
      const { key, own } = split(v)
      if (key in table) for (const u of usedParams(table, key, { ...params, ...own })) if (!(u in own)) seen.add(u)
    }
  }
  return seen
}

export function assertNotice({ body, code, params }) {
  assert.equal(renderNotice(zh, code, params), body)
  assert.doesNotMatch(renderNotice(en, code, params), /[{}]|@notice/)
  assert.deepEqual(Object.keys(params).sort(), [...usedParams(zh, code, params)].sort(), '多帶或少帶參數')
}
