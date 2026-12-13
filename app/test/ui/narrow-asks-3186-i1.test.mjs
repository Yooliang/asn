import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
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
  }
}

function rig({ secrets = [], terms = [], signed = true } = {}) {
  const history = fakeHistory()
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  const fourthSt = narrowFourthState()
  const narrowBack = createNarrowBack({ history, isNarrow: () => true, column: () => 'list', hasChat: () => false, showList() {}, showChat() {} })
  const narrowFourth = createNarrowFourth({ history, st: fourthSt, isNarrow: () => true, column: () => 'list', showList() {} })
  history.onPop(e => { narrowBack.onPop(e.state); narrowFourth.onPop(e.state) })
  const calls = { replies: [], decides: [], pairs: [] }
  const queues = { secrets: [...secrets], terms: [...terms] }
  const askApi = {
    secretPending: async () => ({ requests: queues.secrets }),
    secretReply: async (id, value) => { calls.replies.push([id, value]); queues.secrets = queues.secrets.filter(r => r.id !== id) },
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
    history, addPopListener: fn => history.onPop(fn), reactive: V.reactive, enabled: () => true, askApi, accountAuth, verifyApi: {},
    openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => signed, visible: () => true,
    deviceName: node => (node === 'N1' ? '工作機' : ''), hub: { on() {} }, onAuthorized() {}, gates: [narrowBack, narrowFourth], setIntervalFn: () => 0,
  }))
  const m = mountComponent(AsnNarrowAsks, { asks })
  const byText = (text, sel = 'button') => m.findByText(text, sel)
  const press = async text => { await m.trigger(byText(text), 'click'); await settle() }
  return { history, asks, m, calls, queues, byText, press }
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
    assert.ok(r.m.find('[role="alert"]'), '沒填要講白話')
    const input = r.m.find('input[type="password"]')
    input.value = 'pw-123'
    await r.m.trigger(input, 'input')
    await r.press(SECRET_TEXT.ok)
    r.history.flush()
    await settle()
    assert.deepEqual(r.calls.replies, [['req-1', 'pw-123']])
    assertNoEl(r.m, '.m-ops', '送出後抽屜收掉')
    assert.equal(r.history.depth(), 0)
    await r.asks.checkSecrets()
    await settle()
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

test('#3186 i-1 接線：list.html 掛元件與樣式表、窄版設定頁的授權交給抽屜，list.js 建立並註冊，設定頁元件把授權轉出來', () => {
  const html = read('../../ui/pages/list/list.html')
  const js = read('../../ui/pages/list/list.js')
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.equal(html.match(/<asn-narrow-asks :asks="narrowAsks"><\/asn-narrow-asks>/g)?.length, 1)
  assert.match(html, /<link rel="stylesheet" href="\.\.\/\.\.\/parts\/relogin-drawer\.css">/)
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^>]*@authorize="narrowAsks\.openRelogin"/)
  assert.match(js, /const narrowAsks = reactive\(useNarrowAsks\(\{/)
  assert.match(js, /gates: \[narrowBack, narrowFourth\]/)
  assert.match(js, /^\s+narrowAsks,$/m)
  assert.match(js, /app\.component\('AsnNarrowAsks', AsnNarrowAsks\)/)
  assert.equal(panel.match(/<asn-auth-entry [^>]*@authorize="\$emit\('authorize', \$event\)"/g)?.length, 2)
  assert.match(panel, /emits: \[[^\]]*'authorize'\]/)
})
