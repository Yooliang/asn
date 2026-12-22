import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fontVarRefs } from '../helpers/token-font-page-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
test('#5657 fontVarRefs 共用出口：與各守門原本地定義逐字等價的引用判定', () => {
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-2)}'), ['--fs-2'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  assert.deepEqual(fontVarRefs('.a{color:red}'), [])
})
test('#5657 已遷四支 font 守門走共用 fontVarRefs、不再自帶副本', () => {
  for (const rel of ['test/ui/token-font-about-panel-2105.test.mjs', 'test/ui/token-font-ask-box-2105.test.mjs', 'test/ui/token-font-choice-card-2105.test.mjs', 'test/ui/token-font-group-2105.test.mjs']) {
    const source = read(rel)
    assert.ok(source.includes('fontVarRefs') && source.includes("from '../helpers/token-font-page-2105.mjs'"), rel)
    assert.ok(!source.includes('const fontVarRefs ='), rel)
  }
})
