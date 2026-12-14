// #3066 對話裡的系統小字：只認 kind（sys:<代碼>），不比對內文。
// 還原驗證：pull 拿掉 takeChatNote → 即時那支紅；entriesOf 拿掉那一行 → 往來記錄那支紅；opLineNote 不看 noted → 本機記錄那支紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { cleanRow, entriesOf, mergeHistory } from '../../ui/lib/chat/history.mjs'
import { opLineNote } from '../../ui/lib/mobile/mobile-ops.mjs'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const FID = fid('W', 'W-政策')
const T1 = '2026-10-22T08:01:00Z'
const LINES = {
  handover_ok: 'W-政策 已換班，新視窗接手了。',
  handover_noshow: 'W-政策 換班未完成：舊視窗已關閉，新視窗沒有出現。',
  handover_kept: 'W-政策 沒有換班，舊視窗還在。',
}

test('即時收到：畫成系統小字，不算未讀、不提示、照常確認收到；同一封不重複', async () => {
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }]
  const relay = await startFakeRelay({ node: 'T', members })
  const acked = []
  const base = httpTransport(relay.url, NAME)
  const core = new AsnCore({ transport: { ...base, ack: async ids => { acked.push(...ids); return base.ack(ids) } }, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  const notified = []
  core.on('notify', e => notified.push(e))
  await core.start()
  Object.keys(LINES).forEach((code, i) => relay.mail(i + 1, { to_agent: NAME, from_node: 'W', from_agent: 'W-政策', created_at: T1, kind: `sys:${code}`, body: '給舊版看的字' }))
  await core.pull()
  const log = core.logOf(FID)
  assert.deepEqual(log.map(m => [m.k, m.text]), Object.values(LINES).map(t => ['sys', t]))
  assert.equal(core.friends.get(FID).unread, 0)
  assert.deepEqual(notified, [])
  assert.deepEqual([...acked].sort(), [U(1), U(2), U(3)])
  assert.equal(mergeHistory(log, [{ id: U(1), dir: 'them', kind: 'sys:handover_ok', body: 'x', created_at: T1 }], 'W-政策').added, 0)
  await core.stop(); await relay.close()
})

test('往來記錄（重開、換裝置）：一樣是小字；清單外的新代碼照後台的內文；沒有 kind 的同一句仍是一般訊息', () => {
  const row = (kind, body) => entriesOf(cleanRow({ id: U(1), dir: 'them', body, created_at: T1, ...(kind ? { kind } : {}) }), 'W-政策')
  assert.deepStrictEqual(row('sys:handover_kept', 'x'), [{ k: 'sys', rid: U(1), text: LINES.handover_kept, t: Date.parse(T1), event: true }])
  assert.equal(row('sys:later_code', '後台給的句子')[0].text, '後台給的句子')
  assert.equal(row(null, LINES.handover_kept)[0].k, 'them')
})

test('操作結果帶 noted 就不另寫本機那行；舊電腦沒帶照舊', () => {
  for (const status of ['ok', 'failed']) {
    const line = result => opLineNote({ op: 'handover', name: '甲', seq: 1, view: opProgressView({ status, op: 'handover', detail: '原因', result }, { op: 'handover' }) })
    assert.equal(line({ noted: true }).record, false, status)
    assert.equal(line(null).record, true, status)
  }
})
