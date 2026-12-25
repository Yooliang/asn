// 夥伴卡住的本機提醒（todo-next-162）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createPartnerNoticePoller, nextNotices, noticeStillFor, noticeText, viewHint, waitingChatId } from '../../ui/lib/partner/partner-notice.mjs'; import { jsSource } from '../helpers/js-module.mjs'

test('每個代號都有固定的字，不認得的代號或內容不顯示', () => {
  for (const code of ['permission', 'trust', 'bypass_warning', 'login', 'usage_limit', 'usage_menu']) {
    const t = noticeText({ code, name: '甲' })
    assert.ok(t.title && t.body.includes('「甲」'), code)
  }
  for (const bad of [{ code: 'rm -rf /', name: '甲' }, { code: 'constructor', name: '甲' }, { code: 'login' }, { code: 'login', name: 7 }, null, {}]) {
    assert.equal(noticeText(bad), null, JSON.stringify(bad))
  }
})

test('權限詢問與外來訊息併進一般提醒：各跳一次，不再另開確認框', async () => {
  const items = [{ code: 'permission', name: '甲' }, { code: 'held_message', name: '乙' }, { code: 'login', name: '丙' }]
  const r = nextNotices(items)
  assert.deepEqual(r.fresh, items.map(i => ({ ...noticeText(i), pid: undefined, hideLogPath: true })), '三種都進 fresh')
  assert.equal('freshItems' in r, false)
  const shown = []
  const p = createPartnerNoticePoller({ fetch: async () => items, show: t => shown.push(t), setTimer: () => 0 })
  await p.tick()
  await p.tick()
  assert.equal(shown.length, 3, '只跳一次')
})

test('多帶的欄位不會顯示', () => {
  const t = noticeText({ code: 'permission', name: '甲', text: '畫面內容', detail: '指令內容' })
  assert.ok(!JSON.stringify(t).includes('畫面內容') && !JSON.stringify(t).includes('指令內容'))
})

test('同一個提示只提醒一次，消失後再出現才再提醒', () => {
  const item = { code: 'login', name: '甲' }
  let r = nextNotices([item])
  assert.equal(r.fresh.length, 1)
  r = nextNotices([item], r.seen)
  assert.equal(r.fresh.length, 0, '還在，不重複跳')
  r = nextNotices([], r.seen)
  assert.equal(r.fresh.length, 0)
  r = nextNotices([item], r.seen)
  assert.equal(r.fresh.length, 1, '消失後再出現')
  r = nextNotices([item, { code: 'login', name: '乙' }], r.seen)
  assert.equal(r.fresh.length, 1, '另一扇各算各的')
  assert.equal(nextNotices('不是清單').fresh.length, 0)
})

test('查失敗不影響下一輪，不會誤跳', async () => {
  const shown = []
  let fail = true
  const p = createPartnerNoticePoller({ fetch: async () => { if (fail) throw new Error('沒有這個命令'); return [{ code: 'login', name: '甲' }] }, show: t => shown.push(t), setTimer: () => 0 })
  await p.tick()
  assert.equal(shown.length, 0)
  fail = false
  await p.tick()
  assert.equal(shown.length, 1)
})

test('守門：命令只接在本機畫面，截圖模式不輪詢', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /if \(!info\.shot && partnerNoticeApi\) createPartnerNoticePoller/)
})

test('夥伴回答了：開著的提醒要收掉，別的提醒不動', async () => {
  const a = { code: 'login', name: '甲' }, b = { code: 'login', name: '乙' }
  let r = nextNotices([a, b])
  assert.deepEqual(r.gone, [])
  r = nextNotices([b], r.seen)
  assert.deepEqual(r.gone, [a])
  assert.equal(noticeStillFor(a, noticeText(a).body), true)
  assert.equal(noticeStillFor(a, noticeText(b).body), false, '別的夥伴的提醒不動')
  assert.equal(noticeStillFor(a, '開不了終端畫面'), false, '別種提醒不動')
  let list = [a]
  const gone = []
  const p = createPartnerNoticePoller({ fetch: async () => list, show: () => {}, onGone: i => gone.push(i), setTimer: () => 0 })
  await p.tick()
  list = []
  await p.tick()
  assert.deepEqual(gone, [a])
  await p.tick()
  assert.equal(gone.length, 1, '只通知一次')
})

test('畫面上的提示：只對這位夥伴、只有要回答的代號；沒有畫面內容', () => {
  assert.match(viewHint([{ code: 'permission', name: '甲' }], '甲'), /直接在下面的畫面按數字鍵回答/)
  assert.equal(viewHint([{ code: 'permission', name: '乙' }], '甲'), '')
  assert.equal(viewHint([{ code: 'login', name: '甲' }], '甲'), '', '登入、額度不是在畫面回答的')
  assert.equal(viewHint(null, '甲'), '')
})

test('守門：畫面元件會顯示提示', () => {
  const view = fs.readFileSync(new URL('../../ui/lib/term/term-view.mjs', import.meta.url), 'utf8')
  assert.ok(view.includes('term-view-ask') && view.includes('viewHint('))
})

test('#7986 等你處理的框：不放記錄檔，認得出是哪位、名單上有它才給「前往」', () => {
  const pid = 'p_0123456789abcdef0123'
  const [n] = nextNotices([{ code: 'permission', name: '小甲', partner_id: pid }]).fresh
  assert.deepEqual([n.pid, n.hideLogPath], [pid, true])
  const friends = new Map([[`n1/${pid}`, {}]])
  assert.equal(waitingChatId(n.pid, 'n1', friends), `n1/${pid}`)
  assert.equal(waitingChatId(n.pid, 'n2', friends), '')
  const [none] = nextNotices([{ code: 'permission', name: '小乙' }]).fresh
  assert.equal(waitingChatId(none.pid, 'n1', friends), '')
})

test('#7986 接線：等你處理的提醒走有「前往」的那一條，按了關掉框再開對話', () => {
  assert.match(jsSource('ui/pages/list/ads-terms.mjs'), /createPartnerNoticePoller\(\{[^\n]*show: showPartnerWaiting, onStill: fillPartnerWaiting,/)
  assert.match(jsSource('ui/pages/list/launch-state.mjs'), /export function fillPartnerWaiting\(item\) \{\s*if \(launchNotice\.open && noticeStillFor\(item, launchNotice\.body\)\) launchNotice\.goId = waitingChatId\(item\.partner_id, info\.node, core\.friends\)\s*\}/)
  assert.match(jsSource('ui/pages/list/launch-state.mjs'), /export function showPartnerWaiting\(notice\) \{\s*showLaunchNotice\(notice\)\s*launchNotice\.goId = waitingChatId\(notice\.pid, info\.node, core\.friends\)\s*\}/)
  assert.match(jsSource('ui/pages/list/launch-state.mjs'), /body: notice\.body, goId: '' \}\)/)
  assert.match(jsSource('ui/pages/list/list.html'), /<asn-launch-notice [^>]*@go="id => \{ closeLaunchNotice\(\); openChat\(id\) \}"/)
})

test('#7986 剛跳出來還認不出是哪位，之後認出來了：框不重跳，把是哪位補給它', async () => {
  const shown = [], still = []
  let items = [{ code: 'held_message', name: '小甲' }]
  const p = createPartnerNoticePoller({ fetch: async () => items, show: t => shown.push(t), onStill: i => still.push(i), setTimer: () => 0 })
  await p.tick()
  assert.deepEqual([shown.length, still.length], [1, 0])
  items = [{ ...items[0], partner_id: 'p_0123456789abcdef0123' }]
  await p.tick()
  assert.equal(shown.length, 1)
  assert.deepEqual(still.map(i => i.partner_id), ['p_0123456789abcdef0123'])
})
