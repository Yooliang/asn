import fs from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { overlayPresence } from '../../ui/lib/partner/presence-status.mjs'
import { startFakeRelay, PID, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const P = n => PID('W', n)
const members = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }, { name: 'T-本機', status: 'idle', cwd_label: 'a' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy' }, { name: 'W-忙', status: 'working', cwd_label: 'x' }, { name: 'W-斷線', status: 'idle', online: false, cwd_label: 'y' }] },
  { id: 'X', agents: [{ name: 'X-別台', status: 'idle', cwd_label: 'policy' }] },
  { id: 'C', kind: 'cloud', machine: '雲端代理', agents: [{ name: 'C-雲', status: 'idle', cwd_label: 'c' }] },
]

async function boot(list = members()) {
  const relay = await startFakeRelay({ node: 'T', members: list })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const at = (node, name) => core.snapshot().friends.find(f => f.id === fid(node, name))
  return { relay, core, at, close: async () => { await core.stop(); await relay.close() } }
}

const joined = by_node => ({ joined: true, by_node })

test('#5111 對方在 Presence 裡有這位：用 Presence 的狀態；等回答也帶出需要你回應', async () => {
  const { core, at, close } = await boot()
  assert.equal(at('W', 'W-政策').status, 'online')
  core.setPresence(joined({ W: { [P('W-政策')]: 'b', [P('W-忙')]: 'w' } }))
  assert.equal(at('W', 'W-政策').status, 'busy')
  assert.equal(at('W', 'W-忙').status, 'away')
  assert.equal(at('W', 'W-忙').needsInput, true)
  await close()
})

test('#5111 Presence 裡沒有這位或沒有這台：名單的值不動，更不會被當成閒', async () => {
  const { core, at, close } = await boot()
  core.setPresence(joined({ W: { [P('W-政策')]: 'b' } }))
  assert.equal(at('W', 'W-忙').status, 'busy')
  core.setPresence(joined({}))
  assert.equal(at('W', 'W-忙').status, 'busy')
  core.setPresence(joined({ Z: { [P('W-忙')]: 'i' } }))
  assert.equal(at('W', 'W-忙').status, 'busy')
  await close()
})

test('#5111 對方離開 Presence：那台全部退回名單值（含需要回應的記號）', async () => {
  const { core, at, close } = await boot()
  core.setPresence(joined({ W: { [P('W-政策')]: 'b', [P('W-忙')]: 'w' } }))
  core.setPresence(joined({}))
  assert.equal(at('W', 'W-政策').status, 'online')
  assert.equal(at('W', 'W-忙').status, 'busy')
  assert.equal(at('W', 'W-忙').needsInput, false)
  assert.equal(at('W', 'W-政策').fromPresence, undefined)
  await close()
})

test('#5111 名單說離線的不被拉上線；名單才有的狀態（額度用完等）不被蓋掉', async () => {
  const list = members()
  list[1].agents.push({ name: 'W-額度', status: 'quota', cwd_label: 'q' })
  const { core, at, close } = await boot(list)
  assert.equal(at('W', 'W-斷線').status, 'offline')
  assert.equal(at('W', 'W-額度').status, 'quota')
  core.setPresence(joined({ W: { [P('W-斷線')]: 'b', [P('W-額度')]: 'i' } }))
  assert.equal(at('W', 'W-斷線').status, 'offline')
  assert.equal(at('W', 'W-額度').status, 'quota')
  await close()
})

test('#5111 雲端代理只用名單的值', async () => {
  const { core, at, close } = await boot()
  assert.equal(at('C', 'C-雲').status, 'online')
  core.setPresence(joined({ C: { [PID('C', 'C-雲')]: 'b' } }))
  assert.equal(at('C', 'C-雲').status, 'online')
  await close()
})

test('#5111 同一個夥伴代號在別台的 Presence 也有：只信名單所在的那台', async () => {
  const { core, at, close } = await boot()
  core.setPresence(joined({ X: { [P('W-政策')]: 'b' } }))
  assert.equal(at('W', 'W-政策').status, 'online')
  core.setPresence(joined({ X: { [P('W-政策')]: 'b' }, W: { [P('W-政策')]: 'w' } }))
  assert.equal(at('W', 'W-政策').status, 'away')
  await close()
})

test('#5111 這台自己的夥伴不被 Presence 蓋（本機現讀優先）', async () => {
  const { core, at, close } = await boot()
  core.setPresence(joined({ T: { [PID('T', 'T-本機')]: 'b' } }))
  assert.equal(at('T', 'T-本機').status, 'online')
  await close()
})

test('#5111 加入失敗（joined 為 false）：就算帶著內容也全部退回名單值', async () => {
  const { core, at, close } = await boot()
  core.setPresence(joined({ W: { [P('W-政策')]: 'b' } }))
  core.setPresence({ joined: false, by_node: { W: { [P('W-政策')]: 'b' } } })
  assert.equal(at('W', 'W-政策').status, 'online')
  await close()
})

test('#5111 重拉名單後 Presence 仍套在新名單上；名單改成離線就以名單為準', async () => {
  const list = members()
  const { core, at, relay, close } = await boot(list)
  core.setPresence(joined({ W: { [P('W-政策')]: 'b' } }))
  list[1].agents[0].status = 'idle'
  await core.refreshRoster()
  assert.equal(at('W', 'W-政策').status, 'busy')
  list[1].agents[0].online = false
  await core.refreshRoster()
  assert.equal(at('W', 'W-政策').status, 'offline')
  list[1].agents[0].online = true
  await core.refreshRoster()
  core.setPresence(joined({}))
  assert.equal(at('W', 'W-政策').status, 'online')
  await close()
  void relay
})

test('#5111 壞的內容與不認得的狀態碼：略過，不丟錯、不改狀態', async () => {
  const { core, at, close } = await boot()
  for (const bad of [null, undefined, 'x', 7, [], { joined: true }, { joined: true, by_node: 'x' }, { joined: true, by_node: { W: 'x' } }, joined({ W: { [P('W-政策')]: 'z' } })]) {
    core.setPresence(bad)
    assert.equal(at('W', 'W-政策').status, 'online')
  }
  await close()
})

test('#5111 純函式：沒有任何變動回 null（呼叫端不用重畫）', () => {
  const f = { id: 'W/p', node: 'W', partnerId: P('W-政策'), status: 'online', backendStatus: 'online' }
  assert.equal(overlayPresence(new Map([['W/p', f]]), 'T', null), null)
  assert.equal(overlayPresence(new Map([['W/p', f]]), 'T', joined({ W: { [P('W-政策')]: 'i' } })).get('W/p').fromPresence, true)
})

test('#5111 接線：畫面主頁收到 relay-presence 就交給 AsnCore', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /core\.on\('relay-presence', p => core\.setPresence\(p\)\)/)
})
