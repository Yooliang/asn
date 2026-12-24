import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { plainLine } from '../../ui/lib/chat/plain-line.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { notifyToast } from '../../ui/lib/notice/toast-notify.mjs'
import { speakableText } from '../../ui/lib/voice/tts-player.mjs'
import { autoSpeakPlan } from '../../ui/lib/mobile/mobile-speak.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const REPLY = '## 有三個做法\n1. **先修快取** 這個最快\n2. 改 `fetchAll` 的參數，見[說明文件](https://example.com/doc)\n3. 重寫'
const REPLY_LINE = `有三個做法 1. 先修快取 這個最快 2. 改 fetchAll 的參數，見說明文件 3. 重寫`
const friend = { id: 'H/p1', nick: '阿明', status: 'online', hue: 30 }
const them = text => [{ k: 'them', text, t: 1 }]
const room = body => roomItems([{ id: 'g1', name: '產品小組', last_body: body, last_from_name: '阿華', last_from_kind: 'member', last_at: '2026-12-24T01:00:00Z', members: [] }])[0].last

function toastLine(line) {
  const calls = []
  const off = registerSink('F', toastSink({ showToast: async t => { calls.push(t) } }))
  try { notifyToast({ kind: 'msg', friend, line }, { hue: 30, dp: '阿', av: null }) } finally { off() }
  return calls[0]?.line
}
const browserLine = line => notifyPlan({ kind: 'msg', friend, line }, { caps: capsWeb, browserOn: true, tabHidden: true }).browser?.line
const bannerLine = line => notifyPlan({ kind: 'msg', friend, line }, { caps: capsAndroid, foreground: true, openId: '' }).banner?.line

test('#7453 粗體、標題、行內程式碼、連結只留看得到的字，編號清單留數字', () => {
  assert.equal(plainLine(REPLY), REPLY_LINE)
  assert.equal(plainLine('# 今天的進度\n*斜體* 與 ~~刪掉的~~ 與 <https://example.com/a>'), '今天的進度 斜體 與 刪掉的 與 https://example.com/a')
  assert.equal(plainLine('- 第一項\n- 第二項\n  1. 細項甲\n  2. 細項乙'), '第一項 第二項 1. 細項甲 2. 細項乙')
  assert.equal(plainLine('| 名稱 | 數量 |\n|---|---|\n| 蘋果 | 3 |'), '名稱 數量 蘋果 3')
  assert.equal(plainLine('```js\nconst total = 3\n```\n跑過了'), 'const total = 3 跑過了')
  assert.equal(plainLine('**好喔** :)'), '好喔 🙂')
  assert.equal(plainLine('x < y && "引號" 與 \'單引號\''), 'x < y && "引號" 與 \'單引號\'')
})

test('#7453 名單的夥伴列與群組列顯示排版後的字', () => {
  assert.equal(lastWords(them(REPLY)), REPLY_LINE)
  assert.equal(room(REPLY), `阿華：${REPLY_LINE}`.slice(0, 3 + 40))
  assert.equal(room('**好了**'), '阿華：好了')
})

test('#7453 右下角通知、瀏覽器通知、手機上方橫幅顯示排版後的字', () => {
  assert.equal(toastLine(REPLY), REPLY_LINE)
  assert.equal(browserLine(REPLY), REPLY_LINE)
  assert.equal(bannerLine(REPLY), REPLY_LINE)
})

test('#7453 跟對話用同一套判斷：對話裡原樣顯示的符號這裡也原樣', () => {
  for (const s of ['my_var_name 與 snake_case', '3 * 4 = 12', '路徑 C:\\temp\\a_b', '單一個 * 號', '5 > 3']) {
    assert.ok(!/<(strong|em|del|code)>/.test(renderMarkdown(s)), `對話裡不該排版：${s}`)
    assert.equal(plainLine(s), s)
    assert.equal(lastWords(them(s)), s)
    assert.equal(toastLine(s), s)
    assert.equal(browserLine(s), s)
  }
  const src = fs.readFileSync(new URL('../../ui/lib/chat/plain-line.mjs', import.meta.url), 'utf8')
  assert.match(src, /import \{ renderMarkdown \} from '\.\/markdown\.mjs'/, '要走對話的解析器，不另寫一份')
})

test('#7453 整則只有符號時照舊顯示原文，不會變成空白', () => {
  for (const s of ['***', '---', '**', '```\n```', '> ']) {
    const one = s.replace(/\s+/g, ' ').trim()
    assert.equal(plainLine(s), one)
    assert.equal(lastWords(them(s)), one)
    assert.equal(toastLine(s), one)
    assert.equal(bannerLine(s), one)
  }
  assert.equal(lastWords(them('   ')), '')
})

test('#7453 自動念出不受影響：通知的原文不改，程式碼區塊照舊不念', () => {
  const raw = '看這段：\n```\nrm -rf build\n```\n**做完了**'
  const n = { kind: 'msg', friend, line: raw, sound: 'msg', toast: true, at: 1000 }
  notifyPlan(n, { caps: capsWeb, browserOn: true, tabHidden: true })
  notifyPlan(n, { caps: capsAndroid, foreground: true })
  toastLine(n.line)
  assert.equal(n.line, raw)
  assert.equal(speakableText(n.line), '看這段： 做完了')
  assert.deepEqual(autoSpeakPlan(n, { cfg: { tts_auto: true }, now: 2000 }), { ok: true, why: '' })
  const open = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(open, /speakAuto\(`auto:[^`]*`, n\.line\)/, '自動念出拿的是原文')
})
