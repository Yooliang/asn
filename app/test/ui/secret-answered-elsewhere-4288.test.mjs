import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAskSheets } from '../../ui/lib/notice/ask-sheets.mjs'

globalThis.Vue ??= { computed: fn => ({ get value() { return fn() } }) }

const REQ = { id: '11111111-1111-1111-1111-111111111111', fingerprint: 'AB:CD', node_name: '工作機', program: 'asn-cli', purpose: '測試用途', seconds_left: 600 }

function rig() {
  const w = { pending: [REQ], fail: null, sheet: '', replies: [] }
  const asks = createAskSheets({
    reactive: o => o,
    askApi: {
      secretPending: async () => { if (w.fail) throw w.fail; return w.raw ?? { requests: w.pending } },
      secretReply: async (id, v) => { w.replies.push([id, v]) },
    },
    signedIn: () => true,
    visible: () => true,
    deviceName: () => '',
    openPage: async () => '',
    sheetOpen: () => w.sheet !== '',
    openSheet: record => { w.sheet = record; return true },
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
  })
  return { w, asks }
}

test('#4288 抽屜開著時這筆在別台答了（後台清單沒有它），下一次查就關掉', async () => {
  const { w, asks } = rig()
  await asks.checkSecrets()
  assert.equal(asks.sec.cur?.id, REQ.id)
  w.pending = []
  await asks.checkSecrets()
  assert.equal(asks.sec.cur, null)
  assert.deepEqual(w.replies, [], '別台答過的不能再送一次')
})

test('#4288 這筆還在清單上就不關，輸到一半的字留著', async () => {
  const { asks } = rig()
  await asks.checkSecrets()
  asks.sec.secret = '輸到一半'
  await asks.checkSecrets()
  assert.equal(asks.sec.cur?.id, REQ.id)
  assert.equal(asks.sec.secret, '輸到一半')
})

test('#4288 查不到清單（出錯或格式不對）時不關，送出中的也不關', async () => {
  const { w, asks } = rig()
  await asks.checkSecrets()
  w.fail = new Error('HTTP 503')
  await asks.checkSecrets()
  assert.equal(asks.sec.cur?.id, REQ.id)
  w.fail = null
  w.raw = { error: 'x' }
  await asks.checkSecrets()
  assert.equal(asks.sec.cur?.id, REQ.id)
  w.raw = undefined
  w.pending = []
  asks.sec.busy = true
  await asks.checkSecrets()
  assert.equal(asks.sec.cur?.id, REQ.id)
})
