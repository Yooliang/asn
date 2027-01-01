import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_8550_設定指南寫的開關名跟安全性頁一致', () => {
  const guide = read('../../ui/lib/settings/guides/partners.mjs')
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.ok(panel.includes('label="允許我的其他設備替你的電腦開新夥伴"'))
  assert.equal(guide.split('「允許我的其他設備替你的電腦開新夥伴」').length - 1, 2)
  assert.ok(!guide.includes('允許我的其他設備替這台開新夥伴'))
})
