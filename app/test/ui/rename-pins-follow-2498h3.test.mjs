// #2498 H3 → #2479：名單上同一位夥伴（同夥伴代號）換了名字，釘選與最後聊天對象本來要「跟著搬」。
// 名字根治之後鍵就是代號、改名不換鍵：釘選、最後聊天對象、往來記錄都不用搬，也不會有「renamed」事件、搬家函式。
// 這個檔留著，把「改名後這些資料都還在原位」守住（資料形狀照 rename-ghost.test.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import * as chatPins from '../../ui/lib/chat/chat-pins.mjs'
import * as mobileOps from '../../ui/lib/mobile/mobile-ops.mjs'
import { isPinned, normalizePins, pinnedTargets, togglePin } from '../../ui/lib/chat/chat-pins.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const PID = 'p_0123456789abcdef0123'
const KEY = `N1/${PID}`   // 這位夥伴的對話鍵：節點/代號，改名不換
const member = agents => ({ members: [{ id: 'N1', name: '電腦', agents: agents.filter(a => a.online !== false), offline_agents: agents.filter(a => a.online === false) }] })
const mk = (list, store) => new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })

// 本機記住舊名 error（鍵是節點/代號），名單上同一個代號換成 VM管理
async function renamedRun() {
  const store = memStore({
    friends: [{ id: KEY, node: 'N1', agent: 'error', nick: 'error', partnerId: PID, lastAt: 500, known: true }],
    logs: { [KEY]: [{ k: 'them', text: '你好', t: 500, id: 'b' }] },
  })
  const c = mk(() => member([{ name: 'VM管理', online: true, status: 'idle', partner_id: PID }]), store)
  const moves = []
  c.on('renamed', m => moves.push(m))
  await c.start()
  const out = { moves, friends: [...c.friends.values()], log: c.logOf(KEY), unnumbered: c.snapshot().unnumbered }
  await c.stop()
  return out
}

test('#2498 H3 核心：同夥伴代號換名＝同一個鍵、名字更新、往來記錄還在，不發任何搬移事件，名單上沒有留下舊名的鬼', async () => {
  const r = await renamedRun()
  assert.deepEqual(r.moves, [], '不再有 renamed 事件')
  const mine = r.friends.filter(f => f.node === 'N1')
  assert.deepEqual(mine.map(f => f.id), [KEY], '只有一筆，鍵還是節點/代號')
  assert.equal(mine[0].agent, 'VM管理', '顯示的名字換成新的')
  assert.equal(mine[0].partnerId, PID)
  assert.deepEqual(r.log.map(m => m.text), ['你好'], '往來記錄還在原本的鍵底下')
  assert.equal(r.unnumbered, 0)
})

test('#2498 H3 電腦：改名後釘選還在原鍵、對得到改名後的那位（不用搬）', async () => {
  const pins = togglePin(normalizePins(null), KEY).state
  assert.ok(isPinned(pins, KEY))
  const r = await renamedRun()
  assert.ok(isPinned(pins, KEY), '釘選紀錄沒動')
  assert.deepEqual(pins.unpinned, [], '沒有留取消紀錄')
  const shown = pinnedTargets(pins, r.friends, [])
  assert.deepEqual(shown.map(t => t.id), [KEY], '釘選對得到改名後那位')
  assert.equal(shown[0].friend.agent, 'VM管理')
})

test('#2498 H3 手機：最後聊天對象存的鍵不變，改名後還是對得到同一位；搬家函式已刪', async () => {
  const lastChat = KEY
  const r = await renamedRun()
  assert.equal(r.friends.find(f => f.id === lastChat)?.agent, 'VM管理')
  assert.equal('movedLastChat' in mobileOps, false)
  assert.equal('renamedChatId' in chatPins, false)
})

test('#2498 H3 接線：電腦與手機都不再收 renamed、不搬釘選與最後聊天對象', () => {
  const list = jsSource('ui/pages/list/list.js'), m = jsSource('ui/pages/m/m.js')
  for (const [name, src] of [['list', list], ['m', m]]) {
    assert.doesNotMatch(src, /core\.on\('renamed'/, `${name}：不再收 renamed`)
    assert.doesNotMatch(src, /renamedPinId|renamedChatId|movedLastChat/, `${name}：沒有搬釘選／最後聊天對象的呼叫`)
  }
})
