import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { CLAUDE_ALIAS_MODELS } from '../../ui/lib/launch/model-catalog.mjs'
import { MODEL_NOTE } from '../../ui/lib/mobile/mobile-ops.mjs'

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

const claude = node => ({ id: `${node}/claude`, partnerId: 'p_00000000000000000008', node, agent: 'claude', nick: 'asn阿藍', engine: 'claude', status: 'idle' })

async function open(node) {
  const friend = claude(node)
  const m = mountComponent(PartnerOpDialog, { friend, op: 'model', selfNode: 'P', api: {} })
  for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() }
  const choices = () => [...m.document.querySelectorAll('button[data-model]')]
  const choice = label => choices().find(b => b.textContent.includes(label))
  return { m, choices, choice, text: () => m.document.body.textContent }
}

test('切換模型對話框_別台的 Claude 視窗_列四個別名，點了照手機送遠端', async () => {
  const d = await open('Q')
  try {
    assert.deepEqual(d.choices().map(b => b.textContent.trim()), CLAUDE_ALIAS_MODELS.map(x => x.label))
    assert.ok(!d.m.document.querySelector('input'), 'Claude 視窗不該出現手打欄位')
    assert.doesNotMatch(d.text(), /提供者|pi 正在/)
    assert.ok(d.text().includes(MODEL_NOTE))
    await d.m.trigger(d.choice('Sonnet'), 'click')
    const [[run]] = d.m.emitted('run')
    assert.equal(run.op, 'model')
    assert.equal(run.input.model, CLAUDE_ALIAS_MODELS.find(x => x.label === 'Sonnet').id)
  } finally { d.m.unmount() }
})

test('接線_名單頁的切換模型：窄版開成抽屜、返回鍵收得掉；窄版拿得到這台電腦的代號', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.html'), /<asn-model-picker v-if="modelPick\.open" [^>]*:layout="paneOnly \? 'stack' : 'split'"/)
  assert.match(read('pages/list/list.js'), /bindNarrowBoxBack\('model-pick', \{ state: modelPick, hide: closeModelPick \}/)
  assert.match(read('pages/list/list.js'), /useNarrowChat\(\{[^\n]*selfNode: \(\) => info\.node/)
})
