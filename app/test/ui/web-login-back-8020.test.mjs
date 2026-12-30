import test from 'node:test'
import assert from 'node:assert/strict'
import { WEB_LOGIN_GOING } from '../../ui/lib/account/login.mjs'
import { mountComponent } from '../helpers/render.mjs'

const shell = mountComponent({ render: () => null })
const { AsnWebLoginGate } = await import('../../ui/parts/web-login-gate.mjs')
test.after(() => shell.unmount())

const open = (start = async () => {}) => {
  const asked = []
  const m = mountComponent(AsnWebLoginGate, { start: key => { asked.push(key); return start(key) } })
  const buttons = () => m.findAll('.login-btn')
  const press = async i => { buttons()[i].click(); await m.nextTick(); await m.nextTick() }
  const shown = async persisted => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })); await m.nextTick() }
  const look = () => [buttons().map(b => b.disabled), m.container.textContent.includes(WEB_LOGIN_GOING)]
  return { m, asked, press, shown, look }
}
const LOGIN_LEAVE_MS = 10000
const LOCKED = [[true, true], true], FREE = [[false, false], false]

test('#8020 按了登入又按瀏覽器的返回：兩顆鈕都能再按，改用另一種也行', async () => {
  const p = open()
  try {
    await p.press(0)
    assert.deepEqual(p.look(), LOCKED)
    await p.press(1)
    assert.deepEqual(p.asked, ['google'], '離開之前連按只送一次')
    await p.shown(false)
    assert.deepEqual(p.look(), LOCKED, '第一次打開不算返回')
    await p.shown(true)
    assert.deepEqual(p.look(), FREE)
    await p.press(1)
    assert.deepEqual(p.asked, ['google', 'github'])
    assert.deepEqual(p.look(), LOCKED)
  } finally { p.m.unmount() }
})

test('#8020 一直沒離開這一頁（網路慢、按了停止）：過十秒可以再按；返回後再按，重新算十秒', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = open()
  try {
    await p.press(0)
    t.mock.timers.tick(LOGIN_LEAVE_MS - 1)
    await p.m.nextTick()
    assert.deepEqual(p.look(), LOCKED)
    await p.shown(true)
    await p.press(0)
    t.mock.timers.tick(LOGIN_LEAVE_MS - 1)
    await p.m.nextTick()
    assert.deepEqual(p.look(), LOCKED, '上一次的時間不能放開這一次')
    t.mock.timers.tick(1)
    await p.m.nextTick()
    assert.deepEqual(p.look(), FREE)
  } finally { p.m.unmount() }
})

test('#8020 登入開不起來：照舊寫原因，馬上可以再按；離開登入頁後不再聽', async () => {
  const p = open(async () => { throw new Error('不支援這種登入方式') })
  try {
    await p.press(0)
    assert.deepEqual(p.look(), FREE)
    assert.match(p.m.container.textContent, /不支援這種登入方式/)
  } finally { p.m.unmount() }
  let left = 0
  const { removeEventListener } = window
  window.removeEventListener = (kind, ...rest) => { left += kind === 'pageshow'; return removeEventListener.call(window, kind, ...rest) }
  try { open().m.unmount() } finally { window.removeEventListener = removeEventListener }
  assert.equal(left, 1)
})
