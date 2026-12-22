import test from 'node:test'
import assert from 'node:assert/strict'
import { CARD_FIND_MAX, CARD_MAX, COLLAB_TEXT, createCollab, emptyRowView, emptyText, grantErrorText, newCollabState } from '../../ui/lib/rooms/collab.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const U1 = '~u:00000000-0000-4000-8000-000000000001'
const U2 = '~u:00000000-0000-4000-8000-000000000002'
const P1 = 'p_00000000000000000001'
const P2 = 'p_00000000000000000002'
const LIST = {
  defaults: { ask: 10, exec: 3 },
  rows: [
    { member: U1, name: '王小姐', ai_name: '財務', partner_id: P1, ask: 2, exec: 0, empty: ['exec'], empty_at: '2026-12-22T11:50:00Z', room: 'g1' },
    { member: U2, name: '林經理', ai_name: '網站夥伴', partner_id: P2, ask: 0, exec: 0, empty: ['ask', 'exec'], empty_at: '2026-12-21T11:00:00Z', room: null },
  ],
}
const FOUND = { people: [{ member: U2, name: '林經理', cards: [{ ai_name: '網站夥伴', partner_id: P2, ask: 4, exec: 1, room: 'g2' }] }] }

function fakeApi({ list = LIST, fail = {} } = {}) {
  const calls = []
  let cur = structuredClone(list)
  const api = {
    act: async (action, body) => {
      calls.push([action, body])
      if (fail[action]) throw fail[action]
      if (action === 'group_card_empty_list') return cur
      if (action === 'group_card_default_set') return { ask: body.ask, exec: body.exec }
      if (action === 'group_card_find') return FOUND
      if (action === 'group_card_grant') { cur = { ...cur, rows: cur.rows.filter(r => !(r.member === body.member && r.partner_id === body.ai)) }; return { remaining: body.count } }
      throw new Error(`沒想到的動作 ${action}`)
    },
  }
  return { api, calls }
}
const make = opts => {
  const { api, calls } = fakeApi(opts)
  const logs = []
  const state = newCollabState()
  const flow = createCollab({ state, api, now: () => NOW, log: (...a) => logs.push(a) })
  return { state, flow, calls, logs }
}

test('用完的種類寫成白話：兩種都用完、只用完一種、沒有或認不得就空字', () => {
  assert.equal(emptyText(['ask', 'exec']), '詢問卡、執行卡都用完了')
  assert.equal(emptyText(['exec']), '執行卡用完了')
  assert.equal(emptyText(['ask']), '詢問卡用完了')
  assert.equal(emptyText([]), '')
  assert.equal(emptyText(['nope']), '')
  assert.equal(emptyText(null), '')
})

test('清單一列：名字與 AI、用完多久了；執行卡先用完的列，補卡預設補執行卡；缺名字不丟錯', () => {
  const v = emptyRowView(LIST.rows[0], NOW)
  assert.equal(v.line, '王小姐 · 問「財務」')
  assert.equal(v.state, '執行卡用完了 · 10 分鐘前')
  assert.equal(v.kind, 'exec')
  assert.equal(v.key, `${U1}|${P1}`)
  assert.equal(v.room, 'g1')
  const both = emptyRowView(LIST.rows[1], NOW)
  assert.equal(both.state, '詢問卡、執行卡都用完了 · 1 天前')
  assert.equal(both.kind, 'ask')
  assert.equal(both.room, null)
  const blank = emptyRowView({}, NOW)
  assert.equal(blank.line, '朋友 · 問「AI」')
  assert.equal(blank.state, '')
  assert.doesNotThrow(() => emptyRowView(null, NOW))
})

test('補卡超過上限的錯誤講白話，其他錯誤照群組的白話', () => {
  assert.equal(grantErrorText(new Error('cards_over_max')), COLLAB_TEXT.overMax)
  assert.ok(COLLAB_TEXT.overMax.includes(String(CARD_MAX)))
  assert.notEqual(grantErrorText(new Error('forbidden')), COLLAB_TEXT.overMax)
})

test('讀清單：列出用完的人、預設張數；讀不到時畫面講白話、原文寫進 log', async () => {
  const { state, flow, calls } = make()
  await flow.load()
  assert.deepEqual(calls, [['group_card_empty_list', {}]])
  assert.equal(state.loaded, true)
  assert.equal(state.error, '')
  assert.deepEqual(state.rows.map(r => r.line), ['王小姐 · 問「財務」', '林經理 · 問「網站夥伴」'])
  assert.equal(state.ask, 10)
  assert.equal(state.exec, 3)
  assert.equal(flow.dirty(), false)
  const bad = make({ fail: { group_card_empty_list: new Error('relay down: 502') } })
  await bad.flow.load()
  assert.equal(bad.state.loaded, true)
  assert.ok(bad.state.error, '畫面要有一句白話')
  assert.ok(!bad.state.error.includes('relay down'), '原文不上畫面')
  assert.ok(bad.logs.some(a => String(a.join(' ')).includes('relay down: 502')), '原文寫進 log')
})

test('改預設張數：夾在 0 到上限之間，不是數字就不動；有改才能存；存的時候送詢問卡、執行卡兩個數字', async () => {
  const { state, flow, calls } = make()
  await flow.load()
  flow.setDefault('ask', 150)
  assert.equal(state.ask, CARD_MAX)
  flow.setDefault('exec', -3)
  assert.equal(state.exec, 0)
  flow.setDefault('exec', 'x')
  assert.equal(state.exec, 0)
  flow.setDefault('nope', 5)
  assert.equal(state.nope, undefined)
  assert.equal(flow.dirty(), true)
  assert.equal(await flow.saveDefaults(), true)
  assert.deepEqual(calls.at(-1), ['group_card_default_set', { ask: CARD_MAX, exec: 0 }])
  assert.equal(state.saveMsg, COLLAB_TEXT.saved)
  assert.equal(flow.dirty(), false)
  const bad = make({ fail: { group_card_default_set: new Error('forbidden') } })
  await bad.flow.load()
  bad.flow.setDefault('ask', 7)
  assert.equal(await bad.flow.saveDefaults(), false)
  assert.ok(bad.state.saveError)
  assert.equal(bad.state.saving, false)
  assert.equal(bad.flow.dirty(), true, '沒存成就還算有改')
})

test('找人補卡：空字不查；太長不查、講白話；查到的人一張卡一列，帶著目前張數', async () => {
  const { state, flow, calls } = make()
  await flow.find('   ')
  assert.equal(state.found, null)
  await flow.find('字'.repeat(CARD_FIND_MAX + 1))
  assert.ok(state.findError)
  assert.equal(calls.length, 0, '空字與太長的都不送出')
  await flow.find(' 林 ')
  assert.deepEqual(calls, [['group_card_find', { q: '林' }]])
  assert.equal(state.findError, '')
  assert.deepEqual(state.found.map(r => [r.line, r.state, r.room]), [['林經理 · 問「網站夥伴」', '詢問卡 4 張、執行卡 1 張', 'g2']])
})

test('補卡：沒有同在的群組補不了；張數不對講白話；補好送出正確欄位並重讀清單；超過上限講白話', async () => {
  const { state, flow, calls } = make()
  await flow.load()
  flow.openGrant(state.rows[1])
  assert.equal(await flow.submitGrant(), false)
  assert.equal(state.grant.error, COLLAB_TEXT.noRoom)
  flow.closeGrant()
  flow.openGrant(state.rows[0])
  assert.equal(state.grant.kind, 'exec')
  assert.equal(state.grant.count, 3, '補卡張數先帶預設張數')
  flow.setGrant('count', 0)
  assert.equal(await flow.submitGrant(), false)
  assert.equal(state.grant.error, COLLAB_TEXT.badCount)
  flow.setGrant('count', 2)
  assert.equal(state.grant.error, '')
  const before = calls.length
  assert.equal(await flow.submitGrant(), true)
  assert.deepEqual(calls[before], ['group_card_grant', { room: 'g1', member: U1, ai: P1, kind: 'exec', count: 2 }])
  assert.deepEqual(calls[before + 1], ['group_card_empty_list', {}])
  assert.equal(state.grant, null)
  assert.deepEqual(state.rows.map(r => r.member), [U2], '補好的人從清單拿掉')
  const over = make({ fail: { group_card_grant: new Error('cards_over_max') } })
  await over.flow.load()
  over.flow.openGrant(over.state.rows[0])
  assert.equal(await over.flow.submitGrant(), false)
  assert.equal(over.state.grant.error, COLLAB_TEXT.overMax)
  assert.equal(over.state.grant.busy, false)
})

const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

test('協作頁畫面：預設張數、用完的人；沒人用完時講一句；沒有同在群組的列，補卡鈕變灰並說明', async () => {
  const { api } = fakeApi()
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    const text = m.container.textContent
    for (const w of [COLLAB_TEXT.defaultsTitle, COLLAB_TEXT.emptyTitle, '王小姐 · 問「財務」', '執行卡用完了', '林經理 · 問「網站夥伴」']) assert.ok(text.includes(w), `少了「${w}」`)
    assert.deepEqual(m.findAll('input[type=number]').map(el => el.value), ['10', '3'])
    const grants = m.findAll('[aria-label^="補卡："]')
    assert.equal(grants.length, 2)
    assert.equal(grants[0].disabled, false)
    assert.equal(grants[1].disabled, true)
    assert.equal(grants[1].getAttribute('title'), COLLAB_TEXT.noRoom)
    assert.ok(text.includes(COLLAB_TEXT.noRoom))
    assert.ok(!text.includes(COLLAB_TEXT.noneEmpty))
  } finally { m.unmount() }
  const none = fakeApi({ list: { defaults: { ask: 10, exec: 3 }, rows: [] } })
  const e = mountComponent(AsnCollabPanel, { api: none.api })
  try {
    await settle(e)
    assert.ok(e.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    assert.equal(e.findAll('[aria-label^="補卡："]').length, 0)
  } finally { e.unmount() }
})

test('協作頁畫面：按補卡在清單下方展開補卡欄，展開時別列的補卡鈕變灰；送出後收起、那個人從清單拿掉', async () => {
  const { api, calls } = fakeApi()
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    await m.trigger(m.find('[aria-label="補卡：王小姐 · 問「財務」"]'), 'click')
    const page = () => m.container.textContent
    assert.ok(page().includes('幫 王小姐 補卡'))
    assert.ok(page().includes('對「財務」'))
    assert.ok(m.findAll('[aria-label^="補卡："]').every(b => b.disabled), '補卡欄開著時其他列不能再開')
    const submit = m.findAll('.collab-grant button').filter(b => b.textContent.trim() === COLLAB_TEXT.grantSubmit).at(-1)
    await m.trigger(submit, 'click')
    await settle(m)
    assert.ok(calls.some(c => c[0] === 'group_card_grant'))
    assert.ok(!page().includes('幫 王小姐 補卡'))
    assert.ok(!page().includes('王小姐 · 問「財務」'))
  } finally { m.unmount() }
})
