import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { COLLAB_POLL_MS } from '../../ui/lib/rooms/collab.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'

const warm = mountComponent({ render: () => null })
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
warm.unmount()

const REF = 'x:26a98925-430e-41ad-8a91-cafa64fa1e56', PID = `p_${'1'.repeat(20)}`
const ME = { key: '~u:me', name: '小明', label: '小明', member_kind: 'human', role: 'owner', mine: true }
const PAL = { key: REF, name: '小美', label: '小美', member_kind: 'human', role: 'member', mine: false }
const BOT = { key: 'n1~p01', name: 'p01', label: 'p01', member_kind: 'ai', mine: true }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m?.nextTick() } }

function setup({ reactive = x => x } = {}) {
  const w = { ask: 4, asked: 0, fail: false, room: { id: 'g1', name: '群', is_host: true, last_seq: 1, members: [ME, PAL, BOT] } }
  const noteList = async () => {
    w.asked++
    if (w.fail) throw new Error('group_unavailable')
    return { notes: [{ key: REF, invited_by_me: true, ai_note: '', cards: [{ partner_id: PID, ai: BOT.key, name: 'p01', ask: w.ask, exec: 2 }] }] }
  }
  const flow = createGroupFlow({ api: { noteList }, copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: id => (id === 'g1' ? w.room : null), logOf: () => [], reactive })
  return Object.assign(w, { flow, next: (more = {}) => { w.room = { ...w.room, ...more }; return flow.syncManage() } })
}

test('#8514 開著成員與設定：清單重讀時張數跟著變，補卡框的「現在」也變，打到一半的張數留著', async () => {
  const w = setup()
  await w.flow.openManage('g1')
  const pal = w.flow.state.members.find(m => m.ref === REF)
  w.flow.openGrant(pal, w.flow.state.cards[REF][0])
  Object.assign(w.flow.state.grant, { count: '12', mode: 'set' })
  const id = w.flow.state.grant.clientId
  w.ask = 0
  await w.next()
  const g = w.flow.state.grant
  assert.deepEqual([w.flow.state.cards[REF][0].ask, g.ask, g.exec], [0, 0, 2])
  assert.deepEqual([g.count, g.mode, g.clientId], ['12', 'set', id])
  w.flow.cancelGrant()
  w.flow.openNote(REF); w.flow.state.noteDraft = '打到一半'
  await w.next()
  assert.equal(w.flow.state.noteDraft, '打到一半')
})

test('#8514 群組沒有變就不多問；有新訊息問一次；關掉就不問；讀不到時數字留著', async () => {
  const w = setup()
  await w.flow.openManage('g1')
  await w.flow.syncManage(); await w.flow.syncManage()
  assert.equal(w.asked, 1, '夥伴名單變動不重讀')
  w.room.last_seq = 2
  await w.flow.syncManage(); await w.flow.syncManage()
  assert.equal(w.asked, 2)
  w.fail = true
  await w.next()
  assert.equal(w.flow.state.cards[REF][0].ask, 4)
  assert.notEqual(w.flow.state.cardsNote, '')
  w.flow.close()
  await w.next()
  assert.equal(w.asked, 3)
})

test('#8514 真的成員與設定畫面：有人加入只讀一次，補卡框的張數欄不會被洗掉', async () => {
  let w
  const m = mountComponent(GroupSheet, Vue => { w = setup({ reactive: Vue.reactive }); return { flow: w.flow } })
  const body = () => m.find('.gs-body', m.document.body)
  try {
    await w.flow.openManage('g1')
    await settle(m)
    const before = w.asked
    w.flow.openGrant(w.flow.state.members.find(x => x.ref === REF), w.flow.state.cards[REF][0])
    w.flow.state.grant.count = '7'
    w.ask = 1
    void w.next({ members: [ME, PAL, BOT, { ...PAL, key: 'x:36a98925-430e-41ad-8a91-cafa64fa1e56', name: '阿華', label: '阿華' }] })
    await settle(m)
    assert.equal(w.asked, before + 1)
    assert.ok(body().textContent.includes('1 張'))
    assert.ok(m.findAll('input', body()).some(e => e.value === '7'))
  } finally { m.unmount() }
})

test('#8514 主畫面接上：新訊息一到就更新，視窗看不到時不問', () => {
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /watch\(\(\) => hub\.raw\(groupFlow\.state\.roomId\)\?\.last_seq, \(\) => \{ if \(rosterShown\(\)\) groupFlow\.syncManage\(\) \}\)/)
})

test('#8514 協作頁的搜尋結果每分鐘跟著清單重讀，正在打的字與結果都不閃掉', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const w = { ask: 4, finds: 0, fail: false }
  const api = { act: async (a, body) => {
    if (a !== 'group_card_find') return { defaults: { ask: 10, exec: 3 }, rows: [] }
    w.finds++
    const gate = w.gate; w.gate = null
    if (gate) await gate
    if (w.fail) throw new Error('group_unavailable')
    return { people: body.q === '小美' ? [{ name: '小美', cards: [{ member: REF, partner_id: PID, ai_name: 'p01', ask: w.ask, exec: 2, room: 'g1' }] }] : [] }
  } }
  const m = mountComponent(AsnCollabPanel, { api })
  const minute = async () => { t.mock.timers.tick(COLLAB_POLL_MS); await settle(m) }
  const rows = () => m.findAll('.launch-cwd-path small').map(e => e.textContent)
  try {
    await settle(m)
    await minute()
    assert.equal(w.finds, 0, '沒在找人就不多問')
    const box = m.find('input[type=search]')
    box.value = '小美'; box.dispatchEvent(new m.window.Event('change'))
    await settle(m)
    assert.deepEqual(rows(), ['詢問卡 4 張、執行卡 2 張'])
    box.value = '小美還在打'; box.dispatchEvent(new m.window.Event('input'))
    w.ask = 0
    await minute()
    assert.deepEqual([rows(), box.value], [['詢問卡 0 張、執行卡 2 張'], '小美還在打'])
    w.fail = true
    await minute()
    assert.deepEqual(rows(), ['詢問卡 0 張、執行卡 2 張'])
    w.fail = false
    let open; w.gate = new Promise(r => { open = r })
    t.mock.timers.tick(COLLAB_POLL_MS); await settle(m)
    box.value = '阿華'; box.dispatchEvent(new m.window.Event('change'))
    await settle(m); open(); await settle(m)
    assert.deepEqual(rows(), [], '重讀到一半換找別人，不蓋掉新的結果')
  } finally { m.unmount() }
})
