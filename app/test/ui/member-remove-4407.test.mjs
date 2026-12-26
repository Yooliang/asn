import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import fs from 'node:fs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const ME = 'x:11111111-1111-1111-1111-111111111111'
const REF = 'x:22222222-2222-2222-2222-222222222222'
const OTHER = 'x:33333333-3333-3333-3333-333333333333'
const humans = [
  { key: ME, label: '牧陽', member_kind: 'human', role: 'owner', mine: true },
  { key: REF, label: '案主', member_kind: 'human', role: 'member' },
  { key: OTHER, label: '同事', member_kind: 'human', role: 'member' },
]
const room = (host = true, members = humans) => ({ id: 'g1', name: '財務小組', is_host: host, members })

function setup({ host = true, web = false, respond = {}, members = humans, reactive } = {}) {
  const calls = []
  const rooms = { v: room(host, members) }
  let refreshed = 0
  const invoke = async (cmd, args) => {
    if (args.action !== 'group_note_list') calls.push([cmd, args])
    const r = respond[args.action]
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(args.body) : r ?? { ok: true }
  }
  const flow = createGroupFlow({
    api: groups.createGroupApi(invoke), copy: async () => {}, openRoom() {}, reactive,
    refreshRooms: async () => { refreshed++; rooms.v = room(host, rooms.v.members.filter(m => !calls.some(([, a]) => a.action === 'group_member_remove' && a.body.member === m.key))) },
    getFriends: () => [], getRoom: id => (id === 'g1' ? rooms.v : undefined), logOf: () => [], web,
  })
  return { flow, calls, refreshed: () => refreshed }
}
const row = (flow, ref) => flow.state.members.find(m => m.ref === ref)

test('#4407 只有主持人看得到別人那列的「移出」：自己、主持人那列、不是主持人都沒有', () => {
  const t = setup()
  t.flow.openManage('g1')
  assert.deepEqual(t.flow.state.members.filter(m => t.flow.canRemove(m)).map(m => m.label), ['案主', '同事'])
  assert.equal(t.flow.canRemove(row(t.flow, ME)), false, '自己那列也帶對外代號，照樣沒有移出')
  assert.equal(t.flow.canRemove({ ...row(t.flow, REF), host: true }), false, '主持人那列沒有移出')
  assert.equal(t.flow.canRemove({ ...row(t.flow, REF), mine: true }), false, '自己那列沒有移出')
  const guest = setup({ host: false })
  guest.flow.openManage('g1')
  assert.equal(guest.flow.state.members.some(m => guest.flow.canRemove(m)), false)
  const odd = setup({ members: [...humans, { key: '~u:raw', label: '原文鍵', member_kind: 'human', role: 'member' }] })
  odd.flow.openManage('g1')
  assert.equal(odd.flow.canRemove(row(odd.flow, '~u:raw')), false, '沒有對外代號的列不給移出，免得把成員鍵原文送出去')
})

test('#4407 移出要先在那一列下方確認：先不要不打後台，確認後送對外代號、重抓名單、留一句結果', async () => {
  const t = setup()
  t.flow.openManage('g1')
  t.flow.askRemove(REF)
  assert.equal(t.flow.state.removing, REF)
  t.flow.cancelRemove()
  assert.equal(t.flow.state.removing, '')
  await t.flow.removeMember(REF)
  assert.equal(t.calls.length, 0, '沒有先確認不送')
  t.flow.askRemove(REF)
  await t.flow.removeMember(OTHER)
  assert.equal(t.calls.length, 0, '確認的不是這一列不送')
  await t.flow.removeMember(REF)
  assert.deepEqual(t.calls, [['relay_group', { action: 'group_member_remove', body: { room: 'g1', member: REF } }]])
  assert.equal(t.refreshed(), 1)
  assert.equal(t.flow.state.removing, '')
  assert.deepEqual(t.flow.state.members.map(m => m.label), ['牧陽', '同事'])
  assert.equal(t.flow.state.note, '已把案主移出群組。')
})

test('#4407 後台拒絕時講白話、不重抓；網頁上按不了也送不出', async () => {
  const t = setup({ respond: { group_member_remove: new Error('HTTP 403 not_host_remove') } })
  t.flow.openManage('g1')
  t.flow.askRemove(REF)
  await t.flow.removeMember(REF)
  assert.equal(t.flow.state.error, '只有主持人可以把人移出群組。')
  assert.equal(t.refreshed(), 0)
  const w = setup({ web: true })
  w.flow.openManage('g1')
  assert.equal(w.flow.web, true)
  w.flow.askRemove(REF)
  assert.equal(w.flow.state.removing, '')
  w.flow.state.removing = REF
  await w.flow.removeMember(REF)
  assert.equal(w.calls.length, 0)
})

test('#4407 畫面：別人那列有危險色「移出」，按了在那一列下方出現確認，確認後送出', async () => {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ reactive: Vue.reactive }); return { flow: t.flow } })
  try {
    t.flow.openManage('g1'); await m.nextTick()
    const rows = () => [...m.document.body.querySelectorAll('.gs-members')[0].children]
    const btns = rows().filter(li => li.querySelector('.asn-btn, button')).map(li => [li.querySelector('.gs-name').textContent, li.querySelector('button').textContent.trim()])
    assert.deepEqual(btns, [['案主', '移出'], ['同事', '移出']])
    const caseRow = rows().find(li => li.querySelector('.gs-name')?.textContent === '案主')
    assert.match(caseRow.querySelector('button').className, /danger/)
    await m.trigger(caseRow.querySelector('button'), 'click')
    let next = rows()[rows().indexOf(caseRow) + 1]
    assert.ok(next.querySelector('.asn-confirm'), '確認出現在那一列正下方')
    assert.equal(next.querySelector('.asn-confirm-text').textContent.trim(), groups.MEMBER_REMOVE_TEXT.confirm('案主'))
    const [no] = next.querySelectorAll('.asn-confirm button')
    assert.equal(no.textContent.trim(), '先不要')
    await m.trigger(no, 'click')
    assertNoEl(m.document.body, '.asn-confirm', '按先不要確認框收起')
    assert.equal(t.calls.length, 0, '按先不要不打後台')
    await m.trigger(caseRow.querySelector('button'), 'click')
    next = rows()[rows().indexOf(caseRow) + 1]
    const yes = next.querySelectorAll('.asn-confirm button')[1]
    await m.trigger(yes, 'click')
    assert.deepEqual(t.calls.map(([, a]) => a.action), ['group_member_remove'])
  } finally { m.unmount() }
})

test('#4407 畫面：網頁上「移出」變灰，底下一行寫「請在手機或電腦上操作」', async () => {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ web: true, reactive: Vue.reactive }); return { flow: t.flow } })
  try {
    t.flow.openManage('g1'); await m.nextTick()
    const list = m.document.body.querySelectorAll('.gs-members')[0]
    const btn = [...list.querySelectorAll('button')]
    assert.equal(btn.length, 2)
    for (const b of btn) {
      assert.equal(b.disabled, true)
      const why = m.document.getElementById(b.getAttribute('aria-describedby'))
      assert.equal(why?.textContent.trim(), '請在手機或電腦上操作')
      assert.match(why.className, /asn-why/)
    }
  } finally { m.unmount() }
})

test('名字用表情開頭：成員前面的圓圈放第一個字，不會變成方塊；網頁上那句原因只寫一次', async () => {
  let t
  const members = humans.map(m => (m.key === REF ? { ...m, label: '🐱小咪' } : m))
  const m = mountComponent(GroupSheet, Vue => { t = setup({ web: true, reactive: Vue.reactive, members }); return { flow: t.flow } })
  try {
    t.flow.openManage('g1'); await m.nextTick()
    const list = m.document.body.querySelectorAll('.gs-members')[0]
    const row = [...list.children].find(li => li.querySelector('.gs-name')?.textContent === '🐱小咪')
    assert.equal(row?.querySelector('.gs-av').textContent, '小')
    assert.equal(list.querySelectorAll('.asn-why').length, 1)
    assert.ok(list.children[list.children.length - 1].querySelector('.asn-why'), '寫在名單最後一行')
  } finally { m.unmount() }
})

test('#4407 真的頁面建立群組流程時把「是不是網頁」傳進去，網頁上的移出才會變灰', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  const call = src.slice(src.indexOf('export const groupFlow = createGroupFlow({'), src.indexOf('})', src.indexOf('export const groupFlow = createGroupFlow({')))
  assert.match(call, /\n  web: isWeb,\n/)
  assert.match(src, /^import \{[^}]*\bisWeb\b[^}]*\} from '\.\.\/\.\.\/shells\/current-shell\.mjs'$/m)
})
