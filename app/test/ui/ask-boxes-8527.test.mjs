import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { REMOTE_ID, flush, mine, offer, remoteRow, start, theirs } from '../helpers/desk-ask-rig.mjs'
import { AsnSecretSheet } from '../../ui/parts/secret-sheet.mjs'
import { AsnTermReqSheet } from '../../ui/parts/term-req-sheet.mjs'
import { AUTOCLOSE_MS, TEXT as PERM_TEXT, WATCH_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { LOCAL_ASK_MS } from '../../ui/lib/notice/desk-ask.mjs'
import { viewModel } from '../../ui/lib/notice/askpass-dialog.mjs'
import { t as say } from '../../ui/lib/i18n/t.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
const { createAskSheets } = await import('../../ui/lib/notice/ask-sheets.mjs')
after(() => probe.unmount())

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const SENT = '剛才那次已經送到了'
const EXPIRED = '等太久，這個提示過期了；那台開著的話會再問一次'
const TERM_ID = '11111111-2222-3333-4444-555555555555'
const secret = (id = 'req-1', seconds_left = 90) => ({ id, node_name: '工作機', program: 'git', purpose: 'push', fingerprint: 'ab12-cd34', seconds_left })
const term = (id = TERM_ID, seconds_left = 90) => ({ id, node: 'N1', kind: 'send', term_id: '4', folder_label: 'proj', preview: 'npm test', enter: true, options: null, body_hash: 'a'.repeat(64), seconds_left })

const KINDS = {
  要密碼: { row: secret, other: 'req-2', st: a => a.sec, check: a => a.checkSecrets(), press: a => { a.sec.secret = 'pw'; return a.answerSecret(false) }, later: a => a.laterSecret(), sheet: AsnSecretSheet, action: 'secret_reply', gone: '這筆密碼請求已經結束（過期或已處理）', goneText: '這筆請求已經結束（過期或已處理）' },
  看終端: { row: term, other: '99999999-2222-3333-4444-555555555555', st: a => a.tq, check: a => a.checkTermReqs(), press: a => a.decideTermReq('approve'), later: a => a.laterTermReq(), sheet: AsnTermReqSheet, action: 'term_req_decide', gone: 'term_req_decide HTTP 404 not_found', goneText: '這筆請求已經結束（過期、已處理或不是你的）' },
}

function rig(k) {
  const w = { rows: [k.row()], replies: [], sheet: '', at: 1_000_000, timers: new Set(), sentIds: [] }
  const list = async () => ({ requests: w.rows })
  const reply = async id => { w.sentIds.push(id); const r = w.replies.shift(); if (r instanceof Error) throw r; return r }
  const asks = V.reactive(createAskSheets({
    reactive: V.reactive, signedIn: () => true, visible: () => true, deviceName: () => '工作機', openPage: async () => '', now: () => w.at,
    sheetOpen: () => w.sheet !== '', openSheet: r => { w.sheet = r; return true }, afterSheet: (_, run) => { w.sheet = ''; run() },
    setIntervalFn: fn => { w.timers.add(fn); return fn }, clearIntervalFn: fn => w.timers.delete(fn),
    askApi: {
      secretPending: async () => (k.row === secret ? list() : { requests: [] }), termReqList: async () => (k.row === term ? list() : { requests: [] }),
      secretReply: reply, termReqDecide: a => reply(a.id),
    },
  }))
  const seconds = n => { for (let i = 0; i < n; i++) { w.at += 1000; for (const fn of [...w.timers]) fn() } }
  return { w, asks, st: k.st(asks), seconds }
}
const lost = k => new Error(`${k.action} 連線失敗：error sending request（讀回應：connection reset）`)

for (const [name, k] of Object.entries(KINDS)) {
  test(`#8527 ${name}的框：再按說剛才那次已經送到，畫成成功、按鈕先停用，過一下自己收掉`, async () => {
    const { w, asks, st, seconds } = rig(k)
    await k.check(asks)
    w.replies = [lost(k), new Error(k.gone)]
    await k.press(asks)
    assert.deepEqual([st.error, st.sent], ['送出失敗，請稍後再試', ''])
    w.rows = []
    await k.press(asks)
    const m = scopeToBody(mountComponent(k.sheet, { flow: asks }))
    try {
      await flush()
      const line = m.findByText(SENT, '[role="status"]')
      assert.match(line.className, /ok/)
      assert.ok(m.findAll('.m-ops button').every(b => b.disabled), '等它自己收，不能再按')
      assert.equal(st.error, '')
      seconds(AUTOCLOSE_MS / 1000 + 1)
      assert.equal(st.cur, null)
    } finally { m.unmount() }
  })

  test(`#8527 ${name}的框：回應斷掉沒有再按，查到已經不在了，也說送到了再收`, async () => {
    const { w, asks, st } = rig(k)
    await k.check(asks)
    w.replies = [lost(k)]
    await k.press(asks)
    await k.check(asks)
    assert.equal(st.sent, '', '還在清單上就是沒送到，留著讓人再按')
    w.rows = []
    await k.check(asks)
    assert.equal(st.sent, SENT)
  })

  test(`#8527 ${name}的框：確定沒送到後台的、過了期限的、第一次按就說結束的，都不說是自己送到的`, async () => {
    const cases = [
      ['連不上後台', new Error(`${k.action} 連線失敗：error sending request（連線階段：connection refused）`), 0],
      ['後台退回', new Error(`${k.action} HTTP 403 forbidden`), 0],
      ['過了期限', lost(k), 90],
      ['後台說只剩二十秒，過了', lost(k), 30, 20],
      ['沒按過', null, 0],
    ]
    if (k.row === secret) cases.push(['送出前先查清單就斷了', new Error('secret_pending 連線失敗：error sending request（逾時：x）'), 0])
    for (const [why, first, wait, left] of cases) {
      const { w, asks, st } = rig(k)
      await k.check(asks)
      if (left) { w.rows = [k.row(undefined, left)]; await k.check(asks) }
      if (first) { w.replies = [first]; await k.press(asks) }
      w.at += wait * 1000
      w.rows = []
      w.replies = [new Error(k.gone)]
      await k.press(asks)
      assert.deepEqual([st.sent, st.error], ['', k.goneText], why)
      await k.check(asks)
      assert.equal(st.cur, null, `${why}：查到不在就收掉`)
    }
  })

  test(`#8527 ${name}的框：前面送過又連不上，還是可能送到了`, async () => {
    const { w, asks, st } = rig(k)
    await k.check(asks)
    w.replies = [new Error(`${k.action} 連線失敗：前一次送出沒等到回應（接著error sending request（連線階段：connection refused））`), new Error(k.gone)]
    await k.press(asks)
    await k.press(asks)
    assert.equal(st.sent, SENT)
  })

  test(`#8527 ${name}的框：送到一半先收掉，慢慢才回來的結果不會收掉下一筆`, async () => {
    for (const late of [undefined, new Error('HTTP 500')]) {
      const { w, asks, st } = rig(k)
      w.rows = [k.row(), k.row(k.other)]
      await k.check(asks)
      let back
      w.replies = [new Promise((ok, no) => { back = () => (late ? no(late) : ok()) })]
      const pressing = k.press(asks)
      k.later(asks)
      await flush()
      assert.equal(st.cur?.id, k.other, '下一筆接著出來')
      back()
      await pressing
      assert.deepEqual([st.cur?.id, st.error, st.busy], [k.other, '', false])
    }
  })

  test(`#8527 ${name}的框：倒數照後台剩餘的秒數改，打到一半的留著；欄位壞了照原本數`, async () => {
    const { w, asks, st, seconds } = rig(k)
    await k.check(asks)
    st.secret = '打到一半'
    seconds(3)
    assert.equal(st.left, 87)
    w.rows = [k.row(undefined, 20)]
    await k.check(asks)
    assert.deepEqual([st.left, st.secret], [20, '打到一半'])
    w.rows = [{ id: st.cur.id }]
    await k.check(asks)
    assert.equal(st.left, 20)
    w.rows = [k.row(undefined, 40)]
    await k.check(asks)
    seconds(41)
    assert.equal(st.cur, null)
  })
}

test('#8527 夥伴的權限框放到過期：說過期、留一行、收框之後不安靜，那台再問馬上接得到', async t => {
  const a = start(t, { friend: theirs })
  a.world.requests = [remoteRow({ seconds_left: 12 })]
  await a.tick(LOCAL_ASK_MS * 10)
  assert.ok(a.ask.askBody.value, '前提：框出來了')
  await a.tick(WATCH_MS)
  await a.tick(WATCH_MS)
  assert.equal(a.ask.askBody.value.ask.result, null, '還在清單上')
  a.world.requests = []
  await a.tick(WATCH_MS)
  assert.deepEqual({ ...a.ask.askBody.value.ask.result }, { ok: false, text: EXPIRED, auto: true })
  assert.deepEqual(a.said, [{ text: EXPIRED, friendId: theirs.id, record: true }])
  await a.tick(AUTOCLOSE_MS)
  assert.equal(a.ask.askBody.value, null)
  assert.ok(a.ask.askBox.value, '那位還停在那裡，框要留著路給人選')
  assert.equal(a.said.length, 1)
})

test('#8527 還沒到期就不見、或別台已經按完：照舊說電腦上已經處理，不留一行', async t => {
  for (const [left, recent] of [[600, []], [12, [{ id: REMOTE_ID, status: 'done' }]]]) {
    const a = start(t, { friend: theirs })
    a.world.requests = [remoteRow({ seconds_left: left })]
    await a.tick(LOCAL_ASK_MS * 10)
    assert.ok(a.ask.askBody.value, '前提：框出來了')
    await a.tick(WATCH_MS * 2)
    Object.assign(a.world, { requests: [], recent })
    await a.tick(WATCH_MS)
    assert.equal(a.ask.askBody.value.ask.result.text, PERM_TEXT.handled, String(left))
    assert.deepEqual(a.said, [])
    t.mock.timers.reset()
  }
})

test('#8527 這台自己的夥伴沒有期限：開很久才在終端選完，不說過期', async t => {
  const a = start(t, { friend: mine })
  a.world.offer = offer()
  await a.tick(LOCAL_ASK_MS)
  assert.ok(a.ask.askBody.value, '前提：框出來了')
  t.mock.timers.setTime(Date.now() + 1_200_000)
  a.world.offer = null
  await a.tick(WATCH_MS)
  await a.tick(WATCH_MS)
  assert.deepEqual([a.ask.askBody.value?.ask.result?.text ?? PERM_TEXT.handled, a.said], [PERM_TEXT.handled, []])
})

test('#8527 電腦的密碼小視窗：再問的那次說剛才沒送出去，第一次和自己關掉的照一般字', () => {
  const info = { kind: 'secret', origin: '雲端代理', program: 'git', prompt: 'push', seconds_left: 60 }
  assert.equal(viewModel({ ...info, again: true }).again, '剛才沒送出去，請再輸入一次')
  for (const again of [false, undefined, 'x']) assert.equal(viewModel({ ...info, again }).again, '')
  assert.match(read('../../ui/pages/askpass/askpass.html'), /<asn-status v-if="vm\.again" kind="fail" :text="vm\.again"><\/asn-status>\s*<input v-if="vm\.kind === 'secret'"/)
  assert.match(read('../../src-tauri/src/askpass/dialog.rs'), /again: s\.req\.again,/)
  assert.match(read('../../src-tauri/src/secret_remote/desktop.rs'), /_ = wake2\.notified\(\) => \{\}\n\s*_ = seen\.until_again\(\) => \{\}/)
  assert.equal(say('askpass.again'), '剛才沒送出去，請再輸入一次')
})
