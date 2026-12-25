import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const msg = n => ({ k: 'them', who: '小幫手', text: `第 ${n} 則`, t: Date.parse('2026-12-24T00:00:00Z') + n * 60_000, id: `m${n}` })
const friend = extra => ({ id: 'W~a', node: 'W', agent: 'a', nick: '小幫手', status: 'online', ...extra })

async function open({ reply, log = [], who = friend(), height = 300 }) {
  const asked = []
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: who, log, active: true, noBar: true, loadOlder: async id => { asked.push(id); return reply(props) } })))
  Object.defineProperty(m.find('.msgs'), 'clientHeight', { configurable: true, get: () => height })
  const settle = async () => { for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  await settle()
  const scroll = async () => { await m.trigger(m.find('.msgs'), 'scroll'); await settle() }
  return { m, props, asked, settle, scroll, text: () => m.find('.msgs').textContent, retry: () => m.find('.msgs .asn-status-retry') }
}

test('#7683 打開對話載不到記錄：寫出來並可重試，載到就消失', async () => {
  let down = true
  const p = await open({ reply: props => { if (down) return { more: true, added: 0, error: true }; props.log = [msg(1), msg(2)]; return { more: false, added: 2 } } })
  try {
    assert.match(p.text(), /這個對話的訊息載不到。/)
    p.retry().click(); await p.settle()
    assert.ok(p.retry(), '還是載不到就留著')
    down = false
    p.retry().click(); await p.settle()
    assert.match(p.text(), /第 2 則/)
    assert.equal(p.text().includes('載不到'), false)
  } finally { p.m.unmount() }
})

test('#7683 載不到之後記錄自己補回來：那行字消失', async () => {
  let down = true
  const p = await open({ reply: () => (down ? { more: true, added: 0, error: true } : { more: false, added: 0 }) })
  try {
    assert.ok(p.retry())
    down = false
    Object.defineProperty(p.m.find('.msgs'), 'scrollTop', { configurable: true, get: () => 900, set: () => {} })
    p.props.log = [msg(1)]
    await p.settle()
    assert.ok(!p.retry())
    assert.equal(p.asked.length, 1, '記錄補回來就收掉，不靠再問一次')
  } finally { p.m.unmount() }
})

test('#7683 本來就沒聊過：什麼都不寫；通知和看不到的分頁不問', async () => {
  const none = await open({ reply: () => ({ more: false, added: 0 }) })
  assert.equal(none.asked.length, 1)
  assert.equal(none.text().trim(), '')
  none.m.unmount()
  for (const opt of [{ who: friend({ isNotice: true }) }, { height: 0 }]) {
    const p = await open({ reply: () => ({ error: true }), ...opt })
    assert.equal(p.asked.length, 0)
    assert.ok(!p.retry())
    p.m.unmount()
  }
})

test('#7719 沒登入時往上捲或打開空對話：不寫載不到，也不一直重問', async () => {
  for (const log of [[msg(1), msg(2)], []]) {
    const p = await open({ log, reply: () => ({ more: true, added: 0, error: true, signedOut: true }) })
    try {
      if (log.length) await p.scroll()
      assert.equal(p.asked.length, 1)
      assert.equal(p.text().includes('載不到'), false)
      assert.ok(!p.retry())
    } finally { p.m.unmount() }
  }
})

test('#7719 有舊訊息、連線斷了往上捲：寫出來並可重試', async () => {
  const p = await open({ log: [msg(1), msg(2)], reply: () => ({ more: true, added: 0, error: true }) })
  try {
    await p.scroll()
    assert.match(p.text(), /更早的訊息載不到。/)
    assert.ok(p.retry())
  } finally { p.m.unmount() }
})

test('#7719 換到另一位、切回這個分頁：空的對話照樣會問', async () => {
  const p = await open({ reply: () => ({ more: false, added: 0 }) })
  try {
    p.props.friend = friend({ id: 'W~b', agent: 'b' }); await p.settle()
    assert.deepEqual(p.asked, ['W~a', 'W~b'])
    p.props.active = false; await p.settle()
    p.props.active = true; await p.settle()
    assert.deepEqual(p.asked, ['W~a', 'W~b', 'W~b'])
  } finally { p.m.unmount() }
})

test('第一次打開、記錄補回來不滿一個畫面：接著問更早的，到底了就寫沒有更早', async () => {
  let answer
  const held = new Promise(r => { answer = r })
  const p = await open({ reply: async props => { if (!props.log.length) { props.log = [msg(1)]; await held; return { more: true, added: 0 } } return { more: false, added: 0 } } })
  try {
    answer(); await p.settle()
    assert.equal(p.asked.length, 2)
    assert.match(p.text(), /沒有更早的訊息了/)
  } finally { p.m.unmount() }
})

test('還沒載完就換到另一位：前一位載完時，不替現在這位多問', async () => {
  let answer
  const held = new Promise(r => { answer = r })
  const p = await open({ reply: async () => { await held; return { more: true, added: 0 } } })
  try {
    p.props.friend = friend({ id: 'W~b', agent: 'b' }); p.props.log = []; await p.settle()
    assert.deepEqual(p.asked, ['W~a', 'W~b'])
    p.props.log = [msg(1)]
    p.props.loadOlder = id => { p.asked.push(id); return { more: false, added: 0 } }
    p.props.friend = friend({ id: 'W~c', agent: 'c' })
    Object.defineProperty(p.m.find('.msgs'), 'clientHeight', { configurable: true, get: () => 0 })
    await p.settle()
    const before = p.asked.length
    Object.defineProperty(p.m.find('.msgs'), 'clientHeight', { configurable: true, get: () => 300 })
    answer(); await p.settle()
    assert.equal(p.asked.length, before)
  } finally { p.m.unmount() }
})
