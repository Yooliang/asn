import test from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { createAskSheets } from '../../ui/lib/notice/ask-sheets.mjs'
import { loginLinkHost } from '../../ui/lib/notice/secret-ask.mjs'
import { FLOW_TEXT, KEY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import * as BrowserLogin from '../../ui/lib/account/browser-login.mjs'
import { setupErrorText } from '../../ui/lib/mobile/mobile-setup.mjs'
import { rig, toOpen } from '../helpers/relogin-rig.mjs'
import { flush } from '../helpers/desk-ask-rig.mjs'

globalThis.Vue ??= Vue

const NEW = { trusted: false, paired: false }
const PAIRED = { trusted: true, paired: true }
const OPTIONS = ['aaaa bbbb', 'cccc dddd', 'eeee ffff', '0000 1111']
const sentTo = (r, node) => r.w.calls.filter(c => ['deviceRequest', 'remoteRequest'].includes(c[0]) && c[1] === node).length
const shown = s => JSON.stringify({ node: s.node, step: s.step, reason: s.reason, note: s.note, options: s.options, challengeId: s.challengeId, trusted: s.trusted, picking: s.picking, pairError: s.pairError, req: s.req?.id ?? '' })
const held = () => { const h = {}; h.promise = new Promise((resolve, reject) => { h.resolve = resolve; h.reject = reject }); h.promise.catch(() => {}); return h }

const openDevice = (r, node, label) => r.flow.open(node, label, '', { route: 'device' })
const toVerify = async (r, node, label) => { await openDevice(r, node, label); await r.flow.press('next') }

const LATE = [
  { name: '問那台配對了沒', value: PAIRED, start(r, h) { r.w.state = h.promise; void openDevice(r, 'H', '工作機') } },
  { name: '取那台的金鑰', value: { state: 'trusted' }, async start(r, h) { r.w.state = NEW; await openDevice(r, 'H', '工作機'); r.w.key = h.promise; void r.flow.press('next') } },
  { name: '取指紋選項', value: { state: 'ok', id: 'OLD', options: OPTIONS }, async start(r, h) { r.w.state = NEW; await openDevice(r, 'H', '工作機'); r.verify.challenge = h.promise; void r.flow.press('next') } },
  { name: '核對指紋', value: 'done', async start(r, h) { r.w.state = NEW; await toVerify(r, 'H', '工作機'); r.verify.pick = h.promise; void r.flow.choose(0) } },
  { name: '送出授權要求', value: { state: 'bad_code' }, start(r, h) { r.w.request = h.promise; void openDevice(r, 'H', '工作機') } },
  { name: '舊路送出要求', value: { already: true }, start(r, h) { r.api.remoteRequest = () => h.promise; void r.flow.open('H', '工作機') } },
]

for (const { name, value, start } of LATE) {
  for (const how of ['resolve', 'reject']) {
    test(`授權抽屜：換到別台之後，前一台「${name}」才回來（${how === 'resolve' ? '有結果' : '失敗'}），不動到現在這台`, async () => {
      const verify = {}
      const r = Object.assign(rig({ verify }), { verify })
      const h = held()
      await start(r, h)
      await flush()
      r.flow.stop()
      Object.assign(r.w, { state: NEW, key: { state: 'candidate' }, request: { rid: 'N'.repeat(22), exp: 9 } })
      Object.assign(verify, { challenge: { state: 'ok', id: 'NEW', options: OPTIONS }, pick: undefined })
      await toVerify(r, 'K', '另一台')
      assert.equal(r.s.step, 'verify')
      assert.equal(r.s.challengeId, 'NEW')
      const before = shown(r.s)
      h[how](how === 'resolve' ? value : new Error('HTTP 500'))
      await flush()
      assert.equal(shown(r.s), before)
      assert.equal(sentTo(r, 'K'), 0, '指紋還沒核對就不能送要求')
    })
  }
}

test('授權抽屜：關掉之後，授權頁才回來，不會套到下一次', async () => {
  const r = rig()
  await openDevice(r, 'H', '工作機')
  const h = held()
  r.w.fetchQ = [h.promise]
  const polling = r.flow.poll()
  await flush()
  r.flow.stop()
  await openDevice(r, 'K', '另一台')
  const before = shown(r.s)
  h.resolve({ state: 'gone' })
  await polling
  assert.equal(shown(r.s), before)
})

test('授權抽屜：換到別台之後，前一台的執行結果與授權碼的回覆才回來，不動到現在這台', async () => {
  const late = async (reach, call, value) => {
    const r = await reach()
    const h = held()
    r.api[call] = () => h.promise
    const going = call === 'secretReply' ? r.flow.press('next') : r.flow.poll()
    await flush()
    r.flow.stop()
    r.api.remoteStatus = async () => ({ nodes: [] })
    await openDevice(r, 'K', '另一台')
    const before = shown(r.s)
    value instanceof Error ? h.reject(value) : h.resolve(value)
    await going
    assert.equal(shown(r.s), before, call)
  }
  await late(() => toOpen(), 'remoteStatus', { nodes: [{ id: 'H', setup: { state: 'failed', detail: '壞了' } }, { id: 'K', setup: { state: 'failed', detail: '壞了' } }] })
  await late(async () => { const r = await toOpen(); await r.flow.press('next'); r.s.code = 'CODE'; return r }, 'secretReply', new Error('HTTP 500'))
})

test('授權抽屜：失敗後按重來，要重新確認那台配對了沒，沒配對就不送要求', async () => {
  const r = rig({ request: new Error('HTTP 500') })
  await openDevice(r, 'H', '工作機')
  assert.equal(r.s.step, 'fail')
  const before = sentTo(r, 'H')
  r.w.state = NEW
  await r.flow.press('next')
  assert.equal(r.s.step, 'pair')
  assert.equal(sentTo(r, 'H'), before)
})

test('授權抽屜：指紋題目過期就換一題，本人按取消就停在原地', async () => {
  for (const [pick, asked] of [['expired', 2], ['cancel', 1]]) {
    const r = rig({ state: NEW, verify: { pick } })
    await toVerify(r, 'H', '工作機')
    await r.flow.choose(0)
    assert.equal(r.s.step, 'verify', pick)
    assert.equal(r.w.calls.filter(c => c[0] === 'challenge').length, asked, pick)
    assert.equal(sentTo(r, 'H'), 0, pick)
  }
})

test('授權抽屜：指紋選項拿不到、被擋、被鎖，都停下來講原因，不讓人往下按', async () => {
  for (const [state, text] of [['blocked', KEY_TEXT.blocked], ['locked', KEY_TEXT.locked], ['no_key', KEY_TEXT.noKey], [undefined, KEY_TEXT.noKey]]) {
    const r = rig({ state: NEW, verify: { challenge: { state, id: 'X', options: OPTIONS } } })
    await toVerify(r, 'H', '工作機')
    assert.equal(r.s.step, 'fail', String(state))
    assert.equal(r.s.reason, text, String(state))
    assert.deepEqual(r.s.options, [], String(state))
  }
})

test('授權抽屜：後台說已經有一輪、或沒給編號，都不往下等', async () => {
  for (const [request, text] of [[{ already: true, rid: 'R'.repeat(22) }, FLOW_TEXT.already], [{}, setupErrorText('')], [{ rid: 5 }, setupErrorText('')]]) {
    const r = rig({ request })
    await openDevice(r, 'H', '工作機')
    assert.equal(r.s.step, 'fail', JSON.stringify(request))
    assert.equal(r.s.reason, text)
    await r.flow.poll()
    assert.equal(r.w.calls.filter(c => c[0] === 'deviceFetch').length, 0)
  }
})

test('授權抽屜：不在核對指紋那一步、或上一個還在核對，選了不算', async () => {
  const early = rig({ state: NEW })
  await openDevice(early, 'H', '工作機')
  await early.flow.choose(0)
  assert.deepEqual(early.w.picks, [])
  const h = held()
  const r = rig({ state: NEW, verify: { pick: h.promise } })
  await toVerify(r, 'H', '工作機')
  const first = r.flow.choose(0)
  await r.flow.choose(1)
  assert.deepEqual(r.w.picks, [['CH1', 0, 'H']])
  h.resolve('done')
  await first
  assert.equal(r.s.step, 'pairCode')
})

const LINK_ASK = { id: '11111111-1111-1111-1111-111111111111', fingerprint: 'AB:CD', node_name: '工作機', program: 'asn-cli', purpose: '測試用途', seconds_left: 600 }
const termAsk = () => ({ id: '22222222-2222-2222-2222-222222222222', kind: 'send', body_hash: 'a'.repeat(64), expires_at: new Date(Date.now() + 600_000).toISOString(), window_name: '小乙', node: 'w', text: 'ls', options: [] })

function sheets(over = {}) {
  const w = { signed: true, shown: true, sheet: false, opened: 0, replies: [], decided: [], pending: async () => ({ requests: [LINK_ASK] }) }
  const asks = createAskSheets({
    reactive: o => o, signedIn: () => w.signed, visible: () => w.shown, deviceName: () => '工作機', openPage: async () => '',
    sheetOpen: () => w.sheet, openSheet: () => { w.opened++; return true }, setIntervalFn: () => 1, clearIntervalFn: () => {},
    askApi: {
      secretPending: () => w.pending(), secretReply: (...a) => { w.replies.push(a); return over.reply ?? Promise.resolve() },
      termReqList: () => w.pending(), termReqDecide: a => { w.decided.push(a); return over.reply ?? Promise.resolve() },
    },
  })
  return { w, asks }
}

test('密碼框與終端框：回答送出去還沒回來，再按一次不會多送', async () => {
  const h = held()
  const { w, asks } = sheets({ reply: h.promise })
  await asks.checkSecrets()
  const first = asks.answerSecret(true)
  await asks.answerSecret(true)
  assert.deepEqual(w.replies, [[LINK_ASK.id, null]])
  const term = sheets({ reply: h.promise })
  term.w.pending = async () => ({ requests: [termAsk()] })
  await term.asks.checkTermReqs()
  const second = term.asks.decideTermReq('approve')
  await term.asks.decideTermReq('deny')
  assert.deepEqual(term.w.decided.map(d => d.decision), ['approve'])
  h.resolve()
  await Promise.all([first, second])
})

test('登入網址：協定只差幾個字、網域夾了編碼或大寫，都不當成官方登入頁', () => {
  for (const bad of ['httpx://claude.ai/x', 'abcde://claude.ai/x', 'https://A.claude.ai/x', 'https://a_b.claude.ai/x', 'https://evil.example%2f.claude.ai/x', 'https://evil.example%23.claude.ai/x']) assert.equal(loginLinkHost(bad), null, bad)
})

test('瀏覽器登入：回來的識別字多一截或少一截，都不換權杖', async () => {
  let calls = 0
  for (const change of [s => s + 'A', s => s.slice(0, -1), s => s.slice(0, 4)]) {
    const store = new Map()
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v) }, removeItem: k => { store.delete(k) } }
    await BrowserLogin.startBrowserLogin({ base: 'https://auth.test', provider: 'google', storage, origin: 'https://web.test', pathname: '/' })
    const state = JSON.parse(store.get(BrowserLogin.BROWSER_LOGIN_STASH)).s
    const out = await BrowserLogin.finishBrowserLogin({ base: 'https://auth.test', anon: 'k', storage, search: `?state=${change(state)}&code=abc`, fetchFn: async () => { calls++; return { status: 200, json: async () => ({ access_token: 'AT' }) } } })
    assert.deepEqual(out, { ok: false, code: 'state' })
  }
  assert.equal(calls, 0)
})
