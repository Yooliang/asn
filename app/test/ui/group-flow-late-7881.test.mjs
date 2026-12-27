import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const member = (key, over = {}) => ({ key, name: key, mine: true, human: false, ...over })
const room = (id, over = {}) => ({ id, name: id, is_host: true, members: [member('T~財務')], ...over })
const invite = id => ({ type: 'room', roomId: id })

function setup() {
  const waiting = [], opened = [], done = []
  let refreshed = 0, onRefresh = null
  const slow = name => (...args) => new Promise((ok, no) => waiting.push({ name, ok: v => { done.push([name, ...args]); ok(v) }, no }))
  const rooms = { 甲: room('甲'), 乙: room('乙') }
  const flow = createGroupFlow({
    api: {
      cardDefaults: async () => ({}), create: slow('create'), inviteCreate: slow('inviteCreate'), inviteRevoke: slow('inviteRevoke'), invitePreview: slow('invitePreview'),
      inviteAccept: slow('inviteAccept'), rename: slow('rename'), aiAdd: slow('aiAdd'), aiRemove: slow('aiRemove'), allowOthers: slow('allowOthers'), leave: slow('leave'), removeMember: slow('removeMember'),
      cardGrant: slow('cardGrant'), noteList: async () => ({}),
    },
    copy: slow('copy'), openRoom: id => opened.push(id), refreshRooms: async () => { refreshed++; onRefresh?.() }, getFriends: () => [], getRoom: id => rooms[id], logOf: () => [],
  })
  const answer = async v => { const w = waiting.shift(); if (v instanceof Error) w.no(v); else w.ok(v); await settle() }
  return { flow, s: flow.state, opened, done, rooms, answer, refreshed: () => refreshed, atRefresh: fn => { onRefresh = fn } }
}
const shot = s => JSON.parse(JSON.stringify(s))
const openAgreed = async (t, id) => { await t.flow.openInvite(invite(id)); t.s.consent = true }
async function other(t) {
  t.flow.close()
  await openAgreed(t, '乙')
  return shot(t.s)
}

test('#7881 甲的邀請連結晚回來：不跑進乙的邀請視窗', async () => {
  const t = setup()
  await openAgreed(t, '甲')
  void t.flow.confirmInvite()
  const now = await other(t)
  await t.answer({ id: 'i1', code: 'AbCdEf0123456789_-xyz' })
  assert.deepEqual(shot(t.s), now)
  void t.flow.confirmInvite()
  await t.answer({ id: 'i2', code: 'BbCdEf0123456789_-xyz' })
  assert.deepEqual([t.s.step, t.s.link.id, t.s.busy], ['link', 'i2', false])
})

test('#7881 建立、加入、退出晚成功：清單照樣重抓，不關後來的視窗、不跳走', async () => {
  for (const start of [
    async t => { t.flow.openCreate(); t.s.name = '新群'; t.s.picks = ['T~財務']; void t.flow.submitCreate(); return { id: '新群' } },
    async t => { void t.flow.openJoin('AbCdEf0123456789_-xyz'); await t.answer({ room_name: '甲' }); void t.flow.acceptInvite(); return { room_id: '甲' } },
    async t => { void t.flow.openJoin('AbCdEf0123456789_-xyz'); return { joined: true, room_id: '甲' } },
    async t => { t.flow.openManage('甲'); void t.flow.leave(); return {} },
  ]) {
    const t = setup(), reply = await start(t), now = await other(t), before = t.refreshed()
    await t.answer(reply)
    assert.deepEqual(shot(t.s), now)
    assert.deepEqual(t.opened, [])
    if (!reply.joined) assert.equal(t.refreshed(), before + 1)
  }
})

test('#7881 已經在群組裡：重抓清單的時候關掉視窗，就不跳進群組', async () => {
  const t = setup()
  void t.flow.openJoin('AbCdEf0123456789_-xyz')
  t.atRefresh(() => { t.flow.close(); void t.flow.openInvite(invite('乙')) })
  await t.answer({ joined: true, room_id: '甲' })
  assert.deepEqual([t.opened, t.s.view, t.s.target.roomId], [[], 'invite', '乙'])
})

test('#7881 甲的張數被後台退回：說明不寫在乙的邀請視窗', async () => {
  const t = setup()
  await openAgreed(t, '甲')
  t.s.askCards = 3
  void t.flow.confirmInvite()
  const now = await other(t)
  await t.answer(new Error('HTTP 400 bad_request'))
  assert.deepEqual(shot(t.s), now)
})

test('#7881 先查甲再查乙：甲的內容晚回來不蓋掉乙，加入的是乙', async () => {
  const t = setup()
  void t.flow.openJoin('AbCdEf0123456789_-xyz')
  t.flow.close()
  void t.flow.openJoin('BbCdEf0123456789_-xyz')
  await t.answer({ room_name: '甲' })
  assert.deepEqual([t.s.step, t.s.busy], ['input', true])
  await t.answer({ room_name: '乙' })
  assert.deepEqual([t.s.step, t.s.code], ['preview', 'BbCdEf0123456789_-xyz'])
})

test('#7881 撤銷、改名、帶進來、移出、開關晚回來（成功或失敗）：後來的視窗一個字都不變', async () => {
  const starts = {
    撤銷: async t => { await openAgreed(t, '甲'); void t.flow.confirmInvite(); await t.answer({ id: 'i1', code: 'AbCdEf0123456789_-xyz' }); void t.flow.revokeInvite() },
    改名: t => { t.flow.openManage('甲'); t.s.newName = '改了'; void t.flow.rename() },
    帶進來: t => { t.flow.openManage('甲'); void t.flow.addAi('T~報表') },
    移出夥伴: t => { t.flow.openManage('甲'); void t.flow.removeAi('T~財務') },
    開關: t => { t.flow.openManage('甲'); void t.flow.setAllow('T~財務', false) },
    移出人: t => { t.flow.openManage('甲'); t.s.members = [{ kind: 'human', ref: 'x:1', label: '王' }]; t.flow.askRemove('x:1'); void t.flow.removeMember('x:1') },
    補卡: t => { t.flow.openManage('甲'); t.flow.openGrant({ ref: 'x:1', label: '王' }, { partnerId: 'p_00000000000000000001', name: '財務', ask: 0, exec: 0 }); t.s.grant.count = 3; void t.flow.submitGrant() },
  }
  for (const [name, start] of Object.entries(starts)) {
    for (const reply of [{}, new Error('HTTP 409 room_limit'), new Error('HTTP 400 bad_request')]) {
      const t = setup()
      await start(t)
      t.flow.close()
      t.flow.openManage('乙')
      Object.assign(t.s, { newName: '打到一半', removing: 'x:2' })
      const now = shot(t.s)
      t.rooms.乙 = room('乙', { name: '乙的新名字' })
      await t.answer(reply)
      assert.deepEqual(shot(t.s), now, name)
    }
  }
})

test('#8381 複製晚完成（成功或失敗）：提示不寫在後來的視窗；沒換視窗照舊', async () => {
  for (const reply of [undefined, new Error('NotAllowedError')]) {
    const t = setup()
    const linked = async room => { await openAgreed(t, room); void t.flow.confirmInvite(); await t.answer({ id: 'i1', code: 'AbCdEf0123456789_-xyz' }); void t.flow.copyLink() }
    await linked('甲')
    const now = await other(t)
    await t.answer(reply)
    assert.deepEqual(shot(t.s), now)
    await linked('甲')
    await t.answer(reply)
    assert.deepEqual([t.s.copied, t.s.note !== ''], reply ? ['', true] : ['asn', false])
  }
})
