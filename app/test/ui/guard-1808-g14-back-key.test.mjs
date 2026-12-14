import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const uiDir = path.join(root, 'ui')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
const HISTORY_CALL = /history\.(pushState|replaceState|back|go|forward)\b/g

const ALLOWED = Object.freeze({
  'ui/lib/core/history-gate.mjs': 3,
  'ui/lib/mobile/mobile-nav.mjs': 9,
  'ui/lib/mobile/phone-call.mjs': 1,
  'ui/lib/mobile/sheet-closer.mjs': 1,
  'ui/lib/roster/narrow-back.mjs': 2,
  'ui/lib/roster/narrow-fourth.mjs': 5,
  'ui/pages/m/boot.mjs': 3,
  'ui/pages/m/use-account-switch.mjs': 1,
  'ui/pages/m/use-chats.mjs': 2,
  'ui/pages/m/use-peers-settings.mjs': 1,
  'ui/pages/m/use-urls-sheet.mjs': 1,
})

const used = () => {
  const out = {}
  for (const f of walk(uiDir).filter(x => /\.m?js$/.test(x))) {
    let n = 0
    for (const line of fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n')) n += (line.replace(/\/\/.*$/, '').match(HISTORY_CALL) || []).length
    if (n) out[path.relative(root, f).replace(/\\/g, '/')] = n
  }
  return out
}

test('#1537 #1466 手機返回鍵：動瀏覽記錄的地方只准在登記的檔，不准每個畫面各寫一套', () => {
  const now = used()
  const extra = Object.keys(now).filter(f => !(f in ALLOWED))
  assert.deepEqual(extra, [], `這些檔新增了 history.pushState／back／go 等呼叫；返回鍵的規則要接進 mobile-nav.mjs、sheet-closer.mjs 或 history-gate.mjs，不要另寫：${extra.join('、')}`)
})

test('#1537 #1466 手機返回鍵：登記的檔裡動瀏覽記錄的次數只准減少，不准變多', () => {
  const now = used()
  const grown = Object.entries(ALLOWED).filter(([f, n]) => (now[f] || 0) > n).map(([f, n]) => `${f}（登記 ${n}、現在 ${now[f]}）`)
  assert.deepEqual(grown, [], `這些檔的瀏覽記錄呼叫變多了：${grown.join('、')}`)
})

test('#1537 #1466 登記表沒有已經不存在或已經不呼叫的檔（少了就同一張 PR 把它拿掉）', () => {
  const now = used()
  const stale = Object.keys(ALLOWED).filter(f => !(f in now))
  assert.deepEqual(stale, [], `登記了但已經沒有呼叫：${stale.join('、')}`)
})

test('#1537 #1466 看大圖與群組離線名單的返回鍵行為各有一支行為測試守著，拿掉就紅', () => {
  const src = fs.readFileSync(path.join(root, 'test/ui/mobile-fourth.test.mjs'), 'utf8')
  assert.match(src, /手機看大圖（#1537）/)
  assert.match(src, /群組「N 人離線」名單（#1466）/)
})
