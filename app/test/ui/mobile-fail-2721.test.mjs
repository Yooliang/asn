import test from 'node:test'
import assert from 'node:assert/strict'
import { createOpRunner, PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_PROGRESS_TEXT, UNKNOWN_PARTNER_HEAD, UNKNOWN_PARTNER_PLAIN } from '../../ui/lib/partner/partner-ops.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'
import { runAcctSwitch } from '../../ui/lib/mobile/mobile-acct.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { SWITCH_RESULT_TEXT, switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { BAD_REQUEST_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PID, fid } from '../fake-relay.mjs'

const FRIEND = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude', device: '設備' }
const quiet = async fn => { const i = console.info, w = console.warn; console.info = () => {}; console.warn = () => {}; try { await fn() } finally { console.info = i; console.warn = w; dismissResult() } }
const throwing = msg => ({ partnerOp: async () => { throw new Error(msg) }, partnerOps: async () => ({ ops: [] }) })

/** 跑一次「送出當下就被擋」，回結果提示的字 */
async function toastOf(api, op) {
  const runner = createOpRunner({ api, state: { runs: {} }, setTimer: () => 0, clearTimer: () => {} })
  await runner.start(FRIEND, op, { newName: '小華' })
  return currentResult().text
}

test('_2721_送出當下被擋_結果句和電腦回報的失敗一樣帶沒有成功', async () => {
  await quiet(async () => {
    const dead = '這位是另外設定的，不能在這裡改名'
    assert.equal(await toastOf(throwing(dead), 'rename'), `小文：沒有成功：${dead}`)
    assert.match(await toastOf(throwing('partner_op HTTP 409 busy'), 'close'), /^小文：沒有成功：這個視窗還有一個操作在進行中.*可以改按「關閉視窗」$/)
    assert.match(await toastOf(throwing('partner_op HTTP 500 internal'), 'close'), /^小文：沒有成功：.*，再按一次就會重試$/)
    assert.equal(await toastOf(throwing(`${UNKNOWN_PARTNER_HEAD}（測試）`), 'close'), `小文：沒有成功：${UNKNOWN_PARTNER_PLAIN}`)
    assert.equal(await toastOf({ partnerOp: async () => ({}), partnerOps: async () => ({ ops: [] }) }, 'close'), '小文：沒有成功：送出失敗，請稍後再試，再按一次就會重試')
  })
})

test('_2721_電腦詳情對話框_同一套判斷', async () => {
  await quiet(async () => {
    const shown = async msg => {
      const m = mountComponent(PartnerOpDialog, { friend: FRIEND, op: 'info', api: throwing(msg) })
      try {
        await new Promise(r => setTimeout(r, 0)); await m.nextTick()
        assert.match(m.document.body.textContent, /沒有成功：/)
        return [...m.document.querySelectorAll('button')].some(b => b.textContent.trim() === OP_PROGRESS_TEXT.retry)
      } finally { m.unmount() }
    }
    assert.equal(await shown('partner_op HTTP 500 internal'), true, '一般失敗照舊有重試鈕')
    assert.equal(await shown(`${UNKNOWN_PARTNER_HEAD}（測試）`), false)
  })
})

// 真的錯誤字串格式（relay/client.rs：「<動作> 連線失敗：<英文原因鏈>」）
const OFFLINE_RAW = 'acct_switch 連線失敗：error sending request（連線階段：client error (Connect): tcp connect error: os error 10061）'
const OFFLINE_SAY = '連不上 ASN，請檢查網路。'

test('_2721_帳號切換三種錯誤_手機設備列都是白話', async () => {
  await quiet(async () => {
    const rowText = async acctSwitch => {
      const v = await runAcctSwitch({ acctSwitch, acctStatus: async () => ({ switches: [] }) }, 'Q', 'me@example.com', { sleep: async () => {} })
      assert.equal(v.phase, 'failed')
      return SWITCH_RESULT_TEXT.fail(switchFailReason(v.fail))
    }
    assert.equal(await rowText(async () => ({})), '沒有切換成功：後台沒有收到這次切換，請稍後再試。')
    assert.equal(await rowText(async () => { throw new Error('acct_switch HTTP 400 bad_request') }), `沒有切換成功：${BAD_REQUEST_TEXT}`)
    assert.equal(await rowText(async () => { throw new Error(OFFLINE_RAW) }), `沒有切換成功：${OFFLINE_SAY}`)
  })
})

test('_2721_讀帳號回報時斷線_不把原文放上畫面', () => {
  assert.equal(acctErrorText(new Error(OFFLINE_RAW.replace('acct_switch', 'acct_list'))), OFFLINE_SAY)
  assert.equal(acctErrorText('acct_list 連線失敗：逾時'), OFFLINE_SAY)
})
