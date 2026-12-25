import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { keepSpot, spotShift } from '../../ui/lib/roster/keep-spot.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const ROW = 40
const VIEW = 200

function listOf(names) {
  const box = { scrollTop: 0, style: {}, getBoundingClientRect: () => ({ top: 100, bottom: 100 + VIEW }) }
  const els = new Map()
  const elOf = n => {
    if (!els.has(n)) els.set(n, { n, get isConnected() { return box.names.includes(n) }, getBoundingClientRect() { const top = 100 + box.names.indexOf(n) * ROW - box.scrollTop; return { top, bottom: top + ROW, height: ROW } } })
    return els.get(n)
  }
  box.names = names
  box.querySelectorAll = () => box.names.map(elOf)
  box.first = () => box.names[Math.floor(box.scrollTop / ROW)]
  return box
}
const change = (box, names) => { keepSpot.beforeUpdate(box); box.names = names; keepSpot.updated(box) }
const people = Array.from({ length: 40 }, (_, i) => `夥伴${i}`)

test('#7869 往下捲時上面多了人或少了人，正在看的那幾位留在原位', () => {
  const box = listOf(people)
  box.scrollTop = 20 * ROW + 10
  change(box, ['新來的1', '新來的2', '新來的3', ...people])
  assert.equal(box.scrollTop, 23 * ROW + 10)
  assert.equal(box.first(), '夥伴20')
  change(box, people.slice(5))
  assert.equal(box.scrollTop, 15 * ROW + 10)
  assert.equal(box.first(), '夥伴20')
})

test('#7869 正在看的其中一位換了位置，其他人不跟著跑', () => {
  const box = listOf(people)
  box.scrollTop = 20 * ROW
  change(box, ['夥伴20', ...people.filter(n => n !== '夥伴20')])
  assert.equal(box.scrollTop, 20 * ROW)
  assert.deepEqual(box.names.slice(21, 25), ['夥伴21', '夥伴22', '夥伴23', '夥伴24'])
})

test('#7869 停在最上面時不動，新的人直接看得到', () => {
  const box = listOf(people)
  change(box, ['新來的', ...people])
  assert.equal(box.scrollTop, 0)
  assert.equal(box.first(), '新來的')
})

test('#7869 換頁、搜尋或收合讓大半列不見時不去猜位置；最上面那一列沒動也不補', () => {
  const box = listOf(people)
  box.scrollTop = 20 * ROW
  change(box, ['另一頁1', '另一頁2', '夥伴22', '另一頁3'])
  assert.equal(box.scrollTop, 20 * ROW)
  const el = { isConnected: true }
  assert.equal(spotShift([{ el, top: 0 }, { el: { ...el }, top: 40 }, { el: { ...el }, top: 80 }], e => (e === el ? 0 : 500)), 0)
  assert.equal(spotShift([], () => 0), 0)
})

test('#7869 夥伴名單和對話清單都接上，瀏覽器自己的那套關掉免得補兩次', () => {
  const html = read('../../ui/pages/list/list.html')
  assert.match(html, /<div class="list" :ref=[^>]*=> \([^>]*v-keep-spot>/)
  assert.match(html, /<div class="list chat-list" v-else-if="tab === 'chats'" v-keep-spot>/)
  assert.match(read('../../ui/pages/list/list.js'), /app\.directive\('keep-spot', keepSpot\)/)
  const box = { style: {} }
  keepSpot.mounted(box)
  assert.equal(box.style.overflowAnchor, 'none')
})

test('#7869 清新外觀電腦版的群組列：放不下時先收人數，名字留著', () => {
  const css = read('../../ui/themes/line/line.css')
  assert.match(css, /:root\[data-skin="line"\] \.room-btn \.b-line\{flex-wrap:wrap;height:20px;overflow:hidden\}/)
})

test('#7869 設備很多時，「更多」選單往上開、放不下就能捲，最下面那幾台按得到', () => {
  const pop = read('../../ui/parts/style-shell.css').match(/\.more-pop\{[^}]*\}/)[0]
  assert.match(pop, /;bottom:0;/)
  assert.match(pop, /;max-height:60vh;overflow-y:auto;/)
  assert.doesNotMatch(pop, /;top:/)
})
