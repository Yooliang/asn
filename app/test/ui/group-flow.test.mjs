import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi, INVITE_SPENT } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const CODE = 'AbCdEf0123456789_-xyz'
const F = (node, agent, over = {}) => ({ id: `${node}/${agent}`, node, agent, nick: agent, status: 'online', device: '工作機', ...over })

function setup({ rooms = [], friends = [F('T', '財務'), F('T', '報表')], respond = {}, log = [] } = {}) {
  const calls = [], opened = [], copied = []
  let refreshed = 0
  const roomsRef = { v: rooms }
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd !== 'relay_group') throw new Error(`unexpected ${cmd}`)
    const r = respond[args.action]
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(args.body) : r ?? {}
  }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async t => { copied.push(t) }, openRoom: id => opened.push(id),
    refreshRooms: async () => { refreshed++ }, getFriends: () => friends, getRoom: id => roomsRef.v.find(r => r.id === id), logOf: () => log,
  })
  return { flow, calls, opened, copied, roomsRef, refreshed: () => refreshed }
}

test('建立群組：勾選自己的夥伴、送出後重抓列表並直接開啟新群組', async () => {
  const t = setup({ respond: { group_create: { id: 'g9', name: '財務小組' } } })
  t.flow.openCreate()
  assert.equal(t.flow.state.view, 'create'); assert.deepEqual(t.flow.state.choices.map(c => c.label), ['財務', '報表'])
  t.flow.state.name = '  '; await t.flow.submitCreate()
  assert.match(t.flow.state.error, /名字/); assert.equal(t.calls.length, 0, '名稱不對不打後台')
  t.flow.state.name = '財務小組'; t.flow.togglePick('T~財務'); t.flow.togglePick('T~報表'); t.flow.togglePick('T~報表')
  const id = t.flow.state.newId
  await t.flow.submitCreate()
  assert.deepEqual(t.calls, [['relay_group', { action: 'group_create', body: { name: '財務小組', ai: ['T~財務'], id } }]])
  assert.deepEqual(t.opened, ['g9']); assert.equal(t.refreshed(), 1); assert.equal(t.flow.state.view, '', '建好就關掉對話框')
})

test('建立群組失敗：顯示中文，對話框不關', async () => {
  const t = setup({ respond: { group_create: new Error('group_create HTTP 409 room_limit') } })
  t.flow.openCreate(); t.flow.state.name = 'x'
  await t.flow.submitCreate()
  assert.match(t.flow.state.error, /上限/); assert.equal(t.flow.state.view, 'create'); assert.equal(t.flow.state.busy, false)
})

test('邀請（一對一）：先預覽「對方會看到這些內容」並確認，才產生連結；可複製、可撤銷', async () => {
  const log = Array.from({ length: 60 }, (_, i) => ({ k: i % 2 ? 'them' : 'me', who: '財務', text: `第 ${i} 句`, t: i }))
  const t = setup({ log, respond: { group_invite_create: { id: 'inv1', kind: 'conversation', expires_at: '2026-10-24T10:00:00Z', code: CODE, link: `https://asnmessenger.web.app/i/${CODE}` }, group_invite_revoke: { ok: true } } })
  await t.flow.openInvite({ type: 'friend', friend: F('T', '財務') })
  const s = t.flow.state
  assert.equal(s.step, 'confirm'); assert.equal(s.seed, 40); assert.equal(s.preview.length, 40); assert.equal(s.lead, ''); assert.equal(s.preview.at(-1).text, '第 59 句')
  assert.deepEqual(t.calls.map(c => c[1].action), ['group_card_empty_list'], '確認前只讀預設張數，不建立邀請')
  t.flow.setSeed(5); assert.equal(s.preview.length, 5); t.flow.setSeed(999); assert.equal(s.seed, 50); assert.equal(s.preview.length, 50); t.flow.setSeed(0); assert.equal(s.preview.length, 0)
  t.flow.setSeed(10)
  s.consent = true
  await t.flow.confirmInvite()
  assert.deepEqual(t.calls[1], ['relay_group', { action: 'group_invite_create', body: { kind: 'conversation', node: 'T', agent: '財務', seed: 10, consent: true } }])
  assert.equal(s.step, 'link'); assert.equal(s.link.link, `https://asnmessenger.web.app/i/${CODE}`); assert.match(s.link.note, /一次性.*24 小時/)
  await t.flow.copyLink(); assert.deepEqual(t.copied, [s.link.link]); assert.equal(s.copied, 'asn')
  await t.flow.revokeInvite()
  assert.deepEqual(t.calls.at(-1), ['relay_group', { action: 'group_invite_revoke', body: { id: 'inv1' } }]); assert.equal(s.step, 'revoked'); assert.equal(s.link, null)
})

test('#7947 連結已經有人用了才按撤銷：說清楚撤銷不了、人到哪裡移出；其他錯誤照舊留在這一步', async () => {
  const invite = { id: 'inv1', code: CODE, expires_at: '2026-10-24T10:00:00Z' }
  const press = async why => {
    const t = setup({ respond: { group_invite_create: invite, group_invite_revoke: new Error(`group_invite_revoke HTTP ${why}`) } })
    await t.flow.openInvite({ type: 'room', roomId: 'g1', name: '財務小組' })
    t.flow.state.consent = true
    await t.flow.confirmInvite()
    await t.flow.revokeInvite()
    const { step, error, link, busy } = t.flow.state
    return { step, error, link: Boolean(link), busy }
  }
  for (const why of ['410 invite_used', '404 not_found']) assert.deepEqual(await press(why), { step: 'spent', error: '', link: false, busy: false })
  assert.deepEqual(await press('500 internal'), { step: 'link', error: '伺服器發生錯誤，晚點再試。', link: true, busy: false })
  const sheet = fs.readFileSync(new URL('../../ui/lib/rooms/group-sheet.mjs', import.meta.url), 'utf8')
  assert.match(sheet, /s\.step === 'spent'">\{\{ INVITE_SPENT \}\}</)
  assert.match(INVITE_SPENT, /已經有人用了.*成員與設定/)
  assert.doesNotMatch(INVITE_SPENT, /過期/)
})

test('#8459 打開邀請時群組已經結束或滿了：說原因，沒有加入可以按', async () => {
  for (const [why, text] of [['410 room_closed', '這個群組已經結束了。'], ['409 member_limit', '群組人數已達上限。']]) {
    const t = setup({ respond: { group_invite_preview: new Error(`group_invite_preview HTTP ${why}`) } })
    await t.flow.openJoin(CODE)
    const { step, error, join } = t.flow.state
    assert.deepEqual({ step, error, join }, { step: 'input', error: text, join: null })
  }
})

test('邀請（群組）：只看得到加入後的訊息，不帶紀錄', async () => {
  const t = setup({ respond: { group_invite_create: { id: 'inv2', code: CODE, expires_at: '2026-10-24T10:00:00Z' } } })
  await t.flow.openInvite({ type: 'room', roomId: 'g1', name: '財務小組' })
  assert.match(t.flow.state.lead, /加入後的訊息/); assert.equal(t.flow.state.preview.length, 0)
  t.flow.state.consent = true
  await t.flow.confirmInvite()
  assert.deepEqual(t.calls[1][1], { action: 'group_invite_create', body: { kind: 'room', room: 'g1', consent: true } })
  assert.equal(t.flow.state.link.link, '', '後台沒回連結，前端不自己組')
  assert.equal(t.flow.state.link.share, CODE); assert.equal(t.flow.state.link.shareWhat, '邀請碼')
  await t.flow.copyLink(); assert.deepEqual(t.copied, [CODE])
})

test('邀請：複製失敗給提示；產生失敗顯示中文', async () => {
  const t = setup({ respond: { group_invite_create: new Error('group_invite_create HTTP 429 rate_limited') } })
  t.flow.openInvite({ type: 'room', roomId: 'g1' }); t.flow.state.consent = true
  await t.flow.confirmInvite(); assert.match(t.flow.state.error, /頻繁/); assert.equal(t.flow.state.step, 'confirm')
  const t2 = setup({ respond: { group_invite_create: { id: 'i', code: CODE } } })
  t2.flow.openInvite({ type: 'room', roomId: 'g1' }); t2.flow.state.consent = true; await t2.flow.confirmInvite()
  const f2 = createGroupFlow({ api: createGroupApi(async () => ({ id: 'i', code: CODE })), copy: async () => { throw new Error('x') }, openRoom() {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [] })
  f2.openInvite({ type: 'room', roomId: 'g' }); f2.state.consent = true; await f2.confirmInvite(); await f2.copyLink()
  assert.match(f2.state.note, /複製失敗/); assert.equal(f2.state.copied, '')
})

test('加入群組：貼連結或碼 → 看預覽（群組名、邀請人）→ 加入後開啟該群組；壞碼不打後台', async () => {
  const t = setup({ respond: { group_invite_preview: { kind: 'room', inviter_name: '牧陽', room_name: '財務小組', expires_at: '2026-10-24T10:00:00Z' }, group_invite_accept: { room_id: 'g7', name: '財務小組', kind: 'room' } } })
  t.flow.openJoin(); assert.equal(t.flow.state.step, 'input')
  t.flow.state.input = '亂貼的東西'; await t.flow.lookup(); assert.match(t.flow.state.error, /邀請碼/); assert.equal(t.calls.length, 0)
  t.flow.state.input = `https://asnmessenger.web.app/i/${CODE}`; await t.flow.lookup()
  assert.equal(t.flow.state.step, 'preview'); assert.equal(t.flow.state.join.title, '財務小組'); assert.equal(t.flow.state.join.inviter, '牧陽')
  assert.deepEqual(t.calls[0][1], { action: 'group_invite_preview', body: { code: CODE } })
  await t.flow.acceptInvite()
  assert.deepEqual(t.calls[1][1], { action: 'group_invite_accept', body: { code: CODE } })
  assert.deepEqual(t.opened, ['g7']); assert.equal(t.flow.state.view, ''); assert.equal(t.refreshed(), 1)
})

test('點邀請連結開啟：帶碼進來直接查預覽；已用過／過期顯示中文', async () => {
  const t = setup({ respond: { group_invite_preview: new Error('group_invite_preview HTTP 410 invite_used') } })
  await t.flow.openJoin(CODE)
  assert.equal(t.flow.state.view, 'join'); assert.match(t.flow.state.error, /用過/); assert.equal(t.flow.state.step, 'input')
  const t2 = setup({ respond: { group_invite_preview: { kind: 'conversation', inviter_name: '牧陽', seed_count: 40 } } })
  await t2.flow.openJoin(`asn://invite/${CODE}`)
  assert.equal(t2.flow.state.step, 'preview'); assert.match(t2.flow.state.join.lead, /40 則/)
})

test('點到格式不對的邀請連結：開加入群組的框、講白話、留在輸入、不打後台，使用者能改貼或取消（#3988）', async () => {
  for (const raw of ['asn://invite/短', 'asn://invite/', 'https://asnmessenger.web.app/i/', 'https://asnmessenger.web.app/i/AbCdEf0123456789%2f', 'ASN://INVITE/x', `https://asnmessenger.web.app/i/${'a'.repeat(65)}`, `asn://invite/${CODE}中文`, 'asn://invite/AbCdEf0123\uFFFD456789', 'asn://invite/AbCdEf01234567\uFFFD89', 'asn://invite/AbCdEf01\uFFFD23456789']) {
    const t = setup({ respond: {} })
    await t.flow.openJoin(raw)
    const s = t.flow.state
    assert.equal(s.view, 'join', raw); assert.equal(s.step, 'input', raw); assert.match(s.error, /邀請碼看起來不對/, raw)
    assert.equal(s.input, raw, raw); assert.equal(t.calls.length, 0, raw); assert.equal(s.busy, false, raw)
    s.input = CODE; s.error = ''
    t.flow.close(); assert.equal(s.view, '', raw)
  }
})

test('成員與設定：帶自己的 AI 進出、接受別人點名開關、退出（主持人要先轉讓會提示）', async () => {
  const room = { id: 'g1', name: '財務小組', is_host: true, external: true, members: [
    { key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }, { key: 'T~財務', label: '財務（牧陽）', member_kind: 'ai', mine: true },
    { key: 'x:r2', label: '報表（擁有者）', member_kind: 'ai', mine: false }] }
  const t = setup({ rooms: [room], respond: { group_leave: new Error('group_leave HTTP 409 host_must_transfer') } })
  t.flow.openManage('g1')
  const s = t.flow.state
  assert.equal(s.host, true); assert.equal(s.external, true); assert.deepEqual(s.members.map(m => m.label), ['牧陽', '財務（牧陽）', '報表（擁有者）']); assert.deepEqual(s.addable.map(a => a.label), ['報表'])
  await t.flow.addAi('T~報表'); assert.deepEqual(t.calls.at(-1)[1], { action: 'group_ai_add', body: { room: 'g1', keys: ['T~報表'] } })
  await t.flow.setAllow('T~財務', false)
  assert.deepEqual(t.calls.at(-1)[1], { action: 'group_allow_others', body: { room: 'g1', key: 'T~財務', allow: false } }); assert.equal(s.members.find(m => m.label === '財務（牧陽）').allowOthers, false)
  const n = t.calls.length
  await t.flow.removeAi('x:r2'); assert.equal(t.calls.length, n, '別人的 AI 不能移（不是我的成員，不打後台）')
  await t.flow.removeAi('T~財務'); assert.deepEqual(t.calls.at(-1)[1], { action: 'group_ai_remove', body: { room: 'g1', key: 'T~財務' } })
  t.flow.askLeave(); assert.equal(s.leaving, true)
  await t.flow.leave(); assert.match(s.error, /移出群組，才能退出/); assert.equal(s.view, 'manage', '主持人退不出去，對話框不關')
})

test('成員與設定：一般成員退出後關閉對話框並重抓列表', async () => {
  const t = setup({ rooms: [{ id: 'g1', name: 'x', members: [] }] })
  t.flow.openManage('g1'); await t.flow.leave()
  assert.deepEqual(t.calls.at(-1)[1], { action: 'group_leave', body: { room: 'g1' } }); assert.equal(t.flow.state.view, ''); assert.equal(t.refreshed(), 1)
})

// ---------- 群組對話資料中樞 ----------
const ROOM = { id: 'g1', name: '財務小組', last_seq: 3, is_host: true, external: false, mine: [{ member: '~u:u1', unread: 2 }, { member: 'T~財務', unread: 0 }], members: [
  { key: '~u:u1', label: '牧陽', member_kind: 'human', mine: true, role: 'owner' }, { key: 'T~財務', label: '財務（牧陽）', member_kind: 'ai', mine: true }, { key: 'x:r1', label: '擁有者', member_kind: 'human' }] }
const MSGS = [
  { seq: 1, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '擁有者', body: '幫我查報表', at: '2026-10-23T10:00:00Z' },
  { seq: 2, from: 'T~財務', relation: 'mine_ai', from_kind: 'ai', from_label: '財務（牧陽）', body: '好', at: '2026-10-23T10:01:00Z' },
  { seq: 3, from: 'T~財務', relation: 'mine_ai', from_kind: 'ai', from_label: '財務（牧陽）', body: '【待主持人確認 #0b9c8f3a】…', at: '2026-10-23T10:02:00Z' },
]
const CID = '0b9c8f3a-1111-4222-8333-444455556666'
function hubSetup(over = {}) {
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'relay_rooms') return { rooms: [JSON.parse(JSON.stringify(ROOM))] }
    if (cmd === 'relay_room_read') return { messages: MSGS.filter(m => m.seq > args.since), last_seq: 3 }
    if (cmd === 'relay_room_post') return over.postReply ?? { seq: 4 }
    if (cmd === 'relay_group') {
      if (args.action === 'group_confirm_list') return { confirms: [{ id: CID, short: '0b9c8f3a', kind: 'spend', kind_label: '花錢或付款', summary: '付款 3 萬', status: 'pending', requester_name: '財務', requester_owner: '牧陽', is_host: true, created_at: '2026-10-23T10:02:00Z' }] }
      if (args.action === 'group_confirm_decide') { if (over.decideError) throw new Error(over.decideError); return { id: CID, status: args.body.approve ? 'approved' : 'denied' } }
    }
    return {}
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: '我的電腦' })
  return { hub, calls }
}

test('群組對話：用本人的真人身分簽章讀取（不帶視窗名），訊息帶發言者標示與徽章', async () => {
  const { hub, calls } = hubSetup()
  await hub.open('g1')
  const read = calls.find(([c]) => c === 'relay_room_read')[1]
  assert.equal(read.room, 'g1'); assert.equal(read.agent, null, '真人身分不帶視窗名'); assert.equal(read.since, 0)
  const log = hub.st.logs.g1
  assert.deepEqual(log.map(e => [e.k, e.who ?? '', e.badge ?? '']), [['them', '擁有者', '真人'], ['them', '財務（牧陽）', 'AI'], ['them', '財務（牧陽）', 'AI']])
  assert.equal(hub.st.cards.g1.length, 1); assert.equal(hub.st.cards.g1[0].canDecide, true); assert.equal(hub.st.cards.g1[0].requester, '財務（牧陽）')
  assert.equal(hub.rowOf('g1').unread, 0, '讀過就把自己的未讀清掉')
})

test('群組發言：走 relay_room_post，內容只有群組、內文與去重編號（真人身分不帶 from_agent）；空內容不送', async () => {
  const { hub, calls } = hubSetup()
  await hub.refresh()
  assert.equal(await hub.post('g1', '   '), false); assert.match(hub.st.note, /輸入內容/)
  assert.equal(await hub.post('g1', '收到，請繼續'), true)
  const { client_id, ...body } = calls.find(([c]) => c === 'relay_room_post')[1].body
  assert.deepEqual(body, { room: 'g1', body: '收到，請繼續' })
  assert.match(client_id, /^[0-9a-f-]{36}$/)
})

test('群組發言 @ 到不在群組的人：後台回 unmatched 就在對話裡多一則本機提示（不寄出）；沒有或舊後台不出', async () => {
  const bad = hubSetup({ postReply: { seq: 4, unmatched: ['Test-Gemini（30家用）'] } })
  await bad.hub.open('g1')
  assert.equal(await bad.hub.post('g1', '@Test-Gemini（30家用） 幫忙看'), true)
  const v = bad.hub.view('g1')
  const i = v.findIndex(e => e.k === 'sys')
  assert.ok(i > 0, '提示在對話裡')
  assert.equal(v[i].text, 'Test-Gemini（30家用） 不在這個群組，這則沒有點到他。')
  assert.equal(bad.calls.filter(([c]) => c === 'relay_room_post').length, 1, '提示不會再寄出任何東西')
  assert.equal(bad.hub.st.logs.g1.some(e => e.k === 'sys' && /不在這個群組/.test(e.text)), false, '不污染真正的記錄')
  const two = hubSetup({ postReply: { seq: 4, unmatched: ['甲', '乙', ''] } })
  await two.hub.open('g1'); await two.hub.post('g1', '@甲 @乙')
  assert.match(two.hub.view('g1').find(e => e.k === 'sys').text, /^甲、乙 不在這個群組，這則沒有點到他們。$/)
  for (const postReply of [{ seq: 4 }, { seq: 4, unmatched: [] }, { seq: 4, unmatched: 'x' }, {}]) {
    const ok = hubSetup({ postReply })
    await ok.hub.open('g1'); assert.equal(await ok.hub.post('g1', '收到'), true)
    assert.equal(ok.hub.view('g1').some(e => e.k === 'sys'), false)
    assert.equal(ok.hub.view('g1'), ok.hub.st.logs.g1)
  }
})

test('主持人按同意／拒絕：只經過 group_confirm_decide（本人簽章），按完重抓卡片；失敗顯示中文', async () => {
  const { hub, calls } = hubSetup()
  await hub.open('g1')
  assert.equal(await hub.decide('g1', CID, true), true)
  assert.deepEqual(calls.filter(([c, a]) => c === 'relay_group' && a.action === 'group_confirm_decide').map(([, a]) => a.body), [{ room: 'g1', id: CID, approve: true }])
  await hub.decide('g1', CID, false)
  assert.equal(calls.filter(([, a]) => a?.action === 'group_confirm_decide').at(-1)[1].body.approve, false)
  const bad = hubSetup({ decideError: 'group_confirm_decide HTTP 403 forbidden' })
  await bad.hub.open('g1')
  assert.equal(await bad.hub.decide('g1', CID, true), false); assert.match(bad.hub.st.note, /本人/)
  assert.doesNotMatch(bad.hub.st.note, /HTTP|forbidden|group_/)
})

test('群組列表壞了不炸：連不上就標記失敗，列表維持原樣', async () => {
  const hub = createRoomHub({ invoke: async () => { throw new Error('relay_rooms 連線失敗') }, groupApi: createGroupApi(async () => ({})), selfNode: 'T', windowName: 'w' })
  await hub.refresh(); assert.equal(hub.st.err, true); assert.deepEqual(hub.rows(), [])
})
test('群組傳附件：走 relay_send_attachment 帶 room（編號由 Rust 填，前端不帶）；沒有內容不送', async () => {
  const { hub, calls } = hubSetup()
  const sent = []
  const invoke = async (cmd, args) => { if (cmd === 'relay_send_attachment') { sent.push(args); return { seq: 4 } } return {} }
  await hub.refresh()
  assert.equal(await hub.postAttachment('g1', null, ''), false)
  assert.equal(sent.length, 0)
  assert.ok(calls.length > 0)
  // 直接用帶假 invoke 的中樞驗送出內容
  const h2 = createRoomHub({ invoke: async (c, a) => (c === 'relay_rooms' ? { rooms: [JSON.parse(JSON.stringify(ROOM))] } : c === 'relay_send_attachment' ? (sent.push(a), { seq: 4 }) : c === 'relay_room_read' ? { messages: [], last_seq: 3 } : {}), groupApi: createGroupApi(async () => ({})), selfNode: 'T', windowName: '我的電腦' })
  await h2.refresh()
  assert.equal(await h2.postAttachment('g1', { kind: 'file', name: 'a.pdf', data: 'QUJD', width: undefined, thumb: '' }, ' 看一下 '), true)
  const p = sent.at(-1).payload
  assert.equal(p.room, 'g1'); assert.equal(p.kind, 'file'); assert.equal(p.caption, '看一下'); assert.equal(p.name, 'a.pdf')
  assert.ok(!('attachment_ids' in p) && !('from_agent' in p), '真人身分不帶視窗名，也不帶自填編號')
})
test('群組的附件沒附上（#7698）：對話裡在那一則下面寫缺哪個；沒缺就不寫', async () => {
  const lines = async note => {
    const h = createRoomHub({ invoke: async c => (c === 'relay_rooms' ? { rooms: [JSON.parse(JSON.stringify(ROOM))] } : c === 'relay_send_attachment' ? { seq: 4, ...(note ? { missing_note: note } : {}) } : c === 'relay_room_read' ? { messages: [], last_seq: 4 } : {}), groupApi: createGroupApi(async () => ({})), selfNode: 'T', windowName: 'w' })
    await h.refresh()
    assert.equal(await h.postAttachment('g1', { kind: 'file', name: 'a.pdf', data: 'QUJD' }, ''), true)
    return h.view('g1').map(e => e.text)
  }
  assert.deepEqual(await lines('訊息已送出，但 a.pdf 沒附上，請再寄一次這個附件'), ['訊息已送出，但 a.pdf 沒附上，請再寄一次這個附件'])
  assert.deepEqual(await lines(''), [])
})

test('加我的另一個 AI：⋯ 選單（電腦版與手機版）有入口，開成員與設定並聚焦「加」區塊', async () => {
  const room = { id: 'g1', name: '財務小組', is_host: true, members: [{ key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }] }
  const t = setup({ rooms: [room] })
  t.flow.openManage('g1', { focusAdd: true })
  assert.equal(t.flow.state.view, 'manage'); assert.equal(t.flow.state.focusAdd, true)
  assert.deepEqual(t.flow.state.addable.map(a => a.label).sort(), ['報表', '財務'])
  t.flow.openManage('g1'); assert.equal(t.flow.state.focusAdd, false)
})

test('畫面上沒有「接受別人點名」勾選：AI 永遠可被點名（#119）', async () => {
  const fs = await import('node:fs')
  const sheet = fs.readFileSync(new URL('../../ui/lib/rooms/group-sheet.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(sheet, /接受別人點名|gs-allow|setAllow/)
})

test('#2988 改名成功當下清單已帶來另一台改的名字：標題與輸入欄用清單的，不用自己剛送的', async () => {
  const rooms = [{ id: 'g1', name: '舊名', is_host: true, members: [] }]
  const t = setup({ rooms, respond: { group_rename: () => { rooms[0] = { ...rooms[0], name: '另一台改的名字' }; return {} } } })
  t.flow.openManage('g1')
  t.flow.state.newName = '我改的名字'
  await t.flow.rename()
  assert.equal(t.flow.state.roomName, '另一台改的名字', '標題用清單帶回的名字')
  assert.equal(t.flow.state.newName, '另一台改的名字', '輸入欄跟著更新')
})
