import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { composeReply, replyTarget } from '../../ui/lib/chat/reply-quote.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const G = 'g0123456789ab', ME = '~u:me', X = 'x:00000000-0000-4000-8000-00000000000'
const PID = n => `p_${String(n).repeat(20)}`
const me = { key: ME, label: '小明', display_label: '小明', member_kind: 'human', mine: true }
const ai = (n, label) => ({ key: `${X}${n}`, name: label.split('（')[0], label, display_label: label, member_kind: 'ai' })
const own = (agent, pid, device = '工作機') => ({ key: `W~${agent}`, name: agent, label: `${agent}（小明）`, display_label: `${agent}（${device}）`, member_kind: 'ai', mine: true, partner_id: pid })
const said = (seq, m, over = {}) => ({ seq, body: `第 ${seq} 則`, from: m.key, from_name: m.name, from_label: m.label, from_display_label: m.display_label, from_kind: m.member_kind, relation: m.key === ME ? 'mine' : m.mine ? 'mine_ai' : 'other', at: '2026-12-24T00:00:00Z', ...over })

async function room(members, messages) {
  const back = { members, messages }
  const hub = createRoomHub({
    invoke: null, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'W', windowName: '網頁',
    roomApi: {
      rooms: async () => ({ rooms: [{ id: G, name: '客戶群', last_seq: back.messages.at(-1).seq, mine: [{ member: ME, unread: 0 }], members: back.members }] }),
      read: async q => ({ messages: back.messages.filter(m => m.seq > q.since), last_seq: back.messages.at(-1).seq }),
    },
  })
  await hub.open(G)
  const friend = () => roomPseudoFriend(hub.rowOf(G))
  return {
    hub, back, friend, log: () => hub.view(G),
    to: async (next, more = []) => { back.members = next; back.messages = [...back.messages, ...more]; await hub.refresh(); await hub.read(G) },
    sends: i => composeReply(replyTarget(hub.view(G)[i], { friend: friend(), meName: '小明', index: i }), '請再算一次'),
  }
}

test('#8711 別人的 AI 改名：舊的那幾則、引用、叫醒順序都換成現在的名字，回覆舊的一則點得到那位', async () => {
  const was = ai(1, '財務（阿華）'), now = ai(1, '會計（阿華）'), other = ai(2, '報表（小寶）')
  const wake_info = [{ key: was.key, label: was.label, rank: 1, hold: false }, { key: other.key, label: other.label, rank: 2, hold: false }]
  const r = await room([me, was, other], [said(1, was), said(2, me, { wake_info, reply_to: { seq: 1, from: was.key, from_kind: 'ai', from_label: was.label, from_display_label: was.label, excerpt: '第 1 則' } })])
  assert.equal(r.sends(0), '↩ 回覆 財務（阿華）：第 1 則\n@財務（阿華） 請再算一次')
  await r.to([me, now, other])
  assert.deepEqual(r.log().map(m => m.who), ['會計（阿華）', ''], '沒有新訊息也換')
  await r.to([me, now, other], [said(3, now)])
  assert.deepEqual(r.log().map(m => m.who), ['會計（阿華）', '', '會計（阿華）'])
  assert.equal(r.log()[1].reply.author, '會計（阿華）')
  assert.deepEqual(r.log()[1].wake.map(w => w.label), ['會計（阿華）', '報表（小寶）'])
  assert.equal(r.sends(0), '↩ 回覆 會計（阿華）：第 1 則\n@會計（阿華） 請再算一次')
  assert.ok(r.log()[0] === r.log()[0], '同一則每次拿到同一份，選單和捲動才認得')
  assert.doesNotMatch(JSON.stringify(r.log()[1].reply), /x:/)
})

test('#8711 離開的人留著原本的名字、回覆不點名；別人後來用了同一個名字也不會被點到', async () => {
  const gone = ai(1, '財務（阿華）'), heir = ai(2, '報表（阿華）')
  const r = await room([me, gone, heir], [said(1, gone), said(2, heir)])
  await r.to([me, heir])
  assert.deepEqual([r.log()[0].who, r.sends(0)], ['財務（阿華）', '↩ 回覆 財務（阿華）：第 1 則\n請再算一次'])
  await r.to([me, ai(2, '財務（阿華）')])
  assert.equal(r.sends(0), '↩ 回覆 財務（阿華）：第 1 則\n請再算一次')
  assert.equal(r.sends(1), '↩ 回覆 財務（阿華）：第 2 則\n@財務（阿華） 請再算一次')
  await r.to([me, gone, heir])
  assert.equal(r.sends(0), '↩ 回覆 財務（阿華）：第 1 則\n@財務（阿華） 請再算一次', '回來了就點得到')
})

test('#8711 兩位同名：各自照後台編的號；其中一位改名，另一位不受影響', async () => {
  const one = ai(1, '財務（阿華）'), two = ai(2, '財務#2（阿華）')
  const r = await room([me, one, two], [said(1, one), said(2, two)])
  await r.to([me, ai(1, '會計（阿華）'), two])
  assert.deepEqual(r.log().map(m => m.who), ['會計（阿華）', '財務#2（阿華）'])
  assert.deepEqual([r.sends(0).split('\n')[1], r.sends(1).split('\n')[1]], ['@會計（阿華） 請再算一次', '@財務#2（阿華） 請再算一次'])
})

test('#8711 自己的夥伴：設備改名、夥伴改名、兩位互換名字，舊的那幾則都跟著對的那一位', async () => {
  const a = own('財務', PID(1)), b = own('報表', PID(2))
  const r = await room([me, a, b], [said(1, a), said(2, b)])
  await r.to([me, own('財務', PID(1), '家用機'), b])
  assert.deepEqual([r.log()[0].who, r.sends(0).split('\n')[1]], ['財務（家用機）', '@財務（家用機） 請再算一次'])
  await r.to([me, own('會計', PID(1)), b])
  assert.deepEqual([r.log()[0].who, r.log()[0].fk, r.sends(0).split('\n')[1]], ['會計（工作機）', 'W~會計', '@會計（工作機） 請再算一次'])
  await r.to([me, own('報表', PID(1)), own('財務', PID(2))])
  assert.deepEqual(r.log().map(m => [m.who, m.fk]), [['報表（工作機）', 'W~報表'], ['財務（工作機）', 'W~財務']])
  await r.to([me, own('財務', PID(2))])
  assert.deepEqual([r.log()[0].who, r.sends(0).split('\n').length, r.sends(0).includes('@')], ['財務（工作機）', 2, false], '離開之後，接手舊名字的不算他')
})

async function pane(t, r) {
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: r.friend(), log: r.log(), me: { nick: '小明', status: 'online' }, noBar: true, active: true })))
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, info: console.info }
  URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {}; console.info = () => {}
  const calls = () => m.emitted('attach')
  t.after(() => { for (const c of calls()) c[2]({ ok: true }); m.unmount(); URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; console.info = saved.info })
  const settle = async () => { for (let i = 0; i < 8; i++) await m.nextTick() }
  await settle()
  const vm = m.container._vnode.component.subTree.component.proxy
  const menu = async () => { await m.trigger(m.find('.msg[data-i="0"] .m-body'), 'contextmenu'); await new Promise(f => setTimeout(f, 5)) }
  const pick = async key => { await m.trigger(m.find(`.msg-menu-item[data-key="${key}"]`), 'click'); await settle() }
  const rename = async next => { await r.to(next); props.friend = r.friend(); props.log = r.log(); await settle() }
  const say = async text => { vm.draft = text; vm.send(); await settle(); return m.emitted('send').at(-1)[0] }
  return { m, vm, calls, menu, pick, rename, say, settle }
}
const WAS = ai(1, '財務（阿華）'), NOW = ai(1, '會計（阿華）'), THIRD = ai(2, '報表（小寶）')

test('#8711 按了回覆還沒送、對方改名：回覆列換成新名字，送出去點得到', async t => {
  const w = await pane(t, await room([me, WAS], [said(1, WAS)]))
  await w.menu(); await w.pick('reply')
  assert.match(w.m.find('.reply-bar').textContent, /回覆 財務（阿華）/)
  await w.rename([me, NOW])
  assert.match(w.m.find('.reply-bar').textContent, /回覆 會計（阿華）/)
  assert.equal(await w.say('請再算一次'), '↩ 回覆 會計（阿華）：第 1 則\n@會計（阿華） 請再算一次')
  assertNoEl(w.m, '.reply-bar')
})

test('#8711 右鍵選單開著時對方改名，再按回覆；標記別人時改名，不會多點原作者', async t => {
  const w = await pane(t, await room([me, WAS, THIRD], [said(1, WAS)]))
  await w.menu(); await w.rename([me, NOW, THIRD]); await w.pick('reply')
  assert.equal(await w.say('收到'), '↩ 回覆 會計（阿華）：第 1 則\n@會計（阿華） 收到')
  await w.menu(); w.vm.menuTag('報表（小寶）'); await w.settle()
  await w.rename([me, WAS, THIRD])
  assert.equal(await w.say('@報表（小寶） 你看'), '↩ 回覆 財務（阿華）：第 1 則\n@報表（小寶） 你看')
})

test('#8711 回覆附檔案沒傳出去、對方改名後重送：用新名字，傳好後回覆列收掉', async t => {
  const w = await pane(t, await room([me, WAS], [said(1, WAS)]))
  await w.menu(); await w.pick('reply')
  w.vm.draft = '用這份'
  const input = w.m.find('input[type="file"][multiple]')
  Object.defineProperty(input, 'files', { value: [new File(['abc'], '說明.txt', { type: 'text/plain' })], configurable: true })
  await w.m.trigger(input, 'change')
  await waitFor(() => w.calls().length === 1, { what: '第一次送' })
  assert.equal(w.calls()[0][1], '↩ 回覆 財務（阿華）：第 1 則\n@財務（阿華） 用這份')
  w.calls()[0][2]({ ok: false, error: '網路不穩' })
  await waitFor(() => w.m.findAll('.pend-att[data-state="fail"]').length === 1 && w.vm.draft === '用這份', { what: '沒傳出去' })
  await w.rename([me, NOW])
  await w.m.trigger(w.m.find('.pend-att [data-act="retry"]'), 'click')
  await waitFor(() => w.calls().length === 2, { what: '重送' })
  assert.equal(w.calls()[1][1], '↩ 回覆 會計（阿華）：第 1 則\n@會計（阿華） 用這份')
  await w.settle()
  assertNoEl(w.m, '.reply-bar')
})
