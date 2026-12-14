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
const answer = over => ({ ok: true, canSwitch: true, idle: true, model: 'opus', pid: 220, sessionId: 'sid-1', ...over })

async function open(node, query) {
  const asked = []
  const friend = claude(node)
  const m = mountComponent(PartnerOpDialog, { friend, op: 'model', selfNode: 'P', api: { modelSwitchQuery: async req => { asked.push(req); return query } } })
  for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() }
  const choices = () => [...m.document.querySelectorAll('button[data-model]')]
  const choice = label => choices().find(b => b.textContent.includes(label))
  return { m, friend, asked, choices, choice, text: () => m.document.body.textContent }
}

test('切換模型對話框_別台的 Claude 視窗_列四個別名，點了照手機送遠端', async () => {
  const d = await open('Q', null)
  try {
    assert.deepEqual(d.choices().map(b => b.textContent.trim()), CLAUDE_ALIAS_MODELS.map(x => x.label))
    assert.ok(!d.m.document.querySelector('input'), 'Claude 視窗不該出現手打欄位')
    assert.doesNotMatch(d.text(), /提供者|pi 正在/)
    assert.ok(d.text().includes(MODEL_NOTE))
    await d.m.trigger(d.choice('Sonnet'), 'click')
    const [[run]] = d.m.emitted('run')
    assert.equal(run.op, 'model')
    assert.equal(run.input.model, CLAUDE_ALIAS_MODELS.find(x => x.label === 'Sonnet').id)
    assert.equal(d.asked.length, 0)
  } finally { d.m.unmount() }
})

test('切換模型對話框_本機的 Claude 視窗_查現況、目前型號打勾，選了交給寬版同一個確認框', async () => {
  const d = await open('P', answer())
  try {
    assert.deepEqual(d.asked, [{ partner_id: d.friend.partnerId }])
    assert.equal(d.choices().length, CLAUDE_ALIAS_MODELS.length)
    assert.match(d.choice('Opus').textContent, /✓/)
    assert.equal(d.choice('Opus').disabled, true)
    await d.m.trigger(d.choice('Sonnet'), 'click')
    const [[picked]] = d.m.emitted('pick-model')
    assert.equal(picked.item.label, 'Sonnet')
    assert.equal(picked.st.raw.sessionId, 'sid-1')
    assert.equal(picked.friend.partnerId, d.friend.partnerId)
    assert.equal(d.m.emitted('run').length, 0)
    assert.equal(d.m.emitted('close').length, 1)
  } finally { d.m.unmount() }
})

test('切換模型對話框_本機視窗對話進行中_選項反灰並寫原因', async () => {
  const d = await open('P', answer({ idle: false, model: 'haiku', reason: '對話進行中，等它閒置再切換' }))
  try {
    assert.ok(d.choices().length && d.choices().every(b => b.disabled))
    assert.match(d.text(), /對話進行中，等它閒置再切換/)
  } finally { d.m.unmount() }
})

test('切換模型對話框_本機查不到可切的視窗_寫原因、不列選項', async () => {
  const d = await open('P', { ok: true, canSwitch: false, reason: '找不到這個夥伴的 Claude 視窗' })
  try {
    assert.equal(d.choices().length, 0)
    assert.match(d.text(), /找不到這個夥伴的 Claude 視窗/)
  } finally { d.m.unmount() }
})

test('接線_對話框選好的型號接到名單頁的確認框；窄版拿得到這台電腦的代號', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.html'), /<partner-op-dialog [^>]*@pick-model="openModelConfirm"/)
  assert.match(read('pages/list/list.js'), /useNarrowChat\(\{[^\n]*selfNode: \(\) => info\.node/)
})
