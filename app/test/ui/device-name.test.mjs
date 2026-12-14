// 設備顯示名：前台一律用該設備 ASN 設的名字（nodes.name），沒有就「未命名設備」，不顯示節點代號。
// 舊版收發室「沒有收到回覆」提醒信：已沒有寄件端，畫面不再用內文句型認它，照一般系統通知顯示在「通知」對話（#2812）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UNNAMED_DEVICE } from '../../ui/lib/chat/text.mjs'
import { NOTICE_ID } from '../../ui/lib/notice/notice.mjs'
import { buildFriends, groupByDevice } from '../../ui/lib/roster/roster.mjs'
import { deviceTabs } from '../../ui/lib/roster/tabs.mjs'
import { groupItems, pageTabs } from '../../ui/lib/roster/dims.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, U, fid, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const WF = fid('W', 'W-政策')   // 對話鍵＝節點/夥伴代號
// 名單的視窗列要帶夥伴代號才會列成好友（withCodes 替沒寫 partner_id 的列補上固定假代號）
const MEMBERS = [
  { id: 'w02', agents: [{ name: 'claude-8b', status: 'idle' }] },                  // 沒設名字
  { id: 'H', name: '  家用機  ', agents: [{ name: '家用若莉', status: 'idle' }] },   // 有設名字（頭尾空白去掉）
  { id: 'cloud', name: '', agents: [{ name: '雲端', status: 'idle' }] },
].map(withCodes)

test('buildFriends：device＝節點名（去空白），沒有就空字串，不再退回節點代號', () => {
  const f = buildFriends(MEMBERS, { selfNode: 'x', selfName: 'x-ASN' })
  assert.deepEqual(f.map(x => [x.node, x.device]), [['w02', ''], ['H', '家用機'], ['cloud', '']])
})

test('分組標題與頁籤：有名字用名字，沒有「未命名設備」，全程看不到節點代號', () => {
  const f = buildFriends(MEMBERS, { selfNode: 'x', selfName: 'x-ASN' })
  const labels = [
    ...groupByDevice(f, { selfNode: 'x' }).map(g => g.label),
    ...groupItems(f, 'device', { selfNode: 'x' }).map(g => g.label),
    ...deviceTabs(f, { selfNode: 'x', selfName: 'x-ASN', nodeOrder: ['w02', 'H', 'cloud'] }).all.map(t => t.label),
    ...pageTabs(f, 'device', { selfNode: 'x', selfName: 'x-ASN', nodeOrder: ['w02', 'H', 'cloud'] }).all.map(t => t.label),
  ]
  for (const code of ['w02', 'cloud', 'x']) assert.ok(!labels.includes(code), `標題不該是節點代號 ${code}`)
  assert.ok(labels.includes('家用機') && labels.includes('電腦（W02）') && labels.includes('電腦（LOUD）') && !labels.includes(UNNAMED_DEVICE) && labels.includes('x-ASN'))
})

test('本機分組與頁籤用自己的視窗名；離線的舊好友（存檔裡沒有 device）不蓋掉已知名字', () => {
  const f = [
    { id: 'H/舊', node: 'H', agent: '舊', nick: '舊', status: 'offline' },
    { id: 'H/新', node: 'H', agent: '新', nick: '新', status: 'online', device: '家用機' },
    { id: 'S/a', node: 'S', agent: 'a', nick: 'a', status: 'online', device: 'S 裝置名' },
  ]
  assert.equal(groupItems(f, 'device', { selfNode: 'S', selfName: '我的視窗' }).find(g => g.items.some(i => i.node === 'S')).label, '我的視窗')
  assert.equal(groupItems(f, 'device', { selfNode: 'S' }).find(g => g.items.some(i => i.node === 'H')).label, '家用機')
  assert.equal(deviceTabs(f, { selfNode: 'S', selfName: '我的視窗' }).all.find(t => t.key === 'H').label, '家用機')
})

const NAME = 'T-ASN'
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] },
]
async function setup() {
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  const notes = []
  core.on('notify', n => notes.push(n))
  await core.start()
  return { relay, core, notes }
}
const NOTICE = '[收發室] W-政策 先前一直在忙，等了約 12 分鐘仍沒有經收發室收到回覆（對方若已另外回信可忽略）。'

test('端到端：舊句型的提醒信（沒有信件類別、寄件名是收發室）照一般系統通知進「通知」對話，不被丟掉，自己寄出的那則不標未回', async t => {
  const { relay, core } = await setup()
  t.after(async () => { await core.stop(); await relay.close() })
  assert.equal((await core.send(WF, '請幫我查')).ok, true)
  relay.mail(1, { from_node: 'W', from_agent: 'W-收發室', body: NOTICE, reply_to: U(901) })
  await core.pull('test')
  assert.deepEqual(core.logOf(WF).map(m => [m.k, m.unanswered]), [['me', undefined]])
  assert.deepEqual(core.logOf(NOTICE_ID).map(m => [m.k, m.text]), [['them', NOTICE]])
  assert.ok(!core.snapshot().friends.some(f => f.agent === 'W-收發室'), '收發室不變成好友')
  assert.equal(relay.mails[0].acked, true)
})

test('端到端：舊句型提醒信對不到自己寄出的那則（reply_to 對不上或沒有）一樣顯示在「通知」對話，沒有信被吞掉', async t => {
  const { relay, core } = await setup()
  t.after(async () => { await core.stop(); await relay.close() })
  await core.send(WF, '請幫我查')
  relay.mail(1, { from_node: 'W', from_agent: 'W-收發室', body: NOTICE, reply_to: U(555) })
  relay.mail(2, { from_node: 'W', from_agent: 'W-收發室', body: NOTICE, reply_to: null })
  await core.pull('test')
  assert.deepEqual(core.logOf(WF).map(m => [m.k, m.unanswered]), [['me', undefined]])
  assert.deepEqual(core.logOf(NOTICE_ID).map(m => m.k), ['them', 'them'])
  assert.equal(relay.mails.every(m => m.acked), true)
})

test('端到端：同一個視窗的正常回信照舊進對話與提示', async () => {
  const { relay, core, notes } = await setup()
  await core.send(WF, '請幫我查')
  relay.mail(1, { from_agent: 'W-政策', body: '查好了', reply_to: U(901) })
  await core.pull('test')
  assert.deepEqual(core.logOf(WF).map(m => m.k), ['me', 'them'])
  assert.equal(notes.length, 1)
  await core.stop(); await relay.close()
})
