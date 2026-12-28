import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { resolveLang } from '../../ui/lib/i18n/resolve-lang.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/system-lang.json', import.meta.url), 'utf8'))

test('#6524 實際語言照共用案例檔', () => {
  for (const c of V.cases) assert.equal(resolveLang(c.choice, c.system), c.expect, c.name)
})

test('#6524 案例檔含單上要求的系統語言，每個選項與每個結果都有案例', () => {
  const followed = V.cases.filter(c => c.choice === 'system')
  for (const want of ['zh-TW', 'zh-CN', 'zh', 'en-US', 'ja-JP', '', undefined]) {
    assert.ok(followed.some(c => c.system === want), `跟隨系統缺案例：${JSON.stringify(want) ?? '沒有值'}`)
  }
  for (const choice of V.choices) assert.ok(V.cases.some(c => c.choice === choice), `選項缺案例：${choice}`)
  assert.deepEqual([...new Set(V.cases.map(c => c.expect))].sort(), [...V.langs].sort())
})

test('#6524 選了固定語言時，案例裡的每一種系統語言都不影響結果', () => {
  for (const { system } of V.cases) {
    assert.equal(resolveLang('zh-Hant', system), 'zh-Hant')
    assert.equal(resolveLang('en', system), 'en')
  }
})
