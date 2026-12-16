import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKS_PER_RELEASE } from '../../../release/release_gate.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const rules = fs.readFileSync(path.join(ROOT, 'docs/開發紀律.md'), 'utf8')

test('#4707 發版門檻是合併包數，守則八.9 與程式寫同一個數字', () => {
  assert.equal(PACKS_PER_RELEASE, 5)
  assert.ok(rules.includes(`滿 ${PACKS_PER_RELEASE} 個就發一版`), '守則八.9 要寫滿幾個合併包發一版，數字與 PACKS_PER_RELEASE 一致')
  assert.ok(rules.includes('PACKS_PER_RELEASE'), '守則要指到門檻寫在哪裡')
})

test('#4707 守則不再有整點發版的說法', () => {
  for (const stale of ['每 8 小時發一版', '0、8、16 點', '打標籤前兩小時', '不等整點另外發']) {
    assert.ok(!rules.includes(stale), `守則還留著舊說法：${stale}`)
  }
})
