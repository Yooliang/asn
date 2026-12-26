import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TEXT, createFetchQueue, failTexts } from '../../ui/lib/photo/photo-inline.mjs'
import { ATTACH_TEXT } from '../../ui/lib/web/web-attach.mjs'

test('#7541 照片沒載入成功：寫真正的原因；斷線、認不出的錯照舊', () => {
  for (const t of [ATTACH_TEXT.expired, ATTACH_TEXT.missing, '檔案大小不符，已取消']) {
    assert.deepEqual(failTexts(new Error(t)), { failHint: t })
    assert.deepEqual(failTexts(t), { failHint: t }, '電腦版丟出來的是字串')
  }
  assert.deepEqual(failTexts('下載失敗（HTTP 403）'), { failHint: '下載失敗' }, '代碼不印在畫面上')
  for (const e of [new TypeError('Failed to fetch'), new Error('下載失敗，請檢查網路後再試'), new Error('internal'), undefined, '']) assert.equal(failTexts(e), null)
  assert.equal(TEXT.failHint, '網路不穩，照片還在')
})

test('#7541 下載排隊把失敗原因交出來，成功的沒有', async () => {
  const seen = []
  const q = createFetchQueue({ onChange: (id, st, e) => { if (st === 'failed' || st === 'done') seen.push([id, st, e?.message]) } })
  q.add('a', async () => { throw new Error(ATTACH_TEXT.expired) }); q.add('b', async () => 1)
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(seen, [['a', 'failed', ATTACH_TEXT.expired], ['b', 'done', undefined]])
})

test('#7541 對話把原因接到照片上，單張與多張都接', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.equal(read('lib/chat/chatpane/template.mjs').split(':texts="picWhy(p)"').length - 1, 2)
  assert.match(read('lib/chat/chatpane.mjs'), /\bpicWhy\b/)
  assert.match(read('lib/chat/chatpane/pane-photo.mjs'), /if \(st === 'failed'\) failWhy\[id\] = failTexts\(e\); else delete failWhy\[id\]/)
})

test('#7541 手機寬度看大圖：左右不留換張鈕的位置，換張的鈕在照片下面', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-chat-media.css', import.meta.url), 'utf8')
  assert.ok(css.includes('@media (min-width:780px){.pv-multi .pv-body{padding-left:64px;padding-right:64px}}'), '左右留白只在寬版')
  const at = css.indexOf('@media (max-width:779px){\n  .pv-multi::after{')
  assert.ok(at > css.indexOf('.pv-nav{position:absolute'), '要寫在原本那條後面才蓋得過')
  const box = css.slice(at, css.indexOf('\n}', at))
  assert.match(box, /flex:none;height:calc\(76px \+ env\(safe-area-inset-bottom,0px\)\)/)
  assert.match(box, /\.pv-nav\{top:auto;bottom:calc\(14px/)
})
