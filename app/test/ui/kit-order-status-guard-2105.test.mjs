import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'
import {
  uiEntries, scanActions, buttonsOf, orderProblems, scanConfirm, scanStatus, STATUS_CATEGORIES,
  sumOf, sumWhere, compareCounts, lowered, serializeGolden,
} from '../helpers/kit-order-status-scan.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GOLDEN = path.join(root, 'test', 'golden', 'kit-order-status.json')
const GOLDEN_GIT = 'app/test/golden/kit-order-status.json'

const entries = uiEntries(root)
const blocks = scanActions(entries)
const confirm = scanConfirm(entries)
const status = scanStatus(entries)

if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const g = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
  const next = serializeGolden({ note: g.note, confirm: lowered(g.confirm, confirm), status: lowered(g.status, status) })
  if (next !== fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n')) fs.writeFileSync(GOLDEN, next)
}
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

const MSG_CONFIRM = '確認一律用 AsnConfirm（原位、取消在左、同意在右），不再自己寫一種（畫面規範 4-1）'
const MSG_STATUS = '錯誤字、空狀態、載入中一律用 AsnStatus（fail、empty、busy「正在讀取…」），不再新增別的寫法（畫面規範 4-3）'

const tpl = (...btns) => `<asn-actions>${btns.join('')}</asn-actions>`
const btn = (click, text, attrs = '') => `<asn-button ${attrs} @click="${click}">${text}</asn-button>`
const problemsOf = html => scanActions([{ rel: 'ui/fake.mjs', text: html }]).flatMap(b => b.problems)

test('#2105 0b 前提：掃得到足夠的檔案與動作列，並且真的解析出「取消、確定」兩顆', () => {
  assert.ok(entries.length > 300, `只掃到 ${entries.length} 個檔`)
  assert.ok(blocks.length > 0, '沒掃到任何動作列')
  const kit = blocks.find(b => b.at.startsWith('ui/lib/core/ui-kit.mjs'))
  assert.deepEqual(kit.buttons.map(x => x.cancel), [true, false], 'AsnConfirm 自己的動作列：取消在左、確定在右')
})

test('#2105 0b (A) 動作列：有取消的動作列，取消在最左、主要鈕在最右且只有一顆', () => {
  const bad = blocks.filter(b => b.problems.length).map(b => `${b.at}：${b.problems.join('；')}`)
  assert.deepEqual(bad, [], '共用動作列順序不對（畫面規範 2-3）：取消在左、確定在右')
})

test('#2105 0b (A) 偵測是真的：確定在前、取消在後、取消是主要鈕、主要鈕不在最右都抓得到；單顆與沒有取消的不管', () => {
  const cancel = btn("$emit('cancel')", '取消')
  const ok = btn("$emit('ok')", '建立', 'level="primary"')
  assert.deepEqual(problemsOf(tpl(cancel, ok)), [])
  assert.ok(problemsOf(tpl(ok, cancel)).length > 0)
  assert.deepEqual(problemsOf(tpl(btn("$emit('x')", '一般'), cancel)), ['取消要在所有其他按鈕的左邊'])
  assert.ok(problemsOf(tpl(btn('cancel', '先不要', 'level="primary"'), btn('go', '做'))).includes('取消不能是主要鈕'))
  assert.deepEqual(problemsOf(tpl(cancel, ok, btn('z', '另一個'))), ['主要鈕要在最右邊，而且只有一顆'])
  assert.deepEqual(problemsOf(tpl(ok)), [])
  assert.deepEqual(problemsOf(tpl(btn('a', '甲'), btn('b', '乙'))), [])
  assert.deepEqual(problemsOf(tpl(cancel, btn('a', '登出', 'state="danger"'), btn('b', '登出並結束', 'state="danger"'))), [])
  assert.deepEqual(buttonsOf(`<asn-button :disabled="a > 1" @click="$emit('no')">不要</asn-button>`).map(x => x.cancel), [true])
  assert.deepEqual(buttonsOf(`<asn-button :disabled="st.busy" @click="$emit('cancel-form')">{{ t.x }}</asn-button><asn-button @click="act('tm-cancel')">{{ t.y }}</asn-button>`).map(x => x.cancel), [true, true])
  assert.deepEqual(problemsOf(tpl(btn('back', '返回'), btn("$emit('cancel-share')", '取消分享', 'level="primary"'))), [])
  assert.deepEqual(problemsOf(tpl(cancel, btn('go', '做', 'level="primary" :disabled="cancelling"'))), [])
})

test('#2105 0b (B) 前提：掃描跑得起來（不綁現在欠的數量，刪光舊寫法也要是綠的）', () => {
  assert.ok(entries.length > 300 && typeof sumOf(confirm) === 'number', '掃描要跑得起來')
})

test('#2105 0b (B) 棘輪：規範外的確認寫法只准降；新增就紅，降了要把基準一併降', () => {
  const { grew, stale } = compareCounts(golden.confirm, confirm)
  assert.deepEqual(grew, [], MSG_CONFIRM)
  assert.deepEqual(stale, [], '處數已降，請降基準（ASN_GOLDEN_UPDATE=1 node --test test/ui/kit-order-status-guard-2105.test.mjs）')
})

test('#2105 0b (B) 偵測是真的：自製確認的 class、window.confirm、「確定要…嗎」都抓得到；AsnConfirm 本身與掛在它上面的 class 不算', () => {
  const one = (text, rel = 'ui/fake.mjs') => scanConfirm([{ rel, text }])
  assert.deepEqual([...one('const t = `<div class="x-confirm">y</div>`')], [['class:x-confirm（ui/fake.mjs）', 1]])
  assert.deepEqual([...one('<div class="dv-shareconfirm other">y</div>', 'ui/a.html')], [['class:dv-shareconfirm（ui/a.html）', 1]])
  assert.deepEqual([...one('if (window.confirm("x")) go()')], [['call:window.confirm（ui/fake.mjs）', 1]])
  assert.deepEqual([...one('const t = `<p>確定要退出這個群組嗎？</p>`')], [['text:確定要…嗎（ui/fake.mjs）', 1]])
  assert.equal(one('const t = `<asn-confirm class="tm-restart-confirm" :text="a" yes="好" @yes="b"></asn-confirm>`').size, 0)
  assert.equal(one('const t = `<div class="asn-confirm"><p class="asn-confirm-text">x</p></div>`').size, 0)
  assert.equal(one('const r = await confirm(challenge)').size, 0, '區域函式叫 confirm 不是瀏覽器的 confirm')
  assert.equal(one('// window.confirm("x") 與 class="x-confirm" 寫在註解裡').size, 0)
  assert.equal(one("const TEXT = { ask: '確定要刪除嗎？' }; const t = `<asn-confirm :text=\"TEXT.ask\"></asn-confirm>`").size, 0, '問句放常數交給 AsnConfirm 不算自己寫的確認')
  assert.equal(one('<span class="is-unconfirmed">x</span>').size, 0, '狀態旗標不算')
})

test('#2105 0b (C) 前提：三類都有定義、掃描跑得起來（不綁現在欠的數量，刪光舊寫法也要是綠的）', () => {
  assert.equal(Object.keys(STATUS_CATEGORIES).length, 3)
  assert.ok(typeof sumOf(status) === 'number')
})

test('#2105 0b (C) 棘輪：規範外的錯誤字／空狀態／載入中寫法只准降；新增就紅，降了要把基準一併降', () => {
  const { grew, stale } = compareCounts(golden.status, status)
  assert.deepEqual(grew, [], MSG_STATUS)
  assert.deepEqual(stale, [], '處數已降，請降基準（ASN_GOLDEN_UPDATE=1 node --test test/ui/kit-order-status-guard-2105.test.mjs）')
})

test('#2105 0b (C) 偵測是真的：新的錯誤字、空狀態、載入中 class 與「載入中」字樣抓得到；AsnStatus 自己的 class 不算', () => {
  const one = (text, ext = '.mjs') => scanStatus([{ rel: `ui/fake${ext}`, text }])
  assert.deepEqual([...one('<p class="x-bad">a</p>')], [['錯誤字：class:x-bad（ui/fake.mjs）', 1]])
  assert.deepEqual([...one(`h('p', { class: ['y-empty'] })`)], [['空狀態：class:y-empty（ui/fake.mjs）', 1]])
  assert.deepEqual([...one('<i class="z-spin"></i>')], [['載入中：class:z-spin（ui/fake.mjs）', 1]])
  assert.deepEqual([...one('const t = "載入中…"')], [['載入中：text:不是「正在讀取…」的寫法（ui/fake.mjs）', 1]])
  assert.equal(one('<p class="asn-status k-fail k-empty k-busy"><span class="asn-spin"></span>正在讀取…</p>').size, 0)
  assert.equal(one('// class="x-bad" 載入中').size, 0)
  for (const t of ['讀取中斷了，請重試', '載入中止', '操作太頻繁，請稍等一分鐘再試']) assert.equal(one(`const t = "${t}"`).size, 0, t)
  assert.deepEqual([...one('const t = "請稍候…"')], [['載入中：text:不是「正在讀取…」的寫法（ui/fake.mjs）', 1]])
  assert.equal(one('<p class="is-empty is-bad is-failed">x</p>').size, 0, '狀態旗標不算')
  assert.equal(one('<p class="form-err">x</p>').size, 0, '提示類的 err 由 #2425 那支記，這裡不重複')
})

test('#2105 0b 比對的純邏輯：變多、新鍵算 grew；變少算 stale；lowered 只降不升', () => {
  const base = { a: 2, b: 1 }
  assert.deepEqual(compareCounts(base, new Map([['a', 3], ['b', 1]])), { grew: ['a：2 → 3'], stale: [] })
  assert.deepEqual(compareCounts(base, new Map([['a', 2], ['b', 1], ['c', 1]])), { grew: ['c：0 → 1'], stale: [] })
  assert.deepEqual(compareCounts(base, new Map([['a', 1]])), { grew: [], stale: ['a：2 → 1', 'b：1 → 0'] })
  assert.deepEqual(lowered(base, new Map([['a', 5], ['b', 0], ['c', 9]])), { a: 2 })
})

test('#2105 0b 基準檔只准降：每一項都不得大於 PR base（或本機 origin/main）上的基準，也不得有新鍵', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const main = JSON.parse(showAt(root, ref, GOLDEN_GIT))
  for (const sec of ['confirm', 'status']) {
    const up = Object.entries(golden[sec]).filter(([k, n]) => n > (main[sec]?.[k] ?? 0)).map(([k, n]) => `${sec}：${k}：${main[sec]?.[k] ?? 0} → ${n}`)
    assert.deepEqual(up, [], '基準檔只准降，不准手改變大或新增')
  }
})
