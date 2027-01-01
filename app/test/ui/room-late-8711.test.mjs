import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCollab, newCollabState, COLLAB_TEXT } from '../../ui/lib/rooms/collab.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const later = () => { const h = {}; h.p = new Promise((go, no) => Object.assign(h, { go, no })); return h }
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const ME = '~u:me', K1 = 'x:00000000-0000-4000-8000-000000000001', K2 = 'x:00000000-0000-4000-8000-000000000002'

function cards({ took = true, listFails = 0 } = {}) {
  const back = { status: 'pending', listFails: 0 }
  const hub = createRoomHub({
    invoke: null, selfNode: 'W', windowName: '網頁',
    groupApi: {
      confirmList: async () => { if (back.listFails > 0) { back.listFails--; throw new Error('連線失敗：逾時') } return { confirms: [{ id: 'c1', kind: 'deploy', summary: '部署', status: back.status, is_host: true, created_at: new Date().toISOString() }] } },
      confirmDecide: async () => { if (took) back.status = 'approved'; back.listFails = listFails; throw new Error('group_confirm_decide 連線失敗：逾時') },
    },
    roomApi: { rooms: async () => ({ rooms: [{ id: 'g', name: '小組', last_seq: 1, mine: [{ member: ME, unread: 0 }], members: [{ key: ME, mine: true, member_kind: 'human' }] }] }), read: async () => ({ messages: [], last_seq: 1 }) },
  })
  const card = () => hub.st.cards.g.map(c => [c.statusText, c.error, c.canDecide, c.busy])[0]
  return { hub, card }
}
const NO_NET = '連不上 ASN，請檢查網路。'

test('#8711 按同意、後台收下了但回應斷掉：卡片寫已同意，不再寫連不上', async () => {
  const { hub, card } = cards()
  await hub.open('g'); await hub.decide('g', 'c1', true)
  assert.deepEqual([card(), hub.st.note], [['主人已同意', '', false, false], ''])
})

test('#8711 連重讀也斷掉：先寫連不上、還能再按；之後讀到已同意就清掉', async () => {
  const { hub, card } = cards({ listFails: 1 })
  await hub.open('g'); await hub.decide('g', 'c1', true)
  assert.deepEqual([card(), hub.st.note], [['等待主人確認', NO_NET, true, false], NO_NET])
  await hub.loadCards('g', 'refreshRooms')
  assert.deepEqual([card(), hub.st.note], [['主人已同意', '', false, false], ''])
})

test('#8711 真的沒送到：卡片還在等，錯誤照樣留著', async () => {
  const { hub, card } = cards({ took: false })
  await hub.open('g'); await hub.decide('g', 'c1', true); await hub.loadCards('g')
  assert.deepEqual(card(), ['等待主人確認', NO_NET, true, false])
})

function sheet() {
  const members = [{ key: ME, label: '小寶', mine: true, member_kind: 'human' }, { key: K1, label: '小明', member_kind: 'human' }, { key: K2, label: '阿華', member_kind: 'human' }]
  const rooms = Object.fromEntries(['甲', '乙'].map(id => [id, { id, name: id, is_host: true, members }]))
  const back = { save: later(), list: null, notes: { [K1]: '', [K2]: '' } }
  const flow = createGroupFlow({
    api: { noteList: async () => { await back.list?.p; return { notes: [K1, K2].map(key => ({ key, invited_by_me: true, ai_note: back.notes[key] })) } }, updateMemberNote: async (id, ref, text) => { await back.save.p; back.notes[ref] = text } },
    copy: async () => {}, openRoom() {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: id => rooms[id], logOf: () => [],
  })
  const write = (ref, text) => { flow.openNote(ref); flow.state.noteDraft = text }
  return { flow, s: flow.state, back, write }
}
const shown = s => [s.view, s.roomId, s.editingNote, s.noteDraft, s.note, s.busy]

test('#8711 存身分備註時關掉再打開：正在打的另一則還在，不冒出上一次的結果；存好的那則看得到', async () => {
  const { flow, s, back, write } = sheet()
  await flow.openManage('甲'); write(K1, '案主'); void flow.saveNote(K1); await settle()
  flow.close(); await flow.openManage('甲'); write(K2, '打到一半的長備註')
  back.save.go(); await settle()
  assert.deepEqual(shown(s), ['manage', '甲', K2, '打到一半的長備註', '', false])
  assert.equal(s.notes[K1].aiNote, '案主')
})

test('#8711 備註存好、還在重讀清單時換到建立群組或別的群組：不把「已存」寫過去', async () => {
  for (const [go, view, id] of [[f => f.openCreate(), 'create', ''], [f => f.openManage('乙'), 'manage', '乙']]) {
    const { flow, s, back, write } = sheet()
    await flow.openManage('甲'); write(K1, '案主')
    const list = back.list = later()
    void flow.saveNote(K1); back.save.go(); await settle()
    flow.close(); void go(flow); list.go(); await settle()
    assert.deepEqual(shown(s), [view, id, '', '', '', false])
  }
})

test('#8711 同一個視窗存一則時改打另一則：打的字留著，照樣說存好了', async () => {
  const { flow, s, back, write } = sheet()
  await flow.openManage('甲'); write(K1, '案主'); void flow.saveNote(K1); await settle()
  write(K2, '會計師'); back.save.go(); await settle()
  assert.deepEqual([s.editingNote, s.noteDraft, s.busy], [K2, '會計師', false])
  assert.match(s.note, /小明/)
})

async function collab() {
  const back = { defaults: { ask: 10, exec: 3 }, names: ['小明', '阿華'], holds: [], set: null }
  const row = n => ({ member: `x:${n}`, name: n, ai_name: '財務', partner_id: 'p_00000000000000000001', empty: ['ask'], room: 'g' })
  const api = { act: async (a, b) => {
    if (a === 'group_card_empty_list') { const r = { defaults: { ...back.defaults }, rows: back.names.map(row) }; await back.holds.shift()?.p; return r }
    if (a === 'group_card_grant') { back.names = back.names.filter(n => `x:${n}` !== b.member); return {} }
    if (a === 'group_card_default_set') { await back.set?.p; back.defaults = { ask: b.ask, exec: b.exec }; return b }
    return {}
  } }
  const state = newCollabState(), c = createCollab({ state, api, log() {} })
  await c.load()
  const save = () => { c.setDefault('ask', 20); c.setDefault('exec', 5); return c.saveDefaults() }
  const grant = () => { c.openGrant(state.rows[0]); void c.submitGrant() }
  return { back, state, save, grant, names: () => state.rows.map(r => r.name), counts: () => [state.ask, state.exec, state.saveMsg] }
}
const SAVED = [20, 5, COLLAB_TEXT.saved]

test('#8711 補完卡清單還在重讀時存預設張數：晚回來的舊數字不蓋掉，補好的那位照樣從清單拿掉', async () => {
  const w = await collab(), h = later()
  w.back.holds.push(h); w.grant(); await settle()
  assert.equal(await w.save(), true)
  h.go(); await settle()
  assert.deepEqual([w.counts(), w.names()], [SAVED, ['阿華']])
})

test('#8711 存檔還沒回來時補卡重讀：讀到的是舊數字，存好之後才到也不蓋掉', async () => {
  const w = await collab(), h = later()
  w.back.set = later()
  const saving = w.save(); await settle()
  w.back.holds.push(h); w.grant(); await settle()
  w.back.set.go(); await saving
  h.go(); await settle()
  assert.deepEqual([w.counts(), w.names()], [SAVED, ['阿華']])
})

test('#8711 連補兩位：第一次的重讀比第二次晚回來，補好的不會回到清單上', async () => {
  const w = await collab(), h = later()
  w.back.holds.push(h); w.grant(); await settle()
  w.state.rows = w.state.rows.slice(1)
  w.grant(); await settle()
  assert.deepEqual(w.names(), [])
  h.go(); await settle()
  assert.deepEqual(w.names(), [])
})
