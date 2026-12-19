import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'
import { autoAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { demoUploadUrl } from '../png.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const params = obj => new URLSearchParams(obj)

test('#5378 右下角小視窗畫面模型：參數原樣帶入，上傳圖通過格式檢查就用上傳圖', () => {
  const av = demoUploadUrl()
  const t = toastView(params({ cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: '10', dp: '甲', av }))
  assert.deepEqual(t, { cid: 'M1/p1', title: '甲', line: '在嗎', status: 'busy', hue: 10, dp: '甲', src: av })
})

test('#5378 右下角小視窗畫面模型：圖不合格式或沒帶圖，照對話鍵畫自動頭像', () => {
  for (const av of ['data:image/png;base64,AAAA', 'https://example.com/a.png', '']) {
    const t = toastView(params({ cid: 'M1/p1', title: '甲', line: '在嗎', av }))
    assert.equal(t.src, autoAvatarDataUrl('M1/p1'), av)
  }
  assert.equal(toastView(params({ cid: 'M1/p1' })).src, autoAvatarDataUrl('M1/p1'))
})

test('#5378 右下角小視窗畫面模型：沒帶參數的預設值照舊', () => {
  const t = toastView(params({}))
  assert.deepEqual({ ...t, src: '' }, { cid: '', title: '', line: '', status: 'online', hue: 210, dp: '?', src: '' })
  assert.equal(toastView(params({ hue: 'abc' })).hue, 210)
  assert.equal(toastView(params({ hue: '0' })).hue, 210)
})

test('#5378 右下角小視窗：toast 頁只剩掛載殼，畫面邏輯不在頁裡', () => {
  const page = fs.readFileSync(path.join(UI, 'pages/toast/toast.js'), 'utf8')
  assert.match(page, /toastView\(new URLSearchParams\(location\.search\)\)/)
  assert.doesNotMatch(page, /autoAvatarDataUrl|isAvatarDataUrl|URLSearchParams\(location\.search\)[\s\S]*q\.get/)
  assert.match(page, /toastApi\.click\(t\.cid\)/)
  assert.match(page, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \{ toastApi\.painted\(\)/)
  assert.ok(page.indexOf('await loadAvatarStyle') < page.indexOf('toastView('), '頭像風格要先載入完才組畫面模型，分檔風格才不會先用預設風格定版')
})
