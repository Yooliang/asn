import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /\b(aero-btn|m-btn|gs-btn)\b/

const PAGES = ['pages/askpass/askpass.html', 'pages/setup-progress/setup-progress.html']
const LIBS = ['lib/onboard/onboard-card.mjs', 'lib/device/new-computer-guide-view.mjs']

test('#2105 電腦小檔 A：四個檔不再有舊按鈕 class', () => {
  for (const f of [...PAGES, ...LIBS]) assert.ok(!OLD.test(read(f)), `${f} 還有舊按鈕 class`)
})

test('#2105 電腦小檔 A：兩個視窗頁改用共用按鈕，並載入共用樣式與註冊共用元件', () => {
  for (const f of PAGES) {
    const html = read(f)
    assert.match(html, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(html, /themes\/base\/kit\.css/, `${f} 沒載入 kit.css`)
  }
  for (const f of ['pages/askpass/askpass.js', 'pages/setup-progress/setup-progress.js']) {
    const js = read(f)
    assert.match(js, /UI_KIT/, `${f} 沒註冊共用元件`)
    assert.match(js, /app\.component\(name, comp\)/, `${f} 沒逐一註冊`)
  }
})

test('#2105 電腦小檔 A：密碼詢問框取消在左、確定在右（確定是送出鈕、主要級）', () => {
  const html = read('pages/askpass/askpass.html')
  const cancel = html.indexOf('@click="cancel"')
  const ok = html.indexOf('type="submit"')
  assert.ok(cancel > 0 && ok > cancel, '取消要排在確定左邊')
  assert.match(html, /<asn-button type="submit" level="primary"[^>]*>\{\{ vm\.okText \}\}/)
  assert.match(html, /<asn-actions>/)
})

test('#2105 電腦小檔 A：新手引導卡不再收 btnClass，手機呼叫端也沒傳', () => {
  assert.ok(!/btnClass|btn-class/.test(read('lib/device/new-computer-guide-view.mjs')))
  assert.ok(!/btn-class/.test(read('pages/m/m.html')))
  assert.match(read('lib/device/new-computer-guide-view.mjs'), /components: \{ AsnButton \}/)
})

test('#2105 電腦小檔 A：引導卡與新手設定卡的送出鈕走共用按鈕，手機電腦同一份', () => {
  const card = read('lib/onboard/onboard-card.mjs')
  assert.match(card, /<asn-button type="submit" level="primary"/)
  assert.match(card, /components: \{ AsnButton \}/)
  assert.ok(!/mobile \?/.test(card.split('template')[1] ?? ''), '送出鈕不該再分手機與電腦的 class')
  assert.match(read('pages/onboard/onboard.html'), /themes\/base\/kit\.css/)
})
