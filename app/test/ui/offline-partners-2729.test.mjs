// #2729 升到 0.3.x 後手機名單只剩開著的夥伴：
//   甲：讀回本機存檔時，舊格式（鍵是「節點/名字」）的好友若帶有夥伴代號，搬成「節點/代號」，往來記錄一併改鍵；沒有代號的才丟並寫記錄。
//   乙（畫面端）：後台名單的離線列（asn_relay_list 補的已關夥伴）帶夥伴編號，就列成離線好友、「喚醒」可按。
//   丙：離線、沒有夥伴編號的列不再無聲消失，記一筆（同一批只記一次）；程序條目本來就不列，照舊不吵。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { friendId, readSavedArchive, upgradedSavedFriend } from '../../ui/lib/partner-id.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { barSlots } from '../../ui/lib/chat/actionbar.mjs'
import { activeFriends } from '../../ui/lib/partner/archive.mjs'
import { rosterGroups } from '../../ui/lib/mobile/mobile.mjs'
import { memStore } from '../helpers.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

const P1 = PID('H', 'claude-07'), P2 = PID('H', 'claude-08')
// 舊格式的存檔好友：鍵是「節點/名字」，但帶著夥伴代號（0.2.x 就有這欄）
const oldRow = (name, partnerId, extra = {}) => ({ id: `H/${name}`, node: 'H', agent: name, nick: name, psm: '', engine: 'claude', partnerId, lastAt: 5, known: true, onRoster: false, ...extra })

test('upgradedSavedFriend：舊格式帶有效代號 → 新格式的鍵、其餘欄位照留；沒代號、代號壞、通知、已併走的列不搬', () => {
  const up = upgradedSavedFriend(oldRow('claude-07', P1, { model: 'm1', device: '家用機' }))
  assert.equal(up.id, friendId('H', P1))
  assert.deepEqual([up.agent, up.nick, up.model, up.device, up.lastAt, up.known], ['claude-07', 'claude-07', 'm1', '家用機', 5, true])
  assert.equal(upgradedSavedFriend({ id: 'H/x', node: 'H', agent: 'x' }), null, '沒有代號')
  assert.equal(upgradedSavedFriend(oldRow('x', 'p_壞')), null, '代號格式不對')
  assert.equal(upgradedSavedFriend(oldRow('x', P1, { node: 'H/壞節點' })), null, '節點格式不對')
  assert.equal(upgradedSavedFriend(oldRow('x', P1, { isNotice: true })), null, '通知對話有自己的鍵')
  assert.equal(upgradedSavedFriend(oldRow('x', P1, { mergedInto: 'notice:me' })), null, '已併進別處的殘影不搬')
  assert.equal(upgradedSavedFriend(null), null)
})

test('readSavedArchive：新格式照收；舊格式帶代號的搬走、往來記錄一併改鍵；沒代號的丟；壞資料不崩', () => {
  const cur = { ...oldRow('新', P2), id: fid('H', 'claude-08') }
  const saved = {
    friends: [oldRow('claude-07', P1), cur, { id: 'H/沒代號', node: 'H', agent: '沒代號' }, null, 'x'],
    logs: {
      'H/claude-07': [{ k: 'them', text: '舊信', t: 5, id: 'a' }],
      [fid('H', 'claude-08')]: [{ k: 'me', text: '新信', t: 9, id: 'b' }],
      'H/沒代號': [{ k: 'them', text: '丟', t: 1, id: 'c' }],
      'H/不存在': [{ k: 'them', text: '丟', t: 1, id: 'd' }],
      壞: 'not-array',
    },
  }
  const r = readSavedArchive(saved)
  assert.deepEqual(r.friends.map(f => f.id).sort(), [friendId('H', P1), fid('H', 'claude-08')].sort())
  assert.deepEqual([r.moved, r.dropped], [1, 3], '搬 1 筆；丟 3 筆（沒代號、null、字串）')
  assert.equal(r.droppedLogs, 2, '對不到好友的兩份往來記錄丟掉（壞值直接略過）')
  assert.deepEqual([...r.logs.keys()].sort(), [friendId('H', P1), fid('H', 'claude-08')].sort())
  assert.equal(r.logs.get(friendId('H', P1))[0].text, '舊信', '舊鍵的往來記錄改掛到新鍵')
  assert.equal(r.logs.has('H/claude-07'), false, '舊鍵不留')
  assert.deepEqual(readSavedArchive(null), { friends: [], logs: new Map(), moved: 0, dropped: 0, droppedLogs: 0 })
  assert.equal(readSavedArchive({ friends: 'x', logs: [] }).friends.length, 0)
})

test('readSavedArchive：同一位夥伴改過名、存檔裡新舊兩列 → 搬完同一個鍵，留最近往來的那一列，往來記錄合併去重', () => {
  const saved = {
    friends: [oldRow('舊名', P1, { lastAt: 3, nick: '舊名' }), oldRow('新名', P1, { lastAt: 8, nick: '新名' })],
    logs: {
      'H/舊名': [{ k: 'them', text: '一', t: 1, id: 'm1' }, { k: 'them', text: '三', t: 3, id: 'm3' }],
      'H/新名': [{ k: 'them', text: '三', t: 3, id: 'm3' }, { k: 'me', text: '二', t: 2, id: 'm2' }, { k: 'me', text: '無編號', t: 4 }],
    },
  }
  const r = readSavedArchive(saved)
  assert.equal(r.friends.length, 1)
  assert.equal(r.friends[0].nick, '新名')
  assert.deepEqual(r.logs.get(friendId('H', P1)).map(m => m.text), ['一', '二', '三', '無編號'], 'm3 只留一份、依時間排')
  // 一樣新時，新格式的那列優先
  const tie = readSavedArchive({ friends: [oldRow('舊名', P1, { lastAt: 5, nick: '舊' }), { ...oldRow('x', P1, { lastAt: 5, nick: '新格式' }), id: friendId('H', P1) }] })
  assert.equal(tie.friends[0].nick, '新格式')
})

const members = list => () => ({ members: [withCodes({ id: 'H', name: '家用機', agents: [{ name: '別位', status: 'idle' }], offline_agents: list, archived_keys: [] })] })
const mk = (store, list, logs = []) => new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9, log: m => logs.push(m) })
const ops = { loaded: true, signedIn: true, machines: { H: { online: true, launcher: { profiles: [] } } } }
const CTX = { selfNode: 'H', api: true, callable: true, console: { state: 'toggle', visible: true }, subagents: true, tasks: true, ops, manageCount: 5 }
const wakeSlot = f => barSlots(f, CTX).find(s => s.key === 'window')

test('AsnCore 啟動：舊格式存檔（帶代號）搬成新格式——名單有離線好友、往來記錄保留、能喚醒、寫回存檔、記一筆', async () => {
  const store = memStore({
    friends: [oldRow('claude-07', P1, { psm: '工作' })],
    logs: { 'H/claude-07': [{ k: 'them', text: '嗨', t: 5, id: 'a' }] },
  })
  const logs = []
  const c = mk(store, members([]), logs)
  await c.start()
  const f = c.snapshot().friends.find(x => x.partnerId === P1)
  assert.ok(f, '舊好友列在名單上（以前整筆被丟掉）')
  assert.deepEqual([f.id, f.status, f.partnerId], [friendId('H', P1), 'offline', P1])
  assert.equal(c.logOf(f.id)[0].text, '嗨', '往來記錄跟著搬')
  assert.equal(c.logs.has('H/claude-07'), false)
  assert.deepEqual([wakeSlot(f).label, wakeSlot(f).ok, wakeSlot(f).wake], ['喚醒', true, true], '離線的 Claude 夥伴能喚醒')
  assert.ok(logs.some(m => /搬成新格式/.test(m) && /1 筆/.test(m)), `要記一筆：${logs.join('|')}`)
  assert.equal(logs.some(m => /丟掉/.test(m)), false, '沒有丟東西就不記丟')
  await c.stop()
  assert.equal(store.data.friends.some(x => x.id === friendId('H', P1)), true, '新格式寫回存檔')
  assert.equal(store.data.friends.some(x => x.id === 'H/claude-07'), false)
  assert.equal(store.data.logs[friendId('H', P1)][0].text, '嗨')
  assert.equal(Object.keys(store.data.logs).includes('H/claude-07'), false)
  // 第二次啟動：已經是新格式，不再搬、也不再記
  const logs2 = []
  const c2 = mk(store, members([]), logs2)
  await c2.start()
  assert.ok(c2.snapshot().friends.find(x => x.id === friendId('H', P1)))
  assert.equal(logs2.some(m => /搬成新格式|丟掉/.test(m)), false)
  await c2.stop()
})

test('AsnCore 啟動：舊存檔裡沒有代號的列才丟，並且寫記錄（不是靜默）', async () => {
  const store = memStore({
    friends: [{ id: 'H/沒代號', node: 'H', agent: '沒代號', nick: '沒代號', known: true }, oldRow('有代號', P2)],
    logs: { 'H/沒代號': [{ k: 'them', text: '丟', t: 1, id: 'z' }], 'H/有代號': [{ k: 'them', text: '留', t: 2, id: 'y' }] },
  })
  const logs = []
  const c = mk(store, members([]), logs)
  await c.start()
  assert.deepEqual(c.snapshot().friends.map(x => x.agent).sort(), ['別位', '有代號'])
  assert.equal(c.logOf(friendId('H', P2))[0].text, '留')
  assert.ok(logs.some(m => /丟掉 1 筆/.test(m) && /1 份/.test(m)), `要記丟了什麼：${logs.join('|')}`)
  await c.stop()
})

const OFF = (name, extra = {}) => ({ name, status: 'offline', online: false, engine: 'claude', kind: 'window', receivable: true, last_active_at: '2026-12-04T10:00:00Z', ...extra })

test('乙（畫面端）：後台補的已關夥伴（離線列帶 partner_id）列成離線好友，帶最後活動時間，「喚醒」可按', () => {
  const m = [withCodes({ id: 'H', name: '家用機', agents: [{ name: '在線', status: 'idle' }], offline_agents: [OFF('已關', { partner_id: P1 })] })]
  const f = buildFriends(m, { selfNode: 'ME', selfName: 'ME-ASN' })
  assert.deepEqual(f.map(x => [x.nick, x.status]).sort(), [['在線', 'online'], ['已關', 'offline']].sort())
  const off = f.find(x => x.partnerId === P1)
  assert.deepEqual([off.id, off.partnerId, off.engine, off.archived], [friendId('H', P1), P1, 'claude', false])
  assert.equal(off.activeAt, Date.parse('2026-12-04T10:00:00Z'))
  assert.deepEqual([wakeSlot(off).label, wakeSlot(off).ok], ['喚醒', true])
})

test('丙：離線沒有夥伴編號的列不再無聲消失——記進 skippedOffline、不混進在線的 skipped；程序條目照舊不吵', () => {
  const m = [withCodes({ id: 'H', agents: [{ name: '在線沒編號', status: 'idle', partner_id: null }],
    offline_agents: [OFF('離線沒編號', { engine: 'grok' }), OFF('程序 #30784（前景）', { kind: 'process' }), OFF('有編號', { partner_id: P1 })] })]
  const [skipped, skippedOffline] = [[], []]
  const f = buildFriends(m, {}, skipped, skippedOffline)
  assert.deepEqual(skipped.map(s => s.name), ['在線沒編號'], '在線的照舊記進 skipped（畫面提示用）')
  assert.deepEqual(skippedOffline, [{ node: 'H', name: '離線沒編號' }], '離線的另外記；程序條目不算')
  assert.deepEqual(f.map(x => x.nick), ['有編號'])
  assert.doesNotThrow(() => buildFriends(m), '呼叫端不傳陣列也不崩')
})

test('丙：AsnCore 對離線沒編號的列記一筆（同一批只記一次，批次變了再記）；在線的提示不受影響', async () => {
  let list = [OFF('grok-1', { engine: 'grok' })]
  const logs = []
  const c = mk(memStore(null), () => ({ members: [{ id: 'H', name: '家用機', agents: [], offline_agents: list, archived_keys: [] }] }), logs)
  await c.start()
  await c.refreshRoster(); await c.refreshRoster()
  const noted = () => logs.filter(m => /離線夥伴沒有編號/.test(m))
  assert.equal(noted().length, 1, `同一批只記一次：${logs.join('|')}`)
  assert.match(noted()[0], /1 位離線夥伴沒有編號/); assert.match(noted()[0], /grok-1（H）/)
  list = [OFF('grok-1', { engine: 'grok' }), OFF('grok-2', { engine: 'grok' })]
  await c.refreshRoster()
  assert.equal(noted().length, 2); assert.match(noted()[1], /2 位離線夥伴沒有編號/)
  list = []
  await c.refreshRoster()
  assert.equal(noted().length, 2, '清空了不再記')
  assert.equal(c.snapshot().unnumbered ?? 0, 0, '離線的不算進畫面上「有幾位暫時沒有編號」')
  await c.stop()
})

// 端到端（手機名單畫面層）：後台名單 → AsnCore 真路徑（buildFriends → mergeFriends）→ activeFriends → rosterGroups
const rosterOf = async list => {
  const c = mk(memStore(null), () => ({ members: [{ id: 'H', name: '家用機', agents: [{ name: '乙在線', status: 'idle', partner_id: P2 }], offline_agents: list, archived_keys: [] }] }), [])
  try {
    await c.start()
    return c.snapshot().friends
  } finally {
    await c.stop()
  }
}
const groupsOf = (friends, o = {}) => rosterGroups(activeFriends(friends), { selfNode: 'H', ...o })

test('_2729_ 手機名單：補回的離線夥伴列出現在自己設備那組，排在線列之後，沒搜尋字也不被濾掉', async () => {
  const friends = await rosterOf([OFF('甲已關', { partner_id: P1 })])
  const off = friends.find(f => f.partnerId === P1)
  assert.ok(off, '核心合併後名單有離線列')
  assert.deepEqual([off.status, off.archived], ['offline', false])
  const groups = groupsOf(friends)
  const g = groups.find(x => x.node === 'H')
  assert.ok(g, '自己設備那一組存在')
  assert.deepEqual(g.items.map(f => [f.nick, f.status]), [['乙在線', 'online'], ['甲已關', 'offline']], '與在線列並列、離線排在後')
  assert.equal(groups.flatMap(x => x.items).filter(f => f.partnerId === P1).length, 1, '只出現在一組、一次')
  assert.deepEqual(groupsOf(friends, { query: '甲已關' }).find(x => x.node === 'H').items.map(f => f.nick), ['甲已關'], '搜尋離線列名字找得到')
})

test('_2729_ 手機名單反例：已封存的補回列不在一般設備組；同代號已有在線列時離線列被略過', async () => {
  const archivedRow = await rosterOf([OFF('丙封存', { partner_id: P1, archived: true })])
  assert.equal(archivedRow.find(f => f.partnerId === P1)?.archived, true, '核心合併後帶封存旗標')
  const nicksAll = o => groupsOf(o).flatMap(x => x.items).map(f => f.nick)
  assert.deepEqual(nicksAll(archivedRow), ['乙在線'], '封存的不在任何一組')
  // 同一代號：在線列（乙在線，P2）與改名前留下的離線列
  const dup = await rosterOf([OFF('舊名', { partner_id: P2 })])
  assert.deepEqual(groupsOf(dup).flatMap(x => x.items).map(f => [f.nick, f.status]), [['乙在線', 'online']], '離線的舊名列在任何一組都不出現')
})
