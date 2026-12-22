import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const base = (() => { const x = new Date(); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - 1); return x.getTime() })()
const WAKE = [{ label: '家用正見', off: false }, { label: 'VM管理', off: false }]
const LOG = [
  { k: 'me', t: base, text: '大家幫看一下', who: '我', wake: WAKE },
  { k: 'them', t: base + 60000, text: '好', who: '甲' },
  { k: 'me', t: base + 120000, text: '再一則', who: '我', wake: WAKE },
]

const css = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
const touch = (() => {
  const at = css.indexOf('@media (hover:none){.m-act')
  assert.ok(at >= 0, 'group.css 找不到手機（hover:none）那一段')
  return css.slice(at, css.indexOf('\n', at))
})()

test('#6085 手機的叫醒順序那一行：平常用 visibility 藏著、照樣佔位，不用 display 切換', () => {
  assert.match(touch, /\.m-act\{visibility:hidden\}/)
  assert.doesNotMatch(touch, /\.m-act\{display:none/, '用 display:none 藏著，點選時才佔位，會把下面整串推下去')
  assert.match(touch, /\.msg\.act-on \.m-act\{visibility:visible;opacity:1;pointer-events:auto\}/)
  assert.doesNotMatch(touch, /\.msg\.act-on \.m-act\{[^}]*display:/, '點選時不再改 display')
})

test('#6085 手機跟電腦同一個高度：電腦那邊這一行一直是 18px 的 flex，手機只改看不看得到', () => {
  const desk = css.slice(css.indexOf('.m-act{'), css.indexOf('}', css.indexOf('.m-act{')))
  assert.match(desk, /display:flex/)
  assert.match(desk, /height:18px/)
  assert.doesNotMatch(touch, /\.m-act\{[^}]*height:/)
})

test('#6085 點有叫醒對象的那一則：對話串節點數與叫醒那一行的數量不變，再點一次收起', async t => {
  const m = mountComponent(ChatPane, { friend, log: LOG, skin: 'aero', noBar: true })
  t.after(() => m.unmount())
  const count = () => ({ kids: m.find('.msgs').children.length, acts: m.findAll('.msgs .m-act').length })
  const before = count()
  assert.equal(before.acts, 2, '有叫醒對象的兩則，叫醒那一行一開始就在結構裡')
  const target = m.findAll('.msgs .msg')[0]
  assert.equal(target.classList.contains('act-on'), false)
  await m.trigger(target, 'click')
  assert.equal(m.findAll('.msgs .msg')[0].classList.contains('act-on'), true)
  assert.deepEqual(count(), before, '點選前後節點數一樣：那一行不是插進來的')
  await m.trigger(m.findAll('.msgs .msg')[0], 'click')
  assert.equal(m.findAll('.msgs .msg')[0].classList.contains('act-on'), false)
  assert.deepEqual(count(), before)
})
