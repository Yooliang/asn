import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')

test('#2105 第 2b 項：對話模板不再有舊按鈕 class，送出與看大圖都用共用按鈕', () => {
  const s = read('lib/chat/chatpane/template.mjs')
  assert.ok(!/(?<![\w-])(aero-btn|m-btn|gs-btn)(?![\w-])/.test(s))
  assert.match(s, /<asn-button level="primary" class="composer-send" type="submit" :aria-label="sendLabel" :disabled="composeLocked \|\| !draft\.trim\(\)">\{\{ sendLabel \}\}<\/asn-button>/)
  assert.match(s, /<asn-button v-if="!viewerHere" class="pv-btn pv-save" @click="saveViewer" :disabled="isSaving\(viewer\) \|\| !\(viewer\.src \|\| viewer\.doc\)" aria-label="另存"/)
  assert.match(s, /<asn-button class="pv-btn pv-close" @click="closeViewer" aria-label="關閉"/)
})

test('#2105 第 2b 項：三套外觀的送出鈕專屬樣式改指 composer-send，看大圖鈕尺寸規則壓得過共用按鈕', () => {
  for (const f of ['themes/base/style.css', 'themes/base/mobile.css', 'themes/modern/modern.css', 'themes/line/line.css', 'themes/shared/skin-common.css']) {
    const s = read(f)
    assert.ok(!s.includes('.composer .aero-btn'), `${f} 還有舊送出鈕選擇器`)
    assert.ok(s.includes('.composer .composer-send'), `${f} 沒指到新送出鈕`)
  }
  assert.match(read('parts/style-chat-media.css'), /\.photo-viewer \.pv-btn\{[^}]*width:32px;height:32px;min-width:32px;min-height:32px;padding:0\}/)
})
