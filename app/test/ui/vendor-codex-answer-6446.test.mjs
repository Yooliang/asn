import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capsOf, gapsOf, loadVendors } from '../helpers/vendor-contract.mjs'

const data = loadVendors()

test('#6446 Codex 在詢問卡選的答案送得回原視窗已進主線：登記表寫能用，缺口清單不再列', () => {
  const item = capsOf(data, 'codex', 'local').answer
  assert.equal(item.status, 'done', 'Codex 的「answer」對應的 PR 已合併，表上要寫能用')
  assert.doesNotMatch(item.why ?? '', /還沒進主線|分支已寫好|修正已寫好/, 'Codex 的「answer」的 why 還停在還沒落地')
  assert.ok(!gapsOf(data, { vendor: 'codex' }).some(r => r.route === 'local' && r.id === 'answer'), 'Codex 的「answer」不該再出現在缺口清單')
})
