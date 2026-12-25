import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnTermClose } from '../../ui/parts/term-dialogs.mjs'
import { AsnAcctDone, AsnAcctIncoming, AsnDeviceAcct } from '../../ui/parts/account-dialogs.mjs'
import { AsnLaunchNotice, AsnModelDlg } from '../../ui/parts/launch-dialogs.mjs'
import { MODEL_SWITCHING_PLUGIN_TEXT, MODEL_SWITCHING_TEXT, confirmText } from '../../ui/lib/launch/model-switch.mjs'
import { PartnerOpDialog, opStatusKind } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_POLL_MS } from '../../ui/lib/partner/partner-ops.mjs'
import { dialogView } from '../../ui/lib/device/device-acct-dialog.mjs'
import { TERM_CLOSE_NOTE } from '../../ui/lib/term/term-chat.mjs'
import { fid, PID } from '../fake-relay.mjs'

const box = m => m.document.body.querySelector('.dlg-back > .dlg')
const buttons = m => [...box(m).querySelectorAll('.asn-actions button')]
const labels = m => buttons(m).map(b => b.textContent.trim())
const all = (m, sel) => [...box(m).querySelectorAll(sel)]
const press = async (m, el) => {
  m.clearEmitted()
  await m.trigger(el, 'click')
}
const cross = async (m, event) => {
  m.clearEmitted()
  await m.trigger(box(m).querySelector('.dlg-x'), 'click')
  assert.equal(m.emitted(event).length, 1, `✕ 等同「${event}」`)
}
const noOldClasses = m => assert.equal(all(m, '.aero-btn, .launch-notice-body, .launch-notice-log, .partner-err, .partner-hint, .model-err').length, 0, '沒有舊按鈕與舊提示')
const shared = m => {
  assert.ok(all(m, 'button:not(.dlg-x)').every(b => b.classList.contains('asn-btn')), '框裡的按鈕全部是共用按鈕')
  noOldClasses(m)
}
const using = (component, props, run) => async () => {
  const m = mountComponent(component, props)
  try {
    shared(m)
    await run(m)
  } finally { m.unmount() }
}

const closing = { title: '要關閉『agy #4』嗎？', busy: false, error: '' }

test('#1763 R4c 清單頁的六個框都有掛上也都有註冊', () => {
  const read = name => fs.readFileSync(new URL(`../../ui/pages/list/${name}`, import.meta.url), 'utf8')
  const html = read('list.html'), js = read('list.js')
  for (const [tag, component] of [['asn-term-close', 'AsnTermClose'], ['asn-model-dlg', 'AsnModelDlg'], ['asn-device-acct', 'AsnDeviceAcct'], ['asn-acct-incoming', 'AsnAcctIncoming'], ['asn-acct-done', 'AsnAcctDone'], ['asn-launch-notice', 'AsnLaunchNotice']]) {
    assert.ok(html.includes(`<${tag} `), `${tag} 有掛上`)
    assert.ok(js.includes(`app.component('${tag}', ${component})`), `${tag} 有註冊`)
  }
})

test('#1763 R4c 關閉終端確認框：取消在左、兩顆鈕各發各的事件', using(AsnTermClose, { st: closing }, async m => {
  assert.equal(box(m).getAttribute('aria-label'), closing.title)
  assert.equal(box(m).querySelector('p.asn-lead')?.textContent.trim(), TERM_CLOSE_NOTE, '主句是黑字原字級')
  assert.equal(all(m, '.asn-note').length, 0)
  assert.deepEqual(labels(m), ['取消', '關閉終端'])
  assert.equal(all(m, '.asn-status').length, 0)
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('confirm'), [[]])
  assert.equal(m.emitted('cancel').length, 0)
  await press(m, buttons(m)[0])
  assert.equal(m.emitted('cancel').length, 1)
  await cross(m, 'cancel')
}))

test('#1763 R4c 關閉終端確認框：關閉中兩顆鈕鎖住；失敗用狀態行', using(AsnTermClose, { st: { ...closing, busy: true, error: '沒有關掉' } }, async m => {
  assert.deepEqual(labels(m), ['取消', '關閉中…'])
  assert.ok(buttons(m).every(b => b.disabled))
  assert.equal(box(m).querySelector('.asn-status.k-fail').textContent.trim(), '沒有關掉')
}))

const modelText = { title: '切換「小格」的模型', lead: '要換成 Opus 嗎？', points: ['視窗會重開'], busy: MODEL_SWITCHING_TEXT, cancel: '先不要', ok: '切換' }
const modelState = { busy: false, done: '', error: '', manual: '', copied: false }

test('#1763 R4c 切換模型框：確認前有說明與兩顆鈕', using(AsnModelDlg, { dlg: modelState, text: modelText }, async m => {
  assert.equal(box(m).querySelector('p.asn-lead')?.textContent.trim(), '要換成 Opus 嗎？', '問句是主句')
  assert.equal(all(m, '.asn-note').length, 0)
  assert.deepEqual(all(m, '.model-points li').map(li => li.textContent), ['視窗會重開'])
  assert.deepEqual(labels(m), ['先不要', '切換'])
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('submit'), [[]])
  await press(m, buttons(m)[0])
  assert.equal(m.emitted('close').length, 1)
}))

test('#1763 R4c 切換模型框：切換中是忙碌狀態行、兩顆鈕鎖住', using(AsnModelDlg, { dlg: { ...modelState, busy: true }, text: modelText }, async m => {
  const status = box(m).querySelector('.asn-status.k-busy')
  assert.equal(status.textContent.trim(), MODEL_SWITCHING_TEXT)
  assert.ok(status.querySelector('.asn-spin'))
  assert.ok(buttons(m).every(b => b.disabled))
}))

test('#4126 清單頁切換模型框：有外掛不關窗，切換中的那一句也不說關窗；沒外掛照舊', async () => {
  const shown = async viaPlugin => {
    const m = mountComponent(AsnModelDlg, { dlg: { ...modelState, busy: true }, text: confirmText('小格', 'Sonnet', 'Haiku', { viaPlugin }) })
    await m.nextTick()
    try { return box(m).querySelector('.asn-status.k-busy').textContent.trim() } finally { m.unmount() }
  }
  const plugin = await shown(true)
  assert.equal(plugin, MODEL_SWITCHING_PLUGIN_TEXT)
  assert.ok(!/關掉|關窗|新視窗/.test(plugin.replace('不會關掉視窗', '')), plugin)
  assert.equal(await shown(false), MODEL_SWITCHING_TEXT)
})

test('#1763 R4c 切換模型框：成功只剩「關閉」', using(AsnModelDlg, { dlg: { ...modelState, done: '已換成 Opus' }, text: modelText }, async m => {
  assert.equal(box(m).querySelector('.asn-status.k-ok').textContent.trim(), '已換成 Opus')
  assert.deepEqual(labels(m), ['關閉'])
}))

test('#1763 R4c 切換模型框：失敗附手動指令時可以複製', using(AsnModelDlg, { dlg: { ...modelState, error: '沒有換成', manual: 'claude --resume x', copied: false }, text: modelText }, async m => {
  assert.equal(box(m).querySelector('.asn-status.k-fail').textContent.trim(), '沒有換成')
  assert.equal(box(m).querySelector('textarea.model-manual').value, 'claude --resume x')
  assert.deepEqual(labels(m), ['複製指令', '關閉'])
  await press(m, buttons(m)[0])
  assert.deepEqual(m.emitted('copy'), [[]])
}))

test('#1763 R4c 啟動通知：有記錄檔時可以開資料夾', using(AsnLaunchNotice, { notice: { title: '開新夥伴失敗', body: '「小格」沒有成功啟動。\n原因不明', logPath: 'C:\\logs\\bridge.log' } }, async m => {
  assert.deepEqual(all(m, 'p.asn-lead').map(p => p.textContent.trim()), ['「小格」沒有成功啟動。\n原因不明'], '內文是主句、換行照原文')
  assert.deepEqual(all(m, '.asn-note').map(p => p.textContent.trim()), ['記錄檔：C:\\logs\\bridge.log'])
  assert.deepEqual(labels(m), ['開啟記錄資料夾', '知道了'])
  await press(m, buttons(m)[0])
  assert.deepEqual(m.emitted('open-log'), [[]])
  await press(m, buttons(m)[1])
  assert.equal(m.emitted('close').length, 1)
}))

test('#1763 R4c 啟動通知：沒有記錄檔只剩「知道了」', using(AsnLaunchNotice, { notice: { title: '已改為前台顯示', body: '請看終端', logPath: '' } }, async m => {
  assert.deepEqual(labels(m), ['知道了'])
}))

test('#7986 夥伴在等你處理：框上有「前往」，按了帶出是哪個對話；沒有記錄檔', using(AsnLaunchNotice, { notice: { title: '夥伴在等你回答', body: '「小甲」在等你同意一項操作', logPath: '', goId: 'n1/p_1' } }, async m => {
  assert.deepEqual(labels(m), ['知道了', '前往'])
  assertNoEl(m, '.asn-note')
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('go'), [['n1/p_1']])
  assert.equal(m.emitted('close').length, 0)
}))

const remote = { asnOnline: true, msg: '', list: [{ email: 'a@x.test', current: true }, { email: 'b@x.test' }, { email: 'c@x.test', login_incomplete: true }] }
const acctView = (selected, over = {}) => dialogView({ ...remote, ...over }, selected)

test('#1763 R4c 切換帳號框：使用中與登入不完整的選不了、沒選不能切', using(AsnDeviceAcct, { title: '切換「工作機」的帳號', view: acctView(''), busy: false }, async m => {
  const view = acctView('')
  const radios = all(m, 'input[type="radio"]')
  assert.deepEqual(radios.map(r => r.disabled), [true, false, true])
  const rows = all(m, '.acct-list li')
  assert.ok(rows[2].textContent.includes(view.rows[2].incompleteLabel) && view.rows[2].incompleteLabel, '登入不完整的那一列有標籤')
  assert.equal(rows[2].querySelector('.asn-status.k-warn')?.textContent.trim(), view.rows[2].incompleteReason, '登入不完整的原因是警告色')
  assert.ok(!rows[1].querySelector('.asn-status.k-warn'))
  assert.deepEqual(labels(m), ['關閉', '切換'])
  assert.equal(buttons(m)[1].disabled, true)
  assert.equal(all(m, '.asn-status:not(.k-warn)').length, 0, '沒有訊息就不佔一行')
  assert.deepEqual(all(m, 'p.asn-lead').map(p => p.textContent.trim()), [view.currentText], '只有目前使用是主句')
  assert.ok(all(m, '.asn-note').some(n => n.textContent.includes(view.onlineText)) && all(m, '.asn-note').some(n => n.textContent.includes(view.reportedText)))
  m.clearEmitted()
  await m.trigger(radios[1], 'change')
  assert.deepEqual(m.emitted('pick'), [['b@x.test']])
}))

test('#1763 R4c 切換帳號框：選好後可以切；送出中全部鎖住、結果寫在狀態行', using(AsnDeviceAcct, { title: '切換', view: acctView('b@x.test', { msg: '已送出' }), busy: false }, async m => {
  assert.equal(box(m).querySelector('.asn-status:not(.k-warn)').textContent.trim(), '已送出')
  assert.equal(buttons(m)[1].disabled, false)
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('switch'), [[]])
}))

test('#1763 R4c 切換帳號框：忙碌時帳號選不了', using(AsnDeviceAcct, { title: '切換', view: acctView('', { busy: true }), busy: true }, async m => {
  assert.ok(all(m, 'input[type="radio"]').every(r => r.disabled))
}))

const ask = vendor => ({ id: 'ID9', vendor, fromLabel: 'Oppo 手機', email: 'b@x.test' })

test('#1763 R4c 別台要求切換：拒絕與同意帶著那一筆的編號；✕ 等同拒絕', using(AsnAcctIncoming, { item: ask('claude') }, async m => {
  assert.equal(box(m).getAttribute('aria-label'), '有人要切換這台的 Claude 帳號')
  assert.deepEqual(all(m, 'p.asn-lead').map(p => p.textContent.trim()), ['「Oppo 手機」要求把這台電腦的 Claude 帳號切換成 b@x.test。'])
  assert.ok(box(m).querySelector('.asn-note').textContent.includes('不是你本人操作就按拒絕'))
  assert.deepEqual(labels(m), ['拒絕', '同意切換'])
  await press(m, buttons(m)[0])
  assert.deepEqual(m.emitted('decline'), [['ID9']])
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('approve'), [['ID9']])
  await cross(m, 'decline')
}))

test('#1763 R4c 切好後的通知：Claude 可以還原', using(AsnAcctDone, { item: ask('claude') }, async m => {
  assert.deepEqual(all(m, 'p.asn-lead').map(p => p.textContent.trim()), ['「Oppo 手機」要求把這台電腦的 Claude 帳號切換成 b@x.test，已經切好了。'])
  assert.ok(box(m).querySelector('.asn-note').textContent.includes('請按「還原」'))
  assert.deepEqual(labels(m), ['還原', '知道了'])
  await press(m, buttons(m)[0])
  assert.deepEqual(m.emitted('undo'), [['ID9']])
  await press(m, buttons(m)[1])
  assert.deepEqual(m.emitted('dismiss'), [['ID9']])
}))

test('#1763 R4c 切好後的通知：Grok 沒有還原', using(AsnAcctDone, { item: ask('grok') }, async m => {
  assert.equal(box(m).getAttribute('aria-label'), '已依手機的要求切換 Grok 帳號')
  assert.deepEqual(labels(m), ['知道了'])
}))

const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude', device: '設備' }
const settle = async m => {
  await new Promise(done => setTimeout(done, 0))
  await m.nextTick()
}

test('#1763 R4c 夥伴操作框的進度狀態：送出與進行中是忙碌，成功與失敗各有樣子，其他走主句', () => {
  assert.deepEqual(['sent', 'working', 'done', 'failed', 'unconfirmed', undefined].map(phase => opStatusKind({ phase })), ['busy', 'busy', 'ok', 'fail', '', ''])
  assert.equal(opStatusKind(null), '')
})

test('#1763 R4c 夥伴操作框：改名的主要鈕與取消是共用按鈕，名字不合格寫在狀態行', using(PartnerOpDialog, { friend, op: 'rename', api: {} }, async m => {
  assert.deepEqual(labels(m), ['取消', '改名'])
  assert.ok(buttons(m)[1].classList.contains('lv-primary'))
  const input = box(m).querySelector('input[aria-label="新名字"]')
  input.value = '-x'
  await m.trigger(input, 'input')
  await m.trigger(buttons(m)[1], 'click')
  assert.ok(box(m).querySelector('.asn-status.k-fail'), '擋下的原因寫在狀態行')
  noOldClasses(m)
}))

test('#1763 R4c 夥伴操作框：接手是危險鈕、不是主要鈕', using(PartnerOpDialog, { friend: { ...friend, entryKind: 'process', engine: 'pi', agent: 'pi #303（前景）', nick: 'pi #303（前景）' }, op: 'handover', api: {} }, async m => {
  const ok = buttons(m)[1]
  assert.equal(ok.textContent.trim(), '接手')
  assert.ok(ok.classList.contains('st-danger'))
  assert.ok(!ok.classList.contains('lv-primary'))
  assert.ok(box(m).querySelector('p.asn-lead')?.textContent.trim(), '操作框的開頭那句是主句')
}))

const flush = async m => {
  for (let i = 0; i < 10; i++) {
    await new Promise(done => setImmediate(done))
    await m.nextTick()
  }
}
const afterSend = async (t, api, run) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const info = console.info
  console.info = () => {}
  const m = mountComponent(PartnerOpDialog, { friend, op: 'info', api })
  try {
    await flush(m)
    await run(m)
  } finally {
    m.unmount()
    console.info = info
  }
}
const answers = row => ({ partnerOp: async () => ({ id: 'OP1' }), partnerOps: async () => ({ ops: [{ id: 'OP1', ...row }] }) })
const poll = async (t, m) => {
  t.mock.timers.tick(OP_POLL_MS)
  await flush(m)
}

test('#1763 R4c 夥伴操作框送出後：先是忙碌，查到結果變完成', t => afterSend(t, answers({ status: 'ok', result: {} }), async m => {
  assert.ok(box(m).querySelector('.asn-status.k-busy .asn-spin'), '送出後是忙碌')
  await poll(t, m)
  assert.ok(box(m).querySelector('.asn-status.k-ok'), '查到結果是完成')
  assert.equal(all(m, '.asn-status.k-busy').length, 0)
  shared(m)
}))

test('#1763 R4c 夥伴操作框送出後：還沒確認結果是主句，讀螢幕聽得到', t => afterSend(t, answers({ status: 'unconfirmed' }), async m => {
  await poll(t, m)
  const line = box(m).querySelector('p.asn-lead')
  assert.ok(line?.textContent.includes('還沒確認結果'))
  assert.equal(line.parentNode.getAttribute('role'), 'status')
}))

test('#1763 R4c 夥伴操作框送出後：失敗可以重試，重試又回到忙碌', t => {
  let calls = 0
  const api = {
    partnerOp: async () => {
      calls++
      if (calls === 1) throw new Error('partner_op HTTP 500 internal')
      return new Promise(() => {})
    },
    partnerOps: async () => ({ ops: [] }),
  }
  return afterSend(t, api, async m => {
    assert.ok(box(m).querySelector('.asn-status.k-fail'))
    await m.trigger(buttons(m).find(b => b.textContent.trim() === '重試'), 'click')
    await flush(m)
    assert.equal(calls, 2)
    assert.ok(box(m).querySelector('.asn-status.k-busy'))
    assert.equal(all(m, '.asn-status.k-fail').length, 0)
  })
})

test('#1763 R4c 夥伴操作框：型號說明那行讀螢幕聽得到', using(PartnerOpDialog, { friend, op: 'model', api: {} }, async m => {
  const note = all(m, '.asn-note').find(n => n.textContent.trim())
  assert.equal(note?.getAttribute('role'), 'status')
}))

test('#1763 R4c 夥伴操作框：查詢失敗寫在失敗狀態行，可以重試或關閉', async () => {
  const info = console.info, warn = console.warn
  console.info = () => {}
  console.warn = () => {}
  const m = mountComponent(PartnerOpDialog, { friend, op: 'info', api: { partnerOp: async () => { throw new Error('partner_op HTTP 500 internal') }, partnerOps: async () => ({ ops: [] }) } })
  try {
    await settle(m)
    assert.ok(box(m).querySelector('.asn-status.k-fail').textContent.includes('沒有成功'))
    assert.ok(buttons(m).length >= 2)
    shared(m)
  } finally {
    m.unmount()
    console.info = info
    console.warn = warn
  }
})
