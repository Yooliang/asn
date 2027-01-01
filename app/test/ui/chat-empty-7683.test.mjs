import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { memStore } from '../helpers.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const msg = n => ({ k: 'them', who: '小幫手', text: `第 ${n} 則`, t: Date.parse('2026-12-24T00:00:00Z') + n * 60_000, id: `m${n}` })
const friend = extra => ({ id: 'W~a', node: 'W', agent: 'a', nick: '小幫手', status: 'online', ...extra })

async function open({ reply, log = [], who = friend(), height = 300, tall = 0 }) {
  const asked = []
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: who, log, active: true, noBar: true, loadOlder: async id => { asked.push(id); return reply(props) } })))
  Object.defineProperty(m.find('.msgs'), 'clientHeight', { configurable: true, get: () => (typeof height === 'function' ? height() : height) })
  if (tall) Object.defineProperty(m.find('.msgs'), 'scrollHeight', { configurable: true, get: () => tall })
  const settle = async () => { for (let i = 0; i < 10; i++) { await new Promise(r => setImmediate(r)); await m.nextTick() } }
  await settle()
  const scroll = async () => { m.find('.msgs').scrollTop = 0; await m.trigger(m.find('.msgs'), 'scroll'); await settle() }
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
    const p = await open({ log, tall: 900, reply: () => ({ more: true, added: 0, error: true, signedOut: true }) })
    try {
      if (log.length) { assert.equal(p.asked.length, 0); await p.scroll() }
      assert.equal(p.asked.length, 1)
      assert.equal(p.text().includes('載不到'), false)
      assert.ok(!p.retry())
    } finally { p.m.unmount() }
  }
})

test('#7719 有舊訊息、連線斷了往上捲：寫出來並可重試', async () => {
  const p = await open({ log: [msg(1), msg(2)], tall: 900, reply: () => ({ more: true, added: 0, error: true }) })
  try {
    assert.equal(p.asked.length, 0)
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

test('#8994 打開時記錄已經在、不滿一個畫面：問一次更早的，到底了就寫沒有更早', async () => {
  const p = await open({ log: [msg(1), msg(2), msg(3)], reply: () => ({ more: false, added: 0 }) })
  try {
    assert.deepEqual(p.asked, ['W~a'])
    assert.match(p.text(), /沒有更早的訊息了/)
  } finally { p.m.unmount() }
})

test('#8994 打開的是通知或只能看的條目：照舊不問，也不寫訊息保存幾天', async () => {
  for (const extra of [{ isNotice: true }, { receivable: false }]) {
    const p = await open({ log: [msg(1)], who: friend(extra), reply: () => ({ more: false, added: 0 }) })
    try {
      assert.deepEqual(p.asked, [])
      assert.equal(p.text().includes('沒有更早的訊息了'), false)
    } finally { p.m.unmount() }
  }
})

test('#8994 打開時記錄已經在、超過一個畫面：停在最新一則，不多問', async () => {
  const p = await open({ log: [msg(1), msg(2), msg(3)], tall: 900, reply: () => ({ more: true, added: 0 }) })
  try {
    assert.deepEqual(p.asked, [])
    assert.equal(p.m.find('.msgs').scrollTop, 900)
  } finally { p.m.unmount() }
})

test('#8994 打開時記錄已經在、但畫面還看不到：不問，切回來才問', async () => {
  let height = 0
  const p = await open({ log: [msg(1)], height: () => height, reply: () => ({ more: false, added: 0 }) })
  try {
    assert.deepEqual(p.asked, [])
    height = 300
    p.props.active = false; await p.settle()
    p.props.active = true; await p.settle()
    assert.deepEqual(p.asked, ['W~a'])
  } finally { p.m.unmount() }
})

for (const [name, log] of [['已經有記錄', [msg(1), msg(2)]], ['還沒有記錄', []]]) test(`#8994 關掉馬上重開、上一次還在問（${name}）：等它回來，畫面不卡住，後台不多問`, async () => {
  let calls = 0, answer
  const held = new Promise(r => { answer = r })
  const history = async () => { calls += 1; await held; return { messages: [] } }
  const core = new AsnCore({ transport: { history }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  const who = friend({ engine: 'claude', partnerId: `p_${'1'.repeat(20)}` })
  core.friends.set(who.id, who)
  core.logs.set(who.id, log)
  let asks = 0
  const again = id => { if (++asks > 50) throw new Error('一直重問，畫面卡住'); return core.loadOlder(id) }
  const first = await open({ log, who, reply: () => again(who.id) })
  first.m.unmount()
  const from = performance.now()
  const second = await open({ log, who, reply: () => again(who.id) })
  try {
    const most = 2 + Math.floor((performance.now() - from) / 100)
    assert.ok(asks >= 2 && asks <= most, `一百毫秒最多重問一次：問了 ${asks} 次，最多 ${most} 次`)
    const before = asks
    answer()
    await waitFor(() => asks > before, { what: '上一次回來後再查一次' }); await second.settle()
    assert.equal(calls, 1)
    assert.equal(second.text().includes('沒有更早的訊息了'), log.length > 0)
  } finally { answer(); second.m.unmount() }
})

test('#8994 第一批還在載就關掉重開：載回來超過一個畫面，停在最新，不替他多載一批舊的', async () => {
  const calls = []
  let answer
  const held = new Promise(r => { answer = r })
  const rows = Array.from({ length: 50 }, (_, i) => {
    const at = new Date(Date.parse('2026-12-24T00:00:00Z') + i * 60_000).toISOString()
    return { id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, dir: i % 2 ? 'them' : 'me', body: `第 ${i + 1} 則`, created_at: at, delivered_at: at, acked_at: at }
  })
  const history = async (...args) => { calls.push(args[3] ?? 'newest'); await held; return { messages: rows } }
  const core = new AsnCore({ transport: { history }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  const who = friend({ engine: 'claude', partnerId: `p_${'1'.repeat(20)}` })
  core.friends.set(who.id, who)
  const reply = () => core.loadOlder(who.id)
  const first = await open({ who, reply })
  first.m.unmount()
  const second = await open({ who, tall: 900, reply })
  core.on('log', id => { if (id === who.id) second.props.log = [...core.logOf(id)] })
  try {
    const before = second.asked.length
    assert.ok(before >= 1)
    answer()
    await waitFor(() => second.text().includes('第 50 則') && !second.text().includes('載入'), { what: '第一批載回來、載入中收掉' }); await second.settle()
    assert.deepEqual(calls, ['newest'])
    assert.equal(second.asked.length, before)
  } finally { answer(); second.m.unmount() }
})

test('#8994 藏著的對話載好了才切回來、超過一個畫面：先捲到最新再看要不要問，不多載一批舊的', async () => {
  let height = 300
  const p = await open({ height: () => height, tall: 900, reply: () => ({ more: true, added: 0 }) })
  try {
    height = 0
    p.props.active = false; await p.settle()
    const before = p.asked.length
    height = 300
    p.m.find('.msgs').scrollTop = 0
    p.props.log = Array.from({ length: 50 }, (_, i) => msg(i + 1))
    p.props.active = true; await p.settle()
    assert.equal(p.asked.length, before)
    assert.equal(p.m.find('.msgs').scrollTop, 900)
  } finally { p.m.unmount() }
})

test('#8994 打開時自動問更早的還沒回來，就點引用：等它載回來再跳過去，不先說找不到', async () => {
  let answer, busy = false
  const held = new Promise(r => { answer = r })
  const quoting = { ...msg(2), reply: { author: '小幫手', excerpt: '第 1 則' } }
  const p = await open({ log: [quoting], reply: async props => {
    if (busy) return { more: true, added: 0, busy: true }
    busy = true
    await held
    busy = false; props.log = [msg(1), quoting]
    return { more: false, added: 1 }
  } })
  try {
    p.m.find('.msgs .quote').click()
    await waitFor(() => p.asked.length > 10, { what: '等的時間比原本試八次還久' })
    answer()
    await waitFor(() => p.m.find('.msgs [data-i="0"]')?.className.includes('flash'), { what: '跳到原訊息' })
  } finally { answer(); p.m.unmount() }
})

test('#8994 上一次還在問的時候捲到頂又往下捲：畫面留在捲到的地方，不拉回去', async () => {
  let wait = true
  const p = await open({ log: [msg(1), msg(2)], tall: 2000, reply: async () => (wait ? { more: true, added: 0, busy: true } : { more: false, added: 0 }) })
  const el = p.m.find('.msgs')
  try {
    await p.scroll()
    const before = p.asked.length
    assert.ok(before >= 1)
    el.scrollTop = 100; await p.m.trigger(el, 'scroll')
    await waitFor(() => p.asked.length > before, { what: '還在頂端附近，再問一次' })
    el.scrollTop = 700; await p.m.trigger(el, 'scroll')
    wait = false
    const seen = []
    await waitFor(() => { seen.push(el.scrollTop); return !p.text().includes('載入更早的訊息') }, { what: '等待結束' }); await p.settle()
    assert.deepEqual([...new Set([...seen, el.scrollTop])], [700])
  } finally { p.m.unmount() }
})

const busyReply = () => ({ more: true, added: 0, busy: true })
async function whileOtherAsks(times) {
  const clock = await open({ log: [msg(1)], who: friend({ id: 'W~z', agent: 'z' }), reply: busyReply })
  try {
    const from = clock.asked.length
    await waitFor(() => clock.asked.length >= from + times, { what: '另一個對話多問了幾次' })
  } finally { clock.m.unmount() }
}

test('#8994 等上一次回來時換到另一位：馬上改看新的這位，舊的不再問', async () => {
  const seen = []
  const p = await open({ log: [msg(1), msg(2)], reply: busyReply })
  p.props.loadOlder = async id => { seen.push(id); return id === 'W~a' ? busyReply() : { more: false, added: 0 } }
  try {
    p.props.friend = friend({ id: 'W~b', agent: 'b' }); p.props.log = [msg(8)]
    await waitFor(() => /沒有更早的訊息了/.test(p.text()), { what: '新的這位問到底' })
    await whileOtherAsks(4)
    assert.deepEqual(seen.filter(x => x === 'W~a'), [])
  } finally { p.m.unmount() }
})

test('#8994 等上一次回來時關掉對話：不再問', async () => {
  for (const log of [[msg(1), msg(2)], []]) {
    const p = await open({ log, reply: busyReply })
    p.m.unmount()
    const n = p.asked.length
    await whileOtherAsks(4)
    assert.equal(p.asked.length, n)
  }
})
