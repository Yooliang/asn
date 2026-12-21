import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as rule from '../../../site_console/collector/pack-rule.mjs'
import { isDocOrCi, isTestPath } from '../../../ci/pr-checklist.mjs'
import { isTestCiOrDoc } from '../../../release/deploy_record.mjs'
import { PACKS_PER_RELEASE, packCounts } from '../../../release/release_gate.mjs'

test('#5648 算數的包只有一份規則：自動發版、部署紀錄、PR 檢查表和主控台用的是同一組函式', () => {
  assert.equal(isDocOrCi, rule.isDocOrCi)
  assert.equal(isTestPath, rule.isTestPath)
  assert.equal(isTestCiOrDoc, rule.isTestCiOrDoc)
  assert.equal(packCounts, rule.packCounts)
  assert.equal(PACKS_PER_RELEASE, rule.PACKS_PER_RELEASE)
  assert.equal(rule.PACKS_PER_RELEASE, 5)
})

test('#5648 規則的判斷：只有測試、CI、文件的包不算，多一個正式程式就算', () => {
  assert.equal(rule.packCounts({ files: ['app/test/a.test.mjs', 'docs/x.md', 'ci/y.mjs', '.github/workflows/z.yml'] }), false)
  assert.equal(rule.packCounts({ files: ['docs/x.md', 'app/ui/a.mjs'] }), true)
  assert.equal(rule.packCounts({ files: [] }), false)
})
