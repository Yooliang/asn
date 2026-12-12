import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /\b(aero-btn|m-btn|gs-btn)\b/

test('#2105 電腦小檔 B：通話、標註、等開窗三個檔不再有舊按鈕 class，並自己引入共用按鈕', () => {
  for (const f of ['lib/call/call-view.mjs', 'lib/photo/annotator.mjs', 'lib/term/open-wait-pane.mjs']) {
    const s = read(f)
    assert.ok(!OLD.test(s), `${f} 還有舊按鈕 class`)
    assert.match(s, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(s, /components: \{[^}]*AsnButton/, `${f} 沒自己登記共用按鈕`)
    assert.match(s, /import \{[^}]*AsnButton[^}]*\} from '[./]+\/core\/ui-kit\.mjs'/, `${f} 沒引入共用按鈕`)
  }
})

test('#2105 電腦小檔 B：標註的取消在左、傳送在右（主要級）；通話的掛斷用危險狀態', () => {
  const a = read('lib/photo/annotator.mjs')
  const cancel = a.indexOf('@click="cancel">取消')
  const send = a.indexOf('level="primary"')
  assert.ok(cancel > 0 && send > cancel, '取消要排在傳送左邊')
  assert.match(a, /<asn-actions>/)
  assert.match(read('lib/call/call-view.mjs'), /<asn-button state="danger" @click="\$emit\('hangup'\)">掛斷/)
})

test('#2105 電腦小檔 B：看大圖的文字鈕改共用按鈕；對話送出鈕（各外觀有自己的樣式）與兩顆圖示鈕留舊 class', () => {
  const t = read('lib/chat/chatpane/template.mjs')
  assert.match(t, /<asn-button v-if="viewerOpen" @click="openSaved\(viewer\.id\)">開啟檔案/)
  assert.match(t, /<asn-button v-if="viewerHere" @click="revealSaved\(viewer\.id\)">開啟資料夾/)
  const left = t.split('\n').filter(l => OLD.test(l))
  assert.equal(left.length, 3)
  for (const l of left) assert.match(l, /pv-btn pv-(save|close)|type="submit" :aria-label="sendLabel"/, '剩下的只能是看大圖的圖示鈕與送出鈕')
})

test('#2105 電腦小檔 B：沒人用的 .call-hang 樣式與手機通話鈕的舊 class 選擇器已刪', () => {
  assert.ok(!/\.call-hang\b/.test(read('parts/style-chat-media.css')))
  assert.ok(!/call-actions \.aero-btn/.test(read('themes/base/mobile.css')))
  assert.match(read('themes/base/mobile.css'), /\.callview\.mobile \.call-actions \.asn-btn\{flex:1\}/)
  assert.ok(!/call-hang/.test(read('lib/call/call-view.mjs')))
})

test('#2105 電腦小檔 B：靜音鈕保留 aria-pressed；標註忙碌時傳送與取消都不能按', () => {
  const c = read('lib/call/call-view.mjs')
  assert.match(c, /<asn-button :aria-pressed="state\.muted" :disabled="state\.phase === 'starting'" @click="\$emit\('mute'\)">/)
  const a = read('lib/photo/annotator.mjs')
  assert.match(a, /<asn-button :disabled="busy" @click="cancel">取消<\/asn-button>/)
  assert.match(a, /<asn-button level="primary" :disabled="busy" @click="finish">/)
})
