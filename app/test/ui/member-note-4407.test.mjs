import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { memberNotes } from '../../ui/lib/rooms/member-cards.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const ME = 'x:11111111-1111-1111-1111-111111111111'
const REF = 'x:22222222-2222-2222-2222-222222222222'
const OTHER = 'x:33333333-3333-3333-3333-333333333333'
const HOST = 'x:44444444-4444-4444-4444-444444444444'
const humans = [
  { key: HOST, label: '主持人', member_kind: 'human', role: 'owner' },
  { key: ME, label: '牧陽', member_kind: 'human', role: 'member', mine: true },
  { key: REF, label: '案主', member_kind: 'human', role: 'member' },
  { key: OTHER, label: '同事', member_kind: 'human', role: 'member' },
]
const room = members => ({ id: 'g1', name: '財務小組', is_host: false, members })
const NOTES = () => ({ notes: [
  { key: REF, name: '案主', invited_by_me: true, ai_note: '這位是會計師', cards: [] },
  { key: OTHER, name: '同事', invited_by_me: false, cards: [] },
  { key: HOST, name: '主持人', invited_by_me: false, cards: [] },
] })

function setup({ web = false, respond = {}, reactive, members = humans, notes = NOTES } = {}) {
  const calls = []
  let refreshed = 0, listed = 0
  const invoke = async (cmd, args) => {
    if (args.action === 'group_note_list') { listed++; return notes() }
    calls.push([cmd, args])
    const r = respond[args.action]
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(args.body) : r ?? { ok: true }
  }
  const flow = createGroupFlow({
    api: groups.createGroupApi(invoke), copy: async () => {}, openRoom() {}, reactive,
    refreshRooms: async () => { refreshed++ },
    getFriends: () => [], getRoom: id => (id === 'g1' ? room(members) : undefined), logOf: () => [], web,
  })
  return { flow, calls, refreshed: () => refreshed, listed: () => listed }
}
const row = (flow, ref) => flow.state.members.find(m => m.ref === ref)

test('#4407 身分備註跟卡片同一次讀：只留邀請人自己邀的那幾位，不另打後台', async () => {
  const t = setup()
  await t.flow.openManage('g1')
  assert.equal(t.listed(), 1)
  assert.deepEqual(t.calls, [])
  assert.deepEqual(t.flow.state.notes, { [REF]: { invitedByMe: true, aiNote: '這位是會計師' } })
  assert.deepEqual(memberNotes([{ key: REF, invited_by_me: true, ai_note: null }, { key: '~u:raw', invited_by_me: true }, { key: OTHER, invited_by_me: 'true' }, null]), { [REF]: { invitedByMe: true, aiNote: '' } })
})

test('#4407 只有邀請人看得到「改備註」：自己、主持人、別人邀的都沒有', async () => {
  const t = setup()
  await t.flow.openManage('g1')
  assert.deepEqual(t.flow.state.members.filter(m => t.flow.canEditNote(m)).map(m => m.label), ['案主'])
  assert.equal(t.flow.canEditNote({ ...row(t.flow, REF), mine: true }), false)
  assert.equal(t.flow.canEditNote({ ...row(t.flow, REF), ref: '~u:22222222-2222-2222-2222-222222222222' }), false, '沒有對外代號的列不給改')
  assert.equal(t.flow.canEditNote({ ...row(t.flow, REF), kind: 'ai' }), false)
})

test('#4407 改備註：先不要不打後台；儲存送對外代號與修剪過的備註，清空送空值，之後重讀並留一句結果', async () => {
  const t = setup()
  await t.flow.openManage('g1')
  t.flow.openNote(OTHER)
  assert.equal(t.flow.state.editingNote, '', '不是自己邀的打不開')
  t.flow.openNote(REF)
  assert.equal(t.flow.state.editingNote, REF)
  assert.equal(t.flow.state.noteDraft, '這位是會計師', '打開時帶入現在的備註')
  t.flow.cancelNote()
  assert.equal(t.flow.state.editingNote, '')
  await t.flow.saveNote(REF)
  assert.deepEqual(t.calls, [], '沒打開編輯不送')
  t.flow.openNote(REF)
  t.flow.state.noteDraft = '  案主的會計師 \n'
  await t.flow.saveNote(OTHER)
  assert.deepEqual(t.calls, [], '開的不是這一列不送')
  await t.flow.saveNote(REF)
  assert.deepEqual(t.calls, [['relay_group', { action: 'group_member_update', body: { room: 'g1', member: REF, ai_note: '案主的會計師' } }]])
  assert.equal(t.listed(), 2, '存完重讀一次')
  assert.equal(t.flow.state.editingNote, '')
  assert.equal(t.flow.state.note, '已更新案主的身分備註。')
  t.flow.openNote(REF)
  t.flow.state.noteDraft = '   '
  await t.flow.saveNote(REF)
  assert.deepEqual(t.calls[1], ['relay_group', { action: 'group_member_update', body: { room: 'g1', member: REF, ai_note: null } }])
})

test('#4407 改備註：超過 50 字不送；後台說不是邀請人時講白話', async () => {
  const t = setup({ respond: { group_member_update: new Error('HTTP 403 not_inviter') } })
  await t.flow.openManage('g1')
  t.flow.openNote(REF)
  t.flow.state.noteDraft = '案'.repeat(groups.AI_NOTE_MAX + 1)
  await t.flow.saveNote(REF)
  assert.deepEqual(t.calls, [])
  t.flow.state.noteDraft = '案'.repeat(groups.AI_NOTE_MAX)
  await t.flow.saveNote(REF)
  assert.equal(t.calls.length, 1)
  assert.equal(t.flow.state.error, '只有邀請這位的人可以改他的身分備註。')
  assert.equal(t.flow.state.editingNote, REF, '失敗時編輯框留著')
})

test('#4407 網頁上改不了：打不開也送不出', async () => {
  const t = setup({ web: true })
  await t.flow.openManage('g1')
  assert.equal(t.flow.isInviter(row(t.flow, REF)), true)
  assert.equal(t.flow.canEditNote(row(t.flow, REF)), false)
  t.flow.openNote(REF)
  assert.equal(t.flow.state.editingNote, '')
  t.flow.state.editingNote = REF; t.flow.state.noteDraft = '案主'
  await t.flow.saveNote(REF)
  assert.deepEqual(t.calls, [])
})

test('#4407 移出時後台說找不到：重抓名單、收起確認，錯誤照講', async () => {
  let now = { ...room(humans.filter(m => m.key !== HOST)), is_host: true }, refreshed = 0
  const flow = createGroupFlow({
    api: groups.createGroupApi(async (cmd, args) => { if (args.action === 'group_member_remove') throw new Error('HTTP 404 not_found'); return { notes: [] } }),
    copy: async () => {}, openRoom() {},
    refreshRooms: async () => { refreshed++; now = { ...now, members: now.members.filter(m => m.key !== OTHER) } },
    getFriends: () => [], getRoom: () => now, logOf: () => [],
  })
  await flow.openManage('g1')
  flow.askRemove(OTHER)
  await flow.removeMember(OTHER)
  assert.equal(refreshed, 1)
  assert.equal(flow.state.removing, '')
  assert.equal(flow.state.error, '找不到（可能已被移除）。')
  assert.deepEqual(flow.state.members.map(m => m.label), ['牧陽', '案主'])
})

test('#4407 畫面：只有自己邀的那列有「改備註」和現在的備註；按了在那一列下方出現編輯，先不要收起、儲存送出', async () => {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ reactive: Vue.reactive }); return { flow: t.flow } })
  try {
    await t.flow.openManage('g1'); for (let i = 0; i < 4; i++) await m.nextTick()
    const rows = () => [...m.document.body.querySelectorAll('.gs-members')[0].children]
    const withBtn = rows().filter(li => li.querySelector('button')).map(li => [li.querySelector('.gs-name').textContent, [...li.querySelectorAll('button')].map(b => b.textContent.trim())])
    assert.deepEqual(withBtn, [['案主', ['改備註']]])
    const caseRow = rows().find(li => li.querySelector('.gs-name')?.textContent === '案主')
    assert.equal(caseRow.querySelector('.gs-sub').textContent.trim(), '身分備註：這位是會計師')
    for (const li of rows().filter(li => li !== caseRow)) assertNoEl(li, '.gs-sub', '別人那列不顯示備註')
    await m.trigger(caseRow.querySelector('button'), 'click')
    let next = rows()[rows().indexOf(caseRow) + 1]
    const input = next.querySelector('input')
    assert.ok(input, '編輯出現在那一列正下方')
    assert.equal(input.value, '這位是會計師')
    assert.equal(next.querySelector('.asn-note').textContent.trim(), groups.AI_NOTE_HINT)
    assert.equal(caseRow.querySelector('button').disabled, true, '編輯中按鈕變灰')
    const [no] = next.querySelectorAll('.asn-actions button')
    assert.equal(no.textContent.trim(), '先不要')
    await m.trigger(no, 'click')
    assertNoEl(m.document.body, '.gs-members input', '按先不要收起')
    assert.deepEqual(t.calls, [])
    await m.trigger(caseRow.querySelector('button'), 'click')
    next = rows()[rows().indexOf(caseRow) + 1]
    const box = next.querySelector('input')
    box.value = '案'.repeat(groups.AI_NOTE_MAX + 1); box.dispatchEvent(new m.window.Event('input')); await m.nextTick()
    next = rows()[rows().indexOf(caseRow) + 1]
    assert.equal(next.querySelector('.asn-why').textContent.trim(), groups.AI_NOTE_TOO_LONG)
    const save = next.querySelectorAll('.asn-actions button')[1]
    assert.equal(save.textContent.trim(), '儲存')
    assert.equal(save.disabled, true, '太長時儲存變灰')
    box.value = '新的備註'; box.dispatchEvent(new m.window.Event('input')); await m.nextTick()
    await m.trigger(rows()[rows().indexOf(caseRow) + 1].querySelectorAll('.asn-actions button')[1], 'click')
    assert.deepEqual(t.calls.map(([, a]) => a), [{ action: 'group_member_update', body: { room: 'g1', member: REF, ai_note: '新的備註' } }])
  } finally { m.unmount() }
})

test('#4407 畫面：網頁上「改備註」變灰，底下一行寫「請在手機或電腦上操作」', async () => {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ web: true, reactive: Vue.reactive }); return { flow: t.flow } })
  try {
    await t.flow.openManage('g1'); for (let i = 0; i < 4; i++) await m.nextTick()
    const btn = [...m.document.body.querySelectorAll('.gs-members button')]
    assert.deepEqual(btn.map(b => b.textContent.trim()), ['改備註'])
    assert.equal(btn[0].disabled, true)
    const why = m.document.getElementById(btn[0].getAttribute('aria-describedby'))
    assert.equal(why?.textContent.trim(), '請在手機或電腦上操作')
    assert.match(why.className, /asn-why/)
    await m.trigger(btn[0], 'click')
    assertNoEl(m.document.body, '.gs-members input', '網頁上按不開')
    assert.deepEqual(t.calls, [])
  } finally { m.unmount() }
})
