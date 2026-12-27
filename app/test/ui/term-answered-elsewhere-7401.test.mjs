import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { AsnTermReqSheet } from '../../ui/parts/term-req-sheet.mjs'
import { TEXT } from '../../ui/lib/term/term-ask.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const { createAskSheets } = await import('../../ui/lib/notice/ask-sheets.mjs')
after(() => probe.unmount())

const REQ = {
  id: '11111111-2222-3333-4444-555555555555', node: 'N1', kind: 'answer', term_id: '4', folder_label: 'proj', preview: 'Do you want to proceed?', enter: false,
  options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }], body_hash: 'a'.repeat(64), expires_at: new Date(Date.now() + 110_000).toISOString(),
}

function rig(req = REQ) {
  const w = { pending: [req], fail: null, raw: undefined, sheet: '', decides: [], asked: 0, shown: true, signed: true, gate: null }
  const asks = createAskSheets({
    reactive: o => o,
    askApi: {
      termReqList: async () => { w.asked += 1; if (w.gate) await w.gate; if (w.fail) throw w.fail; return w.raw ?? { requests: w.pending } },
      termReqDecide: async a => { w.decides.push(a) },
    },
    signedIn: () => w.signed,
    visible: () => w.shown,
    deviceName: () => '工作機',
    openPage: async () => '',
    sheetOpen: () => w.sheet !== '',
    openSheet: record => { w.sheet = record; return true },
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
  })
  return { w, asks }
}

test('#7401 抽屜開著時電腦上先處理了（清單沒有它），下一次查就收掉、不再送', async () => {
  for (const kind of ['answer', 'send']) {
    const { w, asks } = rig({ ...REQ, kind, options: kind === 'answer' ? REQ.options : null })
    await asks.checkTermReqs()
    assert.equal(asks.tq.cur?.id, REQ.id, kind)
    w.pending = []
    await asks.checkTermReqs()
    assert.equal(asks.tq.cur, null, kind)
    assert.deepEqual(w.decides, [], kind)
  }
})

test('#7401 請求還在就不收，選到一半的留著', async () => {
  const { w, asks } = rig()
  await asks.checkTermReqs()
  asks.tq.choice = 2
  await asks.checkTermReqs()
  assert.equal(w.asked, 2)
  assert.equal(asks.tq.cur?.id, REQ.id)
  assert.equal(asks.tq.choice, 2)
})

test('#7401 查不到、格式不對、欄位壞了、正在送出都不收', async () => {
  const { w, asks } = rig()
  await asks.checkTermReqs()
  w.fail = new Error('HTTP 503')
  await asks.checkTermReqs()
  assert.equal(asks.tq.cur?.id, REQ.id, '出錯')
  w.fail = null
  w.raw = { error: 'x' }
  await asks.checkTermReqs()
  assert.equal(asks.tq.cur?.id, REQ.id, '格式不對')
  w.raw = { requests: [{ id: REQ.id }] }
  await asks.checkTermReqs()
  assert.equal(asks.tq.cur?.id, REQ.id, '欄位壞了仍算還在')
  w.raw = { requests: [] }
  asks.tq.busy = true
  await asks.checkTermReqs()
  assert.equal(asks.tq.cur?.id, REQ.id, '正在送出')
})

test('#7401 查清單的途中按了確認，回來時不把送出中的收掉', async () => {
  const { w, asks } = rig()
  await asks.checkTermReqs()
  let open
  w.gate = new Promise(r => { open = r })
  w.pending = []
  const checking = asks.checkTermReqs()
  asks.tq.busy = true
  open()
  await checking
  assert.equal(asks.tq.cur?.id, REQ.id)
})

test('#7401 畫面在背景或已登出時不去查', async () => {
  for (const key of ['shown', 'signed']) {
    const { w, asks } = rig()
    await asks.checkTermReqs()
    const before = w.asked
    w[key] = false
    w.pending = []
    await asks.checkTermReqs()
    assert.equal(w.asked, before, key)
    assert.equal(asks.tq.cur?.id, REQ.id, key)
  }
})

test('#7401 終端問的那句寫「終端問的」，要送出去的字才寫「要送的字」', async () => {
  for (const [kind, want, not] of [['answer', TEXT.askLabel, TEXT.previewLabel], ['send', TEXT.previewLabel, TEXT.askLabel]]) {
    const { asks } = rig({ ...REQ, kind, options: kind === 'answer' ? REQ.options : null })
    await asks.checkTermReqs()
    const m = scopeToBody(mountComponent(AsnTermReqSheet, { flow: { ...asks, tqCountdown: '' } }))
    try {
      const names = [...m.find('dl.m-ops-rows').querySelectorAll('dt')].map(x => x.textContent)
      assert.ok(names.includes(want), `${kind}：${names}`)
      assert.ok(!names.includes(not), `${kind}：${names}`)
    } finally { m.unmount() }
  }
})
