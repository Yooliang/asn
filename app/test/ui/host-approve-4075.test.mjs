import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as W from '../../../site_official/public/link/logic.mjs'
import * as A from '../../ui/lib/account/host-approve.mjs'
import { hasClaimCode, readPeek } from '../../ui/lib/account/cloud-claim.mjs'
import { settle, deferred, BIND, HOST, CLOUD, CODE_A, CODE_B, make, preview } from '../helpers/host-approve-flow.mjs'

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function captureInfo() {
  const old = console.info
  const lines = []
  console.info = (...a) => lines.push(a)
  return { lines, stop: () => { console.info = old } }
}

test('與官網核准頁同文：文字常數、判斷與說明句逐筆相同（改一邊要改另一邊）', () => {
  for (const k of ['review', 'confirm', 'replaces', 'button']) assert.equal(A.BIND_TEXT[k], W.BIND_TEXT[k], k)
  assert.equal(A.HOST_CONFIRM_TEXT, W.confirmText({ ok: true, cloud: false }))
  assert.equal(A.UNKNOWN_KIND_TEXT, W.errorText('unknown_kind'))
  assert.equal(A.CODE_CHANGED_TEXT, W.errorText('code_changed'))
  assert.equal(A.CODE_UNREVIEWED_TEXT, W.errorText('code_unreviewed'))
  assert.equal(A.CODE_RECHECKED_TEXT, W.errorText('code_rechecked'))
  assert.equal(A.CODE_UNCHECKED_TEXT, W.errorText('code_unchecked'))
  for (const v of ['ABCD-2345', 'abcd2345', ' abcd 2345 ', 'ABCD-0123', 'ABC', '', null, 'ABCD-23456', 'ABCD--2345']) assert.equal(A.normalizeUserCode(v), W.normalizeUserCode(v), String(v))
  const bodies = [BIND, { ...BIND, replaces_key: true }, HOST, CLOUD, { kind: 'bind', name: '  ', age_s: 0 }, { kind: 'bind', name: 'x\u0007y', age_s: 59 }, { kind: 'host', age_s: -1 }, { kind: 'cloud', name: 'é'.repeat(60), age_s: 3600 }, { kind: 'x' }, {}, null, { name: 'a' }]
  const now = Date.parse('2026-12-14T08:30:00')
  for (const b of bodies) {
    const mine = A.readPeekBody(b), theirs = W.readPeekReply(200, b)
    assert.deepEqual(mine, theirs, JSON.stringify(b))
    assert.equal(A.describeRequest(mine, now), W.describeRequest(theirs, now), JSON.stringify(b))
    assert.equal(A.confirmLine(mine), W.confirmText(theirs))
    assert.equal(A.replaceWarning(mine), W.replaceWarning(theirs))
    assert.equal(A.approveLabel(mine) || '核准', W.approveLabel(theirs))
  }
})

test('雲端代理有自報帳號：設定頁核准只加入不綁，說明句講明要綁請在帳號頁配對（existing 與 new 都一樣）', async () => {
  for (const [state, lead] of [['existing', '這個帳號已經在帳號頁上了'], ['new', '帳號頁上還沒有這個帳號']]) {
    const m = make({ peek: () => ({ kind: 'cloud', name: '麻糬', age_s: 60, claimed: { vendor: 'muse', email: 'mochi@example.test' }, account_state: state }) })
    await preview(m)
    assert.match(m.s.reqText, new RegExp(`${lead}；按核准只會加入、不會綁帳號，要綁請在帳號頁配對。`), state)
    assert.doesNotMatch(m.s.reqText, /會再綁一個雲端對話|綁定後，代理回報時會長出卡片/, state)
  }
})

test('綁定類型預覽：節點名稱、幾分鐘前出現、確認說明；沒有指紋；按鈕字是「確認」；名字與節點代號欄隱藏', async () => {
  const m = make({ peek: () => ({ ...BIND, fingerprint: 'AA:BB:CC', pubkey: 'PUBKEYDATA' }) })
  await preview(m)
  assert.equal(m.s.bindMode, true)
  assert.match(m.s.reqText, /你的設備「機房甲」/)
  assert.match(m.s.reqText, /2 分鐘前（約 \d\d:\d\d）出現/)
  assert.equal(m.s.confirmText, A.BIND_TEXT.confirm)
  assert.equal(m.s.approveLabel, '確認')
  assert.equal(m.s.replaceText, '')
  assert.ok(!JSON.stringify(m.s).match(/AA:BB|PUBKEYDATA|fingerprint|指紋/i), '畫面狀態沒有指紋或公鑰')
})

test('只有 replaces_key 為真才多一句換金鑰警告', async () => {
  const a = make({ peek: () => ({ ...BIND, replaces_key: true }) })
  await preview(a)
  assert.equal(a.s.replaceText, A.BIND_TEXT.replaces)
  const b = make()
  await preview(b)
  assert.equal(b.s.replaceText, '')
})

test('一般主機有條件的本人設備說明；雲端代理沒有；兩者核准都不帶綁定旗標', async () => {
  const h = make({ peek: () => HOST })
  await preview(h)
  assert.equal(h.s.confirmText, A.HOST_CONFIRM_TEXT)
  assert.equal(h.s.bindMode, false)
  h.s.hostName = '機房乙'
  await h.flow.approve()
  assert.deepEqual(h.sent(), [['approve', CODE_A, '機房乙', '', false]])
  const c = make({ peek: () => CLOUD })
  await preview(c)
  assert.equal(c.s.confirmText, '')
  assert.equal(c.s.hostName, '小真')
  await c.flow.approve()
  await c.flow.approve()
  assert.equal(c.sent()[0][4], false)
  assert.match(c.s.approved, /已讓雲端代理「機房甲」加入/)
})

test('確認前不送核准：預覽只問不送；按確認才送，帶 bind:true，不送名字與節點代號', async () => {
  const m = make()
  await preview(m)
  assert.deepEqual(m.sent(), [])
  m.s.hostName = '不該送'; m.s.hostId = 'not-sent'
  await m.flow.approve()
  assert.deepEqual(m.sent(), [['approve', CODE_A, '', '', true]])
  assert.match(m.s.approved, /是你本人的設備/)
  assert.equal(m.s.approveForm, false)
  assert.equal(m.s.code, '')
})

test('沒預覽過就按核准：不送，先預覽並提示再按一次', async () => {
  const m = make()
  m.s.code = CODE_A
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.BIND_TEXT.review)
  assert.equal(m.s.reqText.includes('綁定短碼'), true)
})

const STALE = '設備碼不對，或已經過期（10 分鐘有效）。'

test('一組已被拒的碼只問後台一次：先離開欄位、再按核准，不再打第二次，直接顯示原因', async () => {
  const m = make({ peek: () => { throw new Error(STALE) } })
  await preview(m)
  assert.equal(m.s.msg, STALE)
  await m.flow.approve()
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 1)
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, STALE)
  await preview(m)
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 1, '再離開一次欄位也不再問')
  assert.equal(m.s.msg, STALE)
})

test('同一組碼還在查時，離開欄位與按 Enter 同時觸發只打一次後台', async () => {
  const gate = deferred()
  const m = make({ peek: () => gate.promise })
  m.s.code = CODE_A
  const a = m.flow.look()
  const b = m.flow.look()
  gate.resolve(BIND)
  await Promise.all([a, b])
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 1)
  assert.equal(m.s.req.forCode, CODE_A)
  await preview(m)
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 2, '查完之後再查才會再問')
})

test('網路錯誤不進已被拒的表：同一組碼可以再試', async () => {
  let n = 0
  const m = make({ peek: () => { if (n++ === 0) throw new Error('連不上伺服器，請檢查網路後再試'); return BIND } })
  await preview(m)
  assert.match(m.s.msg, /連不上/)
  await m.flow.look()
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 2)
  assert.equal(m.s.req.forCode, CODE_A)
})

test('雲端代理：核准請求還沒回來時改成別組碼，完成畫面仍依送出時的類型', async () => {
  const gate = deferred()
  const m = make({ approve: () => gate.promise, peek: code => (code === CODE_A ? CLOUD : BIND) })
  await preview(m)
  const click = m.flow.approve()
  await settle()
  m.s.code = CODE_B
  await m.flow.look()
  assert.equal(m.s.bindMode, true)
  gate.resolve({ id: 't9-box', name: '小真' })
  await click
  assert.match(m.s.approved, /已讓雲端代理「小真」加入/)
  assert.ok(!m.s.approved.includes('本人的設備'))
  assert.deepEqual(m.sent(), [['approve', CODE_A, '小真', '', false]])
})

test('連按只送一次；失敗後鎖會解開，之後還能再送', async () => {
  const gate = deferred()
  const m = make({ approve: () => gate.promise })
  await preview(m)
  const first = m.flow.approve()
  const second = m.flow.approve()
  await settle()
  assert.equal(m.sent().length, 1)
  assert.equal(m.s.busy, true)
  gate.reject(new Error('連線逾時，請稍後再試'))
  await Promise.all([first, second])
  assert.equal(m.s.busy, false)
  assert.equal(m.s.msg, '連線逾時，請稍後再試')
  await m.flow.approve()
  assert.equal(m.sent().length, 2)
})

test('預覽晚回來：丟掉，不蓋過較新那組碼的結果', async () => {
  const slow = deferred()
  const m = make({ peek: code => (code === CODE_A ? slow.promise : HOST) })
  m.s.code = CODE_A
  const first = m.flow.look()
  m.s.code = CODE_B
  await m.flow.look()
  assert.equal(m.s.req.forCode, CODE_B)
  assert.equal(m.s.bindMode, false)
  slow.resolve(BIND)
  await first
  assert.equal(m.s.req.forCode, CODE_B)
  assert.equal(m.s.bindMode, false)
})

test('較早的預覽失敗晚回來：丟掉，不把錯誤蓋到較新那組碼上', async () => {
  const slow = deferred()
  const m = make({ peek: code => (code === CODE_A ? slow.promise : BIND) })
  m.s.code = CODE_A
  const first = m.flow.look()
  m.s.code = CODE_B
  await m.flow.look()
  slow.reject(new Error('設備碼不對，或已經過期（10 分鐘有效）。'))
  await first
  assert.equal(m.s.msg, '')
  assert.equal(m.s.req.forCode, CODE_B)
})

test('按下時比對顯示說明的那組碼：先失焦觸發改動、再按確認——不送、重新預覽並提示', async () => {
  const m = make({ peek: code => (code === CODE_A ? BIND : { ...BIND, name: '另一台' }) })
  await preview(m)
  m.s.code = CODE_B
  const changed = m.flow.look()
  const click = m.flow.approve()
  await Promise.all([changed, click])
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
  assert.match(m.s.reqText, /另一台/)
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 2, '不重複問後台')
})

test('欄位已改成別組碼卻沒觸發改動就按確認：不送、重新預覽並提示', async () => {
  const m = make({ peek: code => (code === CODE_A ? BIND : { ...BIND, name: '另一台' }) })
  await preview(m)
  m.s.code = CODE_B
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.equal(m.s.msg, A.CODE_CHANGED_TEXT)
  assert.match(m.s.reqText, /另一台/)
  assert.equal(m.calls.filter(c => c[0] === 'peek').length, 2)
})

test('改碼後重新預覽失敗：顯示真正的原因，不說「已經重新確認」', async () => {
  const m = make({ peek: code => { if (code === CODE_B) throw new Error('設備碼不對，或已經過期（10 分鐘有效）。'); return BIND } })
  await preview(m)
  m.s.code = CODE_B
  await m.flow.approve()
  assert.deepEqual(m.sent(), [])
  assert.match(m.s.msg, /設備碼不對/)
  assert.equal(m.s.reqText, '')
})

test('核准請求還沒回來時改了碼：完成畫面依送出時的類型', async () => {
  const gate = deferred()
  const m = make({ approve: () => gate.promise, peek: code => (code === CODE_A ? BIND : HOST) })
  await preview(m)
  const click = m.flow.approve()
  await settle()
  m.s.code = CODE_B
  await m.flow.look()
  assert.equal(m.s.bindMode, false)
  gate.resolve({ id: 't9-box', name: '機房甲' })
  await click
  assert.match(m.s.approved, /是你本人的設備/)
  assert.deepEqual(m.sent(), [['approve', CODE_A, '', '', true]])
})

test('認不出類型：不顯示核准、送不出去，提示白話', async () => {
  const a = make({ peek: () => ({ kind: 'unknown', raw: 'future_kind' }) })
  const logs = captureInfo()
  await preview(a)
  logs.stop()
  assert.deepEqual(logs.lines, [['[ASN] 設備碼預覽認不出類型', 'future_kind']], '原值寫進記錄，不寫進畫面')
  assert.ok(!a.s.msg.includes('future_kind'))
  assert.equal(a.s.unknown, true)
  assert.equal(a.s.msg, A.UNKNOWN_KIND_TEXT)
  await a.flow.approve()
  assert.deepEqual(a.sent(), [])
  assert.equal(a.s.msg, A.UNKNOWN_KIND_TEXT)
  const b = make({ peek: () => ({ name: '沒有類型' }) })
  await preview(b)
  assert.equal(b.s.unknown, true)
  assert.equal(b.s.msg, A.UNKNOWN_KIND_TEXT)
  await b.flow.approve()
  assert.deepEqual(b.sent(), [])
})

test('綁定短碼不經由連結帶入：深層連結只認邀請碼，核准入口沒有任何從網址或連結取碼的路', () => {
  for (const f of ['app/src-tauri/src/mailroom/invite_link.rs', 'app/src-tauri/src/lib/setup.rs']) assert.ok(!/device_code|user_code/.test(read(f)), f)
  const src = read('app/ui/lib/account/host-approve.mjs')
  assert.ok(!/location|URLSearchParams|searchParams|clipboard/.test(src))
})

test('認領與核准共用同一份字母表與類型清單：不得各抄一份', () => {
  const claim = read('app/ui/lib/account/cloud-claim.mjs'), approve = read('app/ui/lib/account/host-approve.mjs')
  assert.ok(!/\^\[A-HJ-NP-Z2-9\]\{8\}\$/.test(claim), '認領檔不再自抄八碼字母表')
  assert.ok(!/new Set\(\[\s*'cloud'/.test(claim) && !/kind === 'host'/.test(approve), '類型清單只在一處')
  assert.equal(A.ALPHABET_RE.source, '^[A-HJ-NP-Z2-9]{8}$')
  for (const c of ['ABCD2345', 'abcd 2345', 'ABCD0123', 'ABCD234I']) assert.equal(hasClaimCode(c), A.normalizeUserCode(c) !== null, c)
  for (const k of A.PEEK_KINDS) {
    assert.equal(A.readPeekBody({ kind: k, age_s: 60 }).ok, true, k)
    assert.ok(!readPeek({ kind: k, age_s: 60 }).unknown, k)
  }
  for (const k of ['unknown', 'other', '']) {
    assert.equal(A.readPeekBody({ kind: k }).ok, false, k)
    assert.equal(readPeek({ kind: k }).unknown, true, k)
  }
})

test('等待查詢的佔位樣式只在共用樣式檔一處，手機版與電腦版都載入它', () => {
  const rule = /\.av-hold small,\.av-hold \.m-fine\{visibility:hidden\}/
  assert.ok(rule.test(read('app/ui/parts/style-shell.css')))
  assert.ok(!/\.av-hold/.test(read('app/ui/themes/base/mobile.css')))
  for (const f of ['app/ui/pages/list/list.html']) assert.match(read(f), /parts\/style-shell\.css/, f)
})
