import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as A from '../../ui/lib/account/host-approve.mjs'
import { settle, deferred, BIND, HOST, CLOUD, CODE_A, CODE_B, make, preview } from '../helpers/host-approve-flow.mjs'

test('按下當下就記住畫面上顯示說明的那組碼：改碼後不離開欄位、預覽先回來、才放開——不送、重新預覽並提示', async () => {
  const m = make({ peek: code => (code === CODE_A ? BIND : { ...BIND, name: '另一台' }) })
  await preview(m)
  m.s.code = CODE_B
  m.flow.press()
  await m.flow.look()
  assert.equal(m.s.req.forCode, CODE_B)
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
  assert.match(m.s.reqText, /另一台/)
  await m.flow.approve()
  assert.deepEqual(m.sent(), [['approve', CODE_B, '', '', true]], '看過之後再按才送')
})

test('按下當下碼沒變：照常送；按下的記錄只用一次，之後不按下直接觸發改用觸發當下的狀態', async () => {
  const m = make()
  await preview(m)
  m.flow.press()
  await m.flow.approve()
  assert.equal(m.sent().length, 1)
  await preview(m)
  m.flow.press()
  m.s.code = CODE_B
  await m.flow.approve()
  assert.equal(m.sent().length, 1, '按下時是舊碼、觸發時已改碼：不送')
  await m.flow.approve()
  assert.equal(m.sent().length, 2, '記錄用過就清掉，這次以當下狀態為準（已看過 B 的說明）')
})

test('觸控順序：按下、放開、離開（沒按著）、再來滑鼠事件與改動、才送出——查詢中按下、放開前查詢回來，新碼不得送出', async () => {
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? BIND : gate.promise) })
  await preview(m)
  m.s.code = CODE_B
  const looking = m.flow.look()
  m.flow.press()
  gate.resolve({ ...BIND, name: '另一台' })
  await looking
  m.flow.unpress({ type: 'pointerleave', buttons: 0 })
  const again = m.flow.look()
  await m.flow.approve()
  await again
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
})

test('滑鼠順序：按下、改碼、預覽回來、才放開——不送；離開事件不作廢，只有取消作廢，之後以送出當下為準', async () => {
  const other = code => (code === CODE_A ? BIND : { ...BIND, name: '另一台' })
  for (const leave of [{ type: 'pointerleave', buttons: 1 }, { type: 'pointerleave', buttons: 0 }]) {
    const m = make({ peek: other })
    await preview(m)
    m.s.code = CODE_B
    m.flow.press()
    await m.flow.look()
    m.flow.unpress(leave)
    await m.flow.approve()
    assert.deepEqual(m.sent(), [], `${leave.type} ${leave.buttons}`)
  }
  const n = make({ peek: other })
  await preview(n)
  n.flow.press()
  n.flow.unpress({ type: 'pointercancel', buttons: 0 })
  n.s.code = CODE_B
  await n.flow.look()
  await n.flow.approve()
  assert.deepEqual(n.sent(), [['approve', CODE_B, '', '', true]])
})

for (const [kind, body] of [['一般主機', HOST], ['雲端代理', CLOUD], ['綁定短碼', BIND]]) {
  test(`${kind}：沒看到說明就按（還沒預覽、預覽沒回來、預覽連不上）不送，提示再按一次`, async () => {
    const a = make({ peek: () => body })
    a.s.code = CODE_A
    a.s.hostName = '機房乙'
    await a.flow.approve()
    assert.deepEqual(a.sent(), [])
    assert.equal(a.s.msg, body.kind === 'bind' ? A.BIND_TEXT.review : A.CODE_UNREVIEWED_TEXT)
    const gate = deferred()
    const b = make({ peek: () => gate.promise })
    b.s.code = CODE_A
    b.s.hostName = '機房乙'
    const looking = b.flow.look()
    const click = b.flow.approve()
    gate.resolve(body)
    await Promise.all([looking, click])
    assert.deepEqual(b.sent(), [])
    const c = make({ peek: () => { throw new Error('連不上伺服器，請檢查網路後再試') } })
    c.s.code = CODE_A
    c.s.hostName = '機房乙'
    await c.flow.approve()
    assert.deepEqual(c.sent(), [])
    assert.match(c.s.msg, /連不上/)
  })
}

test('按下後沒放開就取消：舊的按下記錄不帶到下一次', async () => {
  const m = make({ peek: code => (code === CODE_A ? BIND : HOST) })
  await preview(m)
  m.flow.press()
  m.flow.cancel()
  m.flow.open()
  await preview(m, CODE_B)
  m.s.hostName = '機房乙'
  await m.flow.approve()
  assert.deepEqual(m.sent(), [['approve', CODE_B, '機房乙', '', false]])
})

test('查詢期間舊說明、確認句、警告看不見但佔位：欄位與按鈕字樣維持原狀，新說明回來才一次更新', async () => {
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? { ...BIND, replaces_key: true } : gate.promise) })
  await preview(m)
  const before = [m.s.reqText, m.s.confirmText, m.s.replaceText]
  assert.ok(before.every(Boolean))
  m.s.code = CODE_B
  const next = m.flow.look()
  assert.equal(m.s.checking, true)
  assert.deepEqual([m.s.reqText, m.s.confirmText, m.s.replaceText], before, '節點不移除，只在畫面上看不見')
  assert.equal(m.s.bindMode, true)
  assert.equal(m.s.approveLabel, '確認')
  gate.resolve({ ...HOST })
  await next
  assert.equal(m.s.checking, false)
  assert.equal(m.s.bindMode, false)
  assert.equal(m.s.approveLabel, '')
  assert.match(m.s.reqText, /無畫面主機/)
})


const sleep = ms => new Promise(r => setTimeout(r, ms))
const KINDS = { 主機: [HOST, /無畫面主機/], 雲端: [CLOUD, /雲端代理「小真」/], 綁定: [BIND, /機房甲/] }
const TIMINGS = [[50, 150], [150, 300], [300, 450], [300, 100]]

async function pressScenario({ kind, touch, latency, hold, click }) {
  const [body, shows] = KINDS[kind]
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? body : gate.promise) })
  await preview(m)
  m.s.hostName = m.s.hostName || '機房乙'
  assert.match(m.s.reqText, shows)
  let clicked = null
  const leaves = () => { m.flow.unpress({ type: 'pointerleave', buttons: 1 }); m.flow.unpress({ type: 'pointerleave', buttons: 0 }) }
  if (!touch) {
    m.flow.press()
    m.s.code = CODE_B
    m.flow.look()
    leaves()
    setTimeout(() => gate.resolve(body), latency)
    await sleep(hold)
    leaves()
    if (click) clicked = m.flow.approve()
  } else {
    m.flow.press()
    await sleep(hold)
    leaves()
    m.s.code = CODE_B
    m.flow.look()
    setTimeout(() => gate.resolve(body), latency)
    clicked = m.flow.approve()
  }
  await sleep(Math.max(latency, touch ? 0 : hold) + 30)
  if (clicked) await clicked
  await settle()
  const label = `${kind} ${touch ? '觸控' : '滑鼠'} ${latency}/${hold} ${click ? '有點擊' : '沒點擊'}`
  assert.deepEqual(m.sent(), [], `${label}：不送出核准`)
  assert.match(m.s.reqText, shows, `${label}：畫面有新碼的說明`)
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT, `${label}：有提示`)
  m.flow.press()
  await m.flow.approve()
  assert.equal(m.sent().length, 1, `${label}：再按一次才送`)
  assert.equal(m.sent()[0][1], CODE_B, label)
}

test('按下核准後改碼、不論查詢多久回來、不論有沒有離開事件與點擊：三種類型都不直接送新碼，畫面有說明與提示', async () => {
  for (const kind of Object.keys(KINDS)) {
    for (const [latency, hold] of TIMINGS) {
      for (const touch of [false, true]) {
        for (const click of touch ? [true] : [true, false]) await pressScenario({ kind, touch, latency, hold, click })
      }
    }
  }
})

test('放開後預覽才回來、沒有點擊：畫面換成新碼的說明並提示再按一次，不無聲', async () => {
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? HOST : gate.promise) })
  await preview(m)
  m.flow.press()
  m.s.code = CODE_B
  const looking = m.flow.look()
  assert.equal(m.s.msg, '')
  gate.resolve({ ...HOST, name: null })
  await looking
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
  assert.match(m.s.reqText, /無畫面主機/)
  assert.deepEqual(m.sent(), [])
})

test('同一組碼重查中按下、重查連不上：不得送出（先顯示 X、改 Y 不回、改回 X、X 查詢中按下、X 查詢連不上）', async () => {
  const neverY = deferred()
  const xGate = deferred()
  let xCalls = 0
  const m = make({ peek: code => { if (code === CODE_B) return neverY.promise; return ++xCalls === 1 ? HOST : xGate.promise } })
  await preview(m)
  m.s.hostName = '機房乙'
  m.s.code = CODE_B
  m.flow.look()
  m.s.code = CODE_A
  const again = m.flow.look()
  m.flow.press()
  xGate.reject(new Error('連不上伺服器，請檢查網路後再試'))
  await again
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.match(m.s.msg, /連不上/)
  assert.equal(m.s.reqText, '')
})

test('補上連字號後直接按核准、重查遇暫時性錯誤：不送出，說沒能重新確認或真正原因', async () => {
  let n = 0
  const m = make({ peek: () => { if (++n === 1) return HOST; throw new Error('伺服器暫時有問題，請稍後再試') } })
  m.s.code = 'abcd2345'
  await m.flow.look()
  m.s.hostName = '機房乙'
  m.flow.press()
  m.s.code = 'ABCD-2345'
  await m.flow.look()
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.match(m.s.msg, /暫時有問題|沒能重新確認/)
})

test('名字欄：只清預覽帶入的；使用者自己改過的名字，再改碼不被回復', async () => {
  const m = make({ peek: code => (code === CODE_A ? CLOUD : { ...CLOUD, name: '小乙' }) })
  await preview(m)
  assert.equal(m.s.hostName, '小真')
  await preview(m, CODE_B)
  assert.equal(m.s.hostName, '小乙', '帶入的名字隨新碼換掉')
  m.s.hostName = '我自己取的'
  await preview(m, CODE_A)
  assert.equal(m.s.hostName, '我自己取的')
  const n = make({ peek: code => (code === CODE_A ? CLOUD : HOST) })
  await preview(n)
  await preview(n, CODE_B)
  assert.equal(n.s.hostName, '', '換成主機後不留雲端代理的名字')
})

test('核准成功後遲到的預覽不改畫面：已清空的欄位不收舊碼的回應', async () => {
  const gate = deferred()
  const approveGate = deferred()
  const m = make({ approve: () => approveGate.promise, peek: code => (code === CODE_A ? HOST : gate.promise) })
  await preview(m)
  m.s.hostName = '機房乙'
  const click = m.flow.approve()
  await settle()
  m.s.code = CODE_A
  const late = m.flow.look()
  approveGate.resolve({ id: 't9-box', name: '機房乙' })
  await click
  gate.resolve(HOST)
  await late
  assert.equal(m.s.req, null)
  assert.equal(m.s.reqText, '')
  assert.equal(m.s.checking, false)
  assert.match(m.s.approved, /已核准/)
})

test('按下後拖開沒放、改碼、重打原碼、原碼還在查就用鍵盤送出：鍵盤送出不沿用舊的按下記錄，不送出並提示', async () => {
  const gate = deferred()
  let calls = 0
  const m = make({ peek: code => { if (code === CODE_B) return { ...HOST, name: null }; return ++calls === 1 ? HOST : gate.promise } })
  await preview(m)
  m.s.hostName = '機房乙'
  m.flow.press()
  await preview(m, CODE_B)
  m.s.code = CODE_A
  const again = m.flow.look()
  const submit = m.flow.approve({ type: 'keydown' })
  gate.resolve(HOST)
  await Promise.all([again, submit])
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
})

test('查詢中改了欄位、回來碼對不上、又改回原碼沒觸發改動：占位狀態解掉，說明不會一直看不見；仍有新查詢時不亂解', async () => {
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? HOST : gate.promise) })
  await preview(m)
  m.s.code = CODE_B
  const looking = m.flow.look()
  assert.equal(m.s.checking, true)
  m.s.code = CODE_A
  gate.resolve(HOST)
  await looking
  assert.equal(m.s.checking, false)
  const gb = deferred()
  const gq = deferred()
  const n = make({ peek: code => (code === CODE_A ? HOST : code === CODE_B ? gb.promise : gq.promise) })
  await preview(n)
  n.s.code = CODE_B
  const first = n.flow.look()
  n.s.code = 'QRST-2345'
  const second = n.flow.look()
  gb.resolve(HOST)
  await first
  assert.equal(n.s.checking, true, '還有新碼的查詢在跑，不亂解')
  gq.resolve(HOST)
  await second
  assert.equal(n.s.checking, false)
  assert.equal(n.s.req.forCode, 'QRST-2345')
})

test('說明顯示中改查另一組、查詢中又改別的字、那組回來：占位解開、舊說明不再並排、按核准不送並提示', async () => {
  const gate = deferred()
  const m = make({ peek: code => (code === CODE_A ? BIND : code === CODE_B ? gate.promise : { ...BIND, name: '第三台' }) })
  await preview(m)
  assert.match(m.s.reqText, /機房甲/)
  m.s.code = CODE_B
  const looking = m.flow.look()
  assert.equal(m.s.checking, true)
  m.s.code = 'QRST-2345'
  gate.resolve({ ...BIND, name: '另一台' })
  await looking
  assert.equal(m.s.checking, false)
  assert.equal(m.s.reqText, '')
  assert.equal(m.s.confirmText, '')
  assert.equal(m.s.approveLabel, '')
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.ok(m.s.msg)
})

for (const [kind, body] of [['一般主機', HOST], ['雲端代理', CLOUD], ['綁定短碼', BIND]]) {
  const unreviewed = body.kind === 'bind' ? A.BIND_TEXT.review : A.CODE_UNREVIEWED_TEXT
  const rechecked = body.kind === 'bind' ? '請先看清楚上面的說明，確認沒問題再按一次「確認」。' : '這組設備碼剛剛重新確認過，請看清楚說明後再按一次。'
  for (const how of ['Enter', '直接點核准']) {
    test(`${kind}：看過 A 的說明、改成 B 離開欄位（B 還在查）、改回 A、${how}——A 的查詢回來後不得送出，說明重新出現再按一次才送`, async () => {
      const gateB = deferred()
      const gateA = deferred()
      let askedA = 0
      const m = make({ peek: code => (code === CODE_B ? gateB.promise : ++askedA === 1 ? body : gateA.promise) })
      m.s.hostName = '機房乙'
      await preview(m)
      assert.notEqual(m.s.reqText, '')
      m.s.code = CODE_B
      const lookB = m.flow.look()
      m.s.code = CODE_A
      const lookA = m.flow.look()
      if (how !== 'Enter') m.flow.press()
      const click = m.flow.approve(how === 'Enter' ? { type: 'keydown' } : { type: 'click' })
      gateB.resolve(body)
      gateA.resolve(body)
      await Promise.all([lookB, lookA, click])
      await settle()
      assert.deepEqual(m.sent(), [], '不送出')
      assert.equal(m.s.msg, rechecked)
      assert.doesNotMatch(m.s.msg, /還沒看過|剛剛改過/)
      assert.notEqual(m.s.reqText, '', '說明重新出現')
      m.flow.press()
      await m.flow.approve()
      assert.equal(m.sent().length, 1, '看過之後再按才送')
      assert.equal(m.sent()[0][1], CODE_A)
    })
  }

  test(`${kind}：預覽失敗後恢復，值沒變就按核准——重查、不送，提示是還沒看過說明；碼真的改過仍說改過`, async () => {
    let down = true
    const m = make({ peek: () => { if (down) throw new Error('連不上伺服器，請檢查網路後再試'); return body } })
    m.s.hostName = '機房乙'
    m.s.code = CODE_A
    await m.flow.look()
    assert.match(m.s.msg, /連不上/)
    assert.equal(m.s.req, null)
    down = false
    m.flow.press()
    await m.flow.approve()
    assert.deepEqual(m.sent(), [])
    assert.equal(m.calls.filter(c => c[0] === 'peek').length, 2, '按核准會重查')
    assert.equal(m.s.msg, unreviewed)
    assert.notEqual(m.s.msg, A.CODE_CHANGED_TEXT)
    assert.notEqual(m.s.reqText, '')
    m.s.code = CODE_B
    m.flow.press()
    await m.flow.approve()
    assert.deepEqual(m.sent(), [])
    assert.equal(m.s.msg, A.CODE_CHANGED_TEXT, '碼真的改過')
  })
}
