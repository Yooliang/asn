import test from 'node:test'
import assert from 'node:assert/strict'
import { COLLAB_TEXT } from '../../ui/lib/rooms/collab.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const ROW = { member: 'x:00000000-0000-4000-8000-000000000001', name: '小美', ai_name: '財務', partner_id: 'p_00000000000000000001', ask: 0, exec: 2, empty: ['ask'], empty_at: '2026-12-22T11:50:00Z', room: 'g1' }
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function page(t, answers) {
  const ids = []
  const api = { act: async (action, body) => {
    if (action !== 'group_card_grant') return { defaults: { ask: 5, exec: 3 }, rows: [ROW] }
    ids.push(body.client_id)
    const a = answers.shift()
    if (a instanceof Error) throw a
    return a
  } }
  const m = mountComponent(AsnCollabPanel, { api })
  t.after(() => m.unmount())
  await settle(m)
  const click = async el => { el.dispatchEvent(new m.window.MouseEvent('click', { bubbles: true })); await settle(m) }
  return {
    ids, has: s => m.container.textContent.includes(s),
    open: () => click(m.find('[aria-label^="補卡："]')),
    press: () => click(m.findAll('.collab-grant button').find(b => b.textContent.trim() === COLLAB_TEXT.grantSubmit)),
  }
}

test('#8149 同一個框重按補卡，送的是同一個編號；補好後再開一次框是新的編號；後台沒回補了什麼（舊版）照畫面上的說', async t => {
  const p = await page(t, [new Error('group_card_grant 連線失敗：x'), { remaining: 5 }, { remaining: 10 }])
  await p.open()
  await p.press()
  assert.ok(p.has('網路'))
  await p.press()
  assert.ok(p.has(COLLAB_TEXT.grantOk('小美', '財務', 'ask', 5)))
  await p.open()
  await p.press()
  assert.equal(p.ids.length, 3)
  assert.match(p.ids[0], /^[0-9a-f-]{36}$/)
  assert.equal(p.ids[1], p.ids[0])
  assert.notEqual(p.ids[2], p.ids[0])
})

test('#8149 後台說上次已經補過、補的跟現在框裡的不一樣：畫面說實際補了什麼', async t => {
  const p = await page(t, [{ remaining: 3, repeat: true, kind: 'exec', count: 3 }])
  await p.open()
  await p.press()
  assert.ok(p.has(COLLAB_TEXT.grantBefore('小美', '財務', 'exec', 3)))
})

function manage(answers) {
  const ids = [], room = { name: '財務小組', is_host: true, members: [{ key: ROW.member, display_label: '小美', member_kind: 'human' }] }
  const invoke = async (_, { action, body }) => {
    if (action === 'group_note_list') return { notes: [] }
    ids.push(body.client_id)
    const a = answers.shift()
    if (a instanceof Error) throw a
    return a
  }
  const flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => room, logOf: () => [] })
  flow.openManage('g1')
  const open = () => flow.openGrant({ ref: ROW.member, label: '小美' }, { partnerId: ROW.partner_id, name: '財務', ask: 0, exec: 2 })
  return { flow, ids, open, fill: o => Object.assign(flow.state.grant, o) }
}

test('#8149 成員與設定的補卡：斷線後重按送同一個編號，再開一次框是新的', async () => {
  const p = manage([new Error('group_card_grant 連線失敗：x'), { remaining: 5, repeat: true, kind: 'ask', count: 5 }, { remaining: 10 }])
  p.open(); p.fill({ count: '5' })
  await p.flow.submitGrant()
  assert.ok(p.flow.state.grant, '斷線時框留著')
  await p.flow.submitGrant()
  assert.equal(p.flow.state.note, '小美 對 財務 的詢問卡現在有 5 張。')
  p.open(); p.fill({ count: '5' })
  await p.flow.submitGrant()
  assert.match(p.ids[0], /^[0-9a-f-]{36}$/)
  assert.equal(p.ids[1], p.ids[0]); assert.notEqual(p.ids[2], p.ids[0])
})

test('#8149 成員與設定的補卡：斷線後改了種類、張數，或從加上換成直接改成，才重按：說剛才那次補好了，這次的沒有再補', async () => {
  for (const change of [{ kind: 'exec' }, { count: '3' }, { mode: 'set' }]) {
    const p = manage([new Error('group_card_grant 連線失敗：x'), { remaining: 7, repeat: true, kind: 'ask', count: 5 }])
    p.open(); p.fill({ count: '5' })
    await p.flow.submitGrant()
    p.fill(change)
    await p.flow.submitGrant()
    assert.equal(p.flow.state.note, '剛才那次其實已經補好了，小美 對 財務 的詢問卡那時是 7 張。這次改的沒有再補，要改請再按一次「補卡」。', JSON.stringify(change))
  }
})
