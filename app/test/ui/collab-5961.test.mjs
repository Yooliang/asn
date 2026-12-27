import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COLLAB_TEXT, createCollab, emptyRowView, emptyText, newCollabState } from '../../ui/lib/rooms/collab.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const U1 = 'x:00000000-0000-4000-8000-000000000001'
const U2 = 'x:00000000-0000-4000-8000-000000000002'
const P1 = 'p_00000000000000000001'
const P2 = 'p_00000000000000000002'
const LIST = {
  defaults: { ask: 10, exec: 3 },
  rows: [
    { member: U1, name: '王小姐', ai_name: '財務', partner_id: P1, ask: 2, exec: 0, empty: ['exec'], empty_at: '2026-12-22T11:50:00Z', room: 'g1' },
    { member: null, name: '林經理', ai_name: '網站夥伴', partner_id: P2, ask: 0, exec: 0, empty: ['ask', 'exec'], empty_at: '2026-12-21T11:00:00Z', room: null },
  ],
}
const FOUND = { people: [{ name: '林經理', cards: [{ ai_name: '網站夥伴', partner_id: P2, ask: 4, exec: 1, room: 'g2', member: U2 }] }] }

const edge = f => fs.readFileSync(new URL(`../../../supabase/functions/_shared/${f}`, import.meta.url), 'utf8')
const CARDS_MAX = Number(/export const CARDS_MAX = (\d+);/.exec(edge('card_quota.ts'))[1])
const CARD_FIND_MAX = Number(/export const CARD_FIND_MAX = (\d+);/.exec(edge('groups.ts'))[1])
function fakeApi({ list = LIST, fail = {}, holds = 0 } = {}) {
  const calls = []
  let cur = structuredClone(list)
  const api = {
    act: async (action, { client_id, ...body }) => {
      calls.push([action, body])
      if (fail[action]) throw fail[action]
      if (action === 'group_card_empty_list') return cur
      if (action === 'group_card_default_set') { if (body.ask > CARDS_MAX || body.exec > CARDS_MAX) throw new Error('bad_request'); return { ask: body.ask, exec: body.exec } }
      if (action === 'group_card_find') { if ([...body.q].length > CARD_FIND_MAX) throw new Error('bad_request'); return FOUND }
      if (action === 'group_card_grant') { if (body.count > CARDS_MAX) throw new Error('bad_request'); if (body.count + holds > CARDS_MAX) throw new Error('cards_over_max'); cur = { ...cur, rows: cur.rows.filter(r => !(r.member === body.member && r.partner_id === body.ai)) }; return { remaining: body.count } }
      throw new Error(`沒想到的動作 ${action}`)
    },
  }
  return { api, calls }
}
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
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
  assert.equal(both.member, '', '沒有能補卡的群組時後台不給成員鍵')
  const keys = [LIST.rows[1], { ...LIST.rows[1], name: '張先生' }].map((r, i) => emptyRowView(r, NOW, i).key)
  assert.equal(new Set(keys).size, 2, '兩個都沒有成員鍵、同一個 AI 的人，列的鍵不撞')
  const blank = emptyRowView({}, NOW)
  assert.equal(blank.line, '朋友 · 問「AI」')
  assert.equal(blank.state, '')
  assert.doesNotThrow(() => emptyRowView(null, NOW))
})

test('#7121 補卡填超過上限的張數：前端不擋，後台退回時說張數的規則，不叫人更新 ASN；改小再按就送得出去', async () => {
  const { state, flow, calls, logs } = make()
  await flow.load()
  flow.openGrant(state.rows[0])
  flow.setGrant('count', String(CARDS_MAX + 1))
  assert.equal(await flow.submitGrant(), false)
  assert.deepEqual(calls.at(-1), ['group_card_grant', { room: 'g1', member: U1, ai: P1, kind: 'exec', count: CARDS_MAX + 1 }])
  assert.equal(state.grant.error, `補卡張數要是 1 到 ${CARDS_MAX} 的整數，請改小一點再補。`)
  assert.ok(logs.some(a => a.join(' ').includes('bad_request')), '原文寫進 log')
  flow.setGrant('count', 5)
  assert.equal(await flow.submitGrant(), true)
})

test('#7121 補完會超過上限、沒權限、連不上：說的話跟以前一樣，不會被張數那句蓋掉', async () => {
  const over = make({ holds: CARDS_MAX - 1 })
  await over.flow.load()
  over.flow.openGrant(over.state.rows[0])
  over.flow.setGrant('count', 2)
  assert.equal(await over.flow.submitGrant(), false)
  assert.equal(over.state.grant.error, `補完會超過 ${CARDS_MAX} 張的上限，請少補一點。`)
  for (const raw of ['forbidden', 'network error', 'relay down: 502']) {
    const e = new Error(raw)
    const { state, flow } = make({ fail: { group_card_grant: e, group_card_find: e } })
    await flow.load()
    flow.openGrant(state.rows[0])
    assert.equal(await flow.submitGrant(), false)
    assert.equal(state.grant.error, groupErrorText(e), raw)
    await flow.find('林')
    assert.equal(state.findError, groupErrorText(e), raw)
  }
})

test('#7121 假後台退補卡張數與名字長度的代碼，跟真的後台一樣是 bad_request', () => {
  const src = edge('groups.ts')
  const body = action => src.slice(src.indexOf(`case "${action}": {`), src.indexOf('return await run(', src.indexOf(`case "${action}": {`)))
  assert.match(body('group_card_grant'), /n > CARDS_MAX\) return groupFail\("bad_request"\)/)
  assert.match(body('group_card_find'), /\.length > CARD_FIND_MAX [^\n]*return groupFail\("bad_request"\)/)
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

test('改預設張數：超出範圍、空字、小數、不是數字都不套用並講白話；有改才能存；存的時候送詢問卡、執行卡兩個數字', async () => {
  const { state, flow, calls } = make()
  await flow.load()
  for (const bad of [-3, '', '  ', 'x', 2.5]) {
    assert.equal(flow.setDefault('exec', bad), false, String(bad))
    assert.equal(state.exec, 3, `${bad} 不套用`)
    assert.equal(state.defaultError, COLLAB_TEXT.badDefault)
  }
  assert.equal(flow.setDefault('nope', 5), false)
  assert.equal(state.nope, undefined)
  assert.equal(flow.setDefault('ask', CARDS_MAX), true)
  assert.equal(flow.setDefault('exec', '0'), true)
  assert.equal(state.defaultError, '')
  assert.equal(flow.dirty(), true)
  assert.equal(await flow.saveDefaults(), true)
  assert.deepEqual(calls.at(-1), ['group_card_default_set', { ask: CARDS_MAX, exec: 0 }])
  assert.equal(state.saveMsg, COLLAB_TEXT.saved)
  assert.equal(flow.dirty(), false)
  const bad = make({ fail: { group_card_default_set: new Error('forbidden') } })
  await bad.flow.load()
  bad.flow.setDefault('ask', 7)
  assert.equal(await bad.flow.saveDefaults(), false)
  assert.ok(bad.state.saveError)
  assert.equal(bad.state.saving, false)
  assert.equal(bad.flow.dirty(), true, '沒存成就還算有改')
  bad.flow.setDefault('ask', 8)
  assert.equal(bad.state.saveError, '', '再改就清掉上次存檔失敗的字')
})

test('讀不到主人預設（舊後台沒帶 defaults）：不給改、講白話，不是一顆說不出原因的灰鈕', async () => {
  const { state, flow } = make({ list: { rows: LIST.rows } })
  await flow.load()
  assert.equal(state.saved, null)
  const { api } = fakeApi({ list: { rows: [] } })
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    assert.ok(m.container.textContent.includes(COLLAB_TEXT.noDefaults))
    assert.equal(m.findAll('input[type=number]').length, 0)
  } finally { m.unmount() }
})

test('讀清單失敗、後台只回一般錯誤時，畫面說讀不到協作的資料', async () => {
  const { state, flow } = make({ fail: { group_card_empty_list: new Error('boom') } })
  await flow.load()
  assert.equal(state.error, COLLAB_TEXT.readFailed)
})

test('找人補卡：空字不查；太長交給後台退、講白話；查到的人一張卡一列，帶著目前張數', async () => {
  const { state, flow, calls } = make()
  await flow.find('   ')
  assert.equal(state.found, null)
  assert.equal(calls.length, 0, '空字不送出')
  await flow.find('字'.repeat(CARD_FIND_MAX + 1))
  assert.equal(state.findError, '要找的名字太長了，請改短一點再找。')
  calls.length = 0
  await flow.find(' 林 ')
  assert.deepEqual(calls, [['group_card_find', { q: '林' }]])
  assert.equal(state.findError, '')
  assert.deepEqual(state.found.map(r => [r.line, r.state, r.room, r.member, r.key]), [['林經理 · 問「網站夥伴」', '詢問卡 4 張、執行卡 1 張', 'g2', U2, `${U2}|${P2}`]])
  flow.openGrant(state.found[0])
  assert.equal(await flow.submitGrant(), true)
  assert.deepEqual(calls.find(c => c[0] === 'group_card_grant'), ['group_card_grant', { room: 'g2', member: U2, ai: P2, kind: 'ask', count: 1 }], '找到的那張卡用它自己那列的成員鍵補')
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
  assert.deepEqual(state.rows.map(r => r.name), ['林經理'], '補好的人從清單拿掉')
  const over = make({ fail: { group_card_grant: new Error('cards_over_max') } })
  await over.flow.load()
  over.flow.openGrant(over.state.rows[0])
  assert.equal(await over.flow.submitGrant(), false)
  assert.equal(over.state.grant.error, groupErrorText(new Error('cards_over_max')))
  assert.equal(over.state.grant.busy, false)
})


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

test('補卡張數：主人預設是 0 時先帶 1；換卡種跟著換成那一種的預設；張數錯誤的字說 1 到上限', async () => {
  const { state, flow } = make({ list: { ...LIST, defaults: { ask: 5, exec: 0 } } })
  await flow.load()
  flow.openGrant(state.rows[0])
  assert.equal(state.grant.kind, 'exec')
  assert.equal(state.grant.count, 1)
  flow.setGrant('kind', 'ask')
  assert.equal(state.grant.count, 5)
  flow.setGrant('count', '')
  assert.equal(await flow.submitGrant(), false)
  assert.equal(state.grant.error, COLLAB_TEXT.badCount)
})

test('補卡成功：講補了誰幾張；重讀清單失敗不蓋掉整頁，另講一句；沒存的預設改動不被重讀蓋掉', async () => {
  const { api, calls } = fakeApi()
  const act = api.act
  let failList = false
  api.act = async (a, b) => { if (failList && a === 'group_card_empty_list') { calls.push([a, b]); throw new Error('boom') } return act(a, b) }
  const logs = []
  const state = newCollabState()
  const flow = createCollab({ state, api, now: () => NOW, log: (...a) => logs.push(a) })
  await flow.load()
  flow.setDefault('ask', 20)
  flow.openGrant(state.rows[0])
  flow.setGrant('count', 2)
  assert.equal(await flow.submitGrant(), true)
  assert.equal(state.grantMsg, '幫 王小姐 對「財務」補了執行卡 2 張。')
  assert.equal(state.ask, 20, '沒存的改動還在')
  assert.equal(flow.dirty(), true)
  failList = true
  flow.openGrant(state.rows[0])
  assert.equal(state.grantMsg, '')
  state.rows[0].room = 'g1'
  assert.equal(await flow.submitGrant(), true)
  assert.equal(state.error, '', '補卡成功後重讀失敗，不把整頁換成讀取錯誤')
  assert.equal(state.listError, COLLAB_TEXT.refreshFailed)
  assert.ok(state.grantMsg)
})

test('找人補卡：慢回來的舊搜尋不蓋掉新搜尋；搜尋失敗或字太長清掉舊結果', async () => {
  const state = newCollabState()
  const waits = []
  const api = { act: (a, b) => new Promise(r => waits.push({ q: b.q, r })) }
  const flow = createCollab({ state, api, log: () => {} })
  const old = flow.find('王')
  const cur = flow.find('林')
  waits[1].r(FOUND)
  await cur
  waits[0].r({ people: [{ name: '王小姐', cards: [{ ai_name: '財務', partner_id: P1, ask: 1, exec: 1, room: 'g1', member: U1 }] }] })
  await old
  assert.deepEqual(state.found.map(r => r.name), ['林經理'])
  assert.equal(state.finding, false)
  await flow.find('')
  assert.equal(state.found, null)
  const bad = make({ fail: { group_card_find: new Error('forbidden') } })
  await bad.flow.find('林')
  assert.equal(bad.state.found, null)
  assert.ok(bad.state.findError)
})

test('協作頁畫面：清單空的時候搜尋失敗，只講搜尋失敗，不同時說「沒有人用完」', async () => {
  const { api } = fakeApi({ list: { defaults: { ask: 10, exec: 3 }, rows: [] }, fail: { group_card_find: new Error('forbidden') } })
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    await m.trigger(m.find('input[type=search]'), 'change', { value: '林' })
    await settle(m)
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
  } finally { m.unmount() }
})

test('協作頁畫面：預設張數打錯字，框裡改回原本的值並講白話', async () => {
  const { api } = fakeApi()
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    const exec = m.findAll('input[type=number]')[1]
    await m.trigger(exec, 'change', { value: '1.5' })
    await settle(m)
    assert.equal(exec.value, '3')
    assert.ok(m.container.textContent.includes(COLLAB_TEXT.badDefault))
    await m.trigger(exec, 'change', { value: '-1' })
    await settle(m)
    assert.equal(exec.value, '3', '連續打錯第二次，框裡也改回原本的值')
  } finally { m.unmount() }
})

test('前端不另存卡片上限、預設張數與找人字數上限：只寫在後台（唯一出口）', () => {
  for (const rel of ['../../ui/lib/rooms/collab.mjs', '../../ui/parts/collab-panel.mjs']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
    for (const bad of [/CARDS?_MAX/, /CARD_FIND_MAX/, /:max(length)?=/, new RegExp(`\\b(${CARDS_MAX}|${CARD_FIND_MAX})\\b`), /(詢問卡|執行卡) ?\\d+ ?張/]) assert.doesNotMatch(src, bad, `${rel} 不能有 ${bad}`)
  }
})

test('預設張數超過上限：前端不擋，後台退回時講白話、框裡留著沒存的值', async () => {
  const { state, flow } = make()
  await flow.load()
  assert.equal(flow.setDefault('ask', CARDS_MAX + 1), true)
  assert.equal(await flow.saveDefaults(), false)
  assert.equal(state.saveError, COLLAB_TEXT.badDefault)
  const rust = make({ fail: { group_card_default_set: new Error('預設張數不對') } })
  await rust.flow.load()
  rust.flow.setDefault('ask', 7)
  assert.equal(await rust.flow.saveDefaults(), false)
  assert.equal(rust.state.saveError, COLLAB_TEXT.badDefault, '電腦版由 Rust 那層先擋的字也一樣講白話')
})

test('協作頁打的每個動作，電腦版與手機的 Rust 那層都放行（不放行時協作頁一打開就讀不到清單）', async () => {
  const fs = await import('node:fs')
  const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
  const used = [...read('../../ui/lib/rooms/collab.mjs').matchAll(/api\.act\('(group_[a-z_]+)'/g)].map(m => m[1])
  assert.deepEqual([...new Set(used)].sort(), ['group_card_default_set', 'group_card_empty_list', 'group_card_find', 'group_card_grant'])
  const block = /pub const GROUP_ACTIONS: \[&str; \d+\] = \[([\s\S]*?)\];/.exec(read('../../src-tauri/src/relay/builders.rs'))?.[1] ?? ''
  const rust = [...block.matchAll(/"([a-z_]+)"/g)].map(m => m[1])
  for (const a of used) assert.ok(rust.includes(a), `${a} 沒有在 Rust 的 GROUP_ACTIONS`)
})

test('#6870 協作頁畫面：清單空的時候搜尋還在跑，只轉圈，不同時說「沒有人用完」；回來沒有人才說找不到', async () => {
  const { api: base } = fakeApi({ list: { defaults: { ask: 10, exec: 3 }, rows: [] } })
  let answer
  const api = { act: (action, body) => action === 'group_card_find' ? new Promise(r => { answer = r }) : base.act(action, body) }
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    assert.ok(m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    await m.trigger(m.find('input[type=search]'), 'change', { value: '林' })
    await settle(m)
    assert.equal(m.findAll('.asn-status.k-busy').length, 1)
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.findNone))
    answer({ people: [] })
    await settle(m)
    assert.equal(m.findAll('.asn-status.k-busy').length, 0)
    assert.ok(m.container.textContent.includes(COLLAB_TEXT.findNone))
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    await m.trigger(m.find('input[type=search]'), 'change', { value: '' })
    await settle(m)
    assert.ok(m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.findNone))
  } finally { m.unmount() }
})

test('#6870 協作頁畫面：清單有人時搜尋還在跑或失敗，不把「用完了」名單當成搜尋結果列出來；清空搜尋框才回到名單', async () => {
  const { api: base } = fakeApi()
  let answer
  let fail
  const api = { act: (action, body) => action === 'group_card_find' ? new Promise((r, j) => { answer = r; fail = j }) : base.act(action, body) }
  const m = mountComponent(AsnCollabPanel, { api })
  try {
    await settle(m)
    assert.equal(m.findAll('[aria-label^="補卡："]').length, 2)
    const search = m.find('input[type=search]')
    await m.trigger(search, 'change', { value: '林' })
    await settle(m)
    assert.equal(m.findAll('.asn-status.k-busy').length, 1)
    assert.equal(m.findAll('[aria-label^="補卡："]').length, 0)
    fail(new Error('forbidden'))
    await settle(m)
    assert.equal(m.findAll('.asn-status.k-busy').length, 0)
    assert.equal(m.findAll('[aria-label^="補卡："]').length, 0)
    assert.ok(!m.container.textContent.includes(COLLAB_TEXT.noneEmpty))
    await m.trigger(search, 'change', { value: '林' })
    answer(FOUND)
    await settle(m)
    assert.deepEqual(m.findAll('[aria-label^="補卡："]').map(el => el.getAttribute('aria-label')), ['補卡：林經理 · 問「網站夥伴」'])
    await m.trigger(search, 'change', { value: '' })
    await settle(m)
    assert.equal(m.findAll('[aria-label^="補卡："]').length, 2)
  } finally { m.unmount() }
})
