import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const rule = (css, sel) => {
  const m = css.split('\n').find(l => l.startsWith(sel + '{'))
  assert.ok(m, `應有規則 ${sel}`)
  return Object.fromEntries(m.slice(sel.length + 1, -1).split(';').filter(Boolean).map(d => d.split(/:(.*)/s).slice(0, 2)))
}
test('#8749 清新外觀名單時間留在排版裡占位，系統字體調大時名字縮、時間不縮，一般字級維持原 58px 留白', () => {
  const line = read('ui/themes/line/line.css')
  const base = read('ui/themes/base/style.css')
  const time = rule(line, ':root[data-skin="line"] .buddy > .l-time,:root[data-skin="line"] .room-btn > .l-time,:root[data-skin="line"] .m-buddy > .l-time')
  // 時間不疊加、不猜留白：在彈性排版流內占位，寬度隨字變大，名字那欄自己讓開
  assert.equal(time.position, undefined, '時間不應絕對定位疊在名字上')
  assert.equal(time.flex, 'none', '時間不縮')
  assert.equal(time.order, '2', '時間排在等待手之後（DOM 順序在手之前）')
  assert.equal(time['white-space'], 'nowrap')
  assert.equal(time['text-align'], 'right')
  // 名字欄可縮且會截斷（base 既有規則）
  assert.match(base, /\.b-text\{flex:1;min-width:0;/)
  assert.match(base, /\.b-nick,\.b-psm\{white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/)
  // 一般字級等效原 58px：電腦版列 gap 8 + margin-left -7 + min-width 57 = 58，時間右緣仍距列緣 12px（列 padding）、上緣 12px（padding 8 + margin-top 4）
  assert.equal(time['min-width'], '57px')
  assert.equal(time['margin-left'], '-7px')
  assert.equal(8 - 7 + 57, 58)
  assert.equal(time['align-self'], 'flex-start')
  assert.equal(time['margin-top'], 'var(--sp-1)')
  // 手機版：列 gap 12 + margin-left -11 + min-width 61 = 62，加上 padding 16 與 margin-right -4，名字右界距列緣 74px＝原 16+58；時間右緣距列緣 12px、上緣 4+8=12px，與原絕對定位相同
  const mTime = rule(line, ':root[data-skin="line"] .m-buddy > .l-time')
  assert.equal(mTime['min-width'], '61px')
  assert.equal(mTime['margin-left'], '-11px')
  assert.equal(mTime['margin-right'], 'calc(var(--sp-1) * -1)')
  assert.equal(mTime['margin-top'], 'var(--sp-2)')
  assert.equal(12 - 11 + 61 - 4 + 16, 58 + 16)
  // 有時間時不再另外留 padding／margin 猜寬度；只有未讀、沒有時間時維持原 58px 讓開右下未讀徽章
  assert.doesNotMatch(line, /:has\(> \.l-time\) > \.(b-text|asn-waithand)[^{]*\{(padding|margin)-right:/)
  assert.match(line, /\.buddy:has\(> \.unread\):not\(:has\(> \.l-time\)\) > \.b-text[^{]*\{padding-right:58px\}/)
  assert.match(line, /\.buddy:has\(> \.unread\):not\(:has\(> \.l-time\)\) > \.asn-waithand[^{]*\{margin-right:58px\}/)
})
