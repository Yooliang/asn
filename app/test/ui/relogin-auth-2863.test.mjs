import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createReloginDrawer, pickRequest, buttonsOf, progressOf, DRAWER_TEXT, LOGIN_PROGRAM, LOGIN_PROGRAMS, TIMED_OUT_TEXT, TIMED_OUT_TEXTS, AGAIN_PURPOSE, AGAIN_PURPOSES, isAgainPurpose } from '../../ui/lib/account/relogin-drawer.mjs'
import { AUTH_PROGRAM, AUTH_TIMED_OUT_TEXT, AUTH_AGAIN_TEXT, NEED_PAIR_TEXT, OLD_KEY_TEXT, DECLINED_TEXT, CANCELLED_TEXT, ENTRY_TEXT, KEY_TEXT, FLOW_TEXT, shortIdMark } from '../../ui/lib/account/auth-words.mjs'
import { authEntryOf, authRouteOf } from '../../ui/lib/account/auth-entry.mjs'
import { STATE, authorizeAction, hasLoginPhone } from '../../ui/lib/device/device-state.mjs'
import { AsnAuthEntry } from '../../ui/parts/auth-entry.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS, missingMethods, transportsFor } from '../../ui/shells/transports.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { makeAccountAuthApi, desktopAccountAuthApi } from '../../ui/lib/core/tauri.mjs'
import { mountComponent } from '../helpers/render.mjs'

const rust = p => fs.readFileSync(new URL('../../src-tauri/src/' + p, import.meta.url), 'utf8')
const ui = p => fs.readFileSync(new URL('../../ui/' + p, import.meta.url), 'utf8')
const constOf = (src, name) => src.match(new RegExp(`const ${name}: &str = "([^"]*)";`))?.[1]
const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=x'
const SID = '0123456789ab'
const mark = id => shortIdMark(id)
const want = (extra = {}) => ({ node: 'H', label: '工作機', used: new Set(), ...extra })
const row = (id, extra = {}) => ({ id, node_name: '工作機', program: AUTH_PROGRAM, purpose: `替那台授權 Claude Code：開啟授權頁，再貼上頁面顯示的授權碼${mark(SID)}`, fingerprint: 'c156-67ee', link: null, seconds_left: 500, ...extra })
const list = raw => ({ requests: raw })

test('節點句子逐字相同：程式名、逾時、授權碼不完整、要配對、舊金鑰、取消', () => {
  const run = rust('shell/login_phone/run.rs')
  assert.equal(constOf(run, 'PROGRAM'), AUTH_PROGRAM)
  assert.equal(constOf(run, 'TIMED_OUT_TEXT'), AUTH_TIMED_OUT_TEXT)
  assert.equal(constOf(run, 'DECLINED_TEXT'), DECLINED_TEXT)
  assert.equal(constOf(run, 'CANCELLED_TEXT'), CANCELLED_TEXT)
  assert.equal(constOf(run, 'CODE_AGAIN'), AUTH_AGAIN_TEXT)
  const verify = rust('shell/login_phone/verify.rs')
  assert.equal(constOf(verify, 'NEED_PAIR'), NEED_PAIR_TEXT)
  assert.equal(constOf(verify, 'OLD_KEY'), OLD_KEY_TEXT)
  assert.ok(rust('shell/login_phone/binary.rs').includes(ENTRY_TEXT.notInstalled), '未安裝的句子與節點的逐字相同')
  assert.ok(rust('shell/login_phone/agent.rs').includes('asn-bridge remote on'))
})

test('舊字與新字只在資料層認：程式名、逾時句、授權碼不完整的用途；畫面檔沒有第二份', () => {
  assert.deepEqual(LOGIN_PROGRAMS, [LOGIN_PROGRAM, AUTH_PROGRAM])
  assert.deepEqual(TIMED_OUT_TEXTS, [TIMED_OUT_TEXT, AUTH_TIMED_OUT_TEXT])
  assert.deepEqual(AGAIN_PURPOSES, [AGAIN_PURPOSE, AUTH_AGAIN_TEXT])
  assert.ok(isAgainPurpose(AGAIN_PURPOSE) && isAgainPurpose(AUTH_AGAIN_TEXT) && isAgainPurpose(`${AUTH_AGAIN_TEXT}${mark(SID)}`))
  assert.ok(!isAgainPurpose('別的用途') && !isAgainPurpose(`${AUTH_AGAIN_TEXT}多一句`))
  for (const old of [LOGIN_PROGRAM, TIMED_OUT_TEXT, AGAIN_PURPOSE]) for (const f of ['parts/relogin-drawer.mjs', 'parts/auth-entry.mjs', 'pages/m/m.html', 'pages/m/use-account-switch.mjs']) assert.ok(!ui(f).includes(old), `${f} 不該有舊字`)
})

test('抽屜文字整條流程用「授權」，沒有「登入」', () => {
  const T = DRAWER_TEXT
  const texts = Object.values(T).flatMap(v => (typeof v === 'function' ? [v('家用'), v('家用', '原因')] : [v]))
  for (const t of texts) assert.ok(!t.includes('登入'), t)
  assert.ok(texts.some(t => t.includes('授權')))
})

test('pickRequest：用途結尾帶這次短編號的那一筆；別的編號不理、不挑', () => {
  const a = row('a')
  assert.equal(pickRequest(list([a]), want({ shortId: SID }))?.id, 'a')
  assert.equal(pickRequest(list([a]), want({ shortId: 'ffffffffffff' })), null, '編號不同：就算只有一筆也不挑')
  assert.equal(pickRequest(list([a]), want({ shortId: '' })), null, '沒有編號的舊流程不挑帶編號的那筆')
  assert.equal(pickRequest(list([a]), want({ shortId: 'XYZ' })), null, '編號格式不對一律不挑')
  assert.equal(pickRequest(list([a]), want({ shortId: SID.toUpperCase() })), null)
  const other = row('b', { purpose: `替那台授權 Claude Code${mark('ffffffffffff')}` })
  assert.equal(pickRequest(list([other, a]), want({ shortId: SID }))?.id, 'a', '兩筆等著：只用編號對的那筆，不管順序')
  assert.equal(pickRequest(list([a, other]), want({ shortId: SID }))?.id, 'a')
  assert.equal(pickRequest(list([other]), want({ shortId: SID })), null)
  assert.equal(pickRequest(list([a]), want({ shortId: SID, used: new Set(['a']) })), null)
  assert.equal(pickRequest(list([row('c', { node_name: '別台' })]), want({ shortId: SID })), null)
  assert.equal(pickRequest(list([row('d', { program: 'git.exe' })]), want({ shortId: SID })), null)
  assert.equal(pickRequest(list([row('e', { purpose: `${mark(SID)} 之後還有字` })]), want({ shortId: SID })), null, '編號要在用途的結尾')
})

test('pickRequest 舊電腦版：舊字與新字的程式名都認，要帶官方網址；帶編號的不挑', () => {
  const old = id => ({ id, node_name: '工作機', program: LOGIN_PROGRAM, purpose: 'p', fingerprint: 'c156-67ee', link: URL_OK, seconds_left: 500 })
  assert.equal(pickRequest(list([old('a')]), want())?.id, 'a')
  assert.equal(pickRequest(list([{ ...old('b'), program: AUTH_PROGRAM }]), want())?.id, 'b')
  assert.equal(pickRequest(list([{ ...old('c'), link: null }]), want()), null)
  assert.equal(pickRequest(list([{ ...old('d'), purpose: `p${mark(SID)}` }]), want()), null)
})

function rig({ state = { trusted: true, paired: true }, key = { state: 'candidate' }, request = { rid: 'R'.repeat(22), exp: 9 }, verify = {} } = {}) {
  const w = { calls: [], fetches: [], pending: [], replies: [], status: { nodes: [] }, authorized: [], closed: 0, notes: [], opened: [], now: 1_000_000, key, state, request, fetchQ: [], picks: [], cleared: [] }
  const api = {
    supported: () => true,
    nodeState: async n => { w.calls.push(['nodeState', n]); return w.state },
    nodeKey: async (n, label) => { w.calls.push(['nodeKey', n, label]); const k = w.key; if (k instanceof Error) throw k; return k },
    pairClear: async n => { w.cleared.push(n); w.calls.push(['pairClear', n]) },
    deviceRequest: async (n, code) => { w.calls.push(['deviceRequest', n, code]); const r = w.request; if (r instanceof Error) throw r; return r },
    deviceFetch: async rid => { w.calls.push(['deviceFetch', rid]); return w.fetchQ.length > 1 ? w.fetchQ.shift() : w.fetchQ[0] ?? { state: 'waiting', status: 'pending', detail: '' } },
    deviceCancel: async rid => { w.calls.push(['deviceCancel', rid]) },
    remoteStatus: async () => w.status,
    remoteRequest: async n => { w.calls.push(['remoteRequest', n]); return { already: false } },
    secretPending: async () => ({ requests: w.pending }),
    secretReply: async (id, secret) => { w.replies.push([id, secret]) },
  }
  const verifyApi = {
    challenge: async p => { w.calls.push(['challenge', p.node]); return verify.challenge ?? { state: 'ok', id: 'CH1', options: ['aaaa bbbb cccc dddd', '1111 2222 3333 4444', 'eeee ffff 0000 1111', '5555 6666 7777 8888'] } },
    pick: async (id, i, node) => { w.picks.push([id, i, node]); return verify.pick ?? 'done' },
  }
  const flow = createReloginDrawer({
    authApi: api, verifyApi, openPage: async url => { w.opened.push(url); return '' }, readClipboard: async () => '', notify: (t, k) => w.notes.push([k, t]),
    onAuthorized: p => w.authorized.push(p), onClose: () => { w.closed++ }, now: () => w.now, setIntervalFn: () => 1, clearIntervalFn: () => {},
  })
  return { w, api, flow, s: flow.state }
}
const count = (w, action) => w.calls.filter(c => c[0] === action).length
const ready = { state: 'ready', url: URL_OK, code: SID, code_exp: 9999999999, name: '工作機' }

async function toOpen(opts) {
  const r = rig(opts)
  await r.flow.open('H', '工作機', 'a@x.test', { route: 'device' })
  r.w.fetchQ = [ready]
  r.w.status = { nodes: [{ id: 'H', setup: { state: 'taken', detail: '' } }] }
  await r.flow.poll()
  r.w.pending = [row('other', { purpose: `替那台授權 Claude Code${mark('ffffffffffff')}` }), row('mine')]
  await r.flow.poll()
  return r
}

test('已配對的那台：直接送請求、等網址、只挑編號對的那筆，授權碼只回這一筆', async () => {
  const r = await toOpen()
  assert.deepEqual(r.w.calls.filter(c => ['nodeState', 'deviceRequest', 'nodeKey'].includes(c[0])), [['nodeState', 'H'], ['deviceRequest', 'H', null]])
  assert.equal(r.s.step, 'open')
  assert.equal(r.s.req.id, 'mine', '另一筆編號不同，沒被自動挑')
  assert.equal(r.s.req.link, URL_OK)
  assert.equal(r.s.req.linkHost, 'claude.ai')
  await r.flow.openLink()
  assert.deepEqual(r.w.opened, [URL_OK])
  await r.flow.press('next')
  r.s.code = 'AUTH#CODE'
  await r.flow.press('next')
  assert.deepEqual(r.w.replies, [['mine', 'AUTH#CODE']])
  assert.equal(r.s.step, 'signing')
  r.w.status = { nodes: [{ id: 'H', setup: { state: 'done', detail: '授權完成，那台的 Claude 可以用了' } }] }
  await r.flow.poll()
  assert.equal(r.s.step, 'ok')
  assert.deepEqual(r.w.authorized, [{ node: 'H', account: 'a@x.test' }])
  await r.flow.press('next')
  assert.equal(r.w.closed, 1)
  assert.equal(r.s.active, false)
})

test('一般的密碼框：抽屜開著時只讓出編號對的那筆；等網址那段讓出同一台的授權請求；別台的、別的程式的照常跳', async () => {
  const r = rig()
  const normalized = { nodeName: '工作機', program: AUTH_PROGRAM, purpose: `替那台授權 Claude Code${mark(SID)}` }
  const other = { ...normalized, purpose: `替那台授權 Claude Code${mark('ffffffffffff')}` }
  assert.equal(r.flow.claims(normalized), false, '抽屜沒開')
  await r.flow.open('H', '工作機', '', { route: 'device' })
  assert.equal(r.flow.claims(normalized), true, '網址還沒到：同一台的授權請求先不跳')
  r.w.fetchQ = [ready]
  await r.flow.poll()
  assert.equal(r.flow.claims(normalized), true)
  assert.equal(r.flow.claims(other), false, '編號不對的不歸這個抽屜，照常讓本人看到')
  assert.equal(r.flow.claims({ ...normalized, nodeName: '別台' }), false)
  assert.equal(r.flow.claims({ ...normalized, program: 'git.exe' }), false)
})

test('編號對不上：一直等、不挑別筆、不回絕別人的請求', async () => {
  const r = rig()
  await r.flow.open('H', '工作機', '', { route: 'device' })
  r.w.fetchQ = [ready]
  await r.flow.poll()
  r.w.pending = [row('x', { purpose: `替那台授權 Claude Code${mark('ffffffffffff')}` })]
  await r.flow.poll()
  assert.equal(r.s.step, 'prepare')
  assert.equal(r.s.req, null)
  assert.deepEqual(r.w.replies, [], '不回絕也不回答')
})

test('第一次授權：先配對說明（不送任何後台請求）→ 取候選金鑰 → 核對指紋 → 配對碼 → 才送請求', async () => {
  const r = rig({ state: { trusted: false, paired: false } })
  await r.flow.open('H', '工作機', '', { route: 'device' })
  assert.equal(r.s.step, 'pair')
  assert.equal(r.s.needsPair, true)
  assert.deepEqual(buttonsOf(r.s).map(b => b.on), [true, false, true])
  assert.deepEqual(r.w.calls.map(c => c[0]), ['nodeState'], '配對說明這一步沒有送任何請求，連金鑰也還沒取')
  await r.flow.press('next')
  assert.deepEqual(r.w.calls.map(c => c[0]), ['nodeState', 'nodeKey', 'challenge'])
  assert.equal(r.s.step, 'verify')
  assert.equal(r.s.options.length, 4)
  assert.equal(count(r.w, 'deviceRequest'), 0, '指紋還沒核對就不送')
  await r.flow.choose(1)
  assert.deepEqual(r.w.picks, [['CH1', 1, 'H']])
  assert.equal(r.s.step, 'pairCode')
  r.s.pairCode = '7QK2-M9XD-4TH8-WPVC'
  await r.flow.press('next')
  assert.deepEqual(r.w.calls.filter(c => c[0] === 'deviceRequest'), [['deviceRequest', 'H', '7QK2-M9XD-4TH8-WPVC']])
  assert.equal(r.s.pairCode, '', '送出後畫面不留配對碼')
  assert.equal(progressOf('prepare', true), 4)
})

test('指紋沒核對過：選「都不一樣」、答錯、擋住，都不送請求', async () => {
  for (const [pick, text] of [['none', KEY_TEXT.noneMatch], ['wrong', KEY_TEXT.wrong], ['blocked', KEY_TEXT.blocked], ['locked', KEY_TEXT.locked]]) {
    const r = rig({ state: { trusted: false, paired: false }, verify: { pick } })
    await r.flow.open('H', '工作機', '', { route: 'device' })
    await r.flow.press('next')
    await r.flow.choose(-1)
    assert.equal(r.s.step, 'fail', pick)
    assert.equal(r.s.reason, text, pick)
    assert.equal(count(r.w, 'deviceRequest'), 0, pick)
  }
})

test('後台給了替換的金鑰：手機拒絕，不送請求', async () => {
  const r = rig({ state: { trusted: false, paired: false }, key: { state: 'changed' } })
  await r.flow.open('H', '工作機', '', { route: 'device' })
  await r.flow.press('next')
  assert.equal(r.s.step, 'fail')
  assert.equal(r.s.reason, KEY_TEXT.changed)
  assert.equal(count(r.w, 'deviceRequest') + count(r.w, 'challenge'), 0)
})

test('後台回的各種金鑰狀態：都有白話句，不送請求', async () => {
  for (const [state, text] of [['no_key', KEY_TEXT.noKey], ['unsupported', KEY_TEXT.unsupported], ['not_found', KEY_TEXT.notFound]]) {
    const r = rig({ state: { trusted: false, paired: false }, key: { state } })
    await r.flow.open('H', '工作機', '', { route: 'device' })
    await r.flow.press('next')
    assert.equal(r.s.reason, text, state)
    assert.equal(count(r.w, 'deviceRequest'), 0)
  }
  const r = rig({ state: { trusted: false, paired: false }, key: new Error('setup:bad_request') })
  await r.flow.open('H', '工作機', '', { route: 'device' })
  await r.flow.press('next')
  assert.equal(r.s.reason, KEY_TEXT.unsupported, '舊後台的 bad_request 也是「後台還不支援」')
})

test('手機本機說還沒核對或還沒配對：退回配對步驟，不是靜默失敗', async () => {
  for (const [state, trusted] of [['untrusted', false], ['need_pair', true]]) {
    const r = rig({ request: { state } })
    await r.flow.open('H', '工作機', '', { route: 'device' })
    assert.equal(r.s.step, 'pair', state)
    assert.equal(r.s.trusted, trusted, state)
    assert.equal(r.s.needsPair, true)
  }
})

test('配對碼格式不對：留在輸入步驟並說白話', async () => {
  const r = rig({ state: { trusted: true, paired: false }, request: { state: 'bad_code' } })
  await r.flow.open('H', '工作機', '', { route: 'device' })
  await r.flow.press('next')
  assert.equal(r.s.step, 'pairCode')
  r.s.pairCode = 'abc'
  await r.flow.press('next')
  assert.equal(r.s.step, 'pairCode')
  assert.equal(r.s.pairError, FLOW_TEXT.badCode)
  r.s.pairCode = ''
  await r.flow.press('next')
  assert.equal(count(r.w, 'deviceRequest'), 1, '空的配對碼不送')
})

test('那台說配對碼不對或舊金鑰：回配對步驟、帶那台的原句、清掉已配對的標記', async () => {
  for (const text of [NEED_PAIR_TEXT, OLD_KEY_TEXT]) {
    const r = rig()
    await r.flow.open('H', '工作機', '', { route: 'device' })
    r.w.fetchQ = [{ state: 'waiting', status: 'failed', detail: text }]
    await r.flow.poll()
    assert.equal(r.s.step, 'pair')
    assert.equal(r.s.note, text)
    assert.deepEqual(r.w.cleared, ['H'])
    assert.equal(r.s.trusted, true)
  }
})

test('逾時的新舊兩種句子都自動重拿；手機自己取消的句子直接關掉', async () => {
  for (const text of [TIMED_OUT_TEXT, AUTH_TIMED_OUT_TEXT]) {
    const r = rig()
    await r.flow.open('H', '工作機', '', { route: 'device' })
    r.w.fetchQ = [{ state: 'waiting', status: 'failed', detail: text }]
    await r.flow.poll()
    assert.equal(count(r.w, 'deviceRequest'), 2, text)
    assert.equal(r.s.step, 'prepare')
  }
  for (const text of [DECLINED_TEXT, CANCELLED_TEXT]) {
    const r = rig()
    await r.flow.open('H', '工作機', '', { route: 'device' })
    r.w.fetchQ = [{ state: 'waiting', status: 'failed', detail: text }]
    await r.flow.poll()
    assert.equal(r.s.active, false, text)
    assert.equal(r.w.closed, 1)
  }
})

test('節點的失敗句原樣顯示；網址或編號不合格不顯示', async () => {
  const r = rig()
  await r.flow.open('H', '工作機', '', { route: 'device' })
  const sentence = '那台還沒安裝 Claude Code，請先在那台安裝，再按重來'
  r.w.fetchQ = [{ state: 'waiting', status: 'failed', detail: sentence }]
  await r.flow.poll()
  assert.equal(r.s.step, 'fail')
  assert.equal(r.s.reason, sentence)
  for (const bad of [{ ...ready, code: 'XYZ' }, { ...ready, url: 'https://evil.example/a' }, { state: 'bad' }, { state: 'expired' }]) {
    const q = rig()
    await q.flow.open('H', '工作機', '', { route: 'device' })
    q.w.fetchQ = [bad]
    await q.flow.poll()
    assert.equal(q.s.step, 'fail', JSON.stringify(bad))
  }
})

test('取消：丟掉記憶體裡的一次性私鑰', async () => {
  const r = rig()
  await r.flow.open('H', '工作機', '', { route: 'device' })
  await r.flow.press('cancel')
  assert.deepEqual(r.w.calls.filter(c => c[0] === 'deviceCancel'), [['deviceCancel', 'R'.repeat(22)]])
  assert.equal(r.w.closed, 1)
})

test('舊電腦版（沒有能力）走原來的路：remoteRequest、帶網址的請求', async () => {
  const r = rig()
  await r.flow.open('H', '工作機', '', { route: 'legacy' })
  assert.deepEqual(r.w.calls, [['remoteRequest', 'H']])
  r.w.pending = [{ id: 'o1', node_name: '工作機', program: LOGIN_PROGRAM, purpose: 'p', fingerprint: 'c156-67ee', link: URL_OK, seconds_left: 500 }]
  await r.flow.poll()
  assert.equal(r.s.step, 'open')
})

test('進度格：要配對七格、不用配對四格', () => {
  assert.deepEqual(['pair', 'verify', 'pairCode', 'prepare', 'open', 'code', 'signing', 'ok'].map(s => progressOf(s, true)), [1, 2, 3, 4, 5, 6, 7, 7])
  assert.deepEqual(['prepare', 'open', 'code', 'signing', 'ok'].map(s => progressOf(s)), [1, 2, 3, 4, 4])
})

const NOW = Date.parse('2026-12-11T12:00:00Z')
const at = new Date(NOW).toISOString()
const friends = [
  { node: 'S', device: '本機', engine: 'claude', kind: 'pc' },
  { node: 'W', device: '工作機', engine: 'claude', kind: 'pc', status: 'online' },
]
const dev = (accounts, { caps = null, online = true, asn = true, installed = null } = {}) => buildDeviceTree({ friends: friends.map(f => (f.node === 'W' ? { ...f, status: online ? 'online' : 'offline' } : f)), nodeOrder: ['S', 'W'], selfNode: 'S', reports: { W: { error: '', asnOnline: asn, reportedAt: at, accounts } }, machines: { W: { caps } }, now: NOW }).find(d => d.key === 'W')
const logged = [{ vendor: 'claude', email: 'a@x.test', plan: 'claude_pro', current: true }]
const lost = [{ vendor: 'claude', email: 'a@x.test', plan: 'claude_pro', current: true, login_failed: true }]
const CAPS = { login_phone: 1 }

test('入口條件表：每個狀態與灰掉的原因', () => {
  const entry = (d, extra) => authEntryOf(d, extra)
  const cases = [
    ['已登入、有能力：新增入口隱藏', dev(logged, { caps: CAPS }), {}, { show: false }],
    ['失效、有能力：可按、走無視窗', dev(lost, { caps: CAPS }), {}, { show: true, enabled: true, route: 'device', label: ENTRY_TEXT.newButton }],
    ['沒帳號（沒授權）、有能力：可按', dev([], { caps: CAPS }), {}, { show: true, enabled: true, route: 'device' }],
    ['失效、沒有能力：新增入口灰，說要更新或開遠端管理', dev(lost), {}, { show: true, enabled: false, reason: ENTRY_TEXT.noCaps }],
    ['沒帳號、沒有能力：灰，同一句', dev([]), {}, { show: true, enabled: false, reason: ENTRY_TEXT.noCaps }],
    ['有能力但那台離線：灰，等它上線', dev(lost, { caps: CAPS, online: false }), {}, { show: true, enabled: false, reason: ENTRY_TEXT.offline }],
    ['有能力但 ASN 沒開著：灰', dev(lost, { caps: CAPS, asn: false }), {}, { show: true, enabled: false, reason: ENTRY_TEXT.offline }],
    ['電腦版：灰，請改用手機', dev(lost, { caps: CAPS }), { supported: false }, { show: true, enabled: false, reason: ENTRY_TEXT.desktop }],
    ['電腦版、已登入：整台沒事要做，隱藏', dev(logged, { caps: CAPS }), { supported: false }, { show: false }],
  ]
  for (const [name, d, extra, exp] of cases) {
    const e = entry(d, extra)
    for (const [k, v] of Object.entries(exp)) assert.equal(e[k], v, `${name}：${k}`)
  }
  for (const d of [dev(lost, { caps: CAPS })]) {
    for (const x of [{ ...d, self: true }, { ...d, phone: true }, { ...d, cloud: true }, null]) assert.equal(authEntryOf(x).show, false)
  }
})

test('入口：每個狀態（逐一列出）', () => {
  const base = { key: 'W', label: '工作機', online: true, asnOnline: true, caps: CAPS, self: false, phone: false, cloud: false }
  const withState = state => ({ ...base, vendors: [{ key: 'claude', state }], missing: [] })
  const exp = {
    [STATE.LOGGED_IN]: { show: false },
    [STATE.LOGIN_FAILED]: { show: true, enabled: true },
    [STATE.INSTALLED_LOGGED_OUT]: { show: true, enabled: true },
    [STATE.LOGGED_OUT]: { show: true, enabled: true },
    [STATE.NOT_INSTALLED]: { show: true, enabled: false, reason: ENTRY_TEXT.notInstalled },
    [STATE.NO_REPORT]: { show: false },
    [STATE.UNKNOWN_INSTALL]: { show: false },
  }
  for (const s of Object.values(STATE)) {
    const e = authEntryOf(withState(s))
    const w = exp[s] ?? { show: false }
    assert.equal(e.show, w.show, s)
    if (w.show) assert.equal(e.enabled, w.enabled, s)
    if (w.reason) assert.equal(e.reason, w.reason, s)
  }
})

test('帳號列：已登入的帳號也能主動重新授權；失效的灰掉要說原因；沒失效又不能按的不放', () => {
  const healthy = { email: 'a@x.test' }
  const failed = { email: 'a@x.test', loginFailed: true }
  const d = dev(logged, { caps: CAPS })
  assert.deepEqual([authEntryOf(d, { account: healthy }).enabled, authEntryOf(d, { account: healthy }).label], [true, ENTRY_TEXT.rowButton], '整台沒事要做，帳號列仍能主動授權')
  assert.equal(authEntryOf(dev(lost), { account: failed }).enabled, true, '舊電腦版、失效：照舊能按，走舊流程')
  assert.equal(authEntryOf(dev(lost), { account: failed }).route, 'legacy')
  assert.equal(authEntryOf(dev(logged), { account: healthy }).show, false)
  assert.deepEqual([authEntryOf(dev(lost, { online: false }), { account: failed }).enabled, authEntryOf(dev(lost, { online: false }), { account: failed }).reason], [false, ENTRY_TEXT.offline])
  assert.equal(authEntryOf(d, { account: failed, supported: false }).reason, ENTRY_TEXT.desktop)
  assert.equal(authEntryOf(d, { account: healthy, supported: false }).show, false)
})

test('authorizeAction：有能力才給無視窗那條；舊的沒能力只在失效時給；其餘條件照舊', () => {
  const base = { vendor: 'claude', online: true, asnOnline: true }
  assert.deepEqual(authorizeAction({ ...base, state: STATE.LOGIN_FAILED }), { kind: 'remote' })
  assert.deepEqual(authorizeAction({ ...base, state: STATE.LOGIN_FAILED, caps: CAPS }), { kind: 'remote', route: 'device' })
  assert.deepEqual(authorizeAction({ ...base, state: STATE.INSTALLED_LOGGED_OUT, caps: CAPS }), { kind: 'remote', route: 'device' })
  assert.deepEqual(authorizeAction({ ...base, state: STATE.LOGGED_OUT, caps: CAPS }), { kind: 'remote', route: 'device' })
  assert.equal(authorizeAction({ ...base, state: STATE.INSTALLED_LOGGED_OUT }), null)
  for (const caps of [null, {}, { login_phone: 0 }, { login_phone: 'x' }]) assert.equal(hasLoginPhone(caps), false)
  for (const [k, v] of [['isSelf', true], ['phone', true], ['online', false], ['asnOnline', false], ['vendor', 'codex']]) assert.equal(authorizeAction({ ...base, state: STATE.LOGIN_FAILED, caps: CAPS, [k]: v }), null, k)
  assert.equal(authRouteOf({ caps: CAPS }), 'device')
  assert.equal(authRouteOf({ caps: null }), 'legacy')
})

const calls = []
const fakeInvoke = async (cmd, args) => { calls.push([cmd, args]); return cmd === 'setup_node_state' ? { trusted: true, paired: false } : null }

test('傳輸 accountAuth：手機送七支指令，電腦那份回 unsupported 而且什麼都不送', async () => {
  assert.ok(TRANSPORT_METHODS.accountAuth.includes('supported') && TRANSPORT_METHODS.accountAuth.length === 11)
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.desktop), [])
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.phone), [])
  assert.ok(missingMethods({ ...DEFAULT_IMPLS.phone, accountAuth: {} }).includes('accountAuth.nodeKey'))
  const phone = transportsFor(capsAndroid).accountAuth
  const desk = transportsFor(capsDesktop).accountAuth
  assert.equal(phone.supported(), true)
  assert.equal(desk.supported(), false)
  for (const m of TRANSPORT_METHODS.accountAuth.filter(n => n !== 'supported')) await assert.rejects(() => desk[m]('x', 'y'), /unsupported/, m)
  const api = makeAccountAuthApi(fakeInvoke)
  await api.nodeState('H'); await api.nodeKey('H', '工作機'); await api.pairClear('H'); await api.deviceRequest('H', '7QK2'); await api.deviceRequest('H'); await api.deviceFetch('r1'); await api.deviceCancel('r1')
  assert.deepEqual(calls, [
    ['setup_node_state', { node: 'H' }], ['setup_node_key_fetch', { node: 'H', label: '工作機' }], ['setup_node_pair_clear', { node: 'H' }],
    ['setup_device_request', { node: 'H', vendor: 'claude', pairCode: '7QK2' }], ['setup_device_request', { node: 'H', vendor: 'claude', pairCode: null }],
    ['setup_device_fetch', { rid: 'r1' }], ['setup_device_cancel', { rid: 'r1' }],
  ])
  assert.equal(Object.isFrozen(desktopAccountAuthApi), true)
})

const slotsFor = (api, onAuthorize) => ({
  'auth-new': ({ dev: d }) => [globalThis.Vue.h(AsnAuthEntry, { kind: 'new', dev: d, api, onAuthorize })],
  'auth-row': ({ dev: d, account }) => [globalThis.Vue.h(AsnAuthEntry, { kind: 'row', dev: d, account, api, onAuthorize })],
})
const openAuth = async m => m.trigger(m.find('.dv-auth-tab'), 'click')

test('電腦殼：按鈕灰掉、旁邊寫「請改用手機授權」，按了什麼請求都不送', async () => {
  const desk = transportsFor(capsDesktop).accountAuth
  const spy = Object.fromEntries(Object.keys(desk).map(k => [k, (...a) => { sent.push([k, ...a]); return desk[k](...a) }]))
  const sent = []
  const emitted = []
  const m = mountComponent(AsnDeviceDetail, { dev: dev(lost, { caps: CAPS }) }, { slots: slotsFor(spy, p => emitted.push(p)) })
  try {
    await openAuth(m)
    const entries = m.findAll('.dv-auth-entry')
    assert.equal(entries.length, 2, '新增入口一個、失效的帳號列一個')
    for (const e of entries) {
      assert.ok(e.querySelector('button').disabled, '按鈕灰掉')
      assert.ok(e.textContent.includes(ENTRY_TEXT.desktop))
      await m.trigger(e.querySelector('button'), 'click')
      e.querySelector('button').removeAttribute('disabled')
      await m.trigger(e.querySelector('button'), 'click')
    }
    assert.deepEqual(sent.filter(c => c[0] !== 'supported'), [], '灰掉的按鈕沒有送任何請求，連強行按下去也不送')
    assert.deepEqual(emitted, [])
  } finally { m.unmount() }
})

test('手機殼：兩個插槽各放一個入口；按下去才交給外殼打開抽屜（帶節點、標籤、帳號、走哪條路）', async () => {
  const phone = transportsFor(capsAndroid).accountAuth
  const emitted = []
  const m = mountComponent(AsnDeviceDetail, { dev: dev(lost, { caps: CAPS }) }, { slots: slotsFor(phone, p => emitted.push(p)) })
  try {
    await openAuth(m)
    const entries = m.findAll('.dv-auth-entry')
    assert.deepEqual(entries.map(e => e.dataset.kind).sort(), ['new', 'row'])
    assert.deepEqual(entries.map(e => e.querySelector('button').disabled), [false, false])
    for (const e of entries) await m.trigger(e.querySelector('button'), 'click')
    assert.deepEqual(emitted.map(p => [p.node, p.label, p.account, p.route]).sort(), [['W', '工作機', '', 'device'], ['W', '工作機', 'a@x.test', 'device']].sort())
  } finally { m.unmount() }
})

test('外殼接線：手機殼與電腦殼都在兩個插槽放同一個入口元件，手機殼交給抽屜、電腦殼交給電腦那份傳輸', () => {
  const mhtml = ui('pages/m/m.html')
  const panel = ui('lib/settings/settings-panel.mjs')
  for (const src of [mhtml, panel]) {
    assert.match(src, /<template #auth-new="\{ dev \}"><asn-auth-entry kind="new" :dev="dev"/)
    assert.match(src, /<template #auth-row="\{ dev, account \}"><asn-auth-entry kind="row" :dev="dev" :account="account"/)
  }
  assert.match(mhtml, /:api="acctAuth\.api" @authorize="acctAuth\.authorize"/)
  assert.match(panel, /:api="accountAuth"/)
  assert.match(ui('pages/list/list.html'), /:account-auth="accountAuthApi"/)
  assert.match(ui('pages/list/ops-transport.mjs'), /accountAuth: accountAuthApi/)
  const sw = ui('pages/m/use-account-switch.mjs')
  assert.match(sw, /authApi: accountAuth, verifyApi: knownPeers/)
  assert.match(sw, /onAuthorized: \(\{ node \}\) => \{ void loadRoster\(\); void loadAcct\(node, true\) \}/)
  assert.match(sw, /route: route \|\| authRouteOf\(dev\)/)
})
