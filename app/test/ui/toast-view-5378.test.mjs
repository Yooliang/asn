import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'
import { autoAvatarDataUrl, isAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { demoUploadUrl } from '../png.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const params = obj => new URLSearchParams(obj)
const view = obj => toastView(params(obj), { isAvatarDataUrl, autoAvatarDataUrl })

test('#5378 右下角小視窗畫面模型：參數原樣帶入，上傳圖通過格式檢查就用上傳圖', () => {
  const av = demoUploadUrl()
  const t = view({ cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: '10', dp: '甲', av })
  assert.deepEqual(t, { cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: 10, dp: '甲', src: av })
})

test('#5378 右下角小視窗畫面模型：圖不合格式或沒帶圖，照對話鍵畫自動頭像', () => {
  for (const av of ['data:image/png;base64,AAAA', 'https://example.com/a.png', '']) {
    const t = view({ cid: 'M1/p1', title: '甲', line: '在嗎', av })
    assert.equal(t.src, autoAvatarDataUrl('M1/p1'), av)
  }
  assert.equal(view({ cid: 'M1/p1' }).src, autoAvatarDataUrl('M1/p1'))
})

test('#5378 右下角小視窗畫面模型：沒帶參數的預設值照舊', () => {
  const t = view({})
  assert.deepEqual({ ...t, src: '' }, { cid: '', title: '', line: '', status: 'online', hue: 210, dp: '?', src: '' })
  assert.equal(view({ hue: 'abc' }).hue, 210)
  assert.equal(view({ hue: '0' }).hue, 210)
})

test('#5378 右下角小視窗：toast 頁只剩掛載殼，畫面邏輯不在頁裡', () => {
  const page = fs.readFileSync(path.join(UI, 'pages/toast/toast.js'), 'utf8')
  assert.match(page, /^const t = toastView\(new URLSearchParams\(location\.search\), \{ isAvatarDataUrl, autoAvatarDataUrl \}\)$/m)
  assert.doesNotMatch(page, /autoAvatarDataUrl\(|isAvatarDataUrl\(|q\.get\(/)
  assert.equal(page.split('autoAvatarDataUrl').length - 1, 2, '頁裡只准 import 與傳入 toastView 各一次，不准自己呼叫或轉手')
  assert.equal(page.split('isAvatarDataUrl').length - 1, 2, '頁裡只准 import 與傳入 toastView 各一次，不准自己呼叫或轉手')
  assert.match(page, /toastApi\.click\(t\.cid\)/)
  assert.match(page, /^requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \{ toastApi\.painted\(\)\.catch\(\(\) => console\.warn\('\[ASN\]', '提示畫好回報失敗'\)\)/m)
  assert.match(page, /^await loadAvatarStyle\(currentAvatarStyle\(\)\)$/m, '頭像風格要先 await 載入，拿掉整行、只拿掉 await、或註解掉整行都要紅')
  assert.ok(page.search(/^await loadAvatarStyle\(currentAvatarStyle\(\)\)$/m) < page.search(/^const t = toastView\(/m), '頭像風格要先載入完才組畫面模型，分檔風格才不會先用預設風格定版')
})
