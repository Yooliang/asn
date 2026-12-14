// #2479 名字根治（畫面端）：好友、對話記錄以夥伴代號為鍵，三件行為真的變了才加的測試：
//   ① 兩位夥伴互換名字，往來記錄不混在一起（舊程式以名字為鍵，換名後新信會寫進對方的記錄）
//   ② 舊格式（鍵是「節點/名字」）、沒有夥伴代號的本機存檔整筆忽略，不崩潰（帶代號的舊格式會搬成新格式，見 offline-partners-2729.test.mjs）
//   ③ 同一台電腦上兩位同名夥伴是兩位好友、各有各的對話（舊程式同名會併成一位）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, PID, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { normalizeLastChat } from '../../ui/lib/mobile/mobile-ops.mjs'
import { validChatId } from '../../ui/lib/chat/chat-pins.mjs'

const NAME = 'T-ASN'
const P1 = 'p_aaaaaaaaaaaaaaaaaaaa', P2 = 'p_bbbbbbbbbbbbbbbbbbbb'
const self = { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] }

async function setup({ members, store = memStore(), mails = [] }) {
  const relay = await startFakeRelay({ node: 'T', members })
  for (const [i, m] of mails.entries()) relay.mail(i + 1, m)
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store, selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  return { relay, core, store }
}
const texts = (core, id) => core.logOf(id).filter(m => m.k === 'them').map(m => m.text)

test('兩位夥伴互換名字：往來記錄各留在自己的鍵，不混在一起', async () => {
  const members = [self, { id: 'W', agents: [{ name: 'Alice', status: 'idle', partner_id: P1 }, { name: 'Bob', status: 'idle', partner_id: P2 }] }]
  const { relay, core } = await setup({ members, mails: [
    { from_agent: 'Alice', from_partner_id: P1, body: '我是第一位' },
    { from_agent: 'Bob', from_partner_id: P2, body: '我是第二位' },
  ] })
  await core.start()
  assert.deepEqual(texts(core, `W/${P1}`), ['我是第一位'])
  assert.deepEqual(texts(core, `W/${P2}`), ['我是第二位'])
  // 互換名字：第一位改叫 Bob、第二位改叫 Alice（後台名單與來信的寄件名都換了，代號不變）
  relay.members = [self, { id: 'W', agents: [{ name: 'Bob', status: 'idle', partner_id: P1 }, { name: 'Alice', status: 'idle', partner_id: P2 }] }]
  relay.mail(10, { from_agent: 'Bob', from_partner_id: P1, body: '換名後第一位又說話' })
  relay.mail(11, { from_agent: 'Alice', from_partner_id: P2, body: '換名後第二位又說話' })
  await core.refreshRoster(); await core.pull()
  assert.deepEqual(texts(core, `W/${P1}`), ['我是第一位', '換名後第一位又說話'], '第一位的記錄只有第一位說的話')
  assert.deepEqual(texts(core, `W/${P2}`), ['我是第二位', '換名後第二位又說話'], '第二位的記錄只有第二位說的話')
  const byId = new Map(core.snapshot().friends.map(f => [f.id, f]))
  assert.equal(byId.get(`W/${P1}`).agent, 'Bob', '名字跟著後台換，鍵不變')
  assert.equal(byId.get(`W/${P2}`).agent, 'Alice')
  assert.equal(byId.size, 2, '沒有因為換名多出或少掉好友')
  await core.stop(); await relay.close()
})

test('舊格式（鍵是「節點/名字」）且沒有夥伴代號的本機存檔整筆忽略：不崩潰，新格式的照讀', async () => {
  const store = memStore({
    friends: [
      { id: 'W/Alice', node: 'W', agent: 'Alice', nick: 'Alice', psm: '', lastAt: 1, known: true },   // 舊格式：沒有 partnerId、鍵是名字
      { id: `W/${P1}`, partnerId: P1, node: 'W', agent: 'Alice', nick: 'Alice', psm: '', lastAt: 1, known: true },   // 新格式
    ],
    logs: { 'W/Alice': [{ k: 'them', text: '舊鍵的記錄', t: 1 }], [`W/${P1}`]: [{ k: 'them', text: '新鍵的記錄', t: 2 }] },
    lastChat: 'W/Alice',
  })
  const { relay, core } = await setup({ members: [self], store })
  await assert.doesNotReject(() => core.start(), '讀到舊格式存檔不能崩潰')
  const ids = core.snapshot().friends.map(f => f.id)
  assert.deepEqual(ids, [`W/${P1}`], '只剩新格式的那一位；舊格式的不長成好友')
  assert.deepEqual(texts(core, `W/${P1}`), ['新鍵的記錄'])
  assert.deepEqual(core.logOf('W/Alice'), [], '舊鍵的記錄不讀進來、也不併到新鍵')
  // 釘選與最後聊天對象同理：舊格式的鍵不是合法的對話鍵
  assert.equal(validChatId('W/Alice'), false)
  assert.equal(normalizeLastChat('W/Alice'), '')
  assert.equal(validChatId(`W/${P1}`), true)
  assert.equal(normalizeLastChat(`W/${P1}`), `W/${P1}`)
  await core.stop(); await relay.close()
})

test('同一台電腦上兩位同名夥伴是兩位好友：各有各的對話，來信照代號歸位', async () => {
  const members = [self, { id: 'W', agents: [{ name: '小幫手', status: 'idle', partner_id: P1, cwd_label: 'a' }, { name: '小幫手', status: 'busy', partner_id: P2, cwd_label: 'b' }] }]
  const { relay, core } = await setup({ members, mails: [
    { from_agent: '小幫手', from_partner_id: P1, body: '甲說' },
    { from_agent: '小幫手', from_partner_id: P2, body: '乙說' },
  ] })
  await core.start()
  const friends = core.snapshot().friends.filter(f => ['小幫手'].includes(f.agent))
  assert.deepEqual(friends.map(f => f.id).sort(), [`W/${P1}`, `W/${P2}`], '同名也是兩位好友')
  assert.deepEqual(texts(core, `W/${P1}`), ['甲說'])
  assert.deepEqual(texts(core, `W/${P2}`), ['乙說'])
  assert.equal(PID('W', '小幫手') === P1, false, '（確認這則測試沒有誤用名字算出的代號）')
  assert.notEqual(fid('W', '小幫手'), `W/${P1}`)
  await core.stop(); await relay.close()
})
