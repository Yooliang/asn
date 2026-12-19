// 對話底部那一條的守門（開發紀律四之二：顯示東西只走各區塊的固定函式）。
// 擋的是「繞過函式」的各種做法：另建一個管理員、在呼叫端寫死優先級數字、依種類查順位表、在 show 裡照識別鍵分支、
// 另刻一條 .typing、把拿掉的三顆鈕（結束打字、重新看、再開一次）加回來、手機點擊範圍縮回 40px 以下。
// 範本裡「沒有按鈕、只有兩種內容」由 bottom-bar-height.test.mjs 管；優先級的先後與秒數、清除規則由 bar-status.test.mjs 管。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BAR_PRIORITY, BAR_PRIORITY_MAX, BAR_PRIORITY_MIN } from '../../ui/lib/status/bar-status.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
const rel = f => path.relative(UI, f).replace(/\\/g, '/')
const files = walk(UI).filter(f => /\.(m?js|html)$/.test(f))
const FN = 'lib/status/bar-status.mjs'
const code = f => read(rel(f)).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')   // 不看整行註解

test('管理員只建一個：整個 ui 只有 ChatPane 的 pane-bar.mjs 呼叫 createBarStatus（沒有第二套顯示路徑）', () => {
  const users = files.filter(f => rel(f) !== FN && /createBarStatus\(/.test(code(f))).map(rel)
  assert.deepEqual(users, ['lib/chat/chatpane/pane-bar.mjs'])
})

test('只有範本畫 .typing：沒有別的檔另刻一條底部條', () => {
  const makers = files.filter(f => /class="typing[" ]/.test(read(rel(f)))).map(rel)
  assert.deepEqual(makers, ['lib/chat/chatpane/template.mjs'])
})

test('優先級只引用 BAR_PRIORITY 的名字：呼叫端不寫死數字，引用的名字都存在、數值在 0～99', () => {
  const named = new Set()
  for (const f of files) {
    if (rel(f) === FN) continue
    const src = code(f)
    // 這條是「防止無心」不是「防止刻意繞過」：擋 priority: 70、priority :70 這類直接寫數字；沒擋的繞過寫法見 PR 說明（例如先放進區域變數再傳、字串鍵 'priority'、算式）
    assert.doesNotMatch(src, /\bpriority\s*:\s*-?\d/, `${rel(f)}：優先級要引用 BAR_PRIORITY 的名字，不寫數字`)
    for (const m of src.matchAll(/BAR_PRIORITY\.(\w+)/g)) named.add(m[1])
  }
  assert.ok(named.size > 0, '有來源在用優先級')
  for (const n of named) assert.ok(Object.hasOwn(BAR_PRIORITY, n), `BAR_PRIORITY 沒有「${n}」`)
  for (const [n, v] of Object.entries(BAR_PRIORITY)) {
    assert.ok(Number.isInteger(v) && v >= BAR_PRIORITY_MIN && v <= BAR_PRIORITY_MAX, `${n}＝${v} 要是 0～99 的整數`)
  }
})

test('函式裡沒有「依種類查順位」的表，show 也不照識別鍵的值分支', () => {
  const src = code(path.join(UI, FN))
  const tables = [...src.matchAll(/^export const (\w+) = Object\.freeze\(\{/gm)].map(m => m[1]).sort()
  assert.deepEqual(tables, ['BAR_PRIORITY', 'BAR_TONES'], '只有「名字→數字」與「樣式→class」兩張表；新增表要先列給領隊')
  assert.doesNotMatch(src, /\b(ORDER|RANK|WEIGHT|BY_KIND|KIND_PRIORITY)\b/i, '不放順位表')
  const show = src.slice(src.indexOf('function show('), src.indexOf('function withdraw('))
  assert.ok(show.length > 100, '找得到 show')
  assert.doesNotMatch(show, /(?<![.\w])key\s*===?\s*['"`]|case\s+['"`]|PRIORITY\[\s*key|\[\s*key\s*\]/, 'show 不照識別鍵的值分支、不用識別鍵查表')
})

test('其他區塊不自己決定「顯示多久」「撤不撤」：不在函式外面另排倒數來收條上的訊息', () => {
  for (const f of files) {
    if (rel(f) === FN) continue
    const src = code(f)
    assert.doesNotMatch(src, /bar\.(?:show|withdraw)\([^)]*\)\s*,\s*\d{3,}/, `${rel(f)}：不要在呼叫端用 setTimeout 之類另算時間，要用 seconds 傳給函式`)
  }
})

test('拿掉的三顆鈕（結束打字、重新看、再開一次）與它們的樣式沒有加回來；條上沒有 typing-extra', () => {
  const all = files.map(f => read(rel(f))).join('\n')
  assert.doesNotMatch(all, />\s*(結束打字|重新看|再開一次)\s*</, '範本裡不再有這三顆鈕的字')
  assert.doesNotMatch(all, /typing-extra/, '條上附加按鈕的容器已拿掉')
  const css = walk(UI).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(f, 'utf8')).join('\n')
  assert.doesNotMatch(css, /typing-extra|\.typing\s+(?:button|\.aero-btn)/, '樣式裡沒有條上按鈕的規則')
})

test('手機的點擊範圍：視覺高度 --bar-h 是 32px，額度列上下各補 4px，宣告共 40px 以上（條貼著螢幕底邊時實際可點 35px，由冒煙測試 barHeight 量）', () => {
  const style = read('themes/base/style.css'), mobile = read('themes/base/mobile.css')
  const bar = Number(/:root\{--bar-h:(\d+)px\}/.exec(style)?.[1])
  assert.equal(bar, 32, '視覺高度 32px')
  const pad = /\.m-body \.usage-bar::before\{content:"";position:absolute;inset:-(\d+)px 0\}/.exec(mobile)
  assert.ok(pad, '手機額度列有補點擊範圍的 ::before')
  assert.ok(bar + 2 * Number(pad[1]) >= 40, `點擊範圍 ${bar + 2 * Number(pad[1])}px 要 ≥ 40px`)
  assert.doesNotMatch(mobile, /\.m-body \.typing\s*\{[^}]*height/, '手機不另外加高條的視覺高度')
})

test('留記錄只走 bar-record 事件：函式本身不碰對話記錄，寫進對話由 core.addBarRecord 一個地方做', () => {
  const src = code(path.join(UI, FN))
  assert.doesNotMatch(src, /\.push\(|logOf|this\.#log|core\./, '函式只呼叫傳進來的 record，不自己寫對話')
  const using = re => files.filter(f => rel(f) !== FN && re.test(code(f))).map(rel).sort()
  assert.deepEqual(using(/barRecordEntry\(/), ['lib/notice/notify-sinks.mjs'], '建記錄列只有通知出口一處')
  assert.deepEqual(using(/\b(?:recordRow|tableRecordRow|recordSink)\(/).filter(f => f !== 'lib/notice/notify-sinks.mjs'), ['lib/chat/chat-note.mjs', 'lib/chat/history.mjs', 'lib/core/core.mjs', 'lib/mobile/mobile-rooms.mjs', 'lib/rooms/room-hub.mjs'], '用記錄列出口的只有 core 與 history（震動那幾行也走它）；core、history 之外的三個是系統小字列的建造處，走訊息表 B 位置（#5381）')
  assert.deepEqual(using(/\baddBarRecord\(|core\.addBarRecord\(/), ['lib/core/core.mjs', 'pages/list/buddy-menu.mjs', 'pages/list/chat-open.mjs'], '寫進對話只有 core 定義與名單頁轉送；名單右鍵完成時寫一次；獨立對話視窗經 asn:cmd 請名單頁代寫')
})
