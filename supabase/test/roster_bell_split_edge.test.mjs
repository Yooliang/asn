import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseAsnPresence } from '../functions/_shared/asn_presence.ts'
import { reportPresenceReady } from '../functions/_shared/roster_bell.ts'

const index = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const base = { window_name: '家用', version: '0.3.5', status: 'online', psm: null, platform: 'linux', foreground: null }

function fakeRpc(reply = { data: { ok: true }, error: null }) {
  const calls = []
  return { calls, rpc: (fn, args) => { calls.push([fn, args]); return Promise.resolve(reply) } }
}

test('在線回報：presence_ready 只收布林；舊版不帶就沒有這個欄位（舊版一律當不支援）', () => {
  assert.equal(parseAsnPresence({ ...base, presence_ready: true }).presence_ready, true)
  assert.equal(parseAsnPresence({ ...base, presence_ready: false }).presence_ready, false)
  for (const bad of ['true', 1, 0, null, {}, []]) assert.equal('presence_ready' in parseAsnPresence({ ...base, presence_ready: bad }), false, String(bad))
  assert.equal('presence_ready' in parseAsnPresence(base), false)
  assert.deepEqual(Object.keys(parseAsnPresence(base)).sort(), ['foreground', 'platform', 'psm', 'status', 'version', 'window_name'])
})

test('回報支援：舊版沒帶旗標，一次資料庫都不打', async () => {
  const f = fakeRpc()
  await reportPresenceReady(f.rpc, 'pc1', parseAsnPresence(base))
  assert.deepEqual(f.calls, [])
})

test('回報支援：帶 true 就回報支援；帶 false 就清掉；關機（offline）那次一律清掉', async () => {
  const f = fakeRpc()
  await reportPresenceReady(f.rpc, 'pc1', parseAsnPresence({ ...base, presence_ready: true }))
  await reportPresenceReady(f.rpc, 'pc1', parseAsnPresence({ ...base, presence_ready: false }))
  await reportPresenceReady(f.rpc, 'pc1', parseAsnPresence({ ...base, presence_ready: true, status: 'offline' }))
  assert.deepEqual(f.calls, [
    ['asn_relay_set_presence_ready', { p_node: 'pc1', p_ready: true }],
    ['asn_relay_set_presence_ready', { p_node: 'pc1', p_ready: false }],
    ['asn_relay_set_presence_ready', { p_node: 'pc1', p_ready: false }],
  ])
})

test('回報支援：節點代號只用金鑰查出來的，不收內文的；資料庫舊版找不到函式或被拒都只記 log、不丟錯（新 Edge 配舊資料庫）', async () => {
  const warns = []
  const warn = console.warn
  console.warn = (...a) => warns.push(a)
  try {
    for (const reply of [{ data: null, error: { message: 'Could not find the function' } }, { data: { error: 'not_found' }, error: null }]) {
      const f = fakeRpc(reply)
      await reportPresenceReady(f.rpc, 'pc1', { status: 'online', presence_ready: true, node: '別人' })
      assert.equal(f.calls[0][1].p_node, 'pc1')
    }
  } finally { console.warn = warn }
  assert.equal(warns.length, 2)
  assert.ok(warns.every(w => w[0] === 'set_presence_ready'))
})

test('接線：relay 在線回報用金鑰查出的節點呼叫回報支援；原本那支資料庫函式的參數沒多一個旗標', () => {
  assert.match(index, /await reportPresenceReady\(async \(fn, args\) => await db\.rpc\(fn, args\), me\.id, p\);/)
  const a = index.indexOf('"asn_relay_asn_presence_set"')
  assert.doesNotMatch(index.slice(a, index.indexOf('});', a)), /ready/)
})
