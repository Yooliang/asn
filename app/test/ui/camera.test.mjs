// 拍照（#1490）：手機輸入列的相機鈕
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

test('相機鈕只在手機的對話輸入列：chatpane 預設不放，m.html 只有一般對話打開（通知對話不放）', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.match(pane, /camera: \{ type: Boolean, default: false \}/)
  assert.match(pane, /<button class="tool icon cam" type="button" v-if="camera" @click="openCamera" :disabled="photoBusy" aria-label="拍照"/)
  assert.match(pane, /<line-icon name="camera"><\/line-icon>/, '現代外觀用線條圖示')
  const html = read('ui/pages/m/m.html')
  assert.equal((html.match(/:camera="true"/g) ?? []).length, 1)
  const notice = html.slice(html.indexOf('aria-label="通知"'), html.indexOf('</section>', html.indexOf('aria-label="通知"')))
  assert.doesNotMatch(notice, /camera/, '通知對話唯讀，不放相機')
  for (const f of ['ui/pages/list/list.html', 'ui/pages/chat/chat.html']) assert.doesNotMatch(read(f), /:camera=/, `${f}：電腦不放`)
})

test('拍照走 <input capture>（系統相機 App 拍好交回），單張、只收圖；本人取消不說話、打不開相機才說明、輸入列不卡', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.match(pane, /<input ref="camEl" v-if="camera" type="file" accept="image\/\*" capture="environment" hidden @change="pickCamera" @cancel="cameraCancelled"/)
  const block = pane.slice(pane.indexOf('const camEl = ref(null)'), pane.indexOf('// ---- 截圖'))
  assert.match(block, /function pickCamera\(ev\) \{ camWait\.value = false; clearTimeout\(camTimer\); bar\.withdraw\('camera'\); pickPhoto\(ev\) \}/, '拍好走跟選圖一樣的送出')
  assert.match(block, /CAMERA_MISS = '打不開相機：請到手機的「設定 → 應用程式 → ASN → 權限」確認相機已允許/)
  assert.match(block, /window\.addEventListener\('focus', cameraBack\)/)
  assert.match(block, /window\.removeEventListener\('focus', cameraBack\); document\.removeEventListener\('visibilitychange', cameraBack\)/, '關掉對話時拆掉監聽')
  assert.match(block, /record: false/, '打不開相機只在條上說一次，不在對話紀錄再留一筆（#3449）')
  assert.doesNotMatch(block, /photoBusy\.value = true/, '開相機本身不佔用忙碌狀態，取消了輸入列也不會卡住')
})
