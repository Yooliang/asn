import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'

const BY_CASE = new Map(cases().map(c => [c.name, c]))
const modelRow = (caseKey, extra) => {
  const c = BY_CASE.get(caseKey)
  assert.ok(c, `對照表少了 ${caseKey}`)
  return narrowOpsView({ friend: c.friend, ctx: c.ctx, ...extra }).rows.find(r => r.key === 'model')
}

test('電腦窄版⋯_本機 Claude 視窗沒開遠端管理也能切模型；別台、離線與手機維持原規則', () => {
  assert.equal(modelRow('claude|idle|P|closed', { selfNode: 'P' }).ok, true)
  assert.equal(modelRow('claude|idle|Q|closed', { selfNode: 'P' }).ok, false)
  assert.equal(modelRow('claude|offline|P|ok', { selfNode: 'P' }).ok, false)
  assert.equal(modelRow('claude|idle|P|closed', { selfNode: 'P', isPhone: true }).ok, false)
  assert.equal(modelRow('pi|idle|P|closed', { selfNode: 'P' }).ok, false)
})

test('接線_名單頁的切換模型：窄版開成抽屜、返回鍵收得掉；窄版拿得到這台電腦的代號', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.html'), /<asn-model-picker v-if="modelPick\.open" [^>]*:layout="paneOnly \? 'stack' : 'split'"/)
  assert.match(read('pages/list/list.js'), /bindNarrowBoxBack\('model-pick', \{ state: modelPick, hide: closeModelPick \}/)
  assert.match(read('pages/list/list.js'), /useNarrowChat\(\{[^\n]*selfNode: \(\) => info\.node/)
})
