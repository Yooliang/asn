import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { switchRowKey } from '../../ui/lib/account/switch-result.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'

const MAIL = 'z@example.test'
const MIN = 60_000
const DOWN = new Error('acct_switch_status 連線失敗：error sending request')

function backend({ takeAt = 6_000, answerAt = Infinity, answer = 'ok', down = () => false, expires = true } = {}) {
  const w = { at: 0, row: null, asked: 0 }
  w.send = () => {
    if (w.row && ['pending', 'taken'].includes(w.row.status)) throw new Error('acct_switch HTTP 409 busy')
    w.row = { id: 'S1', status: 'pending', detail: null }
    return { id: 'S1' }
  }
  w.sleep = async ms => {
    w.at += ms
    if (w.row?.status === 'pending' && w.at >= takeAt) Object.assign(w.row, { status: 'taken', takenAt: w.at })
    if (w.row?.status === 'taken' && w.at >= answerAt) w.row.status = answer
  }
  w.status = () => {
    w.asked++
    if (down(w.at, w.asked)) throw DOWN
    if (expires && w.row.status === 'pending' && w.at >= 3 * MIN) Object.assign(w.row, { status: 'failed', detail: '對方電腦 3 分鐘內沒有取走指令（ASN 可能沒開）' })
    if (expires && w.row.status === 'taken' && w.at - w.row.takenAt >= 10 * MIN) Object.assign(w.row, { status: 'failed', detail: '等不到對方電腦的確認（10 分鐘逾時）' })
    return { switches: [{ id: 'S1', status: w.row.status, detail: w.row.detail }] }
  }
  return w
}

function open(kind, opt) {
  const w = backend(opt), rows = [], logs = []
  const invoke = async cmd => (cmd === 'acct_remote_request' ? w.send() : cmd === 'acct_remote_status' ? w.status() : cmd === 'acct_remote_list' ? { accounts: [{ vendor: 'claude', email: MAIL }], asn_online: true } : null)
  const remoteRun = kind === '手機' ? acctRowRun({ switchTo: async () => w.send(), status: async () => w.status() }) : null
  const key = switchRowKey('claude', MAIL, 'W')
  const ui = createAccountsUi({ invoke, reactive: x => x, remoteRun, now: () => w.at, log: (...a) => logs.push(a.join(' ')), sleep: async ms => { rows.push(ui.state.rowSwitch[key]?.text ?? ''); await w.sleep(ms) } })
  const press = (vendor = 'claude') => ui.switchRow({ vendor, email: MAIL, node: 'W', label: '工作機', synced: () => w.row?.status === 'ok' })
  return { w, ui, press, rows, logs }
}

for (const kind of ['電腦', '手機']) {
  test(`${kind}：查進度時網路斷兩次，照樣等到那台切好`, async () => {
    const p = open(kind, { answerAt: 30_000, down: at => at === 9_000 || at === 12_000 })
    const r = await p.press()
    assert.deepEqual([r.phase, r.text], ['ok', '已切換，工作機 現在用這個帳號。'])
  })

  test(`${kind}：第一次查就斷線也不收尾`, async () => {
    const p = open(kind, { answerAt: 30_000, down: at => at <= 6_000 })
    assert.equal((await p.press()).phase, 'ok')
  })

  test(`${kind}：那台的人第九分鐘才按同意，照樣說已切換`, async () => {
    const p = open(kind, { answerAt: 9 * MIN })
    assert.equal((await p.press()).phase, 'ok')
    assert.ok(p.w.at >= 9 * MIN)
  })

  test(`${kind}：快滿三分鐘才被取走，還是從取走那時等滿十分鐘`, async () => {
    const p = open(kind, { takeAt: 171_000, answerAt: 171_000 + 9.5 * MIN })
    assert.equal((await p.press()).phase, 'ok')
  })

  test(`${kind}：後台說十分鐘到了、那台不同意，照實說沒有切換成功`, async () => {
    assert.match((await open(kind, {}).press()).text, /^沒有切換成功：.*10 分鐘逾時/)
    assert.equal((await open(kind, { answerAt: 30_000, answer: 'denied' }).press()).text, '沒有切換成功：那台的使用者沒有同意。')
  })

  test(`${kind}：那台收到後網路一直不通，等滿十分鐘，說還在等那台按同意，不說沒成功`, async () => {
    const p = open(kind, { down: at => at > 9_000 })
    const r = await p.press()
    assert.equal(r.phase, 'waiting')
    assert.equal(r.text, '還在等那台按同意，結果還沒回來。晚點看帳號清單有沒有換過去。')
    assert.ok(p.w.at >= 10 * MIN && p.w.at < 15 * MIN, `等了 ${p.w.at / MIN} 分鐘`)
    assert.ok(p.rows.includes('暫時查不到進度'), '連續查不到時那一列要寫出來')
    assert.ok(p.logs.some(l => l.includes('連線失敗')), '最後一次查不到的原文要進記錄')
  })

  test(`${kind}：從頭到尾都查不到，說還在等那台回應`, async () => {
    const p = open(kind, { down: () => true })
    const r = await p.press()
    assert.deepEqual([r.phase, r.text], ['waiting', '已送出，還在等那台回應。晚點看帳號清單有沒有換過去。'])
    assert.ok(p.w.at >= 13 * MIN, '那台可能已經取走，要連取走後的十分鐘一起等')
  })

  test(`${kind}：一直沒被取走、後台也沒標過期，四分鐘就收`, async () => {
    const p = open(kind, { takeAt: Infinity, expires: false })
    assert.equal((await p.press()).phase, 'waiting')
    assert.equal(p.w.at, 4 * MIN)
  })

  test(`${kind}：等到上限時清單已經換過去，就說已切換`, async () => {
    const p = open(kind, { answerAt: 5 * MIN, down: at => at > 9_000 })
    assert.equal((await p.press()).phase, 'ok')
  })
}

test('電腦：Grok 走同一條，斷一次也照樣等', async () => {
  const p = open('電腦', { answerAt: 30_000, down: at => at === 9_000 })
  assert.equal((await p.press('grok')).phase, 'ok')
})

test('電腦切換對話框：斷線不收尾；到上限說還在等那台按同意', async () => {
  const ok = open('電腦', { answerAt: 30_000, down: at => at === 9_000 })
  ok.ui.state.remote.node = 'W'
  await ok.ui.remoteSwitch(MAIL)
  assert.match(ok.ui.state.remote.msg, /^對方已切換到/)
  const cut = open('電腦', { down: at => at > 9_000 })
  cut.ui.state.remote.node = 'W'
  await cut.ui.remoteSwitch(MAIL)
  assert.equal(cut.ui.state.remote.msg, '還在等那台按同意，結果還沒回來。晚點看帳號清單有沒有換過去。')
})
