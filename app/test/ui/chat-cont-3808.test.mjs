import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { lineRows, CONT_GAP_MS } from '../../ui/lib/chat/line-chat.mjs'

const MIN = 60_000
const T0 = new Date(2026, 11, 13, 10, 0).getTime()
const ownerLog = () => [
  { k: 'me', text: '我想要訊息連貫性的功能', t: T0, id: 'a1' },
  { k: 'me', text: '上面那三則可以合併成一個連續的狀態', t: T0 + 4 * MIN, id: 'a2' },
  { k: 'me', text: '把人名跟時間拿掉，只留本文', t: T0 + 8 * MIN, id: 'a3' },
  { k: 'them', text: '收到，我先看 LINE 的做法', t: T0 + 9 * MIN, id: 'b1' },
  { k: 'them', text: '沿用同一個判斷，間隔改 10 分鐘', t: T0 + 15 * MIN, id: 'b2' },
  { k: 'them', text: '隔了很久才講的這一則重新開始一串', t: T0 + 26 * MIN, id: 'b3' },
]

test('#3808 間隔 10 分鐘內接成一串，超過就重新開始；三套外觀同一個值', () => {
  assert.equal(CONT_GAP_MS, 10 * MIN)
  const rows = lineRows(ownerLog(), { now: T0 + 30 * MIN })
  assert.deepEqual(rows.map(r => r.cont), [false, true, true, false, true, false])
})

test('#3808 群組裡不同人接著講不接成一串', () => {
  const log = [
    { k: 'them', who: '佩', text: '語音標點', t: T0 },
    { k: 'them', who: '雯', text: '後台部署完成', t: T0 + MIN },
    { k: 'them', who: '雯', text: '再補一句', t: T0 + 2 * MIN },
  ]
  assert.deepEqual(lineRows(log, { now: T0 + 5 * MIN }).map(r => r.cont), [false, false, true])
})

for (const skin of ['', 'modern']) {
  test(`#3808 ${skin || 'Aero'} 外觀：接續的那幾則名字、時間那一行改成浮動且平常藏著，第一則照舊；點一下那一則才浮出來（#6011）`, async () => {
    const m = await mountPane(backend(), [], { log: ownerLog(), extra: () => ({ skin }) })
    try {
      const msgs = m.findAll('.msgs .msg')
      assert.equal(msgs.length, 6)
      const cont = msgs.map(x => x.classList.contains('l-cont'))
      assert.deepEqual(cont, [false, true, true, false, true, false])
      assert.deepEqual(msgs.map(x => Boolean(x.querySelector('.who'))), [true, true, true, true, true, true], '每一則都有名字列，接續的那幾則不靠點選才插進來')
      const floating = msgs.map(x => Boolean(x.querySelector('.who.who-float')))
      assert.deepEqual(floating, [false, true, true, false, true, false], '接續的那幾則名字列浮動、平常藏著，第一則與換人的那一則照舊')
      assert.deepEqual(msgs.map(x => x.querySelector('.m-body')?.textContent.trim()), ownerLog().map(x => x.text), '本文每一則都在')
      assert.equal(msgs[1].classList.contains('act-on'), false)
      await m.trigger(msgs[1], 'click')
      await settle(m)
      const tapped = m.findAll('.msgs .msg')[1]
      assert.ok(tapped.classList.contains('act-on'), '點那一則，名字與時間跟回覆、複製一起浮出來')
      assert.ok(tapped.querySelector('.who.who-float time'))
    } finally { m.unmount() }
  })
}

test('#3808 Aero 與現代的樣式：接續列頭像位置留空、泡泡靠近；LINE 的接續規則不動', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  assert.match(css, /^\.msg\.l-cont\{margin-top:-5px\}$/m)
  assert.match(css, /^\.msg\.l-cont \.m-av\{visibility:hidden;height:0;margin-top:0\}$/m, '頭像留寬度、本文左右對齊不跑掉；不佔高度，連續幾句短的間距才一樣（#7787）')
  const line = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8')
  assert.match(line, /:root\[data-skin="line"\] \.msg\.l-cont\{margin-top:-6px\}/)
})
