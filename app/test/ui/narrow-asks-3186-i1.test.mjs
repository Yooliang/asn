import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { useNarrowAsks } from '../../ui/pages/list/use-narrow-asks.mjs'
import { AsnNarrowAsks } from '../../ui/parts/narrow-asks.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { TEXT as SECRET_TEXT } from '../../ui/lib/notice/secret-ask.mjs'
import { TEXT as TERMREQ_TEXT } from '../../ui/lib/term/term-ask.mjs'
import { DRAWER_TEXT } from '../../ui/lib/account/relogin-drawer.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
after(async () => { await settle(); delete globalThis.history; probe.unmount() })

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (n = 8) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await V.nextTick() } }
const HASH = 'a'.repeat(64)
const TERM_ID = '11111111-2222-3333-4444-555555555555'

function fakeHistory() {
  const entries = [{ state: null }]
  let idx = 0
  const queue = []
  const pops = []
  return {
    get state() { return entries[idx].state },
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx++ },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { queue.push(d) },
    onPop: f => pops.push(f),
    flush() { while (queue.length) { idx = Math.max(0, idx + queue.shift()); for (const f of pops) f({ state: entries[idx].state }) } },
    depth: () => idx,
    states: () => entries.map(e => e.state),
  }
}

function rig({ secrets = [], terms = [], signed = true, replyError = null, chat = false, pollError = null } = {}) {
  const timers = []
  const history = fakeHistory()
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  const fourthSt = narrowFourthState()
  const nav = V.reactive({ sheet: '' })
  const lists = { n: 0 }
  const narrowBack = createNarrowBack({ history, isNarrow: () => true, column: () => (chat ? 'chat' : 'list'), hasChat: () => chat, showList() { lists.n += 1 }, showChat() {}, setSheet: record => { nav.sheet = record } })
  const narrowFourth = createNarrowFourth({ history, st: fourthSt, isNarrow: () => true, column: () => 'list', showList() {} })
  history.onPop(e => { narrowBack.onPop(e.state); narrowFourth.onPop(e.state) })
  const calls = { replies: [], decides: [], pairs: [] }
  const queues = { secrets: [...secrets], terms: [...terms] }
  const askApi = {
    secretPending: async () => { if (pollError) throw pollError; return { requests: queues.secrets } },
    secretReply: async (id, value) => { calls.replies.push([id, value]); if (replyError) throw replyError; queues.secrets = queues.secrets.filter(r => r.id !== id) },
    termReqList: async () => ({ requests: queues.terms }),
    termReqDecide: async args => { calls.decides.push(args); queues.terms = queues.terms.filter(r => r.id !== args.id) },
  }
  const accountAuth = {
    supported: () => true,
    nodeState: async () => ({ trusted: true, paired: true }),
    remoteStatus: async () => ({ nodes: [] }),
    remoteRequest: async () => ({}),
    deviceRequest: async () => ({}),
    deviceFetch: async () => ({}),
    deviceCancel: async () => ({}),
    nodeKey: async () => ({}),
    pairClear: async () => ({}),
    secretPending: async () => ({ requests: [] }),
    secretReply: async () => ({}),
  }
  const asks = V.reactive(useNarrowAsks({
    reactive: V.reactive, enabled: () => true, askApi, accountAuth, verifyApi: {},
    openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => signed, visible: () => true,
    deviceName: node => (node === 'N1' ? '工作機' : ''), bellTaps: [], onAuthorized() {}, sheetNav: { nav, push: record => narrowBack.pushSheet(record), gate: { busy: () => narrowBack.busy() || narrowFourth.busy(), whenSettled: () => Promise.all([narrowBack.whenSettled(), narrowFourth.whenSettled()]).then(() => {}) } }, setIntervalFn: fn => timers.push(fn),
  }))
  if (chat) narrowBack.enter()
  const m = scopeToBody(mountComponent(AsnNarrowAsks, { asks }))
  const byText = (text, sel = 'button') => m.findByText(text, sel)
  const press = async text => { await m.trigger(byText(text), 'click'); await settle() }
  const type = async text => { const input = m.find('input[type="password"]'); input.value = text; await m.trigger(input, 'input') }
  const tick = async () => { for (const fn of [...timers]) fn(); await settle() }
  return { history, asks, m, calls, queues, byText, press, type, tick, narrowBack, lists }
}

const secretRow = (o = {}) => ({ id: 'req-1', node_name: '工作機', program: 'git', purpose: 'push', fingerprint: 'ab12-cd34', seconds_left: 90, ...o })
const termRow = (o = {}) => ({ id: TERM_ID, node: 'N1', kind: 'send', term_id: '4', folder_label: 'proj', preview: '請只回覆 OK', enter: true, options: null, body_hash: HASH, expires_at: new Date(Date.now() + 90_000).toISOString(), ...o })

test('#3186 i-1 假後台丟一筆密碼要求：清單頁窄版升起密碼抽屜、佔一筆返回記錄；系統返回鍵只收抽屜', async () => {
  const r = rig({ secrets: [secretRow()] })
  try {
    assertNoEl(r.m, '.m-ops', '還沒有要求時沒有抽屜')
    await r.asks.checkSecrets()
    await settle()
    const panel = r.m.find('.m-ops > section.m-ops-panel')
    assert.ok(panel, '抽屜用共用外殼畫在原地')
    assert.equal(panel.querySelector('h2.m-ops-h').textContent, SECRET_TEXT.title)
    assert.match(panel.textContent, /工作機/)
    assert.match(panel.textContent, /ab12-cd34/)
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['secret-ask', 1])
    r.history.back()
    r.history.flush()
    await settle()
    assertNoEl(r.m, '.m-ops', '返回鍵收掉抽屜')
    assert.deepEqual([r.asks.nav.sheet, r.history.depth(), r.asks.sec.cur], ['', 0, null])
  } finally { r.m.unmount() }
})

test('#3186 i-1 密碼抽屜：沒填不送、填了送出並退掉那一筆記錄；拒絕送空值', async () => {
  const r = rig({ secrets: [secretRow(), secretRow({ id: 'req-2' })] })
  try {
    await r.asks.checkSecrets()
    await settle()
    await r.press(SECRET_TEXT.ok)
    assert.deepEqual(r.calls.replies, [])
    assert.ok(r.m.find('[role="status"]'), '沒填要講白話')
    const input = r.m.find('input[type="password"]')
    input.value = 'pw-123'
    await r.m.trigger(input, 'input')
    await r.press(SECRET_TEXT.ok)
    r.history.flush()
    await settle()
    assert.deepEqual(r.calls.replies, [['req-1', 'pw-123']])
    assert.deepEqual([r.asks.sec.cur?.id, r.asks.nav.sheet, r.history.depth()], ['req-2', 'secret-ask', 1], '第一筆的抽屜退掉，第二筆接著升起')
    await r.press(SECRET_TEXT.deny)
    r.history.flush()
    await settle()
    assert.deepEqual(r.calls.replies[1], ['req-2', null])
    assert.equal(r.history.depth(), 0)
  } finally { r.m.unmount() }
})

test('#3186 i-1 先不處理：同一筆這次不再跳，記錄也退乾淨', async () => {
  const r = rig({ secrets: [secretRow()] })
  try {
    await r.asks.checkSecrets()
    await settle()
    await r.press(SECRET_TEXT.later)
    r.history.flush()
    await settle()
    assertNoEl(r.m, '.m-ops')
    assert.equal(r.history.depth(), 0)
    await r.asks.checkSecrets()
    await settle()
    assertNoEl(r.m, '.m-ops', '略過的那一筆不會又彈出來')
  } finally { r.m.unmount() }
})

test('#3186 i-1 假後台丟一筆終端要求：升起終端抽屜；代答要先選項才能確認；確認後送出並退記錄', async () => {
  const r = rig({ terms: [termRow({ kind: 'answer', options: [{ n: 1, label: '是' }, { n: 2, label: '否' }] })] })
  try {
    await r.asks.checkTermReqs()
    await settle()
    const panel = r.m.find('.m-ops > section.m-ops-panel')
    assert.ok(panel, '終端要求抽屜')
    assert.equal(panel.querySelector('h2.m-ops-h').textContent, TERMREQ_TEXT.titleAnswer)
    assert.match(panel.textContent, /工作機/)
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['term-ask', 1])
    const ok = r.byText(TERMREQ_TEXT.ok)
    assert.equal(ok.disabled, true, '沒選項不能確認')
    await r.press('是')
    assert.equal(r.byText(TERMREQ_TEXT.ok).disabled, false)
    await r.press(TERMREQ_TEXT.ok)
    r.history.flush()
    await settle()
    assert.deepEqual(r.calls.decides, [{ id: TERM_ID, decision: 'approve', choiceN: 1, hash: HASH }])
    assertNoEl(r.m, '.m-ops')
    assert.equal(r.history.depth(), 0)
  } finally { r.m.unmount() }
})

test('#3186 i-1 已有抽屜開著時，另一種要求不疊上去；沒登入不查', async () => {
  const r = rig({ secrets: [secretRow()], terms: [termRow()] })
  try {
    await r.asks.checkSecrets()
    await settle()
    await r.asks.checkTermReqs()
    await settle()
    assert.equal(r.m.findAll('.m-ops').length, 1)
    assert.deepEqual([r.asks.nav.sheet, r.history.depth(), r.asks.tq.cur], ['secret-ask', 1, null])
    await r.press(SECRET_TEXT.later)
    r.history.flush()
    await settle()
  } finally { r.m.unmount() }
  const out = rig({ secrets: [secretRow()], signed: false })
  try {
    await out.asks.checkSecrets()
    await settle()
    assertNoEl(out.m, '.m-ops', '沒登入不跳')
  } finally { out.m.unmount() }
})

test('#3186 i-1 重新登入抽屜：從帳號頁按「授權」開、佔一筆記錄；系統返回鍵退掉並收起', async () => {
  const r = rig()
  try {
    assertNoEl(r.m, '.m-rl')
    r.asks.openRelogin({ node: 'N1', label: '工作機', account: 'a@b.c', route: 'legacy' })
    await settle()
    const panel = r.m.find('.m-ops > section.m-ops-panel.m-rl')
    assert.ok(panel, '重新登入抽屜')
    assert.equal(panel.querySelector('h2.m-ops-h').textContent, DRAWER_TEXT.title('工作機'))
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['relogin', 1])
    r.history.back()
    r.history.flush()
    await settle()
    assert.equal(r.asks.reloginDrawer.state.active, false)
    assertNoEl(r.m, '.m-rl')
    assert.equal(r.history.depth(), 0)
  } finally { r.m.unmount() }
})

test('#3186 i-1 接線：list.html 掛元件與樣式表、窄版設定頁的授權交給抽屜，list.js 建立並註冊，授權入口鈕把事件交給傳輸物件', () => {
  const html = read('../../ui/pages/list/list.html')
  const js = read('../../ui/pages/list/list.js')
  assert.equal(html.match(/<asn-narrow-asks :asks="narrowAsks"><\/asn-narrow-asks>/g)?.length, 1)
  assert.match(html, /<link rel="stylesheet" href="\.\.\/\.\.\/parts\/relogin-drawer\.css">/)
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^>]*:account-auth="narrowAccountAuth"/)
  assert.match(js, /const narrowAsks = reactive\(useNarrowAsks\(\{/)
  assert.match(js, /sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}/)
  assert.match(js, /^\s+narrowAsks, narrowAccountAuth,$/m)
  assert.match(js, /app\.component\('AsnNarrowAsks', AsnNarrowAsks\)/)
  assert.match(js, /authorize: pick => narrowAsks\.openRelogin\(pick\)/)
  assert.match(read('../../ui/parts/auth-entry.mjs'), /props\.api\?\.authorize\?\.\(pick\)/)
})

const SECRET = 'S3cret-Pass-9981'

const typedValue = r => r.m.find('input[type="password"]')?.value ?? ''

const reopen = async r => {
  r.queues.secrets = [secretRow()]
  await r.asks.checkSecrets()
  await settle()
}

test('#3186 i-1 密碼輸入到一半就關掉：返回鍵、先不處理、逾時三種關法，欄位與狀態都是空的，再升起也是空的', async () => {
  const closers = {
    返回鍵: async r => { r.history.back(); r.history.flush() },
    先不處理: async r => { await r.press(SECRET_TEXT.later); r.history.flush() },
    逾時: async r => { for (let i = 0; i < 100 && r.asks.sec.cur; i++) { r.queues.secrets = [secretRow({ seconds_left: Math.max(0, 3 - i) })]; await r.tick() } r.history.flush() },
  }
  for (const [how, close] of Object.entries(closers)) {
    const r = rig({ secrets: [secretRow({ seconds_left: 3 })] })
    try {
      await r.asks.checkSecrets()
      await settle()
      await r.type(SECRET)
      assert.equal(r.asks.sec.secret, SECRET, how + '：先確認真的打進去了')
      await close(r)
      await settle()
      assert.equal(r.asks.sec.cur, null, how + '：抽屜收了')
      assert.equal(r.asks.sec.secret, '', how + '：關掉時狀態裡的密碼清掉')
      assert.ok(!r.m.container.innerHTML.includes(SECRET), how + '：畫面上沒有密碼')
      r.asks.sec.secret = ''
      r.queues.secrets = [secretRow({ id: 'req-9', seconds_left: 90 })]
      await r.asks.checkSecrets()
      await settle()
      assert.equal(typedValue(r), '', how + '：再升起欄位是空的')
    } finally { r.m.unmount() }
  }
})

test('#3186 i-1 按送出就立刻清掉輸入：後台回錯時，畫面與狀態都不剩剛打的字，錯誤句也不含它', async () => {
  const r = rig({ secrets: [secretRow()], replyError: new Error('secret_reply HTTP 500 boom') })
  try {
    await r.asks.checkSecrets()
    await settle()
    await r.type(SECRET)
    await r.press(SECRET_TEXT.ok)
    assert.deepEqual(r.calls.replies, [['req-1', SECRET]], '送出的是剛打的字')
    assert.equal(r.asks.sec.secret, '')
    assert.equal(typedValue(r), '')
    assert.ok(r.asks.sec.error, '失敗要講白話')
    assert.ok(!r.asks.sec.error.includes(SECRET))
    assert.ok(!r.m.container.innerHTML.includes(SECRET), '畫面上沒有密碼')
    assert.ok(r.m.find('.m-ops'), '失敗時抽屜留著讓人重打')
  } finally { r.m.unmount() }
})

test('#3186 i-1 密碼不進記錄：失敗與成功路徑的主控台輸出、瀏覽記錄的 state 都不含剛打的字', async () => {
  const seen = []
  const keep = {}
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { keep[k] = console[k]; console[k] = (...a) => { seen.push(a.map(x => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) } }
  try {
    for (const replyError of [new Error('secret_reply HTTP 500 boom ' + SECRET), null]) {
      const r = rig({ secrets: [secretRow()], replyError })
      try {
        await r.asks.checkSecrets()
        await settle()
        await r.type(SECRET)
        await r.press(SECRET_TEXT.ok)
        r.history.flush()
        await settle()
        assert.equal(r.calls.replies.length, 1)
        assert.ok(!JSON.stringify(r.history.states()).includes(SECRET), '瀏覽記錄的 state 沒有密碼')
      } finally { r.m.unmount() }
    }
  } finally { Object.assign(console, keep) }
  assert.equal(seen.filter(l => l.includes(SECRET)).length, 0, '主控台沒有密碼')
})

test('#3186 i-1 網址抽屜開著時，密碼要求與終端要求都不搶著升起；網址抽屜退掉後才升起，記錄只多一筆', async () => {
  const r = rig({ secrets: [secretRow()], terms: [termRow()] })
  try {
    assert.equal(r.narrowBack.pushSheet('linkpick'), true)
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['linkpick', 1])
    await r.asks.checkSecrets()
    await r.asks.checkTermReqs()
    await settle()
    assertNoEl(r.m, '.m-ops', '網址抽屜在上面，別的抽屜不升起')
    assert.deepEqual([r.asks.sec.cur, r.asks.tq.cur, r.asks.nav.sheet, r.history.depth()], [null, null, 'linkpick', 1])
    r.history.back()
    r.history.flush()
    await settle()
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['', 0])
    await r.asks.checkSecrets()
    await settle()
    assert.ok(r.m.find('.m-ops'), '網址抽屜退掉後密碼抽屜升起')
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['secret-ask', 1])
  } finally { r.m.unmount() }
})

test('#3186 i-1 在對話欄升起密碼抽屜：按一次返回只收抽屜，一筆記錄都不多退', async () => {
  const r = rig({ secrets: [secretRow()], chat: true })
  try {
    assert.equal(r.history.depth(), 1)
    await r.asks.checkSecrets()
    await settle()
    assert.deepEqual([r.asks.nav.sheet, r.history.depth()], ['secret-ask', 2])
    r.history.back()
    r.history.flush()
    await settle()
    assertNoEl(r.m, '.m-ops')
    assert.deepEqual([r.asks.nav.sheet, r.history.depth(), r.asks.sec.cur], ['', 1, null])
    assert.equal(r.lists.n, 0, '沒有退回名單')
    r.queues.secrets = [secretRow({ id: 'req-2' })]
    await r.asks.checkSecrets()
    await settle()
    assert.equal(r.history.depth(), 2)
    await r.press(SECRET_TEXT.later)
    r.history.flush()
    await settle()
    assert.deepEqual([r.asks.nav.sheet, r.history.depth(), r.lists.n], ['', 1, 0], '畫面上的先不處理也只退抽屜那一筆')
  } finally { r.m.unmount() }
})

test('#3186 i-1 抽屜退掉後對話那筆記錄還在：狀態仍是對話、再按返回照常退回名單', async () => {
  const r = rig({ secrets: [secretRow()], chat: true })
  try {
    await r.asks.checkSecrets()
    await settle()
    await r.press(SECRET_TEXT.later)
    r.history.flush()
    await settle()
    assert.equal(r.history.state?.asnNarrow, 'narrow-chat')
    assert.equal(r.narrowBack.pushed(), true)
    assert.equal(r.lists.n, 0)
    r.narrowBack.back()
    r.history.flush()
    await settle()
    assert.deepEqual([r.history.depth(), r.lists.n, r.narrowBack.pushed()], [0, 1, false])
  } finally { r.m.unmount() }
})

test('#3186 i-1 查密碼請求失敗的那行 log：只有固定句與錯誤訊息兩個參數，打過的字不會被印出來', async () => {
  const lines = []
  const keep = console.info
  console.info = (...a) => { lines.push(a) }
  try {
    const r = rig({ secrets: [secretRow()], replyError: new Error('secret_reply boom') })
    try {
      await r.asks.checkSecrets()
      await settle()
      await r.type(SECRET)
      await r.press(SECRET_TEXT.deny)
      r.history.flush()
      await settle()
      await r.press(SECRET_TEXT.later)
      r.history.flush()
      await settle()
    } finally { r.m.unmount() }
    const r2 = rig({ pollError: new Error('HTTP 503') })
    try {
      await r2.asks.checkSecrets()
      await settle()
    } finally { r2.m.unmount() }
  } finally { console.info = keep }
  assert.deepEqual(lines.filter(a => String(a[0]).includes('查密碼請求失敗')), [['[ASN] 查密碼請求失敗，下一輪再查', 'HTTP 503']])
  assert.equal(JSON.stringify(lines).includes(SECRET), false)
})

test('#3186 i-1 返回鍵關掉密碼抽屜：同一筆下一輪不再升起，新的一筆仍會升起', async () => {
  const r = rig({ secrets: [secretRow()] })
  try {
    await r.asks.checkSecrets()
    await settle()
    assert.equal(r.asks.sec.cur?.id, 'req-1')
    r.history.back()
    r.history.flush()
    await settle()
    assert.equal(r.asks.sec.cur, null)
    await r.asks.checkSecrets()
    await settle()
    assert.equal(r.asks.sec.cur, null, '同一筆不再升起')
    assertNoEl(r.m, '.m-ops')
    r.queues.secrets = [secretRow(), secretRow({ id: 'req-2' })]
    await r.asks.checkSecrets()
    await settle()
    assert.equal(r.asks.sec.cur?.id, 'req-2', '新的一筆升起')
  } finally { r.m.unmount() }
})

test('#3186 i-1 返回鍵關掉終端抽屜：同一筆下一輪不再升起，新的一筆仍會升起', async () => {
  const r = rig({ terms: [termRow()] })
  try {
    await r.asks.checkTermReqs()
    await settle()
    assert.equal(r.asks.tq.cur?.id, TERM_ID)
    r.history.back()
    r.history.flush()
    await settle()
    assert.equal(r.asks.tq.cur, null)
    await r.asks.checkTermReqs()
    await settle()
    assert.equal(r.asks.tq.cur, null, '同一筆不再升起')
    assertNoEl(r.m, '.m-ops')
    const other = '99999999-2222-3333-4444-555555555555'
    r.queues.terms = [termRow(), termRow({ id: other })]
    await r.asks.checkTermReqs()
    await settle()
    assert.equal(r.asks.tq.cur?.id, other, '新的一筆升起')
  } finally { r.m.unmount() }
})
