import test from 'node:test'
import assert from 'node:assert/strict'
import { PLAIN_LINE_SOURCE, plainLine } from '../../ui/lib/chat/plain-line.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { notifyToast } from '../../ui/lib/notice/toast-notify.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const REPLY = '**結論：可以**\n\n- 第一點 `npm test`\n- [連結](https://example.com)\n\n| a | b |\n|---|---|\n| 1 | 2 |'
const SAID = '結論：可以 第一點 npm test 連結 a b 1 2'

test('排版過的訊息變成一行字：符號不見、連結只剩文字，字都在', () => {
  assert.equal(plainLine(REPLY), SAID)
  assert.equal(plainLine('# 標題\n內文 :)'), '標題 內文 🙂')
  assert.equal(plainLine('```js\nconst a = 1\n```\n好'), 'const a = 1 好')
})

test('一般文字照原樣：算式、底線檔名、尖括號、網址都不動；只有符號的訊息不變成空白', () => {
  for (const s of ['2 * 3 = 6', '檔名_v2_final', '<b>x</b> & "y"', 'https://a.com/x_y_z', '---']) assert.equal(plainLine(s), s)
  assert.equal(plainLine('早安\n  今天呢'), '早安 今天呢')
  for (const s of ['', '  \n ', null, undefined]) assert.equal(plainLine(s), '')
})

test('在粗體或程式碼中間被截斷也不露出符號，刪節號留著', () => {
  assert.equal(plainLine('**結論：這個很長…'), '結論：這個很長…')
  assert.equal(plainLine('用 `npm run…'), '用 npm run…')
  assert.equal(plainLine('**好** - [說明](https://exa…'), '好 - 說明…')
  assert.equal(plainLine(`**${'字'.repeat(PLAIN_LINE_SOURCE * 2)}**`, 80), '字'.repeat(80))
  assert.equal([...plainLine('😀'.repeat(50), 10)].length, 10, '表情不會切成一半')
})

test('名單最後一句、群組最後一句都是一行字；系統訊息照原樣', () => {
  assert.equal(lastWords([{ k: 'them', text: REPLY, t: 1 }]), SAID)
  const row = extra => roomItems([{ id: 'r1', name: '群', members: [], last_from_name: '甲', last_body: '**好** 了', ...extra }])[0].last
  assert.equal(row({}), '甲：好 了')
  assert.equal(row({ last_from_kind: 'system', last_body: '甲 改名為 **乙**' }), '甲 改名為 **乙**')
})

test('新訊息提示、網頁版通知都是一行字', () => {
  const friend = { id: 'home/甲', nick: '甲', status: 'online', hue: 1 }
  const n = { kind: 'msg', friend, line: REPLY, toast: true }
  const plan = notifyPlan(n, { caps: { ...capsWeb, browserNotify: true }, browserOn: true, tabHidden: true, foreground: true })
  assert.equal(plan.browser.line, SAID)
  const got = []
  registerSink('F', { show: (...x) => got.push(x) })
  notifyToast(n, {})
  assert.ok(JSON.stringify(got).includes(SAID), JSON.stringify(got))
  assert.ok(!JSON.stringify(got).includes('**'))
})
