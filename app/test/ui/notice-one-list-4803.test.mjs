import test from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { ASK_KIND, buildLocalNotices } from '../../ui/lib/notice/notice-local.mjs'
import { lineRows } from '../../ui/lib/chat/line-chat.mjs'

test('#4803 等你選擇的夥伴列成一則本機通知：寫誰在等、按「前往」、不能關', () => {
  const rows = buildLocalNotices({ asks: [{ id: 'f3', nick: '小丁' }, { nick: '沒編號' }] })
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].kind, rows[0].title, rows[0].friendId, rows[0].dismissible], [ASK_KIND, '小丁 等待選擇', 'f3', false])
  assert.deepEqual(rows[0].actions.map(a => [a.id, a.label, a.disabled]), [['open', '前往', false]])
  assert.deepEqual(buildLocalNotices({ asks: [] }), [])
})

test('#4803 本機通知夾在對話裡，不接在前一位後面，也不改變後一則的連續判斷', () => {
  const t = Date.now()
  const log = [{ k: 'them', t, text: 'a', dev: 'x' }, { k: 'local', t: t + 1, id: 'l' }, { k: 'them', t: t + 2, text: 'b', dev: 'x' }]
  assert.deepEqual(lineRows(log).map(r => Boolean(r.cont)), [false, false, false])
})

test('#4803 守門：通知頁整頁只有一個清單，沒有上方本機卡片區和底部待處理列', () => {
  const page = jsSource('ui/parts/notice-page.mjs')
  assert.doesNotMatch(page, /<ul class="m-notice-go"|noticeGoRows|<\/header>\s*<asn-notice-list/)
  assert.match(page, /<template #local-item="\{ m \}"><asn-notice-list :rows="\[m\.row\]"/)
  assert.match(page, /<template #msg-extra="\{ m \}"><div class="m-notice-go" v-if="m\.go">/)
  assert.doesNotMatch(jsSource('ui/pages/list/list.html'), /narrowNotice\.gos/)
  assert.match(jsSource('ui/pages/list/list.js'), /useNarrowNotice\(\{[\s\S]*?locals: localNotices,/)
})

test('#4803 守門：對話窗格留兩個位置給通知頁（本機通知列、每一則自己的按鈕），預設都是空的', () => {
  const t = jsSource('ui/lib/chat/chatpane/template.mjs')
  assert.match(t, /<slot v-if="m\.k === 'local'" name="local-item" :m="m" :i="i"><\/slot>\s*<div v-else-if="m\.k === 'sys'"/)
  assert.match(t, /<slot name="msg-extra" :m="m" :i="i"><\/slot>\s*<div class="dup-act"/)
})

test('#4803 守門：點本機的「等待選擇」、認得出是哪個對話的失敗通知，開那位夥伴的對話，其他本機通知照舊走確認框', () => {
  const js = jsSource('ui/pages/list/list.js'), html = jsSource('ui/pages/list/list.html')
  assert.match(js, /const actLocalNotice = \(row, id\) => \(row\.friendId \? openChat\(row\.friendId\) : askLocalNotice\(row, id\)\)/)
  assert.equal(html.split('@action="actLocalNotice"').length - 1, 2, '窄版通知頁與寬版清單各一處')
  assert.doesNotMatch(html, /@action="askLocalNotice"/)
})
