import { test } from 'node:test'
import assert from 'node:assert/strict'
import { markdownPlainText } from '../../ui/lib/chat/markdown.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { notifyToast } from '../../ui/lib/notice/toast-notify.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { speakableText } from '../../ui/lib/voice/tts-player.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const RAW = '有三個做法：\n1. **先修快取** 這個最快\n2. `改設定`'
const PLAIN = '有三個做法： 1. 先修快取 這個最快 2. 改設定'
const friend = { id: 'M1/p1', nick: '甲', status: 'online', hue: 10 }

test('#7453 排版後純文字：粗體、標題、行內程式碼、連結只留文字，編號清單留數字', () => {
  assert.equal(markdownPlainText(RAW), PLAIN)
  assert.equal(markdownPlainText('## 標題\n看 [說明](https://example.com/x)'), '標題 看 說明')
  assert.equal(markdownPlainText('**粗** *斜* ~~刪~~'), '粗 斜 刪')
})

test('#7453 與對話同一套判斷：對話裡原樣顯示的符號這裡也原樣', () => {
  assert.equal(markdownPlainText('snake_case 和 3 * 4'), 'snake_case 和 3 * 4')
  assert.equal(markdownPlainText('\\*\\*不是粗體\\*\\*'), '**不是粗體**')
  assert.equal(markdownPlainText('`未閉合'), '`未閉合')
  assert.equal(markdownPlainText('x < y && "引號" 與 \'單引號\''), 'x < y && "引號" 與 \'單引號\'')
})

test('#7453 整則只有符號照舊顯示原文，不變空白', () => {
  assert.equal(markdownPlainText('***'), '***')
  assert.equal(markdownPlainText('---'), '---')
  assert.equal(markdownPlainText('**'), '**')
  assert.equal(markdownPlainText('```\n```'), '``` ```')
  assert.equal(markdownPlainText('> '), '>')
  assert.equal(markdownPlainText(''), '')
  assert.equal(lastWords([{ k: 'them', text: '   ' }]), '')
})

test('#7453 名單夥伴列與群組列的最後一句顯示排版後文字', () => {
  assert.equal(lastWords([{ k: 'them', text: RAW }]), PLAIN)
  const rows = roomItems([{ id: 'r1', name: '群', members: [], last_body: RAW, last_from_name: '甲', last_from_kind: 'agent', last_at: '2026-12-25T00:00:00Z' }])
  assert.equal(rows[0].last, `甲：${PLAIN}`)
})

test('#7453 三種新訊息通知顯示排版後文字，自動念出仍拿原文、程式碼區塊照舊不念', async () => {
  const n = { kind: 'msg', friend, line: RAW, sound: 'msg', toast: true }
  assert.equal(notifyPlan(n, { caps: capsAndroid }).banner.line, PLAIN)
  assert.equal(notifyPlan(n, { caps: capsWeb, browserOn: true, tabHidden: true }).browser.line, PLAIN)
  const calls = []
  const off = registerSink('F', toastSink({ showToast: async t => { calls.push(t) } }))
  try {
    notifyToast(n, { hue: 10, dp: '甲', av: null })
    await new Promise(r => setImmediate(r))
    assert.equal(calls[0].line, PLAIN)
  } finally { off() }
  assert.equal(n.line, RAW)
  assert.equal(speakableText('先看\n```js\nconst secret = 1\n```\n再說'), '先看 再說')
})

test('#7453 夥伴訊息的選項代號 (A)/(C) 在名單與通知原樣，不變表情（#7716 轉傳）', async () => {
  const OPTS = '選 (A) 或 (C)'
  assert.equal(markdownPlainText(OPTS, { ai: true }), OPTS)
  assert.equal(lastWords([{ k: 'them', kind: 'ai', text: OPTS }]), OPTS)
  assert.equal(lastWords([{ k: 'them', kind: 'human', text: OPTS }]), '選 😇 或 ☕')
  const rows = roomItems([{ id: 'r1', name: '群', members: [], last_body: OPTS, last_from_name: '甲', last_from_kind: 'ai', last_at: '2026-12-25T00:00:00Z' }])
  assert.equal(rows[0].last, `甲：${OPTS}`)
  const n = { kind: 'msg', friend, line: OPTS, sound: 'msg', toast: true }
  assert.equal(notifyPlan(n, { caps: capsAndroid }).banner.line, OPTS)
  const calls = []
  const off = registerSink('F', toastSink({ showToast: async t => { calls.push(t) } }))
  try {
    notifyToast(n, { hue: 10, dp: '甲', av: null })
    await new Promise(r => setImmediate(r))
    assert.equal(calls[0].line, OPTS)
  } finally { off() }
})
