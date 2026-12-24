import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'

const css = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8')
const rules = [...css.matchAll(/([^{}]*\.asn-waithand)\{margin-right:58px\}/g)].map(m => m[1].trim())
const doc = new Window().document
doc.documentElement.setAttribute('data-skin', 'line')

function reserved(row, extra) {
  doc.body.innerHTML = `<button class="${row}"><span class="b-text"></span><span class="asn-waithand"></span>${extra}</button>`
  const hand = doc.querySelector('.asn-waithand')
  return rules.some(r => hand.matches(r))
}

for (const row of ['buddy', 'm-buddy']) {
  test(`#7181 清新 Bubble 的 ${row}：黃色手右邊只在有時間或未讀數時留位子，不然名字會被截短`, () => {
    assert.equal(rules.length, 1)
    assert.equal(reserved(row, ''), false, '沒有時間也沒有未讀，不留')
    assert.equal(reserved(row, '<span class="l-time">下午 2:32</span>'), true, '有時間要留')
    assert.equal(reserved(row, '<span class="unread">3</span>'), true, '有未讀要留')
  })
}
