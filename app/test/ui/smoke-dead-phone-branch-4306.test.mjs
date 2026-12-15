import test from 'node:test'
import assert from 'node:assert/strict'
import { SCENARIOS, probeSource } from '../smoke/smoke-lib.mjs'

const PHONE = /^(phone|mobile)$/

const deadPhoneBranches = src => {
  const found = []
  for (const m of src.matchAll(/"([^"\n]*)" === '(phone|mobile)'/g)) if (!PHONE.test(m[1])) found.push(m[0])
  for (const m of src.matchAll(/\b(phone|mobile)\s*=\s*false\b/gi)) found.push(m[0])
  for (const m of src.matchAll(/\bconst (\w+) = ("[^"\n]*");/g)) {
    const value = JSON.parse(m[2])
    for (const c of src.matchAll(new RegExp(`\\b${m[1]} === '((?:phone|mobile)[\\w-]*)'`, 'g'))) if (value !== c[1]) found.push(`${c[0]}（${m[1]} 是 ${m[2]}）`)
  }
  for (const m of src.matchAll(/\bconst (\w+) = (\{[^\n]*\});/g)) {
    let obj
    try { obj = JSON.parse(m[2]) } catch { continue }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue
    const name = m[1]
    if (obj.mode !== 'phone' && src.includes(`${name}.mode === 'phone'`)) found.push(`${name}.mode === 'phone'（${name}.mode 是 ${JSON.stringify(obj.mode)}）`)
    if (!obj.phone && new RegExp(`\\b${name}\\.phone\\b`).test(src)) found.push(`${name}.phone（${name}.phone 是 ${JSON.stringify(obj.phone)}）`)
  }
  return found
}

test('_4306_守門_認得出寫死成假的手機分支', () => {
  assert.deepEqual(deadPhoneBranches(`const phone = "desk" === 'phone';`), [`"desk" === 'phone'`])
  assert.deepEqual(deadPhoneBranches(`const mobile = false;`), ['mobile = false'])
  assert.equal(deadPhoneBranches(`const want = {"mode":"desk"};\n if (want.mode === 'phone') x()`).length, 1)
  assert.equal(deadPhoneBranches(`const want = {"engine":"claude"};\n if (want.phone) x()`).length, 1)
  assert.deepEqual(deadPhoneBranches(`const phone = "phone" === 'phone';`), [])
  assert.deepEqual(deadPhoneBranches(`const want = {"mode":"phone"};\n if (want.mode === 'phone') x()`), [])
  assert.equal(deadPhoneBranches(`const kind = "";\n if (kind === 'phone-chat') x()`).length, 1)
  assert.deepEqual(deadPhoneBranches(`const kind = "phone-chat";\n if (kind === 'phone-chat') x()`), [])
  assert.deepEqual(deadPhoneBranches(`const SNAP = {"phone":false};`), [])
})

test('_4306_每個場景的探針都不帶沒有場景走得到的手機分支', () => {
  const bad = []
  for (const sc of SCENARIOS) {
    if (!sc.probe) continue
    const hits = deadPhoneBranches(probeSource(sc.probe))
    if (hits.length) bad.push(`${sc.name}：${[...new Set(hits)].join('、')}`)
  }
  assert.deepEqual(bad, [], '這些場景的探針裡還有寫死成假的手機分支，請刪掉那段死碼，或補上真的走得到的場景')
})
