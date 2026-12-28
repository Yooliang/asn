// #2730（補）：手機剛開啟時，通知分頁底部的舊「登入失效」通知不再卡著。
// 起始狀態：設備樹裡還沒有別台的 Claude 帳號回報（回報只有進「設備與帳號」頁才讀），所以設備樹說「不知道」；
// 帳號列表啟動時就讀了，由它補答案。資料從真的收信（core）、真的設備樹（acctDeviceTree，手機用的那一支）一路走到 noticeGoRows。
// 兩個來源說法不同時（二審必修）：設備樹的回報離開「設備與帳號」頁後會停在舊值，所以任何一邊說失效就照列，不以設備樹為準。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { claudeLoginLostEither, claudeLoginLostFromRoster, claudeLoginLostOf } from '../../ui/lib/account/account-roster.mjs'
import { NOTICE_ID, noticeGoRows } from '../../ui/lib/notice/notice.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const NAME = 'T-ASN'
const NOW = Date.parse('2026-12-06T12:00:00Z')
const DAY = 24 * 3600 * 1000
const PHONE = 'T'   // 這支手機
const H = 'H'       // 別台電腦（家用機）：12-02 寄過「登入失效」通知
const W = 'W'       // 另一台電腦
let seq = 0
const note = (from, topic, ago = 0) => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, from_node: from, from_agent: `${from}-政策`, kind: `notice:${topic}`,
  body: `${from}：${topic}\n內容`, to_agent: NAME, trust: 'member', created_at: new Date(NOW - ago).toISOString(),
})
async function logOf(msgs) {
  const members = [PHONE, H, W].map(id => ({ id, agents: [{ name: id === PHONE ? NAME : `${id}-政策`, status: 'idle' }] }))
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: PHONE, windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}

// 手機的設備樹（acctDeviceTree 就是 use-account-switch 的 acctAllDevs 用的那一支，那邊也一併傳 roster）；
// reports＝手機 acctSw.reports（剛開啟時是空物件）；roster＝後台帳號列表（讀不到是 null）
const fr = (node, device, agent) => ({ node, device, agent, engine: 'claude', status: 'online', kind: null, partnerId: `eeeeeeee-0000-4000-8000-0000000000${node === H ? 'aa' : node === W ? 'bb' : 'cc'}` })
// agoMs＝多久以前回報的（預設 1 分鐘前；設備樹停在舊值＝很久以前回報的）
const claudeReport = (failed, agoMs = 60 * 1000) => ({ loading: false, msg: '', asnOnline: true, reportedAt: new Date(NOW - agoMs).toISOString(), list: [{ vendor: 'claude', email: 'h@x.test', plan: 'pro', current: true, ...(failed ? { login_failed: true } : {}) }] })
const treeOf = (reports = {}, roster = null) => acctDeviceTree({
  friends: [fr(PHONE, '這支手機', NAME), fr(H, '家用機', 'H-政策'), fr(W, '工作機', 'W-政策')], nodeOrder: [PHONE, H, W], selfNode: PHONE, now: NOW,
  launchers: { [H]: { profiles: [{ id: 'claude' }] }, [W]: { profiles: [{ id: 'claude' }] } }, reports, roster,
})

// 後台帳號列表（asn_relay_acct_roster 的形狀）：每個帳號一筆，nodes[] 是目前還在回報它的各台電腦
const rnode = (node, failed) => ({ node, current: true, reported_at: '2026-12-06T11:59:00Z', login_failed: failed, login_incomplete: false, sub_state: 'unknown' })
const rentry = (vendor, account, nodes) => ({ vendor, account, plan: 'pro', windows: [], seen_at: '2026-12-06T11:59:00Z', seen_node: nodes[0]?.node ?? '', shared: false, nodes })
const rosterOf = (...accounts) => ({ now: '2026-12-06T12:00:00Z', accounts })
const hRoster = failed => rosterOf(rentry('claude', 'h@x.test', [rnode(H, failed)]))

// 跟 use-peers-settings.mjs 那一行同一個函式：設備樹與帳號列表一起看
const listed = async (msgs, tree, roster) => noticeGoRows(await logOf(msgs), { now: NOW, loginLost: node => claudeLoginLostEither(tree, roster, node) }).map(r => r.go.node)

test('起始狀態：剛開啟時設備樹裡沒有 H 的帳號回報＝不知道（這是舊通知卡住的原因）', () => {
  const tree = treeOf()
  assert.equal(claudeLoginLostOf(tree, H), undefined)
  assert.equal(claudeLoginLostOf(tree, W), undefined)
})

test('12-02 的舊登入失效通知：帳號列表說 H 的 Claude 帳號都沒失效 → 不列', async () => {
  const roster = rosterOf(rentry('claude', 'h@x.test', [rnode(H, false)]), rentry('claude', 'w@x.test', [rnode(W, true)]))
  assert.deepEqual(await listed([note(H, 'login', 4 * DAY)], treeOf({}, roster), roster), [], '已恢復不列')
  assert.deepEqual(await listed([note(H, 'waiting_login', 4 * DAY)], treeOf({}, roster), roster), [], 'waiting_login 同規則')
})

test('帳號列表說 H 有帳號仍失效（哪一個帳號都算）→ 照列', async () => {
  const one = hRoster(true)
  assert.deepEqual(await listed([note(H, 'login', 4 * DAY)], treeOf({}, one), one), [H])
  const two = rosterOf(rentry('claude', 'a@x.test', [rnode(H, false)]), rentry('claude', 'b@x.test', [rnode(H, true), rnode(W, false)]))
  assert.deepEqual(await listed([note(H, 'login', 4 * DAY)], treeOf({}, two), two), [H], '兩個帳號一好一壞：仍列')
})

test('帳號列表也沒有 H 的資料（沒有這台、列表讀不到、只有別家廠牌）→ 沒有資料就照列，不藏', async () => {
  const msgs = [note(H, 'login', 4 * DAY)]
  const cases = [
    ['列表裡沒有 H', rosterOf(rentry('claude', 'w@x.test', [rnode(W, false)]))],
    ['列表讀不到（null）', null],
    ['列表是空的', rosterOf()],
    ['列表回錯', { error: 'forbidden' }],
    ['H 只有別家廠牌的帳號', rosterOf(rentry('codex', 'h@x.test', [rnode(H, false)]))],
  ]
  for (const [why, roster] of cases) assert.deepEqual(await listed(msgs, treeOf({}, roster), roster), [H], why)
})

test('只對 H 說已恢復，不影響別台：W 仍失效的通知照列', async () => {
  const roster = rosterOf(rentry('claude', 'h@x.test', [rnode(H, false)]), rentry('claude', 'w@x.test', [rnode(W, true)]))
  assert.deepEqual(await listed([note(H, 'login', 4 * DAY), note(W, 'login', 4 * DAY)], treeOf({}, roster), roster), [W])
})

test('額度通知沒有現況欄位，不受帳號列表影響（照舊只看 24 小時）', async () => {
  const roster = hRoster(false)
  assert.deepEqual(await listed([note(H, 'quota', 3600 * 1000)], treeOf({}, roster), roster), [H])
  assert.deepEqual(await listed([note(H, 'quota', 2 * DAY)], treeOf({}, roster), roster), [])
})

test('兩個來源說法不同：任何一邊說失效就列（設備樹離開「設備與帳號」頁後會停在舊值，不能壓過帳號列表）', async () => {
  const msgs = [note(H, 'login', 4 * DAY)]
  // 設備樹是舊的正常（5 天前進過「設備與帳號」頁時回報的），之後 H 才失效並寄來通知，進通知分頁補讀的列表說失效 → 列
  const staleOk = treeOf({ [H]: claudeReport(false, 5 * DAY) }, hRoster(true))
  assert.equal(claudeLoginLostOf(staleOk, H), false, '前提：設備樹確實停在舊的「正常」')
  assert.deepEqual(await listed(msgs, staleOk, hRoster(true)), [H], '設備樹是舊的正常、列表說失效 → 列')
  // 設備樹說正常（新）＋列表說失效 → 也列（以前這一條是「不列」）
  const freshOk = treeOf({ [H]: claudeReport(false) }, hRoster(true))
  assert.equal(claudeLoginLostOf(freshOk, H), false)
  assert.deepEqual(await listed(msgs, freshOk, hRoster(true)), [H], '設備樹說正常、列表說失效 → 列')
  // 設備樹說失效＋列表說正常 → 列
  const badTree = treeOf({ [H]: claudeReport(true) }, hRoster(false))
  assert.equal(claudeLoginLostOf(badTree, H), true)
  assert.deepEqual(await listed(msgs, badTree, hRoster(false)), [H], '設備樹說失效、列表說正常 → 列')
  // 設備樹不知道＋列表說正常 → 不列
  assert.deepEqual(await listed(msgs, treeOf({}, hRoster(false)), hRoster(false)), [], '設備樹不知道、列表說正常 → 不列')
  // 設備樹說正常＋列表不知道（讀不到、或列表沒有這台）→ 不列
  const okTree = treeOf({ [H]: claudeReport(false) })
  assert.deepEqual(await listed(msgs, okTree, null), [], '設備樹說正常、列表讀不到（null）→ 不列')
  assert.deepEqual(await listed(msgs, okTree, rosterOf(rentry('claude', 'w@x.test', [rnode(W, true)]))), [], '設備樹說正常、列表沒有這台 → 不列')
  // 兩邊都不知道 → 列
  assert.deepEqual(await listed(msgs, treeOf(), null), [H], '兩邊都不知道 → 列')
  assert.deepEqual(await listed(msgs, treeOf(), rosterOf(rentry('claude', 'w@x.test', [rnode(W, false)]))), [H], '設備樹不知道、列表沒有這台 → 列')
})

test('claudeLoginLostEither：兩個來源 3×3 全部組合（true＝失效、false＝已恢復、undefined＝不知道）', () => {
  const dev = accounts => (accounts ? [{ key: H, vendors: [{ key: 'claude', reported: true, accounts }] }] : [])
  const tree = { true: dev([{ email: 'h@x.test', loginFailed: true }]), false: dev([{ email: 'h@x.test' }]), unknown: dev(null) }
  const roster = { true: hRoster(true), false: hRoster(false), unknown: null }
  // 前提：九個輸入各自單獨問的答案
  assert.deepEqual(['true', 'false', 'unknown'].map(k => claudeLoginLostOf(tree[k], H)), [true, false, undefined])
  assert.deepEqual(['true', 'false', 'unknown'].map(k => claudeLoginLostFromRoster(roster[k], H)), [true, false, undefined])
  // 規則：任何一邊 true → true；否則任何一邊 false → false；兩邊都不知道 → undefined
  const expected = {
    'true|true': true, 'true|false': true, 'true|unknown': true,
    'false|true': true, 'false|false': false, 'false|unknown': false,
    'unknown|true': true, 'unknown|false': false, 'unknown|unknown': undefined,
  }
  for (const [pair, want] of Object.entries(expected)) {
    const [t, r] = pair.split('|')
    assert.equal(claudeLoginLostEither(tree[t], roster[r], H), want, `設備樹 ${t}／列表 ${r}`)
  }
  // 輸入壞掉不會當掉：都當不知道
  assert.equal(claudeLoginLostEither(null, undefined, H), undefined)
  assert.equal(claudeLoginLostEither(tree.false, { error: 'forbidden' }, H), false)
  assert.equal(claudeLoginLostEither(tree.true, hRoster(true), ''), undefined, '節點是空字串：兩邊都找不到那台，不知道')
})

test('claudeLoginLostFromRoster：沒有這台→不知道、全正常→false、有失效→true、別家廠牌不算、列表不能用→不知道', () => {
  const R = (...a) => rosterOf(...a)
  // 沒有這台
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'w@x.test', [rnode(W, true)])), H), undefined)
  // 這台的 Claude 帳號都沒失效
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [rnode(H, false)])), H), false)
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'a@x.test', [rnode(H, false)]), rentry('claude', 'b@x.test', [rnode(H, false), rnode(W, true)])), H), false)
  // 有一個失效
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [rnode(H, true)])), H), true)
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'a@x.test', [rnode(H, false)]), rentry('claude', 'b@x.test', [rnode(H, true)])), H), true)
  // 別家廠牌的失效旗標不算；沒有 Claude 帳號就不知道
  assert.equal(claudeLoginLostFromRoster(R(rentry('codex', 'h@x.test', [rnode(H, true)])), H), undefined)
  assert.equal(claudeLoginLostFromRoster(R(rentry('codex', 'h@x.test', [rnode(H, true)]), rentry('claude', 'h@x.test', [rnode(H, false)])), H), false)
  assert.equal(claudeLoginLostFromRoster(R(rentry('Claude', 'h@x.test', [rnode(H, true)])), H), true, '廠牌不分大小寫（同 rosterView）')
  // 旗標只有明確 true 才算失效
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [{ node: H, current: true }])), H), false)
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [{ node: H, login_failed: 'true' }])), H), false)
  // 列表不能用、節點空、nodes 缺
  for (const bad of [null, undefined, {}, { accounts: 'x' }, { error: 'forbidden', accounts: [rentry('claude', 'h@x.test', [rnode(H, true)])] }, R(), R(null, 3, 'x')]) assert.equal(claudeLoginLostFromRoster(bad, H), undefined)
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [rnode(H, true)])), ''), undefined)
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [rnode(H, true)])), undefined), undefined)
  assert.equal(claudeLoginLostFromRoster(R({ vendor: 'claude', account: 'h@x.test' }), H), undefined, 'nodes 欄位缺')
  assert.equal(claudeLoginLostFromRoster(R(rentry('claude', 'h@x.test', [null, rnode(W, true)])), H), undefined, 'nodes 裡有壞項不會當掉')
})

test('接線：通知去處列的現況一律問 claudeLoginLostEither（設備樹＋帳號列表）；帳號列表經 bindLate 交給這一段（m.js）；進通知分頁補讀一次', () => {
  const page = jsSource('ui/parts/notice-page.mjs')
  assert.match(page, /loginLost: node => claudeLoginLostEither\(devices\.value, roster\.value, node\)/)
  assert.match(page, /import \{[^}]*claudeLoginLostEither[^}]*\} from '\.\.\/lib\/account\/account-roster\.mjs'/)
  assert.doesNotMatch(page, /claudeLoginLostOf|claudeLoginLostFromRoster/, '呼叫端不再自己組合兩個來源')
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /devices: deviceTree, roster: computed\(\(\) => \(accounts\.state\.rosterLive \? accounts\.state\.roster : null\)\)/, 'list.js 把設備樹與這次開啟後向後台讀成功的帳號列表交出去（快取不算）')
  assert.match(page, /watch\(shown, v => \{ if \(!v\) return; void refreshRoster\(\); void refreshReplace\?\.\(\); read\(\) \}, \{ immediate: true \}\)/, '進通知分頁補讀帳號列表')
  assert.match(list, /refreshRoster: \(\) => accounts\.refreshRoster\(\)/)
  assert.match(list, /reports: authPending\.mark\(accounts\.state\.reports\), roster: accounts\.state\.roster,/, '設備樹那邊也傳 roster（treeOf 與它一致）')
})

test('帳號列表讀不到沿用上一次，讀成功才標已更新；讀取丟例外也不會卡住', async () => {
  const { createAccountsUi } = await import('../../ui/lib/account/claude-accounts.mjs')
  let answer = async () => { throw new Error('連不上') }
  const { state, refreshRoster } = createAccountsUi({ api: { roster: () => answer() }, reactive: x => x, local: false, log: () => {} })
  assert.equal(await refreshRoster(), false)
  assert.equal(state.rosterLive, false)
  const good = { accounts: [] }
  answer = async () => good
  assert.equal(await refreshRoster(), true)
  assert.deepEqual([state.rosterLive, state.roster], [true, good])
  answer = async () => ({ error: 'internal' })
  assert.equal(await refreshRoster(), false)
  assert.deepEqual([state.rosterLive, state.roster], [true, good])
})
