import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLAIM_TEXT, CLAIM_PLATFORM, CLOUD_NAME_PREFIX, CODE_LEN, backKey, cleanBind, cloudNameOf, claimCodeOf, codeOfText, createCloudClaim, emptyBoxes, putChars, readPeek, requestAgeMin, claimTargetOf, typedOf } from '../../ui/lib/account/cloud-claim.mjs'
import { CLOUD_SKILL_URL } from '../../ui/lib/account/cloud-invite.mjs'
import { CLOUD_TEXT } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { RELAY_URL } from '../../../site_official/public/link/config.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const BIND = { vendor: 'claude', account: 'me@example.test' }
const flush = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }

const fakeApi = ({ peek, claim } = {}) => {
  const calls = []
  return {
    calls,
    peek: async code => { calls.push(['peek', code]); if (peek instanceof Error) throw peek; return peek ?? { kind: 'cloud', name: '小真', age_s: 200 } },
    claim: async (code, name, bind) => { calls.push(['claim', code, name, bind]); if (claim instanceof Error) throw claim; return claim ?? { id: 'n-cloud1', name: name || '小真', kind: 'cloud' } },
  }
}

test('#3521 設備碼格子：整組貼上從第一格填滿，連字號、空白、小寫都收；不在字母表的字不進格子', () => {
  assert.equal(CODE_LEN, 8)
  const r = putChars(emptyBoxes(), 3, ' abcd-2345 ')
  assert.deepEqual(r.boxes, ['A', 'B', 'C', 'D', '2', '3', '4', '5'])
  assert.equal(claimCodeOf(r.boxes), 'ABCD-2345')
  const bad = putChars(emptyBoxes(), 0, 'O01I')
  assert.equal(bad.changed, false)
  assert.deepEqual(bad.boxes, emptyBoxes())
})

test('#3521 設備碼格子：一格一格打會自動跳下一格，退格先清這格、空格再退回上一格', () => {
  let r = putChars(emptyBoxes(), 0, 'a')
  assert.equal(r.focus, 1)
  r = putChars(r.boxes, 1, 'b')
  assert.equal(r.focus, 2)
  assert.equal(claimCodeOf(r.boxes), '')
  let b = backKey(r.boxes, 1)
  assert.deepEqual(b.boxes.slice(0, 2), ['A', ''])
  assert.equal(b.focus, 1)
  b = backKey(b.boxes, 1)
  assert.deepEqual(b.boxes.slice(0, 2), ['', ''])
  assert.equal(b.focus, 0)
})

test('#3521 從帳號卡的「配對」打開：貼滿 8 碼只查不加入，按「加入」才配對到那個帳號', async () => {
  const api = fakeApi()
  const done = []
  const notes = []
  const f = createCloudClaim({ api, onDone: r => done.push(r), notify: (...a) => notes.push(a), nameOf: v => `${CLOUD_NAME_PREFIX[v]}-7K2Q` })
  f.show({ vendor: 'claude', account: ' Me@Example.test ' })
  assert.deepEqual(f.state.bind, BIND)
  assert.match(CLAIM_TEXT.lead(f.state.bind.account), /「me@example\.test」/)
  f.input(0, 'ABCD2345')
  await flush()
  assert.deepEqual(api.calls, [['peek', 'ABCD-2345']], '貼完只查，不加入')
  assert.equal(f.state.stage, 'confirm')
  assert.equal(f.state.req.label, '小真')
  await f.join()
  assert.deepEqual(api.calls, [['peek', 'ABCD-2345'], ['peek', 'ABCD-2345'], ['claim', 'ABCD-2345', 'Claude 雲端-7K2Q', BIND]], '加入前再查一次，確認還是同一筆')
  assert.deepEqual(notes, [['ok', '已配對']])
  assert.equal(done.length, 1)
  assert.equal(f.state.bind, null)
  assert.equal(f.state.open, false)
})

test('#3521 預設名字是「廠牌 雲端-四碼」：同一個人有好幾個 Claude 帳號時，設備頁不會出現好幾台同名的雲端', () => {
  assert.equal(cloudNameOf('claude', () => [0, 1, 31, 32]), 'Claude 雲端-AB9A')
  assert.equal(cloudNameOf('codex', () => [2, 3, 4, 5]), 'Codex 雲端-CDEF')
  assert.equal(cloudNameOf('grok', () => [8, 9, 10, 11]), 'Grok 雲端-JKLM')
  const names = new Set(Array.from({ length: 50 }, () => cloudNameOf('claude')))
  assert.ok(names.size > 45, '真的是亂數')
  for (const n of names) assert.match(n, /^Claude 雲端-[A-HJ-NP-Z2-9]{4}$/)
  assert.ok([...cloudNameOf('claude')].length <= 40, '名字在 40 字以內')
})

test('#3521 主機申請的設備碼不能配對到雲端欄：寫明原因，不送核准', async () => {
  const api = fakeApi({ peek: { kind: 'host', name: null, age_s: 30 } })
  const f = createCloudClaim({ api })
  f.show(BIND)
  f.input(0, 'ABCD-2345')
  await flush()
  assert.equal(f.state.msg, CLAIM_TEXT.host)
  assert.equal(f.state.stage, 'code')
  assert.equal(api.calls.length, 1)
})

test('#3521 不知道是哪個帳號就不查也不送：要從帳號卡的「配對」打開', async () => {
  const api = fakeApi()
  const f = createCloudClaim({ api })
  f.show()
  assert.equal(f.state.msg, CLAIM_TEXT.noAccount)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(api.calls.length, 0)
  assert.equal(cleanBind({ vendor: 'claude', account: '' }), null)
  assert.equal(cleanBind(null), null)
})

test('#3521 設備碼不對時把後台的白話原樣顯示、可以改了再試；查到一半改了設備碼，舊的結果不算', async () => {
  const f = createCloudClaim({ api: fakeApi({ peek: new Error('設備碼不對、已經用過，或已經過期（10 分鐘內有效）') }) })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.state.stage, 'code')
  assert.match(f.state.msg, /10 分鐘內有效/)
  f.back(7)
  assert.equal(f.state.msg, '')
  let release
  const slow = { peek: () => new Promise(r => { release = r }), claim: async () => { throw new Error('不該送') } }
  const g = createCloudClaim({ api: slow })
  g.show(BIND)
  g.input(0, 'ABCD2345')
  g.back(7)
  release({ kind: 'cloud', name: '舊的', age_s: 1 })
  await flush()
  assert.equal(g.state.stage, 'code')
  assert.equal(g.state.msg, '')
})

test('#3521 配對失敗會說原因、改一格再填滿就再試；配對中不能關掉', async () => {
  let fail = true
  let release
  const api = { peek: async () => ({ kind: 'cloud', name: '小真', age_s: 0 }), claim: async () => { if (fail) throw new Error('節點已達上限'); await new Promise(r => { release = r }); return { id: 'x', name: '小真' } } }
  const f = createCloudClaim({ api, notify: () => {} })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  await f.join()
  await flush()
  assert.equal(f.state.stage, 'code')
  assert.equal(f.state.open, true, '失敗不關框')
  assert.equal(f.state.msg, '節點已達上限')
  fail = false
  f.input(7, '6')
  await flush()
  assert.equal(f.state.stage, 'confirm')
  f.join()
  await flush()
  assert.equal(f.state.stage, 'joining')
  f.hide()
  assert.equal(f.state.open, true)
  release()
  await flush()
  assert.equal(f.state.open, false, '成功後自己關掉')
  assert.deepEqual(readPeek({ kind: 'host', age_s: -5 }), { cloud: false, label: '', ageS: null })
})

test('#4075 認領畫面認不出類型：和核准畫面同一條異常路徑，白話提示、不當主機、不送、原值進記錄', async () => {
  const old = console.info
  const logs = []
  console.info = (...a) => logs.push(a)
  try {
    assert.deepEqual(readPeek({ kind: 'unknown', raw: 'future_kind' }), { unknown: true, cloud: false, label: '', ageS: null })
    const api = fakeApi({ peek: { kind: 'unknown', raw: 'future_kind' } })
    const f = createCloudClaim({ api })
    f.show(BIND)
    f.input(0, 'ABCD-2345')
    await flush()
    assert.equal(f.state.msg, '這組碼無法辨認，請重新取得')
    assert.notEqual(f.state.msg, CLAIM_TEXT.host)
    assert.equal(f.state.stage, 'code')
    assert.equal(f.state.req, null)
    assert.equal(api.calls.length, 1)
    assert.deepEqual(logs[0], ['[ASN] 設備碼預覽認不出類型', 'future_kind'])
  } finally { console.info = old }
})

test('#3521 配對視窗：電腦開對話框，手機開底部抽屜，兩邊同一個元件；8 格設備碼', async () => {
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnCloudClaim, Vue => {
      const flow = createCloudClaim({ api: fakeApi(), reactive: Vue.reactive })
      flow.show(BIND)
      flow.next()
      return { flow, layout }
    })
    try {
      await flush(m)
      const doc = m.document
      if (layout === 'split') {
        assert.ok(doc.querySelector('.dlg .cc-boxes'), '電腦是對話框')
        assertNoEl(doc.body, '.m-ops .cc-sheet')
      } else {
        assert.ok(doc.querySelector('.m-ops .cc-sheet .cc-boxes'), '手機是底部抽屜')
        assertNoEl(doc.body, '.dlg .cc-boxes')
      }
      assert.equal(doc.querySelectorAll('.cc-box').length, 8, '8 格設備碼')
      assert.equal(doc.querySelector('.cc-box').getAttribute('autocomplete'), 'one-time-code')
      assert.match(doc.querySelector('.cc-lead').textContent, /me@example\.test/)
    } finally { m.unmount() }
  }
})

test('#3521 在格子裡貼上整組設備碼先出現確認畫面，按「完成」才配對完成，關框並提示已配對', async () => {
  const api = fakeApi()
  const notes = []
  const m = mountComponent(AsnCloudClaim, Vue => {
    const flow = createCloudClaim({ api, reactive: Vue.reactive, notify: (...a) => notes.push(a) })
    flow.show(BIND)
    flow.next()
    return { flow, layout: 'split' }
  })
  try {
    await flush(m)
    const box = m.document.querySelectorAll('.cc-box')[0]
    const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
    ev.clipboardData = { getData: () => 'abcd-2345' }
    box.dispatchEvent(ev)
    await flush(m, 8)
    assert.deepEqual(api.calls.map(c => c[0]), ['peek'])
    const doc = m.document
    assert.match(doc.querySelector('.cc-req-name').textContent, /小真/)
    assert.match(doc.querySelector('.cc-req').textContent, /Claude 帳號「me@example\.test」/)
    assert.match(doc.querySelector('.cc-req').textContent, /3 分鐘前/)
    assert.match(doc.querySelector('.cc-body').textContent, /對方自己填的/)
    assert.match(doc.querySelector('.cc-body').textContent, /只加入你剛剛請它申請的那一個/)
    await m.trigger(doc.querySelector('.cc-join'), 'click')
    await flush(m, 8)
    assert.deepEqual(api.calls.map(c => c[0]), ['peek', 'peek', 'claim'])
    assert.match(api.calls[2][2], /^Claude 雲端-[A-HJ-NP-Z2-9]{4}$/)
    assert.ok(!m.document.querySelector('.cc-body'), '成功後框自己關掉')
    assert.deepEqual(notes, [['ok', '已配對']])
  } finally { m.unmount() }
})

test('#3521 帳號卡雲端欄沒配對時有「配對」，按了把這張卡的廠牌與信箱交出去；已配對就不顯示', async () => {
  const { AsnAccountCard } = await import('../../ui/parts/account-card.mjs')
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnAccountCard, { vendor: 'claude', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout, pairable: true })
    try {
      const btn = m.container.querySelector('.asn-acct-cloud .asn-acct-cloudpair')
      assert.ok(btn, `${layout}：空的雲端欄有配對鈕`)
      assert.equal(btn.textContent.trim(), '配對')
      await m.trigger(btn, 'click')
      assert.deepEqual(m.emitted('pair')?.[0], [BIND])
    } finally { m.unmount() }
    const on = mountComponent(AsnAccountCard, { vendor: 'claude', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout, pairable: true, cloud: { node: 'C', label: '小真', online: true, text: '已連線' } })
    try { assertNoEl(on.container, '.asn-acct-cloudpair', '已配對不再顯示配對鈕') } finally { on.unmount() }
    const gem = mountComponent(AsnAccountCard, { vendor: 'gemini', acct: { account: 'me@example.test', plan: 'pro', quota: {} }, rows: [], layout, pairable: true })
    try { assertNoEl(gem.container, '.asn-acct-cloud', '雲端代理回報不了的廠牌不畫雲端欄') } finally { gem.unmount() }
  }
})

test('#3521 接線：配對只從帳號卡的雲端欄進來，設備清單不再有加入鈕；指令走登入憑證那一組並帶帳號', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /<asn-account-card [^\n]*:pairable="Boolean\(cloudClaim\)"[^\n]*@pair="pairCloud"/)
  assert.match(panel, /const pairCloud = b => \{ add\.value\.start\('agent', \{ bind: b \}\); act\('open-setting', 'devices'\) \}/)
  assert.match(panel, /cloudClaim: \{ type: Object, default: null \}/)
  assert.doesNotMatch(panel, /core\/tauri\.mjs/)
  assert.doesNotMatch(panel, /<asn-device-list [^>]*:claim=/)
  assert.doesNotMatch(read('../../ui/parts/device-list.mjs'), /claim/i)
  const list = read('../../ui/pages/list/list.html')
  assert.equal((list.match(/<settings-panel [^>]*:cloud-claim="cloudClaim"/g) || []).length, 2)
  assert.match(read('../../ui/pages/list/list.js'), /const cloudClaim = createCloudClaim\(\{ api: cloudApi, reactive \}\)/)
  assert.match(read('../../ui/pages/panel/panel.html'), /<settings-panel [^>]*:cloud-claim="cloudClaim"/)
  assert.match(read('../../ui/pages/panel/panel.js'), /const cloudClaim = createCloudClaim\(\{ api: cloudApi, reactive \}\)/)
  const mh = read('../../ui/pages/m/m.html')
  assert.match(mh, /<asn-account-card [^\n]* pairable [^\n]*@pair="openClaim"/)
  assert.doesNotMatch(mh, /<asn-device-list [^>]*:claim=/)
  assert.match(read('../../ui/pages/m/m.js'), /app\.component\('AsnCloudClaim', AsnCloudClaim\)/)
  assert.match(read('../../ui/pages/m/use-account-switch.mjs'), /createCloudClaim\(\{ api: cloudApi \}\)/)
  const tauri = read('../../ui/lib/core/tauri.mjs')
  assert.match(tauri, /peek: code => invoke\('cloud_agent_peek'/)
  assert.match(tauri, /claim: \(code, label, bind, nodeId\) => invoke\('cloud_agent_claim', \{ code, label: label \|\| '', vendor: bind\?\.vendor \|\| null, account: bind\?\.account \|\| null, nodeId: nodeId \|\| null \}\)/)
  const lib = read('../../src-tauri/src/lib.rs')
  const mobile = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)[1]
  for (const c of ['cloud_agent_peek', 'cloud_agent_claim']) assert.ok(mobile.includes(`cloud_invite::${c}`), `手機要有 ${c}`)
  const rs = read('../../src-tauri/src/mailroom/cloud_invite.rs')
  assert.match(rs, /"device_code_peek"/)
  assert.match(rs, /pub async fn cloud_agent_claim\([^)]*label: String, vendor: Option<String>, account: Option<String>, node_id: Option<String>\)[\s\S]{0,300}auth\.access_token\(/)
  for (const t of Object.values(CLAIM_TEXT)) {
    const s = typeof t === 'function' ? t('小真', 'me') : t
    const shown = t === CLAIM_TEXT.paste ? s.replace(CLOUD_SKILL_URL, '').replace(RELAY_URL, '').replaceAll('ASN', '') : String(s).replace('me', '')
    assert.doesNotMatch(shown, /短碼|配對碼|驗證碼|[A-Za-z]{3,}/, s)
  }
})

test('#3521 帳號卡上方固定一格「雲端」：沒配對寫「尚未配對」，配對後寫代理名字與連線圓點，電腦與手機版面都有', async () => {
  const { AsnAccountCard } = await import('../../ui/parts/account-card.mjs')
  for (const layout of ['split', 'stack']) {
    const empty = mountComponent(AsnAccountCard, { vendor: 'claude', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout })
    const slot = empty.container.querySelector('.asn-acct-devs > .asn-acct-cloud')
    assert.ok(slot, `${layout} 沒有設備也要畫雲端那一格`)
    assert.ok(slot.classList.contains('is-empty'))
    assert.equal(slot.querySelector('.asn-acct-cloudtitle').textContent.trim(), '雲端 Duet')
    assert.equal(slot.querySelector('.asn-acct-cloudstate').textContent.trim(), '尚未配對')
    assertNoEl(slot, '.asn-acct-cloudname', '沒配對不寫名字')
    empty.unmount()
    const paired = mountComponent(AsnAccountCard, { vendor: 'claude', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [{ node: 'W', label: '工作機', state: 'switch', look: 'switch', reason: '' }], cloud: { node: 'C', label: '小真', online: true, text: '已連線' }, layout })
    const first = paired.container.querySelector('.asn-acct-devs').firstElementChild
    assert.ok(first.classList.contains('asn-acct-cloud') && first.classList.contains('is-on'), '雲端那一格在設備列上面')
    assert.equal(first.querySelector('.asn-acct-cloudname').textContent.trim(), '小真')
    assert.equal(first.querySelector('.asn-acct-clouddot').getAttribute('aria-label'), '已連線')
    assert.equal(paired.container.querySelectorAll('.asn-acct-devrow').length, 1)
    paired.unmount()
  }
})

const staleApi = ({ second, claim } = {}) => {
  let n = 0
  const calls = []
  return {
    calls,
    peek: async code => { calls.push(['peek', code]); n++; if (n >= 2 && second) { if (second instanceof Error) throw second; return second } return { kind: 'cloud', name: '小真', age_s: 30 } },
    claim: async (...a) => { calls.push(['claim', ...a]); return claim ?? { id: 'n1', name: '小真' } },
  }
}

test('#3521 只貼碼沒按「加入」：後台不會多出節點，取消後那組碼不算用掉、可以再貼', async () => {
  const api = fakeApi()
  const f = createCloudClaim({ api, notify: () => {} })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.state.stage, 'confirm')
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0, '沒有送出任何加入')
  f.hide()
  assert.equal(f.state.open, false)
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0, '取消也不加入')
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.state.stage, 'confirm', '同一組碼取消後還能再貼')
  await f.join()
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 1)
})

test('#3521 確認畫面的資料：名稱、配對到哪個帳號、幾分鐘前提出；沒填名稱也不會空白', async () => {
  let t = 1000000
  const f = createCloudClaim({ api: fakeApi({ peek: { kind: 'cloud', name: null, age_s: 125 } }), now: () => t })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.ageMin(), 2)
  t += 61000
  assert.equal(f.ageMin(), 3, '放著不動，時間照走')
  assert.equal(requestAgeMin({ ageS: 10, at: 0 }, 0), 0)
  assert.equal(requestAgeMin({ ageS: null, at: 0 }, 0), null)
  assert.equal(CLAIM_TEXT.ago(0), '剛剛')
  assert.equal(CLAIM_TEXT.ago(4), '4 分鐘前')
  assert.equal(claimTargetOf({ vendor: 'codex', account: 'a@b.test' }), 'Codex 帳號「a@b.test」')
  assert.equal(claimTargetOf(null), '')
  assert.deepEqual(Object.keys(CLAIM_PLATFORM), ['claude', 'codex', 'grok'])
})

test('#3521 按「加入」時那組碼已過期、被用掉或被別人加走：白話說明、沒有加入、要重拿一組', async () => {
  const api = staleApi({ second: new Error('設備碼不對、已經用過，或已經過期（10 分鐘內有效）') })
  const f = createCloudClaim({ api })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  await f.join()
  assert.equal(f.state.stage, 'code')
  assert.equal(f.state.msg, CLAIM_TEXT.gone)
  assert.match(CLAIM_TEXT.gone, /還沒有加入任何東西/)
  assert.match(CLAIM_TEXT.gone, /重新給你一組/)
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0)
  assert.equal(f.state.req, null)
  assert.equal(claimCodeOf(f.state.boxes), '')
})

test('#3521 看到的和要加入的必須是同一筆：按「加入」時申請的名稱變了或不再是雲端代理，就不送出', async () => {
  for (const second of [{ kind: 'cloud', name: '別人', age_s: 5 }, { kind: 'host', name: null, age_s: 5 }]) {
    const api = staleApi({ second })
    const f = createCloudClaim({ api })
    f.show(BIND)
    f.input(0, 'ABCD2345')
    await flush()
    await f.join()
    assert.equal(f.state.stage, 'code')
    assert.equal(f.state.msg, CLAIM_TEXT.changed)
    assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0)
  }
})

test('#3521 加入送出後到一半被關掉不會亂成功；沒有確認畫面時按加入沒有作用', async () => {
  const api = fakeApi()
  const f = createCloudClaim({ api })
  f.show(BIND)
  await f.join()
  assert.deepEqual(api.calls, [])
  f.input(0, 'ABCD2345')
  await flush()
  f.back(7)
  assert.equal(f.state.stage, 'code')
  assert.equal(f.state.req, null, '改了碼就不再是確認狀態')
  await f.join()
  assert.equal(api.calls.filter(c => c[0] === 'claim').length, 0)
})

test('#3521 審查：查不過後在第 8 格直接打新字，取到的是新打的字，不會把同一組錯碼再送一次', async () => {
  assert.equal(typedOf('5', '59'), '9')
  assert.equal(typedOf('5', '95'), '9')
  assert.equal(typedOf('5', '5'), '')
  assert.equal(typedOf('', 'abcd-2345'), 'abcd-2345')
  assert.equal(typedOf('5', '5ABCD-2345'), 'ABCD-2345')
  const api = fakeApi({ peek: new Error('設備碼不對、已經用過，或已經過期（10 分鐘內有效）') })
  const f = createCloudClaim({ api })
  f.show(BIND)
  f.input(0, 'WXYZ2345')
  await flush()
  assert.equal(api.calls.length, 1)
  f.input(7, typedOf(f.state.boxes[7], '59'))
  assert.equal(claimCodeOf(f.state.boxes), 'WXYZ-2349')
  await flush()
  assert.deepEqual(api.calls.map(c => c[1]), ['WXYZ-2345', 'WXYZ-2349'])
  f.input(7, '5')
  await flush()
  assert.equal(api.calls.length, 2, '同一組查不過的設備碼不會自動再送')
  assert.match(f.state.msg, /已經過期/, '再打回查不過的那組，直接說上次的原因')
})

test('#3521 審查：把代理整句話貼上，先找「四碼-四碼」，找不到才逐字取', () => {
  const said = '我已經申請加入 ASN 了，設備碼是 ABCD-2345（10 分鐘內有效，只能用一次）'
  assert.deepEqual(codeOfText(said), [...'ABCD2345'])
  assert.equal(claimCodeOf(putChars(emptyBoxes(), 0, said).boxes), 'ABCD-2345')
  assert.equal(claimCodeOf(putChars(emptyBoxes(), 0, '設備碼：wxyz – 6789。').boxes), 'WXYZ-6789')
  assert.deepEqual(codeOfText('abcd2345'), [...'ABCD2345'])
})

test('#3521 審查：主機核准的欄位、按鈕與提示也叫「設備碼」，不再寫「短碼」', () => {
  const panel = read('../../ui/parts/cloud-panel.mjs').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.doesNotMatch(panel, /短碼/)
  assert.match(panel, /輸入設備碼核准主機/)
  for (const v of Object.values(CLOUD_TEXT)) if (typeof v === 'string') assert.doesNotMatch(v, /短碼/, v)
  assert.doesNotMatch(read('../../ui/lib/account/cloud-invite.mjs'), /msg\.value = '[^']*短碼/)
})

test('#3521 審查：連線失敗不算碼的錯，同一組碼再貼會重送；碼本身不行才不重送', async () => {
  let n = 0
  const api = { peek: async () => { n++; if (n === 1) throw new Error('連不上後台'); return { kind: 'cloud', name: '小真', age_s: 5 } }, claim: async () => ({ id: 'x' }) }
  const f = createCloudClaim({ api })
  f.show(BIND)
  f.input(0, 'ABCD2345')
  await flush()
  assert.equal(f.state.msg, '連不上後台')
  f.input(7, '5')
  await flush()
  assert.equal(n, 2, '同一組再貼會重送')
  assert.equal(f.state.stage, 'confirm')
})

test('#3521 審查：手機配對抽屜掛在頁面最上層、不在會位移的分頁軌道裡，並接系統返回鍵', () => {
  const html = read('../../ui/pages/m/m.html')
  const at = html.indexOf('<asn-cloud-claim')
  assert.ok(at > 0)
  assert.equal((html.match(/<asn-cloud-claim/g) || []).length, 1)
  assert.ok(at > html.indexOf('<asn-relogin-drawer'), '和其他抽屜並列在最上層')
  assert.match(html, /<asn-relogin-drawer :flow="reloginDrawer"><\/asn-relogin-drawer>\s*<asn-cloud-claim :flow="claimFlow" layout="stack"><\/asn-cloud-claim>/, '緊接在重新登入抽屜後面')
  const sw = read('../../ui/pages/m/use-account-switch.mjs')
  assert.match(read('../../ui/pages/m/m.js'), /claimFlow, openClaim, openPartners, acctLoginTargets,/, 'setup 的 return 要交出 openClaim，模板才拿得到')
  assert.match(sw, /go\(\{ tab: nav\.tab, sheet: 'claim' \}\)/)
  assert.match(sw, /s !== 'claim' && claimFlow\.state\.open\) claimFlow\.hide\(\)/)
  assert.match(sw, /!on && nav\.sheet === 'claim'\) history\.back\(\)/)
  assert.match(html, /@pair="openClaim"/)
})

test('#3521 審查：電腦與窄版的設定頁只在頁面層掛一份配對框，設定面板裡不再掛', () => {
  assert.doesNotMatch(read('../../ui/lib/settings/settings-panel.mjs'), /asn-cloud-claim|AsnCloudClaim/)
  const list = read('../../ui/pages/list/list.html')
  assert.equal((list.match(/<asn-cloud-claim/g) || []).length, 1)
  assert.match(list, /<asn-cloud-claim [^>]*layout="split"/)
  assert.match(read('../../ui/pages/list/list.js'), /app\.component\('AsnCloudClaim', AsnCloudClaim\)/)
  const panel = read('../../ui/pages/panel/panel.html')
  assert.equal((panel.match(/<asn-cloud-claim/g) || []).length, 1)
  assert.match(read('../../ui/pages/panel/panel.js'), /app\.component\('AsnCloudClaim', AsnCloudClaim\)/)
})
