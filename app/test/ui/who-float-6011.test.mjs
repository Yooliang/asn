import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { CONT_GAP_MS } from '../../ui/lib/chat/line-chat.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const base = (() => { const x = new Date(); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - 1); return x.getTime() })()
const row = (k, step) => ({ k, t: base + step * 60000, text: '第' + step + '則', who: '甲' })
const LOG = [row('them', 0), row('them', 1), row('them', 2), row('me', 3), row('me', 4)]
const CONT = [1, 2, 4]

const pane = (t, props) => {
  const m = mountComponent(ChatPane, { friend, log: LOG, skin: 'aero', noBar: true, ...props })
  t.after(() => m.unmount())
  return m
}
const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
const rule = sel => {
  const at = css.indexOf(sel + '{')
  assert.ok(at >= 0, `style.css 找不到 ${sel}`)
  return css.slice(at + sel.length + 1, css.indexOf('}', at))
}

test('#6011 同一人連續發話的幾則，名字列一開始就在畫面結構裡，只是藏著', t => {
  const m = pane(t, {})
  assert.equal(CONT_GAP_MS > 4 * 60000, true, '測試資料的間隔要落在合併範圍內')
  const msgs = m.findAll('.msgs .msg')
  assert.equal(msgs.length, LOG.length)
  assert.equal(m.findAll('.msgs .msg .who').length, LOG.length, '每一則都有名字列，包含合併的那幾則')
  const floated = msgs.map((e, i) => e.querySelector('.who').classList.contains('who-float') ? i : -1).filter(i => i >= 0)
  assert.deepEqual(floated, CONT, '只有同一人連續的那幾則用浮動名字列，第一則與換人的那一則照舊')
  for (const i of CONT) assert.ok(msgs[i].classList.contains('l-cont'), `第 ${i} 則是合併列`)
})

test('#6011 點選合併的那一則：對話串的節點數與名字列數都不變（不推動），再點一次收起', async t => {
  const m = pane(t, {})
  const count = () => ({ kids: m.find('.msgs').children.length, who: m.findAll('.msgs .who').length, floats: m.findAll('.msgs .who-float').length })
  const before = count()
  const target = m.findAll('.msgs .msg')[1]
  assert.equal(target.classList.contains('act-on'), false)
  await m.trigger(target, 'click')
  assert.equal(m.findAll('.msgs .msg')[1].classList.contains('act-on'), true, '點選後這一則進入 act-on')
  assert.deepEqual(count(), before, '點選前後節點數一樣：名字列不是插進來的')
  await m.trigger(m.findAll('.msgs .msg')[1], 'click')
  assert.equal(m.findAll('.msgs .msg')[1].classList.contains('act-on'), false, '再點一次收起')
  assert.deepEqual(count(), before)
})

test('#6011 LINE 外觀照舊：沒有名字列，名字走 l-name', t => {
  const m = pane(t, { skin: 'line' })
  assert.equal(m.findAll('.msgs .who').length, 0)
  assert.equal(m.findAll('.msgs .who-float').length, 0)
  assert.ok(m.findAll('.msgs .l-name').length >= 1)
})

test('#6011 浮動名字列的樣式：不佔位、平常用 visibility 藏（不用 display 與 opacity，拖選複製才不會帶出藏著的字）、點選才顯示、有底色與細邊', () => {
  const hidden = rule('.msg.l-cont .who-float')
  assert.match(hidden, /position:absolute/)
  assert.match(hidden, /visibility:hidden/)
  assert.doesNotMatch(hidden, /display:none|opacity/)
  assert.match(hidden, /border:1px solid/)
  assert.match(rule('.msg.l-cont.act-on .who-float'), /visibility:inherit/)
  assert.match(rule('.msg.l-cont .m-main'), /position:relative/, '浮動的位置要以這一則自己為準')
  assert.match(rule('.msg .who-float'), /background:var\(--panel\)/)
  assert.match(rule('.msg .who-float'), /border-color:var\(--line\)/)
  assert.match(rule('.msg.l-cont.al-right .who-float'), /right:/, '靠右的那邊浮在右側')
})

test('#6011 長名字、長設備名不撐出對話串：浮動名字列有寬度上限並截成省略號，上限以整列為準而不是氣泡', () => {
  const hidden = rule('.msg.l-cont .who-float')
  assert.match(hidden, /max-width:calc\(100% - var\(--sp-3\)\)/, '寬度上限不能拿掉：藏著的元素也算進捲動範圍，窄版會多出左右捲軸')
  assert.match(hidden, /overflow:hidden/)
  assert.match(hidden, /text-overflow:ellipsis/)
  assert.match(rule('.msg.l-cont .m-main:has(>.who-float)'), /flex:1 1 auto/, '上限的 100% 是這一則的 m-main：短氣泡的 m-main 會縮到氣泡寬，要撐成整列寬，上限才不會把短氣泡上的名字列截掉')
})

test('#6011 範本不再用 v-if 把合併列的名字列插進文件流', () => {
  const tpl = fs.readFileSync(new URL('../../ui/lib/chat/chatpane/template.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(tpl, /class="who"[^>]*v-if="[^"]*actAt/, '名字列的 v-if 不看 actAt')
  assert.match(tpl, /class="who" :class="\{ 'who-float': lrows\[i\] && lrows\[i\]\.cont \}"/)
})

test('切回列表殘留：點選過的浮動名字列不准用 visibility:visible 蓋過上層：切回列表時對話區是藏著的，名字列不能飄在列表上', () => {
  const shown = rule('.msg.l-cont.act-on .who-float')
  assert.doesNotMatch(shown, /visibility:visible/)
  assert.match(shown, /visibility:inherit/)
})

test('切回列表殘留：點選後才現身的操作鈕（觸控）同樣不准用 visibility:visible 蓋過上層', () => {
  const group = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
  assert.match(group, /\.msg\.act-on \.m-act\{visibility:inherit;/)
  assert.doesNotMatch(group, /\.msg\.act-on \.m-act\{visibility:visible/)
})
