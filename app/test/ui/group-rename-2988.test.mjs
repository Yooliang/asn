import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const ME = { key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }

function setup({ host = true, respond = {}, reactive } = {}) {
  const calls = []
  const ref = { room: { id: 'g1', name: '財務小組', is_host: host, members: [ME] } }
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    const r = respond[args.action]
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(args.body, ref) : r ?? {}
  }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
    getFriends: () => [], getRoom: id => (id === ref.room.id ? ref.room : undefined), logOf: () => [], reactive,
  })
  return { flow, calls, ref }
}
const renamed = (body, ref) => { ref.room = { ...ref.room, name: body.name }; return { ok: true, name: body.name } }
function mountSheet(options) {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ ...options, reactive: Vue.reactive }); t.flow.openManage('g1'); return { flow: t.flow } })
  return { m, ...t }
}
const renameButton = m => m.findAll('button').find(b => b.textContent.trim() === '改名')
const settle = async m => { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
const nameBox = m => m.find('.gs-field .gs-input')

test('#2988 建立者改名：送出修掉頭尾空白的新名字，成功後標題與欄位都是新名字', async () => {
  const t = mountSheet({ respond: { group_rename: renamed } })
  try {
    const input = nameBox(t.m)
    assert.equal(input.value, '財務小組')
    assert.ok(renameButton(t.m).disabled, '名字沒改時按不下去')
    await t.m.trigger(input, 'input', { value: '  會計小組  ' })
    assert.ok(!renameButton(t.m).disabled)
    await t.m.trigger(renameButton(t.m), 'click')
    await settle(t.m)
    assert.deepEqual(t.calls, [['relay_group', { action: 'group_rename', body: { room: 'g1', name: '會計小組' } }]])
    assert.equal(t.m.find('.gs-title').textContent.trim(), '會計小組：成員與設定')
    assert.equal(nameBox(t.m).value, '會計小組')
    assert.ok(renameButton(t.m).disabled)
  } finally { t.m.unmount() }
})

test('#2988 改名鈕是共用按鈕；清空名字不能送', async () => {
  const t = mountSheet({})
  try {
    assert.ok(renameButton(t.m).classList.contains('asn-btn'))
    assert.equal(renameButton(t.m).getAttribute('title'), '先把名稱改成別的（不能空白）')
    await t.m.trigger(nameBox(t.m), 'input', { value: '   ' })
    assert.ok(renameButton(t.m).disabled)
    await t.flow.rename()
    assert.deepEqual(t.calls, [])
  } finally { t.m.unmount() }
})

test('#2988 不是建立者：看不到改名欄位與按鈕，直接呼叫也不打後台', async () => {
  const t = mountSheet({ host: false })
  try {
    assert.ok(!nameBox(t.m))
    assert.ok(!renameButton(t.m))
    t.flow.state.newName = '偷改'
    await t.flow.rename()
    assert.deepEqual(t.calls, [])
  } finally { t.m.unmount() }
})

test('#2988 後台拒絕：白話說原因，對話框不關，欄位保留打好的字', async () => {
  const t = mountSheet({ respond: { group_rename: new Error('group_rename HTTP 403 not_host') } })
  try {
    await t.m.trigger(nameBox(t.m), 'input', { value: '會計小組' })
    await t.m.trigger(renameButton(t.m), 'click')
    await settle(t.m)
    assert.equal(t.m.find('.gs-err').textContent.trim(), '只有建立群組的人可以改名。')
    assert.equal(t.flow.state.view, 'manage')
    assert.equal(nameBox(t.m).value, '會計小組')
  } finally { t.m.unmount() }
})
