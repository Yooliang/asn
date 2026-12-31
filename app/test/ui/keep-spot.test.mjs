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

test('#7869 散在各處的好幾位同時換位置，看得到的也有人換：沒換位置的那幾位留在原位', () => {
  for (const [gone, stay] of [[[3, 21, 23], '夥伴20'], [[2, 9, 20, 22], '夥伴21'], [[1, 24, 30], '夥伴20']]) {
    const box = listOf(people)
    box.scrollTop = 20 * ROW
    const at = n => box.names.indexOf(n) * ROW - box.scrollTop
    const was = at(stay)
    const up = gone.map(i => people[i])
    change(box, [...up, ...people.filter(n => !up.includes(n))])
    assert.equal(at(stay), was, `${up}`)
  }
})

test('#7869 收合起來看不到的列不拿來當準', () => {
  const box = listOf(people)
  box.scrollTop = 20 * ROW
  keepSpot.beforeUpdate(box)
  box.querySelectorAll()[20].getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 })
  box.names = ['新來的1', '新來的2', ...people]
  keepSpot.updated(box)
  assert.equal(box.scrollTop, 22 * ROW)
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
  assert.equal(spotShift([{ el, top: 0 }, { el: { ...el }, top: 40 }, { el: { ...el }, top: 80 }], e => (e === el ? 0 : 500), 200), 0)
  assert.equal(spotShift([], () => 0, 200), 0)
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

test('#7869 清新外觀電腦版的群組列：放不下時先收人數，名字留著；「夥伴」頁未讀裡的群組也一樣', () => {
  const css = read('../../ui/themes/line/line.css')
  const rule = /^([^\n{]*)\{flex-wrap:wrap;[^}]*overflow:hidden\}$/m.exec(css)[1].split(',')
  assert.deepEqual(rule, [':root[data-skin="line"] .room-btn .b-line', ':root[data-skin="line"] .buddy:has(> .room-av-wrap) .b-line'])
  assert.match(read('../../ui/lib/avatar/room-avatar.mjs'), /template: `<span class="room-av-wrap"/)
  assert.match(read('../../ui/pages/list/list.html'), /<asn-room-avatar v-if="c\.roomRow"/)
})

test('#7869 清新外觀電腦版，名單要捲的時候六個中文字的群組名也放得下', () => {
  const css = read('../../ui/themes/line/line.css'), kit = read('../../ui/themes/base/kit.css')
  const px = v => (v.startsWith('var(') ? Number(new RegExp(`${v.slice(4, -1)}:(\\d+)px`).exec(kit)[1]) : parseFloat(v))
  const row = /\.buddy,:root\[data-skin="line"\] \.room-btn\{gap:([^;]+);padding:\S+ ([^}]+)\}/.exec(css)
  const face = /\.room-btn \.dp\.xs\{width:(\d+)px/.exec(css)[1]
  const timeRule = /\.room-btn > \.l-time,[^{]*\{[^}]*min-width:(\d+)px;margin-top:[^;]+;margin-left:(-\d+)px/.exec(css)
  const reserve = px(row[1]) + Number(timeRule[2]) + Number(timeRule[1])
  const letter = px(/\.shell:not\(\.narrow-frame\) \.list-pane \.b-nick\{font-size:([^;}]+)/.exec(css)[1])
  const list = 300 - 2 - 60 - 1 - 8
  assert.equal(reserve, 58)
  assert.ok(list - 2 * px(row[2]) - px(row[1]) - face - reserve >= 6 * letter)
})

test('#8747 清新外觀的群組列：留給名字的高度跟著字走，字大一點也不會被最後一句蓋掉下半', () => {
  const rules = [...read('../../ui/themes/line/line.css').matchAll(/^([^\n{]*)\{([^}]*)\}$/gm)].map(([, sel, body]) => ({ sel: sel.split(','), css: Object.fromEntries(body.split(';').filter(Boolean).map(d => d.split(/:(.*)/s).slice(0, 2))) }))
  const of = end => rules.filter(r => r.sel.some(s => s.endsWith(end)))
  const line = of('.room-btn .b-line').find(r => r.css.height)
  assert.equal(line.css.height, '1lh')
  assert.match(line.css['line-height'], /^1\.[3-9]\d*$/)
  assert.equal(line.css['font-size'], of('"] .b-nick').find(r => r.css['font-size']).css['font-size'])
  const wide = ':root[data-skin="line"] .shell:not(.narrow-frame) .list-pane '
  assert.deepEqual(of(`${wide}.b-nick`).find(r => r.css['font-size']).sel, [`${wide}.b-line`, `${wide}.b-nick`])
})
