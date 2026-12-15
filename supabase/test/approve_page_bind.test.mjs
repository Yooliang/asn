import test from 'node:test'
import assert from 'node:assert/strict'

const L = await import('../../site_official/public/link/logic.mjs')
const C = await import('../../site_official/public/link/config.mjs')

const BIND_PEEK = { kind: 'bind', name: '書房小主機', age_s: 190, replaces_key: false }
const BIND_PEEK_REPLACE = { ...BIND_PEEK, replaces_key: true }
const HOST_PEEK = { kind: 'host', name: null, age_s: 5 }
const UNREVIEWED = /還沒看過這組設備碼的說明，已經幫你查好了，請看清楚說明後再按一次/
const RECHECKED = /這組設備碼剛剛重新確認過，請看清楚說明後再按一次/
const RETURN = '?code=AUTHCODE1&state=STATE_OK_1234567890ab'
const NOW = new Date(2026, 11, 16, 10, 30).getTime()

test('綁定短碼預覽：顯示節點名稱與短碼出現的時間，不含指紋或公鑰', () => {
  const p = L.readPeekReply(200, BIND_PEEK)
  assert.deepEqual(p, { ok: true, cloud: false, name: '書房小主機', minutes: 3, bind: true, replacesKey: false })
  const t = L.describeRequest(p, NOW)
  assert.match(t, /你的設備「書房小主機」/)
  assert.match(t, /3 分鐘前（約 10:27）出現/)
  assert.doesNotMatch(JSON.stringify(p) + t + L.confirmText(p) + L.replaceWarning(p), /指紋|fingerprint|sign_pub|公鑰|[0-9a-f]{16}/i)
  assert.match(L.describeRequest(L.readPeekReply(200, { ...BIND_PEEK, age_s: 4 }), NOW), /不到 1 分鐘前出現/)
  assert.match(L.describeRequest(L.readPeekReply(200, { ...BIND_PEEK, name: null }), NOW), /你的一台設備/)
})

test('只有 replaces_key 為真才有換金鑰的警告句', () => {
  assert.equal(L.replaceWarning(L.readPeekReply(200, BIND_PEEK)), '')
  assert.match(L.replaceWarning(L.readPeekReply(200, BIND_PEEK_REPLACE)), /之前登記過另一把金鑰.*換成這次的/)
  assert.equal(L.replaceWarning(L.readPeekReply(200, { ...BIND_PEEK, replaces_key: 'yes' })), '')
})

test('綁定確認說明與按鈕：登記為本人設備；不只一顆鈕，沒有說明就沒有確認字樣', () => {
  const p = L.readPeekReply(200, BIND_PEEK)
  assert.match(L.confirmText(p), /登記為你本人的設備/)
  assert.equal(L.approveLabel(p), '確認')
  assert.match(L.doneText({ name: '書房小主機', id: 'n1', bind: true }), /是你本人的設備/)
})

test('approve 帶 bind:true，且不送名字與節點代號；一般類型不帶 bind', () => {
  const b = L.buildApproveRequest({ token: 'T', userCode: 'abcd 2345', name: '', nodeId: '', bind: true })
  assert.equal(b.url, `${C.RELAY_URL}?action=device_code_approve`)
  assert.deepEqual(JSON.parse(b.init.body), { user_code: 'ABCD-2345', bind: true })
  assert.equal(b.init.headers.authorization, 'Bearer T')
  const n = L.buildApproveRequest({ token: 'T', userCode: 'ABCD-2345', name: '盒子', nodeId: '' })
  assert.deepEqual(JSON.parse(n.init.body), { user_code: 'ABCD-2345', name: '盒子' })
  assert.match(L.buildApproveRequest({ token: 'T', userCode: 'ABC', bind: true }).error, /8 碼/)
  assert.match(L.buildApproveRequest({ token: '', userCode: 'ABCD-2345', bind: true }).error, /登入/)
})

test('一般類型多一句有條件的本人設備說明；雲端代理不加', () => {
  const p = L.readPeekReply(200, HOST_PEEK)
  assert.equal(L.approveLabel(p), '核准')
  assert.equal(L.replaceWarning(p), '')
  assert.match(L.confirmText(p), /主機是新版時，核准後會一併登記為你本人的設備/)
  assert.doesNotMatch(L.confirmText(p), /這台會登記為你本人的設備/)
  assert.equal(L.confirmText(L.readPeekReply(200, { kind: 'cloud', name: '小真', age_s: 1 })), '')
  assert.equal(L.confirmText(null), '')
})

test('預覽回應沒有可辨識的 kind 就是異常：不當一般類型，給白話提示', () => {
  for (const body of [{ name: null, age_s: 5 }, { kind: 'weird' }, { kind: null }, {}]) {
    const r = L.readPeekReply(200, body)
    assert.equal(r.ok, false)
    assert.equal(r.code, 'unknown_kind')
    assert.match(r.text, /這組碼無法辨認，請重新取得/)
  }
  assert.equal(L.readPeekReply(200, HOST_PEEK).ok, true)
  assert.equal(L.readPeekReply(200, null).ok, false)
})

test('綁定短碼被舊頁核准會失敗的白話：invalid_code 原樣轉成說明，不是無提示成功', () => {
  const r = L.readApproveReply(404, { error: 'invalid_code' })
  assert.equal(r.ok, false)
  assert.match(r.text, /設備碼不對/)
  assert.doesNotMatch(r.text, /invalid_code/)
})

function mount({ search, peekBodies, approveStatus = 200, gates = [], approveGate = null }) {
  const els = {}
  const el = id => (els[id] ??= {
    id, value: '', textContent: '', hidden: false, disabled: false, dataset: {}, handlers: {}, classes: new Set(),
    contains: n => n === els[id],
    classList: { toggle(c, on) { if (on) els[id].classes.add(c); else els[id].classes.delete(c) } },
    addEventListener(t, f) { this.handlers[t] = f },
  })
  for (const id of ['code', 'name', 'nodeid', 'login-box', 'approve-box', 'who', 'request', 'confirm', 'replace-warn', 'approve', 'fields', 'msg', 'done', 'form', 'warn']) el(id)
  els.name.value = '我的主機'
  els.name.defaultValue = '我的主機'
  const calls = []
  const urls = []
  const store = {}
  const btn = { dataset: { provider: 'google' }, disabled: false, handlers: {}, addEventListener(t, f) { this.handlers[t] = f } }
  let peekCount = 0
  const g = globalThis
  const saved = Object.fromEntries(['document', 'location', 'history', 'sessionStorage', 'fetch'].map(k => [k, Object.getOwnPropertyDescriptor(g, k)]))
  const set = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true })
  const doc = {}
  set('document', { addEventListener: (t, f) => { doc[t] = f }, getElementById: el, querySelectorAll: q => (q === '[data-provider]' ? [btn] : q === 'button' ? [els.approve, btn] : []) })
  set('location', { search, assign: u => calls.push({ assign: u }) })
  set('history', { replaceState: (s, t, u) => urls.push(u) })
  set('sessionStorage', { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v }, removeItem: k => { delete store[k] } })
  set('fetch', async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    calls.push({ url: String(url), body })
    if (String(url).includes('/auth/v1/token')) return { status: 200, json: async () => ({ access_token: 'AT' }) }
    if (String(url).includes('device_code_peek')) {
      const n = peekCount++
      if (gates[n]) await gates[n].promise
      const b = peekBodies[n]
      return { status: b?._status ?? 200, json: async () => b }
    }
    if (approveGate) await approveGate.promise
    return approveStatus === 200
      ? { status: 200, json: async () => ({ ok: true, id: 'n1', name: '書房小主機', kind: 'bind' }) }
      : { status: approveStatus, json: async () => ({ error: 'invalid_code' }) }
  })
  const restore = () => { for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(g, k, d); else delete g[k] } }
  return { els, calls, urls, store, btn, doc, restore }
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
let seq = 0
const stashFor = (c, t) => JSON.stringify({ v: 'VERIF', s: 'STATE_OK_1234567890ab', c, n: '我的主機', i: '', t })

test('網址帶綁定短碼、登入回來：不顯示核准、清掉欄位、要求手打；此時送出也不會核准', async () => {
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK] })
  m.store['asn-link-stash'] = stashFor('ABCD-2345', false)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  assert.ok(m.calls.some(c => c.url?.includes('device_code_peek')))
  assert.equal(m.els.request.hidden, true, '不顯示綁定說明')
  assert.equal(m.els.confirm.hidden, true)
  assert.equal(m.els.code.value, '', '欄位清空，要自己輸入')
  assert.match(m.els.msg.textContent, /自己輸入/)
  assert.equal(m.els.approve.textContent, '核准')
  await m.els.form.handlers.submit({ preventDefault() {} })
  assert.equal(m.calls.filter(c => c.url?.includes('device_code_approve')).length, 0, '沒有送出任何核准')
  m.restore()
})

test('自己輸入綁定短碼後：顯示節點名稱、時間、說明，按確認才送 approve 且帶 bind:true', async () => {
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK_REPLACE] })
  m.store['asn-link-stash'] = stashFor('ABCD-2345', true)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  assert.equal(m.els.code.value, 'ABCD-2345')
  assert.match(m.els.request.textContent, /書房小主機/)
  assert.match(m.els.confirm.textContent, /登記為你本人的設備/)
  assert.match(m.els['replace-warn'].textContent, /換成這次的/)
  assert.equal(m.els['replace-warn'].hidden, false)
  assert.equal(m.els.approve.textContent, '確認')
  assert.equal(m.els.fields.hidden, true)
  assert.equal(m.calls.filter(c => c.url?.includes('device_code_approve')).length, 0, '還沒按確認不送')
  await m.els.form.handlers.submit({ preventDefault() {} })
  const sent = m.calls.filter(c => c.url?.includes('device_code_approve'))
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body, { user_code: 'ABCD-2345', bind: true })
  assert.match(m.els.done.textContent, /是你本人的設備/)
  m.restore()
})

test('一般類型：網址帶碼照舊預填並預覽，顯示本人設備說明，核准不帶 bind', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK] })
  m.store['asn-link-stash'] = stashFor('ABCD-2345', false)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  assert.equal(m.els.code.value, 'ABCD-2345')
  assert.match(m.els.confirm.textContent, /主機是新版時，核准後會一併登記為你本人的設備/)
  assert.equal(m.els.approve.textContent, '核准')
  assert.equal(m.els['replace-warn'].hidden, true)
  await m.els.form.handlers.submit({ preventDefault() {} })
  const sent = m.calls.filter(c => c.url?.includes('device_code_approve'))
  assert.deepEqual(sent[0].body, { user_code: 'ABCD-2345', name: '我的主機' })
  m.restore()
})

test('手打時預覽還沒回來就按確認：先顯示說明，不直接核准', async () => {
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK, BIND_PEEK] })
  m.store['asn-link-stash'] = stashFor('', false)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  m.els.code.value = 'abcd2345'
  m.els.code.handlers.input()
  m.els.code.handlers.change()
  await m.els.form.handlers.submit({ preventDefault() {} })
  assert.equal(m.calls.filter(c => c.url?.includes('device_code_approve')).length, 0)
  assert.match(m.els.msg.textContent, /請先看清楚上面的說明/)
  assert.match(m.els.request.textContent, /書房小主機/)
  m.restore()
})

test('登入往返暫存會記住短碼是不是自己輸入的：網址帶來的不算，輸入過才算', async () => {
  const m = mount({ search: '?code=abcd-2345', peekBodies: [] })
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  assert.equal(m.els.code.value, 'ABCD-2345')
  await m.btn.handlers.click()
  assert.equal(JSON.parse(m.store['asn-link-stash']).t, false)
  m.els.code.handlers.input()
  await m.btn.handlers.click()
  assert.equal(JSON.parse(m.store['asn-link-stash']).t, true)
  m.restore()
})

const gate = () => { let open; const promise = new Promise(r => { open = r }); return { promise, open } }
const approvals = m => m.calls.filter(c => c.url?.includes('device_code_approve'))
const peekCalls = m => m.calls.filter(c => c.url?.includes('device_code_peek'))
const submit = m => m.els.form.handlers.submit({ preventDefault() {} })
const typeCode = (m, v) => { m.els.code.value = v; m.els.code.handlers.input(); m.els.code.handlers.change() }
const loggedIn = async m => {
  m.store['asn-link-stash'] = stashFor('', false)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
}

test('預覽還沒回來時連按兩次確認：都不送出，預覽回來後再按才送一次，不會漏鎖', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK], gates: [g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  const first = submit(m)
  await settle()
  assert.equal(m.els.approve.disabled, true, '預覽等待中按鈕已變灰')
  const second = submit(m)
  g.open()
  await Promise.all([first, second])
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /請看清楚說明後再按一次/)
  assert.equal(m.els.approve.disabled, false)
  await submit(m)
  assert.equal(approvals(m).length, 1)
  assert.equal(m.els.approve.disabled, false)
  m.restore()
})

test('預覽回來是綁定類型而要求再按一次：解鎖，再按一次才送出', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK], gates: [g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  const first = submit(m)
  g.open()
  await first
  assert.equal(approvals(m).length, 0)
  assert.equal(m.els.approve.disabled, false)
  assert.equal(m.btn.disabled, false)
  await submit(m)
  assert.equal(approvals(m).length, 1)
  m.restore()
})

test('預覽失敗與欄位不合格的提早結束也會解鎖：換一組碼之後還能再送', async () => {
  const m = mount({ search: RETURN, peekBodies: [{ _status: 400, error: 'invalid_code' }, HOST_PEEK], approveStatus: 404 })
  await loggedIn(m)
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.equal(m.els.approve.disabled, false)
  typeCode(m, 'abcd2345')
  await settle()
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.equal(m.els.approve.disabled, false)
  typeCode(m, 'wxyz6789')
  await settle()
  await submit(m)
  assert.equal(approvals(m).length, 1)
  assert.equal(m.els.approve.disabled, false)
  await submit(m)
  assert.equal(approvals(m).length, 2)
  m.restore()
})

test('較早的預覽晚回來：丟掉，不覆蓋較新那組碼的結果', async () => {
  const older = gate(), newer = gate()
  const m = mount({ search: RETURN, peekBodies: [{ kind: 'cloud', name: '舊的', age_s: 1 }, { kind: 'cloud', name: '新的', age_s: 1 }], gates: [older, newer] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  typeCode(m, 'wxyz6789')
  newer.open()
  await settle()
  assert.match(m.els.request.textContent, /新的/)
  older.open()
  await settle()
  assert.match(m.els.request.textContent, /新的/)
  assert.doesNotMatch(m.els.request.textContent, /舊的/)
  assert.equal(m.els.name.value, '新的')
  m.restore()
})

test('預覽之後欄位改了碼：按確認不用舊預覽送出，重新預覽並提示', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  m.els.code.value = 'wxyz6789'
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.equal(peekCalls(m).length, 2)
  assert.match(m.els.msg.textContent, /剛剛改過，已經重新確認/)
  assert.equal(m.els.approve.disabled, false)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'])
  m.restore()
})

test('改碼後重新預覽失敗：畫面顯示失敗的真正原因，不是「已經重新確認」', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, { _status: 400, error: 'invalid_code' }] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  m.els.code.value = 'wxyz6789'
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /設備碼不對、已經用過/)
  assert.doesNotMatch(m.els.msg.textContent, /已經重新確認/)
  assert.equal(m.els.approve.disabled, false)
  m.restore()
})

test('改碼後重新預覽失敗且沒有原因可說：也要告訴使用者沒能重新確認', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  m.els.code.value = 'wxyz-'
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /沒能重新確認/)
  m.restore()
})

test('按下核准後、預覽還沒回來前改了碼：不用新碼送出，重新預覽並提示', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  const pending = submit(m)
  await settle()
  typeCode(m, 'wxyz6789')
  await settle()
  g.open()
  await pending
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, UNREVIEWED)
  assert.equal(m.els.approve.disabled, false)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'])
  m.restore()
})

test('核准前欄位已改成另一組碼（先失焦觸發改動再按核准）：不送出，重新預覽並提示', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.request.textContent, /加入|主機|設備/)
  m.els.code.value = 'wxyz6789'
  m.els.code.handlers.change()
  const pending = submit(m)
  await settle()
  g.open()
  await pending
  assert.equal(approvals(m).length, 0)
  assert.equal(peekCalls(m).length, 2)
  assert.match(m.els.msg.textContent, /剛剛改過，已經重新確認/)
  assert.equal(m.els.approve.disabled, false)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'])
  m.restore()
})

test('核准請求還沒回來時改了碼又離開欄位：完成畫面仍依送出時的類型', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK, HOST_PEEK], approveGate: g })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  const pending = submit(m)
  await settle()
  assert.equal(approvals(m).length, 1)
  typeCode(m, 'wxyz6789')
  await settle()
  g.open()
  await pending
  assert.match(m.els.done.textContent, /是你本人的設備/)
  assert.doesNotMatch(m.els.done.textContent, /已核准/)
  m.restore()
})

test('預覽沒有可辨識的類型：提示白話、不顯示核准鈕、也送不出去', async () => {
  const m = mount({ search: RETURN, peekBodies: [{ name: null, age_s: 5 }] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.msg.textContent, /這組碼無法辨認，請重新取得/)
  assert.equal(m.els.approve.hidden, true)
  assert.equal(m.els.confirm.hidden, true)
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /無法辨認/)
  m.restore()
})

test('判定為綁定類型後，網址列不再留著短碼', async () => {
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK] })
  m.store['asn-link-stash'] = stashFor('ABCD-2345', true)
  await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
  await settle()
  assert.ok(m.urls.some(u => /code=/.test(u)), '登入往返先把碼寫回網址')
  assert.equal(m.urls.at(-1), '/link/')
  m.restore()
})

const REJECTED = { _status: 400, error: 'invalid_code' }
const CLOUD_PEEK = { kind: 'cloud', name: '小真', age_s: 1 }

test('預覽被拒的碼：先改碼離開欄位再按核准，後台只問一次，不送核准', async () => {
  const m = mount({ search: RETURN, peekBodies: [REJECTED] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.msg.textContent, /設備碼不對、已經用過/)
  await submit(m)
  await submit(m)
  assert.equal(peekCalls(m).length, 1)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /設備碼不對、已經用過/)
  assert.equal(m.els.approve.disabled, false)
  m.restore()
})

test('預覽被拒的碼：再輸入同一組碼直接顯示原因，不再問後台', async () => {
  const m = mount({ search: RETURN, peekBodies: [REJECTED, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  await settle()
  typeCode(m, 'abcd-2345')
  await settle()
  assert.equal(peekCalls(m).length, 2)
  assert.match(m.els.msg.textContent, /設備碼不對、已經用過/)
  assert.equal(m.els.request.textContent, '')
  m.restore()
})

test('欄位改動與按下核准同時發生：同一組碼還在查就共用同一次查詢，只問後台一次', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [REJECTED], gates: [g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  const pending = submit(m)
  await settle()
  m.els.code.handlers.change()
  const again = submit(m)
  g.open()
  await Promise.all([pending, again])
  await settle()
  assert.equal(peekCalls(m).length, 1)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /設備碼不對、已經用過/)
  m.restore()
})

test('預覽時連不上伺服器：不算被拒，同一組碼可以再查', async () => {
  const m = mount({ search: RETURN, peekBodies: [{ _status: 0 }, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.request.textContent, '')
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(peekCalls(m).length, 2)
  assert.match(m.els.request.textContent, /無畫面主機/)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['ABCD-2345'])
  m.restore()
})

test('按下核准的當下就記住畫面上說明的那組碼：按住期間改碼、新碼預覽回來，放開也不用新碼送出', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  m.els.approve.handlers.pointerdown()
  m.els.code.value = 'wxyz6789'
  m.els.code.handlers.change()
  g.open()
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /剛剛改過，已經重新確認/)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'])
  m.restore()
})

test('按下後取消（pointercancel）：之前記的碼作廢，不影響之後的送出', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  m.els.approve.handlers.pointerdown()
  m.els.approve.handlers.pointercancel()
  typeCode(m, 'wxyz6789')
  await settle()
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'])
  m.restore()
})

test('核准請求還沒回來時改成主機的碼：完成畫面仍依送出時的雲端代理類型', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK], approveGate: g })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  const pending = submit(m)
  await settle()
  assert.equal(approvals(m).length, 1)
  typeCode(m, 'wxyz6789')
  await settle()
  g.open()
  await pending
  assert.match(m.els.done.textContent, /已讓雲端代理/)
  assert.doesNotMatch(m.els.done.textContent, /已核准/)
  m.restore()
})

test('重新查詢期間舊說明只是看不見、不換成新碼的說明：版面不動，回來後才換', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  const frozen = () => [m.els.fields.hidden, m.els.warn.hidden, m.els.request.hidden, m.els.confirm.hidden, m.els.approve.textContent]
  const before = frozen()
  assert.deepEqual(before, [true, true, false, false, '確認'])
  typeCode(m, 'wxyz6789')
  assert.equal(m.els['approve-box'].classes.has('checking'), true, '查詢期間舊說明用看不見但佔位的方式藏起來')
  assert.deepEqual(frozen(), before, '查詢期間欄位、提醒、說明區的有無都不變，按鈕不位移')
  g.open()
  await settle()
  assert.equal(m.els['approve-box'].classes.has('checking'), false)
  assert.deepEqual(frozen(), [false, false, false, false, '核准'])
  assert.match(m.els.request.textContent, /無畫面主機/)
  m.restore()
})

test('綁定類型顯示時，上方「核准前請確認」那句提醒不顯示；換回一般類型再顯示', async () => {
  const m = mount({ search: RETURN, peekBodies: [BIND_PEEK, HOST_PEEK] })
  await loggedIn(m)
  assert.equal(m.els.warn.hidden, false)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.approve.textContent, '確認')
  assert.equal(m.els.warn.hidden, true)
  typeCode(m, 'wxyz6789')
  await settle()
  assert.equal(m.els.approve.textContent, '核准')
  assert.equal(m.els.warn.hidden, false)
  m.restore()
})

test('名字欄：預覽帶入的雲端代理名字，改輸別的碼就清掉；使用者自己打的不動', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.name.value, '小真')
  typeCode(m, 'wxyz6789')
  assert.equal(m.els.name.value, '我的主機')
  await settle()
  assert.equal(m.els.name.value, '我的主機')
  m.restore()
  const n = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(n)
  n.els.name.value = '我自己取的'
  n.els.name.handlers.input()
  typeCode(n, 'abcd2345')
  await settle()
  assert.equal(n.els.name.value, '我自己取的')
  typeCode(n, 'wxyz6789')
  await settle()
  assert.equal(n.els.name.value, '我自己取的')
  n.restore()
})

test('不開說明就按：預覽連不上時按下去也不送，說明出現後再按才送', async () => {
  const m = mount({ search: RETURN, peekBodies: [{ _status: 0 }, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.request.textContent, '')
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.match(m.els.msg.textContent, /請看清楚說明後再按一次/)
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['ABCD-2345'])
  m.restore()
})

test('名字欄：A 查詢中改成雲端代理的 B 且先回來、再改回 A，名字欄不留 B 的名字；使用者自己打的不被清', async () => {
  for (const own of [false, true]) {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [g] })
    await loggedIn(m)
    if (own) { m.els.name.value = '我自己取的'; m.els.name.handlers.input() }
    typeCode(m, 'abcd2345')
    typeCode(m, 'wxyz6789')
    await settle()
    assert.equal(m.els.name.value, own ? '我自己取的' : '小真')
    typeCode(m, 'abcd2345')
    assert.equal(m.els.name.value, own ? '我自己取的' : '我的主機')
    g.open()
    await settle()
    assert.equal(m.els.name.value, own ? '我自己取的' : '我的主機')
    assert.equal(peekCalls(m).length, 2)
    m.restore()
  }
})

const sleep = ms => new Promise(r => setTimeout(r, ms))
const fire = (m, type, ev) => m.els.approve.handlers[type]?.(ev)
const KINDS = {
  主機: [HOST_PEEK, /無畫面主機/],
  雲端: [{ kind: 'cloud', name: '小真', age_s: 1 }, /雲端代理「小真」/],
  綁定: [BIND_PEEK, /書房小主機/],
}
const TIMINGS = [[50, 150], [150, 300], [300, 450], [300, 100]]

async function pressScenario({ kind, touch, latency, hold, click }) {
  const [peek, shows] = KINDS[kind]
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [peek, peek, peek], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.request.textContent, shows)
  let clicked = null
  const opened = latency
  if (!touch) {
    fire(m, 'pointerdown', { buttons: 1 })
    m.els.code.value = 'wxyz6789'
    m.els.code.handlers.change()
    fire(m, 'pointerleave', { buttons: 1 })
    setTimeout(() => g.open(), opened)
    await sleep(hold)
    fire(m, 'pointerup', { buttons: 0 })
    if (click) clicked = submit(m)
  } else {
    fire(m, 'pointerdown', { buttons: 1 })
    await sleep(hold)
    fire(m, 'pointerup', { buttons: 0 })
    fire(m, 'pointerleave', { buttons: 0 })
    m.els.code.value = 'wxyz6789'
    m.els.code.handlers.change()
    setTimeout(() => g.open(), opened)
    clicked = submit(m)
  }
  await sleep(Math.max(0, opened - (touch ? 0 : hold)) + 30)
  if (clicked) await clicked
  await settle()
  const label = `${kind} ${touch ? '觸控' : '滑鼠'} ${latency}/${hold} ${click ? '有 click' : '沒 click'}`
  assert.equal(approvals(m).length, 0, `${label}：不送出核准`)
  assert.match(m.els.request.textContent, shows, `${label}：畫面有新碼的說明`)
  assert.match(m.els.msg.textContent, /請看清楚說明後再按一次/, `${label}：有提示`)
  fire(m, 'pointerdown', { buttons: 1 })
  await submit(m)
  assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'], `${label}：再按一次才送新碼`)
  m.restore()
}

test('按下核准後改碼、期間不論查詢多久回來、不論有沒有 pointerleave：主機、雲端、綁定都不直接送新碼，且畫面有說明與提示', async () => {
  for (const kind of Object.keys(KINDS)) {
    for (const [latency, hold] of TIMINGS) {
      for (const touch of [false, true]) {
        for (const click of touch ? [true] : [true, false]) await pressScenario({ kind, touch, latency, hold, click })
      }
    }
  }
})

test('pointerleave 不作廢按下記的碼：按住移出又放開的 click 之前，pointerleave 觸發過也一樣擋下', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  fire(m, 'pointerdown', { buttons: 1 })
  m.els.code.value = 'wxyz6789'
  m.els.code.handlers.change()
  g.open()
  await settle()
  fire(m, 'pointerleave', { buttons: 1 })
  fire(m, 'pointerleave', { buttons: 0 })
  fire(m, 'pointerup', { buttons: 0 })
  await submit(m)
  assert.equal(approvals(m).length, 0)
  m.restore()
})

test('查詢期間版面不位移：綁定換一般、一般換綁定，欄位與提醒在新預覽回來前都維持原狀', async () => {
  for (const [first, second, fieldsHidden] of [[BIND_PEEK, HOST_PEEK, true], [HOST_PEEK, BIND_PEEK, false]]) {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [first, second], gates: [undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    typeCode(m, 'wxyz6789')
    assert.equal(m.els.fields.hidden, fieldsHidden)
    assert.equal(m.els.warn.hidden, fieldsHidden)
    g.open()
    await settle()
    assert.equal(m.els.fields.hidden, !fieldsHidden)
    m.restore()
  }
})

test('放開後預覽才回來、沒有 click：不送出，但畫面顯示新碼的說明與請再按一次的提示', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  fire(m, 'pointerdown', { buttons: 1 })
  m.els.code.value = 'wxyz6789'
  m.els.code.handlers.change()
  fire(m, 'pointerup', { buttons: 0 })
  assert.equal(m.els.msg.textContent, '')
  g.open()
  await settle()
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.match(m.els.msg.textContent, /請看清楚說明後再按一次/)
  m.restore()
})

test('名字欄：查過雲端代理的碼再改主機的碼，回到欄位預設值，不是空白', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  m.els.name.defaultValue = '預設的名字'
  m.els.name.value = '預設的名字'
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.name.value, '小真')
  typeCode(m, 'wxyz6789')
  await settle()
  assert.equal(m.els.name.value, '預設的名字')
  m.restore()
})

test('名字欄：預覽帶入雲端名字後，使用者自己改了名字，再改碼也不被回復', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.name.value, '小真')
  m.els.name.value = '我自己改的'
  m.els.name.handlers.input()
  typeCode(m, 'wxyz6789')
  await settle()
  assert.equal(m.els.name.value, '我自己改的')
  m.restore()
})

test('核准未回時改碼、新預覽晚回來：完成畫面不被黃底提醒蓋回，表單與提示維持完成後的樣子', async () => {
  const pg = gate()
  const ag = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, pg], approveGate: ag })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  const pending = submit(m)
  await settle()
  typeCode(m, 'wxyz6789')
  ag.open()
  await pending
  assert.equal(m.els.done.hidden, false)
  assert.equal(m.els.warn.hidden, true)
  pg.open()
  await settle()
  assert.equal(m.els.warn.hidden, true, '完成後新預覽回來也不顯示黃底提醒')
  assert.equal(m.els.form.hidden, true)
  assert.equal(m.els.msg.textContent, '')
  m.restore()
})

test('同一組碼重查中按下、重查連不上：不送出核准，畫面有提示（改 Y 不回、改回 X 的順序）', async () => {
  const gy = gate()
  const gx = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, CLOUD_PEEK, { _status: 0 }, { _status: 0 }], gates: [undefined, gy, gx] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  typeCode(m, 'wxyz6789')
  typeCode(m, 'abcd2345')
  const pending = submit(m)
  await settle()
  gx.open()
  await pending
  gy.open()
  await settle()
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /沒能重新確認|重新確認/)
  m.restore()
})

test('補連字號的寫法後直接點核准：重查遇暫時性錯誤也不送出，畫面有提示', async () => {
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, { _status: 503 }, { _status: 503 }] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  fire(m, 'pointerdown', { buttons: 1 })
  m.els.code.value = 'ABCD-2345'
  m.els.code.handlers.change()
  await submit(m)
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, /伺服器暫時有問題|沒能重新確認/)
  m.restore()
})

const fireDoc = (m, type, ev) => m.doc[type]?.(ev)
const OUTSIDE = { target: {} }
const press = m => fire(m, 'pointerdown', { buttons: 1, target: m.els.approve })
const keydown = (m, key = 'Enter') => m.els.form.handlers.keydown({ key })
const HINT = /剛剛改過，已經重新確認/

test('看過 A 的說明、改成 B 離開欄位、B 還在查、改回 A：A 一查回來也不直接送出，不論按鍵盤或點按鈕', async () => {
  for (const pointer of [false, true]) {
    const gb = gate(), ga = gate()
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, gb, ga] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    typeCode(m, 'wxyz6789')
    typeCode(m, 'abcd2345')
    if (pointer) press(m)
    const pending = submit(m)
    ga.open()
    await pending
    assert.equal(approvals(m).length, 0, `${pointer ? '點按鈕' : '鍵盤'}：不送出`)
    assert.match(m.els.msg.textContent, RECHECKED)
    gb.open()
    await settle()
    await submit(m)
    assert.deepEqual(approvals(m).map(c => c.body.user_code), ['ABCD-2345'])
    m.restore()
  }
})

for (const key of ['Enter', ' ']) test(`按下後拖開沒放在鈕上、改碼、再打回原碼，原碼還在查就按${key === ' ' ? '空白鍵' : ' Enter'}：鍵盤送出會清掉按下記的碼，不直接送出`, async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  press(m)
  typeCode(m, 'wxyz6789')
  await settle()
  typeCode(m, 'abcd2345')
  keydown(m, key)
  const pending = submit(m)
  g.open()
  await pending
  assert.equal(approvals(m).length, 0)
  assert.match(m.els.msg.textContent, RECHECKED)
  m.restore()
})

test('查詢中欄位已經換了碼、查詢回來碼對不上：占位一律解開並清掉舊說明；另有查詢在跑時不動', async () => {
  for (const back of ['wxyz-', 'jklm4567']) {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    assert.match(m.els.request.textContent, /無畫面主機/)
    typeCode(m, 'wxyz6789')
    assert.equal(m.els['approve-box'].classes.has('checking'), true)
    m.els.code.value = back
    g.open()
    await settle()
    assert.equal(m.els['approve-box'].classes.has('checking'), false, `${back}：占位解開`)
    assert.equal(m.els.request.textContent, '', `${back}：舊說明清掉`)
    await submit(m)
    assert.equal(approvals(m).length, 0, `${back}：按核准仍擋`)
    m.restore()
  }
  const gb = gate(), gc = gate()
  const n = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, CLOUD_PEEK], gates: [undefined, gb, gc] })
  await loggedIn(n)
  typeCode(n, 'abcd2345')
  await settle()
  typeCode(n, 'wxyz6789')
  typeCode(n, 'jklm4567')
  gb.open()
  await settle()
  assert.equal(n.els['approve-box'].classes.has('checking'), true, '這組碼另有查詢在跑：不動')
  gc.open()
  await settle()
  assert.equal(n.els['approve-box'].classes.has('checking'), false)
  assert.match(n.els.request.textContent, /雲端代理「小真」/)
  n.restore()
})

test('多打的字在查詢回來後才刪掉、欄位回到原本看過說明的那組碼：說明直接回來，不多問後台；回到別組碼不回來', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  m.els.code.value = 'abcd2345'
  g.open()
  await settle()
  assert.equal(m.els['approve-box'].classes.has('checking'), false)
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.equal(peekCalls(m).length, 2)
  m.restore()
  const h = gate()
  const n = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [undefined, h] })
  await loggedIn(n)
  typeCode(n, 'abcd2345')
  await settle()
  typeCode(n, 'wxyz6789')
  n.els.code.value = 'efgh2345'
  h.open()
  await settle()
  assert.equal(n.els.request.textContent, '')
  n.restore()
})

for (const own of [false, true]) test(`雲端代理預覽帶入名字後改成別組碼、測試直接把欄位值改回原碼（不派事件）：說明放回、名字${own ? '是使用者自己打的、不被蓋掉' : '一併放回'}`, async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  if (own) { m.els.name.value = '我自己取的'; m.els.name.handlers.input() }
  typeCode(m, 'abcd2345')
  await settle()
  assert.equal(m.els.name.value, own ? '我自己取的' : '小真')
  typeCode(m, 'wxyz6789')
  assert.equal(m.els.name.value, own ? '我自己取的' : '我的主機')
  m.els.code.value = 'abcd2345'
  g.open()
  await settle()
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  assert.equal(m.els.name.value, own ? '我自己取的' : '小真')
  assert.equal(peekCalls(m).length, 2)
  m.restore()
})

const edit = (m, v) => { m.els.code.value = v; m.els.code.handlers.input() }

for (const own of [false, true]) test(`欄位多打一字時回應才到、再刪回該碼只派輸入事件：說明放回、名字${own ? '是使用者自己打的、不被蓋掉' : '一併放回'}`, async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK], gates: [g] })
  await loggedIn(m)
  if (own) { m.els.name.value = '我自己取的'; m.els.name.handlers.input() }
  typeCode(m, 'wxyz6789')
  edit(m, 'wxyz67890')
  g.open()
  await settle()
  assert.equal(m.els.request.textContent, '')
  await submit(m)
  assert.equal(approvals(m).length, 0)
  edit(m, 'wxyz6789')
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  assert.equal(m.els.name.value, own ? '我自己取的' : '小真')
  assert.equal(peekCalls(m).length, 1)
  m.restore()
})

test('沒有查詢在跑時多打一字再刪掉：說明一直在；回應前就刪回：回應到時正常顯示', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  edit(m, 'abcd23456')
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  edit(m, 'abcd2345')
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  m.restore()
  const g = gate()
  const n = mount({ search: RETURN, peekBodies: [CLOUD_PEEK], gates: [g] })
  await loggedIn(n)
  typeCode(n, 'abcd2345')
  edit(n, 'abcd23456')
  edit(n, 'abcd2345')
  g.open()
  await settle()
  assert.match(n.els.request.textContent, /雲端代理「小真」/)
  assert.equal(n.els.name.value, '小真')
  n.restore()
})

test('另一組碼的查詢還在跑時欄位回到看過的碼：輸入事件不放回，等查詢結果回來才放回', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  edit(m, 'abcd2345')
  assert.equal(m.els.name.value, '我的主機')
  assert.equal(m.els['approve-box'].classes.has('checking'), true)
  g.open()
  await settle()
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  assert.equal(peekCalls(m).length, 2)
  m.restore()
})

test('一般主機預覽放回說明時不帶名字：名字欄維持預設值', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  m.els.code.value = 'abcd2345'
  g.open()
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.equal(m.els.name.value, '我的主機')
  m.restore()
})

const sentName = m => approvals(m)[0].body.name

for (const press of ['點', 'Enter']) test(`雲端代理與主機的碼來回改、不離開欄位就放回：送出的名字是預設值（按${press}）`, async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'clda2345')
  await settle()
  assert.equal(m.els.name.value, '小真')
  typeCode(m, 'hstb6789')
  await settle()
  assert.equal(m.els.name.value, '我的主機')
  edit(m, 'clda2345')
  assert.equal(m.els.name.value, '小真')
  edit(m, 'hstb6789')
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.equal(m.els.name.value, '我的主機')
  if (press === '點') fire(m, 'pointerdown', { buttons: 1, target: m.els.approve })
  else m.els.form.handlers.keydown({ key: 'Enter' })
  await submit(m)
  assert.equal(approvals(m).length, 1)
  assert.equal(sentName(m), '我的主機')
  assert.equal(peekCalls(m).length, 2)
  m.restore()
})

test('雲端、主機、雲端、主機反覆放回：名字跟著類型走，最後一次放回主機時是預設值', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'clda2345')
  await settle()
  typeCode(m, 'hstb6789')
  await settle()
  for (let i = 0; i < 3; i++) {
    edit(m, 'clda2345')
    assert.equal(m.els.name.value, '小真')
    edit(m, 'hstb6789')
    assert.equal(m.els.name.value, '我的主機')
  }
  m.restore()
})

test('使用者自己打的名字：放回主機或雲端代理的說明時都不蓋掉、也不清', async () => {
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, HOST_PEEK] })
  await loggedIn(m)
  typeCode(m, 'clda2345')
  await settle()
  typeCode(m, 'hstb6789')
  await settle()
  m.els.name.value = '我自己取的'
  m.els.name.handlers.input()
  edit(m, 'clda2345')
  assert.equal(m.els.name.value, '我自己取的')
  edit(m, 'hstb6789')
  assert.equal(m.els.name.value, '我自己取的')
  await submit(m)
  assert.equal(approvals(m).length, 1)
  assert.equal(sentName(m), '我自己取的')
  m.restore()
})

test('欄位剛停在已知被拒的碼上、只派輸入事件放回別組碼的說明：「設備碼不對」的訊息一併清掉', async () => {
  const m = mount({ search: RETURN, peekBodies: [REJECTED, CLOUD_PEEK] })
  await loggedIn(m)
  typeCode(m, 'badd2345')
  await settle()
  typeCode(m, 'clda2345')
  await settle()
  typeCode(m, 'badd2345')
  await settle()
  assert.notEqual(m.els.msg.textContent, '')
  edit(m, 'clda2345')
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  assert.equal(m.els.msg.textContent, '')
  assert.equal(m.els.msg.hidden, true)
  m.restore()
})

for (const [kind, bad] of [['連線失敗', { _status: 0 }], ['伺服器錯誤', { _status: 500 }], ['被拒', REJECTED]]) {
  test(`看過說明後別組碼的預覽${kind}：之後欄位回到原碼也不放回舊說明與名字`, async () => {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, bad, HOST_PEEK], gates: [undefined, undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    typeCode(m, 'wxyz6789')
    await settle()
    typeCode(m, 'efgh2345')
    m.els.code.value = 'abcd2345'
    g.open()
    await settle()
    assert.equal(m.els.request.textContent, '')
    assert.equal(m.els.name.value, '我的主機')
    m.restore()
  })
}

for (const [kind, bad] of [['連線失敗', { _status: 0 }], ['伺服器錯誤', { _status: 500 }], ['被拒', REJECTED], ['登入失效', { _status: 401 }]]) {
  test(`別組碼的預覽晚到才${kind}、當時欄位已是第三組碼：記錄照樣清掉，之後欄位回到原碼不放回舊說明與名字`, async () => {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, bad], gates: [undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    assert.equal(m.els.name.value, '小真')
    typeCode(m, 'wxyz6789')
    m.els.code.value = 'efgh2345'
    g.open()
    await settle()
    assert.equal(m.els.request.textContent, '')
    edit(m, 'abcd2345')
    assert.equal(m.els.request.textContent, '')
    assert.equal(m.els.name.value, '我的主機')
    assert.equal(peekCalls(m).length, 2)
    await submit(m)
    assert.equal(approvals(m).length, 0)
    m.restore()
  })
}

test('晚到的失敗回應時欄位剛好回到原碼：舊說明也不放回', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [CLOUD_PEEK, { _status: 500 }], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  m.els.code.value = 'abcd2345'
  g.open()
  await settle()
  assert.equal(m.els.request.textContent, '')
  m.restore()
})

for (const [kind, body, expect] of [['主機', HOST_PEEK, RECHECKED], ['雲端代理', CLOUD_PEEK, RECHECKED], ['綁定', BIND_PEEK, /請先看清楚上面的說明/]]) {
  test(`${kind}：說明放回後直接在欄位按 Enter：不送出，提示不說「還沒看過」，說明在畫面上`, async () => {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [body, HOST_PEEK, body], gates: [undefined, g] })
    m.store['asn-link-stash'] = stashFor('', true)
    await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
    await settle()
    typeCode(m, 'abcd2345')
    await settle()
    typeCode(m, 'wxyz6789')
    m.els.code.value = 'abcd2345'
    g.open()
    await settle()
    assert.notEqual(m.els.request.textContent, '')
    m.els.form.handlers.keydown({ key: 'Enter' })
    m.els.code.handlers.change()
    await submit(m)
    await settle()
    assert.equal(approvals(m).length, 0)
    assert.match(m.els.msg.textContent, expect)
    assert.doesNotMatch(m.els.msg.textContent, /還沒看過|剛剛改過/)
    assert.notEqual(m.els.request.textContent, '')
    await submit(m)
    assert.equal(approvals(m).length, 1)
    m.restore()
  })
}

test('提示文字的挑選：看過別組碼是剛剛改過、看過同一組碼是重新確認過、從沒看過才是還沒看過', () => {
  assert.equal(L.recheckText('ABCD-2345', 'WXYZ-6789', false), L.errorText('code_changed'))
  assert.equal(L.recheckText('ABCD-2345', 'ABCD-2345', false), L.errorText('code_rechecked'))
  assert.equal(L.recheckText(null, 'ABCD-2345', false), L.errorText('code_unreviewed'))
  assert.equal(L.recheckText('ABCD-2345', 'ABCD-2345', true), L.BIND_TEXT.review)
  assert.doesNotMatch(L.errorText('code_rechecked'), /還沒看過|改過/)
})

test('較早的查詢晚回來時畫面上已是別組碼的說明：換碼後說明不並排留在新碼旁', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, CLOUD_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  typeCode(m, 'jklm4567')
  await settle()
  assert.match(m.els.request.textContent, /雲端代理「小真」/)
  m.els.code.value = 'efgh2345'
  g.open()
  await settle()
  assert.equal(m.els.request.textContent, '')
  m.restore()
})

test('按下後拖到別處放開、或點別處：按下記的碼清掉，之後用鍵盤改碼不會誤報剛剛改過；放在鈕上的不清', async () => {
  const cases = [
    ['放開在別處', m => fireDoc(m, 'pointerup', OUTSIDE), false],
    ['點別處', m => fireDoc(m, 'pointerdown', OUTSIDE), false],
    ['放開在鈕上', m => fireDoc(m, 'pointerup', { target: m.els.approve }), true],
  ]
  for (const [name, act, hinted] of cases) {
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    press(m)
    act(m)
    typeCode(m, 'wxyz6789')
    await settle()
    assert.equal(HINT.test(m.els.msg.textContent), hinted, name)
    assert.equal(approvals(m).length, 0)
    m.restore()
  }
})

test('長按跳出選單或按下被取消、沒有 click：預覽之後才回來，新說明旁仍有請再按一次的提示，也不送出', async () => {
  const acts = {
    contextmenu: m => fire(m, 'contextmenu', {}),
    pointercancel: m => fire(m, 'pointercancel', {}),
    拖到別處放開: m => fireDoc(m, 'pointerup', OUTSIDE),
  }
  for (const [name, act] of Object.entries(acts)) {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    press(m)
    typeCode(m, 'wxyz6789')
    act(m)
    g.open()
    await settle()
    assert.match(m.els.msg.textContent, HINT, name)
    assert.match(m.els.request.textContent, /無畫面主機/, name)
    assert.equal(approvals(m).length, 0, name)
    await submit(m)
    assert.deepEqual(approvals(m).map(c => c.body.user_code), ['WXYZ-6789'], `${name}：提示過後不再殘留按下記的碼`)
    m.restore()
  }
})

test('長按選單或取消發生時沒有查詢在跑：按下記的碼立即清掉，之後改碼不誤報', async () => {
  for (const type of ['contextmenu', 'pointercancel']) {
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    press(m)
    fire(m, type, {})
    typeCode(m, 'wxyz6789')
    await settle()
    assert.doesNotMatch(m.els.msg.textContent, HINT, type)
    m.restore()
  }
})

test('查詢回來時欄位已換成別組碼、沒有別的查詢在跑：取消過的按下記的碼清掉，之後改碼不誤報', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  press(m)
  typeCode(m, 'wxyz6789')
  fire(m, 'pointercancel', {})
  m.els.code.value = 'jklm4567'
  g.open()
  await settle()
  typeCode(m, 'efgh2345')
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.doesNotMatch(m.els.msg.textContent, HINT)
  m.restore()
})

test('不取資料的查詢（被拒的碼已記住）：取消過的按下記的碼清掉，之後查詢回來不誤報', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [REJECTED, HOST_PEEK, HOST_PEEK], gates: [undefined, undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  typeCode(m, 'wxyz6789')
  await settle()
  press(m)
  typeCode(m, 'jklm4567')
  fire(m, 'pointercancel', {})
  typeCode(m, 'abcd2345')
  await settle()
  assert.match(m.els.msg.textContent, /設備碼不對/)
  m.els.code.value = 'jklm4567'
  g.open()
  await settle()
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.doesNotMatch(m.els.msg.textContent, HINT)
  m.restore()
})

test('核准請求失敗時另一組碼正在查：不重畫，舊說明維持看不見但原樣，不被清空', async () => {
  const ag = gate(), pg = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, pg], approveGate: ag, approveStatus: 404 })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  const pending = submit(m)
  await settle()
  typeCode(m, 'wxyz6789')
  ag.open()
  await pending
  assert.equal(m.els['approve-box'].classes.has('checking'), true)
  assert.match(m.els.request.textContent, /無畫面主機/)
  pg.open()
  await settle()
  m.restore()
})

test('完成之後欄位又變動：畫面不被重畫回登入或核准；遲到的被拒預覽也不寫提示', async () => {
  const a = mount({ search: RETURN, peekBodies: [HOST_PEEK] })
  await loggedIn(a)
  typeCode(a, 'abcd2345')
  await settle()
  await submit(a)
  assert.equal(a.els.done.hidden, false)
  assert.equal(a.els['login-box'].hidden, true)
  typeCode(a, 'wxyz-')
  assert.equal(a.els['login-box'].hidden, true, '完成後重畫會把登入區放回來')
  a.restore()
  const g = gate(), ag = gate()
  const b = mount({ search: RETURN, peekBodies: [HOST_PEEK, REJECTED], gates: [undefined, g], approveGate: ag })
  await loggedIn(b)
  typeCode(b, 'abcd2345')
  await settle()
  const pending = submit(b)
  await settle()
  typeCode(b, 'wxyz6789')
  ag.open()
  await pending
  g.open()
  await settle()
  assert.equal(b.els.done.hidden, false)
  assert.equal(b.els.msg.textContent, '')
  b.restore()
})

test('沒有要查的碼（欄位不合格、或這組碼已知被拒）：占位一律解開', async () => {
  const g = gate()
  const a = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(a)
  typeCode(a, 'abcd2345')
  await settle()
  typeCode(a, 'wxyz6789')
  assert.equal(a.els['approve-box'].classes.has('checking'), true)
  typeCode(a, 'wxyz-')
  assert.equal(a.els['approve-box'].classes.has('checking'), false, '欄位不合格')
  a.restore()
  const h = gate()
  const b = mount({ search: RETURN, peekBodies: [REJECTED, HOST_PEEK], gates: [undefined, h] })
  await loggedIn(b)
  typeCode(b, 'abcd2345')
  await settle()
  typeCode(b, 'wxyz6789')
  assert.equal(b.els['approve-box'].classes.has('checking'), true)
  typeCode(b, 'abcd2345')
  assert.equal(b.els['approve-box'].classes.has('checking'), false, '已知被拒的碼')
  b.restore()
})

test('滑鼠按住核准不放、用鍵盤改成別組碼：打字的按鍵不清按下記錄，新說明出來有提示，放開也不直接送新碼', async () => {
  for (const key of ['a', 'Backspace', 'Tab', 'ArrowLeft', 'Shift']) {
    const g = gate()
    const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, CLOUD_PEEK], gates: [undefined, g] })
    await loggedIn(m)
    typeCode(m, 'abcd2345')
    await settle()
    press(m)
    typeCode(m, 'wxyz6789')
    keydown(m, key)
    g.open()
    await settle()
    assert.match(m.els.msg.textContent, /剛剛改過，已經重新確認/, key)
    assert.match(m.els.request.textContent, /雲端代理「小真」/, key)
    fireDoc(m, 'pointerup', { target: m.els.approve })
    await submit(m)
    assert.equal(approvals(m).length, 0, `${key}：放開也不送`)
    m.restore()
  }
})

test('預覽回來碼對不上、又沒有別的查詢在跑：按下後放開的標記當場用掉，之後改碼不多出提示', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [HOST_PEEK, HOST_PEEK, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  press(m)
  typeCode(m, 'wxyz6789')
  fireDoc(m, 'pointerup', OUTSIDE)
  m.els.code.value = 'efgh2345'
  g.open()
  await settle()
  assert.equal(m.els.msg.textContent, '')
  typeCode(m, 'jklm4567')
  await settle()
  assert.equal(m.els.msg.textContent, '')
  assert.match(m.els.request.textContent, /無畫面主機/)
  assert.equal(approvals(m).length, 0)
  m.restore()
})

for (const [kind, body, unreviewed] of [['主機', HOST_PEEK, UNREVIEWED], ['雲端代理', CLOUD_PEEK, UNREVIEWED], ['綁定', BIND_PEEK, /請先看清楚上面的說明/]]) {
  test(`${kind}：斷網失敗後恢復，按核准會重查、不送，提示是還沒看過說明；碼真的改過仍是剛剛改過`, async () => {
    const m = mount({ search: RETURN, peekBodies: [{ _status: 0 }, body, body, body] })
    m.store['asn-link-stash'] = stashFor('', true)
    await import(`../../site_official/public/link/link.mjs?run=${++seq}`)
    await settle()
    typeCode(m, 'abcd2345')
    await settle()
    assert.equal(m.els.request.textContent, '')
    await submit(m)
    assert.equal(approvals(m).length, 0)
    assert.equal(peekCalls(m).length, 2)
    assert.match(m.els.msg.textContent, unreviewed)
    assert.doesNotMatch(m.els.msg.textContent, /剛剛改過/)
    assert.notEqual(m.els.request.textContent, '')
    m.els.code.value = 'wxyz6789'
    await submit(m)
    assert.equal(approvals(m).length, 0)
    assert.match(m.els.msg.textContent, /剛剛改過，已經重新確認/)
    m.restore()
  })
}

test('沒看過任何說明就按下核准、按住期間改成別組碼：新說明出來的提示是還沒看過說明，不是剛剛改過', async () => {
  const g = gate()
  const m = mount({ search: RETURN, peekBodies: [{ _status: 0 }, HOST_PEEK], gates: [undefined, g] })
  await loggedIn(m)
  typeCode(m, 'abcd2345')
  await settle()
  press(m)
  typeCode(m, 'wxyz6789')
  g.open()
  await settle()
  assert.match(m.els.msg.textContent, UNREVIEWED)
  assert.equal(approvals(m).length, 0)
  m.restore()
})
