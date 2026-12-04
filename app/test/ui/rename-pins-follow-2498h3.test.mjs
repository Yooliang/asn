// #2498 H3：名單上同一位夥伴（同夥伴編號）換了名字，釘選與最後聊天對象要跟著搬，不能悄悄消失。
// 資料形狀照 rename-ghost.test.mjs（後台名單的成員與夥伴編號、本機記住的舊名那筆）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { isPinned, normalizePins, renamedChatId, togglePin } from '../../ui/lib/chat/chat-pins.mjs'
import { movedLastChat } from '../../ui/lib/mobile/mobile-ops.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const PID = 'p_0123456789abcdef0123'
const member = agents => ({ members: [{ id: 'N1', name: '電腦', agents: agents.filter(a => a.online !== false), offline_agents: agents.filter(a => a.online === false) }] })
const mk = (list, store) => new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

// 本機記住舊名 N1/error（有夥伴編號），名單上換成 N1/VM管理
async function renamedRun() {
  const store = memStore({
    friends: [{ id: 'N1/error', node: 'N1', agent: 'error', nick: 'error', partnerId: PID, lastAt: 500, known: true }],
    logs: { 'N1/error': [{ k: 'them', text: '你好', t: 500, id: 'b' }] },
  })
  const c = mk(() => member([{ name: 'VM管理', online: true, status: 'idle', partner_id: PID }]), store)
  const moves = []
  c.on('renamed', m => moves.push(m))
  await c.start()
  await c.stop()
  return moves
}

test('#2498 H3 核心：同夥伴編號換名時發出 renamed（舊位址到新位址）', async () => {
  assert.deepEqual(await renamedRun(), [{ from: 'N1/error', to: 'N1/VM管理' }])
})

test('#2498 H3 電腦：renamed 帶出的搬移套進釘選，釘選跟到新名', async () => {
  const pins = togglePin(normalizePins(null), 'N1/error').state
  assert.ok(isPinned(pins, 'N1/error'))
  let next = pins
  for (const { from, to } of await renamedRun()) next = renamedChatId(next, from, to)
  assert.ok(isPinned(next, 'N1/VM管理'))
  assert.ok(!isPinned(next, 'N1/error'))
})

test('#2498 H3 手機：最後聊天對象是舊名那位就跟到新名，別位不動', () => {
  assert.equal(movedLastChat('N1/error', 'N1/error', 'N1/VM管理'), 'N1/VM管理')
  assert.equal(movedLastChat('N1/別人', 'N1/error', 'N1/VM管理'), 'N1/別人')
  assert.equal(movedLastChat('', 'N1/error', 'N1/VM管理'), '')
})

test('#2498 H3 接線：電腦與手機的入口都收 renamed 並走既有的 renamedChatId 搬釘選', () => {
  const list = jsSource('ui/pages/list/list.js'), m = jsSource('ui/pages/m/m.js')
  assert.match(list, /core\.on\('renamed'[^\n]*renamedPinId\(chatPins\.value/)
  assert.match(m, /core\.on\('renamed'[^\n]*renamedPinId\(prefs\.chatPins[^\n]*movedLastChat\(lastChat\.value/)
})
