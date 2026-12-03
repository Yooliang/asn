// 帳號列表第一批（#374，畫面）：後台 acct_roster 的列表 → 畫面資料；設備卡與切換選單改看列表、讀不到退回舊顯示；
// 「我的帳號」區；手機切換選單用同一份；讀取時機的接線守門。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString as ssrRender } from 'vue/server-renderer'
// 共用元件的插槽會在輸出裡留下片段標記（<!--[-->、<!--]-->），比對畫面文字前先拿掉
const renderToString = async app => (await ssrRender(app)).replace(/<!--\[-->|<!--\]-->/g, '')
import {
  ROSTER_TEXT, FIVE_ONLY_WEEKLY_TEXT, ROSTER_POLL_MS, DEVICE_MAX, fetchRoster, nodeLabelOf, rosterLookup, rosterOk, rosterQuota, rosterQuotaFor, rosterView, shortDevice, windowLabel,
} from '../ui/lib/account-roster.mjs'
import { buildDeviceTree } from '../ui/lib/device-tree.mjs'
import { dialogView } from '../ui/lib/device-acct-dialog.mjs'
import { acctDeviceTree, acctRosterView, acctSheetView } from '../ui/lib/mobile-acct.mjs'
import { SettingsPanel } from '../ui/lib/settings-panel.mjs'
import { createAccountsUi } from '../ui/lib/claude-accounts.mjs'
import { ROSTER_SAMPLE, SCENARIOS, tableFor } from '../scripts/smoke-lib.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-10-29T12:00:00Z')
const H = 3600_000, D = 24 * H
const iso = ms => new Date(ms).toISOString()
const W = 'bbbbbbbb-0000-4000-8000-000000000002', S = 'aaaaaaaa-0000-4000-8000-000000000001'
const labels = { [W]: '工作機', [S]: '家用機' }
const nodeLabel = n => labels[n] ?? '未命名設備'
const win = (name, left, readAgo, o = {}) => ({ name, left_pct: left, resets_at: null, read_at: iso(NOW - readAgo), read_node: W, ...o })
const entry = (o = {}) => ({ vendor: 'claude', account: 'a@x.test', plan: 'max', windows: [win('five_hour', 40, 20 * 60_000), win('weekly', 72, 3 * H)], seen_at: iso(NOW - H), seen_node: W, nodes: [{ node: W, current: true, reported_at: iso(NOW - H) }], ...o })
const roster = accounts => ({ now: iso(NOW), accounts })
const len = s => Array.from(String(s)).length
// 畫面上的字（不含使用者自己的 email、方案）每一句都在 20 字內
const assertShort = q => { for (const s of [q.text, q.meta, q.resetText, ...(q.parts ?? [])].filter(Boolean)) assert.ok(len(s) <= 20, `超過 20 字：${s}（${len(s)}）`) }

// ---------- 轉換 ----------
test('額度窗名稱：5 小時、每週；Codex 其他長度換成好懂的名字', () => {
  assert.equal(windowLabel('five_hour'), '5 小時')
  assert.equal(windowLabel('weekly'), '每週')
  assert.equal(windowLabel('w300'), '5 小時')
  assert.equal(windowLabel('w10080'), '每週')
  assert.equal(windowLabel('w1440'), '每天')
  assert.equal(windowLabel('w43200'), '30 天')
  assert.equal(windowLabel('w60'), '1 小時')
  assert.equal(windowLabel('w90'), '90 分鐘')
  assert.equal(windowLabel('zzz'), '額度')
  assert.equal(windowLabel(undefined), '額度')
})

test('設備名截到 8 字；空的寫「未命名設備」', () => {
  assert.equal(DEVICE_MAX, 8)
  assert.equal(shortDevice('工作機'), '工作機')
  assert.equal(shortDevice('一二三四五六七八九十'), '一二三四五六七八')
  assert.equal(shortDevice('abcdefghijk'), 'abcdefgh')
  assert.equal(shortDevice(''), '電腦', '沒名字也沒代號：只寫種類，不再寫「未命名設備」')
  assert.equal(shortDevice('  ', 8, 'node-old-pc-X7K2'), '電腦（X7K2）', '沒名字：辨認線索和通知同一個寫法')
  for (const out of [shortDevice(''), shortDevice(null, 8, 'abc-Q9Z8')]) assert.ok(!out.includes('未命名設備'), out)
})

test('有數字：每窗一句「5 小時剩 40%・3 小時前」，一行版時間寫「3 小時前・工作機」', () => {
  const q = rosterQuota(entry(), { nodeLabel, now: NOW })
  assert.equal(q.known, true)
  assert.deepEqual(q.parts, ['5 小時剩 40%・20 分鐘前', '每週剩 72%・3 小時前'])
  assert.equal(q.text, '5 小時剩 40%、每週剩 72%')
  assert.equal(q.meta, '3 小時前・工作機')
  assert.equal(q.listMeta, '工作機', '「我的帳號」區括號只寫哪台讀的')
  assert.equal(q.stale, false)
  assert.equal(q.exhausted, false)
  assert.equal(q.gone, false)
  assertShort(q)
})

test('每窗各自標自己的讀取時間；一行版標較舊的那窗（舊數字不能看起來像新的，#527 審查）', () => {
  const e = entry({ windows: [win('five_hour', 40, 2 * D, { read_node: 'long' }), win('weekly', 50, 10 * 60_000, { read_node: S })] })
  const q = rosterQuota(e, { nodeLabel: n => (n === 'long' ? '擁有者的超級無敵大電腦' : nodeLabel(n)), now: NOW })
  assert.deepEqual(q.parts, ['5 小時剩 40%・2 天前', '每週剩 50%・10 分鐘前'])
  assert.equal(q.text, '5 小時剩 40%、每週剩 50%')
  assert.equal(q.meta, '2 天前・擁有者的超級無敵', '兩窗時間不同：標較舊的那個與那台')
  assert.equal(q.stale, true, '較舊的那窗超過時限就標舊')
  assert.equal(q.listMeta, '擁有者的超級無敵、家用機', '兩台讀的都列')
  assertShort(q)
})

test('重置時間已經過了的窗：不列進一行；「我的帳號」區寫「已重置，待更新」（#527 審查）', () => {
  const e = entry({ windows: [win('five_hour', 3, 30 * 60_000, { resets_at: iso(NOW - 10 * 60_000) }), win('weekly', 60, 2 * H, { resets_at: iso(NOW + 3 * D) })] })
  const q = rosterQuota(e, { nodeLabel, now: NOW })
  assert.equal(q.text, '每週剩 60%', '已重置的 5 小時那窗不列')
  assert.equal(q.meta, '2 小時前・工作機', '時間跟著一行裡剩下的那窗')
  assert.deepEqual(q.parts, ['5 小時已重置，待更新', '每週剩 60%・2 小時前'])
  assert.equal(q.known, true)
  assertShort(q)
  // 兩窗都過了：一行寫「已重置，待更新」，不列舊數字
  const both = rosterQuota(entry({ windows: [win('five_hour', 3, H, { resets_at: iso(NOW - 1000) }), win('weekly', 60, 3 * H, { resets_at: iso(NOW - H) })] }), { nodeLabel, now: NOW })
  assert.equal(both.text, '已重置，待更新')
  assert.equal(both.known, false)
  assert.equal(both.stale, true)
  assert.ok(!/\d+%/.test(both.text + both.parts.join('')), '不出現舊的百分比')
  assertShort(both)
  // 重置時間剛好等於現在＝已過
  const edge = rosterQuota(entry({ windows: [win('five_hour', 3, H, { resets_at: iso(NOW) })] }), { nodeLabel, now: NOW })
  assert.equal(edge.text, '已重置，待更新')
})

test('不再回報的帳號（nodes 空）：標「N 天前讀的」', () => {
  const q = rosterQuota(entry({ nodes: [], windows: [win('five_hour', 40, 3 * D), win('weekly', 72, 3 * D)] }), { nodeLabel, now: NOW })
  assert.equal(q.meta, '3 天前讀的・工作機')
  assert.equal(q.gone, true)
  assert.equal(q.stale, true)
  assertShort(q)
  const longest = rosterQuota(entry({ nodes: [], windows: [win('five_hour', 1, 29 * D)] }), { nodeLabel: () => '一二三四五六七八九十', now: NOW })
  assert.equal(longest.meta, '29 天前讀的・一二三四五六七八')
  assertShort(longest)
})

test('沒數字：寫「額度讀不到」；Codex 寫「開 Codex 後才讀得到」；Grok 沒數字也一樣', () => {
  const c = rosterQuota(entry({ windows: [] }), { nodeLabel, now: NOW })
  assert.equal(c.known, false)
  assert.equal(c.text, ROSTER_TEXT.noQuota)
  assert.equal(c.meta, '1 小時前・工作機', '沒數字也寫最後是哪台、多久前回報的')
  const x = rosterQuota(entry({ vendor: 'codex', windows: [] }), { nodeLabel, now: NOW })
  assert.equal(x.text, '開 Codex 後才讀得到')
  const g = rosterQuota(entry({ vendor: 'grok', windows: [] }), { nodeLabel, now: NOW })
  assert.equal(g.text, '額度讀不到')
  assert.equal(g.known, false)
  for (const q of [c, x, g]) { assertShort(q); assert.ok(q.text.trim(), '不留空白') }
})

test('壞掉的窗略過，不編數字；全壞就當沒數字', () => {
  const q = rosterQuota(entry({ windows: [{ name: 'five_hour', left_pct: 'x', read_at: iso(NOW) }, { name: 'weekly', left_pct: 120, read_at: iso(NOW) }, { name: 'weekly', left_pct: 5 }] }), { nodeLabel, now: NOW })
  assert.equal(q.known, false)
  assert.equal(q.text, '額度讀不到')
  assert.equal(rosterQuota(null, { now: NOW }).text, '額度讀不到')
})

test('用完而且還沒重置：標用完，寫哪一窗約幾小時後重置', () => {
  const q = rosterQuota(entry({ windows: [win('five_hour', 0, H, { resets_at: iso(NOW + 3 * H) }), win('weekly', 50, H)] }), { nodeLabel, now: NOW })
  assert.equal(q.exhausted, true)
  assert.equal(q.resetText, '5 小時額度約 3 小時後重置')
  assertShort(q)
  const past = rosterQuota(entry({ windows: [win('five_hour', 0, H, { resets_at: iso(NOW - H) })] }), { nodeLabel, now: NOW })
  assert.equal(past.exhausted, false)
  assert.equal(past.resetText, '')
})

test('Codex 的窗照 5 小時、每週、其他由短到長排', () => {
  const q = rosterQuota(entry({ vendor: 'codex', windows: [win('w43200', 9, H), win('weekly', 80, H), win('five_hour', 60, H)] }), { nodeLabel, now: NOW })
  assert.deepEqual(q.parts, ['5 小時剩 60%・1 小時前', '每週剩 80%・1 小時前', '30 天剩 9%・1 小時前'])
  for (const p of q.parts) assert.ok(len(p) <= 20)
})

test('接成一行的字（設備卡、切換對話框）：後台給 4 個窗也只放 5 小時、每週兩窗，≤20 字；逐窗的 parts 照列', () => {
  const e = entry({ vendor: 'codex', windows: [win('w43200', 100, H), win('w1440', 100, H), win('weekly', 100, H), win('five_hour', 100, H)] })
  const q = rosterQuota(e, { nodeLabel, now: NOW })
  assert.equal(q.text, '5 小時剩 100%、每週剩 100%')
  assert.ok(len(q.text) <= 20, `${q.text}（${len(q.text)}）`)
  assert.equal(q.parts.length, 4, '「我的帳號」區照樣逐窗列出')
  // 設備卡與切換對話框用的就是這一行
  const r = roster([e])
  const t = buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports: { [W]: { ...reports[W] } }, self, now: NOW, roster: r })
  assert.equal(t.find(d => d.key === W).vendors.find(v => v.key === 'codex').accounts[0].quota.text, q.text)
  const dv = dialogView({ ...remote, list: [{ vendor: 'codex', email: 'a@x.test', plan: '', current: true }] }, '', NOW, { quotaOf: x => rosterQuotaFor(r, 'codex', x, { nodeLabel, now: NOW }) })
  assert.equal(dv.rows[0].quotaText, q.text)
  // 只有其他長度的窗（目前不會發生）：放最短的一窗，不留空白
  assert.equal(rosterQuota(entry({ windows: [win('w43200', 9, H), win('w1440', 50, H)] }), { nodeLabel, now: NOW }).text, '每天剩 50%')
})

test('不改輸入：轉換前後的列表一模一樣', () => {
  const r = roster([entry(), entry({ vendor: 'codex', windows: [] })])
  const before = JSON.stringify(r)
  rosterView(r, { nodeLabel, now: NOW }); rosterQuota(r.accounts[0], { nodeLabel, now: NOW }); rosterLookup(r)('claude', 'a@x.test')
  assert.equal(JSON.stringify(r), before)
})

test('列表能不能用：沒有 accounts、帶 error、null 都不能用', () => {
  assert.equal(rosterOk(roster([])), true)
  for (const bad of [null, undefined, {}, { error: 'forbidden' }, { accounts: 'x' }, 'x']) assert.equal(rosterOk(bad), false)
  assert.equal(rosterView({ error: 'forbidden' }), null)
  assert.equal(rosterLookup(null)('claude', 'a@x.test'), null)
  assert.equal(rosterQuotaFor(null, 'claude', 'a@x.test'), undefined)
})

test('查帳號：廠牌＋帳號對，email 不分大小寫；廠牌不同查不到', () => {
  const look = rosterLookup(roster([entry()]))
  assert.equal(look('claude', 'A@X.test')?.account, 'a@x.test')
  assert.equal(look('codex', 'a@x.test'), null)
})

test('「我的帳號」：按廠牌分組（Claude、Codex、Grok），每個帳號有剩幾 %、多久前、哪台；使用中看 nodes', () => {
  const v = rosterView(roster([
    entry({ vendor: 'grok', account: 'g@x.test', windows: [] }),
    entry({ vendor: 'codex', account: 'c@x.test', windows: [], nodes: [] }),
    entry({ account: 'b@x.test', nodes: [{ node: S, current: false }] }),
    entry(),
  ]), { nodeLabel, now: NOW })
  assert.equal(v.title, '我的帳號')
  assert.equal(v.empty, '')
  assert.deepEqual(v.vendors.map(x => x.key), ['claude', 'codex', 'grok'])
  assert.deepEqual(v.vendors[0].accounts.map(a => [a.account, a.current]), [['a@x.test', true], ['b@x.test', false]])
  assert.equal(v.vendors[0].accounts[0].quota.text, '5 小時剩 40%、每週剩 72%')
  assert.equal(v.vendors[1].accounts[0].quota.text, '開 Codex 後才讀得到')
  assert.equal(v.vendors[2].accounts[0].quota.text, '額度讀不到')
  for (const g of v.vendors) for (const a of g.accounts) assertShort(a.quota)
  assert.equal(rosterView(roster([]), { now: NOW }).empty, '還沒有帳號回報')
  for (const s of Object.values(ROSTER_TEXT)) assert.ok(len(s) <= 20)
})

test('設備名稱對照：名單的 device 欄；對不到寫辨認線索（#1829）', () => {
  const f = nodeLabelOf([{ node: W, device: '工作機' }, { node: W, device: '別名' }], { nodeNames: null })
  assert.equal(f(W), '工作機')
  assert.equal(f(S), '電腦（0001）', '本機沒名字也寫辨認線索，「這台電腦」只當小標籤（#1803）')
  assert.equal(f('zzz'), '電腦（ZZZ）')
})

test('讀列表：成功回列表；404／forbidden／格式不對都回 null，只記 console', async () => {
  const logs = []
  const log = (...a) => logs.push(a.join(' '))
  assert.deepEqual(await fetchRoster(async () => roster([]), log), roster([]))
  assert.equal(await fetchRoster(async () => { throw 'acct_roster HTTP 404 not_found' }, log), null)
  assert.equal(await fetchRoster(async () => { throw new Error('acct_roster HTTP 403 forbidden') }, log), null)
  assert.equal(await fetchRoster(async () => ({ error: 'forbidden' }), log), null)
  assert.equal(logs.length, 3)
  assert.equal(ROSTER_POLL_MS, 5 * 60_000, '跟現有 5 分鐘的節奏一致')
})

test('讀列表：讀成功過一次，之後讀失敗（錯誤、forbidden、格式不對）都沿用上一次的；從沒成功過才回 null', async () => {
  const log = () => {}
  const prev = roster([entry()])
  for (const fail of [async () => { throw 'acct_roster HTTP 500 internal' }, async () => ({ error: 'forbidden' }), async () => ({ accounts: 'x' })]) {
    assert.equal(await fetchRoster(fail, log, prev), prev)
    assert.equal(await fetchRoster(fail, log, null), null)
    assert.equal(await fetchRoster(fail, log, { error: 'forbidden' }), null, '上一次本來就不能用的不算')
  }
  const next = roster([])
  assert.equal(await fetchRoster(async () => next, log, prev), next, '讀成功就換新的')
})

// ---------- 設備卡：有列表用列表、沒有退回舊顯示 ----------
const friends = [{ node: S, device: '家用機', engine: 'claude', kind: 'pc', status: 'online', id: `${S}/c` }, { node: W, device: '工作機', engine: 'claude', kind: 'pc', status: 'online', id: `${W}/c` }]
const reports = { [W]: { error: '', asnOnline: true, reportedAt: iso(NOW - H), accounts: [
  { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true, five_hour_pct: 99, weekly_pct: 99, at: iso(NOW - 5 * H) },
  { vendor: 'claude', email: 'z@x.test', plan: 'pro', current: false, five_hour_pct: 10, at: iso(NOW - H) },
  { vendor: 'codex', email: 'a@x.test', plan: 'plus', current: true },
] } }
const self = { claude: [{ email: 'a@x.test', plan: 'max', current: true, five_hour_pct: 11, weekly_pct: 22, at: iso(NOW - 60_000) }] }

test('設備卡：別台設備的帳號額度只看列表（廠牌＋帳號對），列表裡沒有的寫「額度讀不到」，不再退回那台回報的舊數字（#1883）', () => {
  const t = buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, asn: { [W]: [{}] }, reports, self, now: NOW,
    roster: roster([entry(), entry({ vendor: 'codex', windows: [] })]) })
  const w = t.find(d => d.key === W)
  const claude = w.vendors.find(v => v.key === 'claude').accounts
  assert.equal(claude.find(a => a.email === 'a@x.test').quota.text, '5 小時剩 40%、每週剩 72%', '用列表，不用那台回報的 99%')
  assert.equal(claude.find(a => a.email === 'a@x.test').quota.meta, '3 小時前・工作機')
  assert.equal(claude.find(a => a.email === 'z@x.test').quota.text, '額度讀不到', '列表沒有就照實寫，不退回那台回報的 10%')
  assert.equal(w.vendors.find(v => v.key === 'codex').accounts[0].quota.text, '開 Codex 後才讀得到')
})

test('設備卡：本機這台目前登入的帳號用本機剛查到的（claude_quota_state），不看列表的數字', () => {
  const claudeState = { email: 'a@x.test', status: 'ok', read_at: iso(NOW - 60_000), windows: [{ name: 'five_hour', left_pct: 11, resets_at: iso(NOW + 2 * H), read_at: iso(NOW - 60_000) }, { name: 'weekly', left_pct: 22, resets_at: iso(NOW + 3 * D), read_at: iso(NOW - 60_000) }] }
  const t = buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports, self, now: NOW, roster: roster([entry()]), claudeState })
  assert.equal(t.find(d => d.self).vendors.find(v => v.key === 'claude').accounts[0].quota.text, '5 小時剩 11%、每週剩 22%')
})

test('設備卡：後台讀不到（null／壞的）時別台的 Claude 帳號寫「額度讀不到」，三種讀不到都一樣', () => {
  const base = buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports, self, now: NOW })
  for (const r of [null, { error: 'forbidden' }, {}]) assert.deepEqual(buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports, self, now: NOW, roster: r }), base)
  assert.equal(base.find(d => d.key === W).vendors.find(v => v.key === 'claude').accounts[0].quota.text, '額度讀不到')
})

// ---------- 切換選單 ----------
const remote = { loading: false, busy: false, asnOnline: true, reportedAt: iso(NOW - H), msg: '', list: [{ vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }, { vendor: 'claude', email: 'z@x.test', plan: '', current: false }] }

test('電腦切換對話框：每個帳號帶列表的額度；列表沒有就不寫額度', () => {
  const r = roster([entry()])
  const v = dialogView(remote, 'z@x.test', NOW, { quotaOf: e => rosterQuotaFor(r, 'claude', e, { nodeLabel, now: NOW }) })
  assert.equal(v.rows[0].quotaText, '5 小時剩 40%、每週剩 72%')
  assert.equal(v.rows[0].quotaMeta, '3 小時前・工作機')
  assert.equal(v.rows[1].quotaText, '')
  assert.equal(dialogView(remote, '', NOW).rows[0].quotaText, '', '沒給列表＝舊顯示')
})

test('手機切換選單（acctSheetView）用同一份列表；沒有列表照舊', () => {
  const r = roster([entry()])
  const v = acctSheetView(remote, 'z@x.test', NOW, { roster: r, friends, selfNode: 'phone' })
  assert.equal(v.rows[0].quotaText, '5 小時剩 40%、每週剩 72%')
  assert.equal(v.rows[0].quotaMeta, '3 小時前・工作機')
  assert.equal(v.pickEmail, 'z@x.test')
  const plain = acctSheetView(remote, 'z@x.test', NOW)
  assert.equal(plain.rows[0].quotaText, '')
  assert.equal(plain.canPick, v.canPick)
})

test('手機設備卡與「我的帳號」：跟電腦版同一套轉換', () => {
  const r = roster([entry()])
  const rep = { [W]: { loading: false, asnOnline: true, reportedAt: iso(NOW - H), msg: '', list: reports[W].accounts } }
  const t = acctDeviceTree({ friends, nodeOrder: [S, W], selfNode: 'phone', reports: rep, roster: r, now: NOW })
  assert.equal(t.find(d => d.key === W).vendors.find(v => v.key === 'claude').accounts.find(a => a.email === 'a@x.test').quota.text, '5 小時剩 40%、每週剩 72%')
  assert.deepEqual(acctRosterView(r, { friends, selfNode: 'phone', now: NOW }), rosterView(r, { nodeLabel: nodeLabelOf(friends), now: NOW }))
  assert.equal(acctRosterView(null), null)
})

// ---------- 畫面 ----------
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, autoNote: '', mod: '', remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const render = async st => {
  globalThis.Vue = Vue
  return renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'accounts', meAv: '' }) }))
}

test('「我的帳號」卡片的資料：時間放帳號後面（只寫時間），讀這筆額度的那台另外給（readNodes）；舊欄位照留給手機', () => {
  const fresh = rosterQuota(entry(), { nodeLabel, now: NOW })
  assert.equal(fresh.ageLabel, '3 小時前')
  assert.deepEqual(fresh.readNodes, [W])
  assert.equal(fresh.meta, '3 小時前・工作機', '手機與設備卡還在用 meta')
  const old = rosterQuota(entry({ windows: [win('five_hour', 40, 11 * H), win('weekly', 72, 11 * H)] }), { nodeLabel, now: NOW })
  assert.equal(old.ageLabel, '11 小時前', '#2111 只寫時間')
  assert.equal(old.stale, true)
  assert.ok(!('oldText' in old))
  // 兩窗是不同台讀的：兩台都標；同一台只列一次
  const two = rosterQuota(entry({ windows: [win('five_hour', 40, H, { read_node: S }), win('weekly', 72, 2 * H)] }), { nodeLabel, now: NOW })
  assert.deepEqual([...two.readNodes].sort(), [S, W].sort())
  // 不再回報的帳號：跟其他帳號寫法一致「3 天前」（不加「讀的」），資料超過 6 小時一樣加「較舊」；舊欄位 meta 還是「3 天前讀的」給手機用
  const gone = rosterQuota(entry({ nodes: [], windows: [win('weekly', 72, 3 * D)] }), { nodeLabel, now: NOW })
  assert.equal(gone.ageLabel, '3 天前')
  assert.match(gone.meta, /^3 天前讀的/)
  // 沒有額度窗（Codex 還沒開）：時間用最後一次回報，哪台用 seen_node；說明文字照留
  const codex = rosterQuota(entry({ vendor: 'codex', windows: [] }), { nodeLabel, now: NOW })
  assert.equal(codex.text, '開 Codex 後才讀得到')
  assert.equal(codex.ageLabel, '1 小時前')
  assert.deepEqual(codex.readNodes, [W])
  // 這一行要放的窗都已重置：時間照寫，不加「較舊」
  const reset = rosterQuota(entry({ windows: [win('five_hour', 3, H, { resets_at: iso(NOW - H) }), win('weekly', 60, 2 * H, { resets_at: iso(NOW - H) })] }), { nodeLabel, now: NOW })
  assert.ok(!reset.ageLabel.includes('較舊'))
  // 畫面上的字不能出現內部代號
  for (const q of [fresh, old, two, codex]) assert.doesNotMatch(q.ageLabel, /read_node|seen_node|node|uuid|undefined/i)
})

test('「我的帳號」卡片：帳號後面寫（時間）、沒有（時間・哪台）；讀的那台設備名左邊有藍線', async () => {
  const my = rosterView(roster([
    entry(),
    entry({ account: 'old@x.test', windows: [win('five_hour', 40, 11 * H), win('weekly', 72, 11 * H)], nodes: [{ node: W, current: false, reported_at: iso(NOW - H) }, { node: S, current: false, reported_at: iso(NOW - H) }] }),
    entry({ vendor: 'codex', account: 'c@x.test', windows: [] }),
  ]), { nodeLabel, now: NOW })
  const cl = (self, key) => ({ key, label: labels[key], self, kind: '電腦', hidden: false, removed: false, vendors: [{ key: 'claude', accounts: [{ email: 'a@x.test', current: false }, { email: 'old@x.test', current: false }], switchable: !self, switchHint: '' }] })
  const html = await render({ devices: [cl(false, W), cl(true, S)], accounts: ACCT, myAccounts: my })
  assert.ok(/<span class="dv-mail">a@x\.test<\/span><span class="dv-age">3 小時前<\/span>/.test(html), '時間在帳號後面')
  assert.ok(html.includes('11 小時前'), '#2111 舊資料只寫時間')
  assert.ok(!html.includes('較舊') && !html.includes('開新視窗就會更新'))
  assert.ok(html.includes('c@x.test') && html.includes('1 小時前') && html.includes('開 Codex 後才讀得到'), '說明文字照留，時間在帳號後面')
  assert.ok(!/（\d+ (小時|分鐘|天)前・/.test(html) && !html.includes('資料較舊'), '舊的「（時間・哪台）」與「資料較舊」標籤都不見了')
  // 讀的那台（W）的設備名後面有「額度回報」小標籤（和 Max 同一類 dv-plan）；另一台（S，old@ 的卡片上）沒有（#2243）
  const oldCard = html.slice(html.indexOf('old@x.test'), html.indexOf('c@x.test'))
  assert.match(oldCard, /<span class="dv-devn">工作機<span class="dv-plan dv-devread">額度回報<\/span><\/span>/)
  assert.match(oldCard, /<span class="dv-devn">家用機(?:<!---->)?<\/span>/, '沒讀的那台沒有標籤')
  assert.equal((oldCard.match(/dv-devread/g) || []).length, 1, '只有讀的那一台有標籤')
  assert.ok(!oldCard.includes('dv-devrow read') && !oldCard.includes('dv-devself'), '舊的藍線與「這台」小字都不見了')
  // 按鈕本身的 class 不變（其他頁的測試與樣式靠它）
  assert.ok(!oldCard.includes('dv-devbtn read'))
})

test('設備列的「額度回報」小標籤：電腦與手機同一份常數與規則，藍線樣式已移除（#2243）', () => {
  const css = read('ui/style.css')
  assert.ok(!/dv-devrow\.read|dv-devself/.test(css), '藍線與「這台」的樣式已移除')
  const panel = read('ui/lib/settings-panel.mjs')
  assert.ok(panel.includes(`v-if="(a.quota.readNodes || []).includes(b.node)">{{ DEVICE_ROW_TEXT.read }}`))
  assert.ok(!panel.includes('DEVICE_ROW_TEXT.self'))
  assert.ok(read('ui/m.html').includes(`v-if="(a.quota.readNodes || []).includes(b.node)">{{ DEVICE_ROW_TEXT.read }}`), '手機同一份規則')
  assert.ok(!read('ui/m.html').includes('DEVICE_ROW_TEXT.self'))
  assert.ok(!panel.includes('<span v-if="a.quota.meta">（{{ a.quota.meta }}）</span>\n                    </span>\n                    <!-- 設備按鈕'), '「我的帳號」卡片的額度行後面不再接 meta')
  assert.ok(read('ui/m.html').includes('{{ a.quota.meta }}'), '手機版的樣板與樣式是分開的，沒有跟著改')
})

test('電腦設定頁：「帳號」頁有「我的帳號」，按廠牌列出帳號與額度；沒有列表寫提示', async () => {
  const my = rosterView(roster([entry(), entry({ vendor: 'codex', windows: [] })]), { nodeLabel, now: NOW })
  const html = await render({ devices: [], accounts: ACCT, myAccounts: my })
  assert.match(html, /<section class="dv-my"[^>]*aria-label="我的帳號"/)
  assert.ok(html.includes('data-vendor="claude"') && html.includes('data-vendor="codex"'))
  // #374：改成兩條額度條（5 小時、每週），各自寫重置時間；時間改放在帳號後面的括號，哪台讀的標在設備按鈕上（見下一條測試）
  assert.ok(html.includes('剩 40%') && html.includes('剩 72%') && html.includes('3 小時前'))
  assert.ok(!html.includes('3 小時前・工作機'), '額度那一行後面不再有「（時間・哪台）」')
  assert.match(html, /role="progressbar"/)
  assert.ok(html.includes('開 Codex 後才讀得到'))
  assert.ok(html.includes('使用中'))
  const none = await render({ devices: [], accounts: ACCT, myAccounts: null })
  assert.ok(!none.includes('dv-my'))
  assert.ok(none.includes('現在讀不到帳號列表'), '沒有列表時寫提示，不是一整頁空白')
  // 已重置的窗不列額度條、不出現舊百分比，也不下「可能已恢復」之類的結論（#527 審查、#374）
  const past = rosterView(roster([entry({ windows: [win('five_hour', 3, H, { resets_at: iso(NOW - H) }), win('weekly', 60, 2 * D)] })]), { nodeLabel, now: NOW })
  const h2 = await render({ devices: [], accounts: ACCT, myAccounts: past })
  assert.ok(!h2.includes('可能已恢復') && h2.includes('剩 60%') && !h2.includes('剩 3%'))
  assert.ok(read('ui/m.html').includes('{{ a.quota.meta }}'))
})

test('電腦設定頁：「我的帳號」只在「帳號」頁，「設備」頁沒有；設備列表只在「設備」頁', async () => {
  const my = rosterView(roster([entry()]), { nodeLabel, now: NOW })
  const devices = [{ key: W, label: '工作機', self: false, kind: '電腦', online: true, onlineText: '在線', reportedText: '', empty: '', vendors: [] }]
  const acctPage = await render({ devices, accounts: ACCT, myAccounts: my })
  assert.ok(acctPage.includes('class="dv-my"') && !acctPage.includes('class="dv-list"'))
  globalThis.Vue = Vue
  const devPage = await renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st: { devices, accounts: ACCT, myAccounts: my }, catKey: 'devices', meAv: '' }) }))
  assert.ok(devPage.includes('class="dv-list"') && !devPage.includes('class="dv-my"'))
})

// ---------- 讀取時機與接線 ----------
test('電腦：accounts 讀列表用 acct_roster，讀不到是 null 不報錯', async () => {
  const calls = []
  const invoke = async cmd => { calls.push(cmd); if (cmd === 'acct_roster') throw 'acct_roster HTTP 404 not_found'; return null }
  const ui = createAccountsUi({ invoke, reactive: x => x })
  const orig = console.info; console.info = () => {}
  try { await ui.refreshRoster() } finally { console.info = orig }
  assert.deepEqual(calls, ['acct_roster'])
  assert.equal(ui.state.roster, null)
  const ok = createAccountsUi({ invoke: async () => roster([entry()]), reactive: x => x })
  await ok.refreshRoster()
  assert.equal(ok.state.roster.accounts.length, 1)
})

test('電腦：先讀成功一次、再讀失敗 → 設備卡與「我的帳號」仍是上一次的列表；從沒成功 → 寫「額度讀不到」', async () => {
  let fail = false
  const invoke = async cmd => { if (cmd !== 'acct_roster') return null; if (fail) throw 'acct_roster HTTP 403 forbidden'; return roster([entry()]) }
  const ui = createAccountsUi({ invoke, reactive: x => x })
  const orig = console.info; console.info = () => {}
  try {
    await ui.refreshRoster()
    fail = true
    await ui.refreshRoster()
  } finally { console.info = orig }
  const tree = r => buildDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports, self, now: NOW, roster: r })
  const quotaOfA = t => t.find(d => d.key === W).vendors.find(v => v.key === 'claude').accounts.find(a => a.email === 'a@x.test').quota.text
  assert.equal(quotaOfA(tree(ui.state.roster)), '5 小時剩 40%、每週剩 72%', '仍是上一次列表的數字')
  assert.equal(rosterView(ui.state.roster, { nodeLabel, now: NOW }).vendors[0].accounts[0].quota.meta, '3 小時前・工作機')
  // 從沒成功過
  const never = createAccountsUi({ invoke: async () => { throw 'acct_roster HTTP 404 not_found' }, reactive: x => x })
  console.info = () => {}
  try { await never.refreshRoster(); await never.refreshRoster() } finally { console.info = orig }
  assert.equal(never.state.roster, null)
  assert.equal(quotaOfA(tree(never.state.roster)), '額度讀不到', '不退回那台自己回報的舊數字（#1883）')
})

test('接線：電腦打開「設備」或「帳號」讀一次、開著時跟 5 分鐘排程一起讀；手機用 android_acct_roster、進頁讀一次', () => {
  const list = jsSource('ui/list.js'), m = jsSource('ui/m.js'), html = read('ui/m.html'), lhtml = read('ui/list.html')
  assert.match(list, /\['devices', 'accounts'\]\.includes\(normalizeCatKey\(k\)\)\) void accounts\.refreshRoster\(\)/)
  assert.match(list, /5 \* 60_000\)/)
  assert.match(list, /if \(devicesOpen\(\)\) void accounts\.refreshRoster\(\)/)
  assert.match(list, /roster: accounts\.state\.roster/)
  assert.match(list, /myAccounts: myAccounts\.value/)
  assert.match(lhtml, /a\.quotaText/)
  assert.match(m, /acctRoster: \(\) => mobileAccountApi\.roster\(\)/)
  assert.match(read('ui/lib/tauri.mjs'), /roster: \(\) => call\('android_acct_roster'\)/)
  assert.match(m, /void loadRoster\(\)/)
  assert.match(m, /fetchRoster\(acctTransport\.acctRoster, undefined, acctRoster\.value\)/, '手機讀不到也沿用上一次讀成功的')
  assert.match(read('ui/lib/claude-accounts.mjs'), /fetchRoster\(\(\) => api\.roster\(\), undefined, s\.roster\)/)
  assert.match(read('ui/lib/tauri.mjs'), /roster: \(\) => call\('acct_roster'\)/)
  assert.match(m, /ROSTER_POLL_MS\)/)
  assert.match(m, /roster: acctRoster\.value/)
  assert.match(html, /class="m-dv-my"/)
  const polls = list.split('\n').filter(l => l.includes('setInterval') && l.includes('refreshRoster'))
  assert.equal(polls.length, 1, '不另開輪詢')
  assert.ok(polls[0].includes('5 * 60_000'), '只跟現有 5 分鐘那支一起讀')
})

test('冒煙情境：有列表時「我的帳號」出現；後台沒部署（指令被拒）時頁面照常', () => {
  const ok = SCENARIOS.find(s => s.name === 'list-roster'), miss = SCENARIOS.find(s => s.name === 'list-roster-missing')
  assert.ok(ok && miss)
  assert.match(ok.ready, /\.dv-my/)
  assert.deepEqual(tableFor(ok).acct_roster, ROSTER_SAMPLE)
  assert.equal('acct_roster' in tableFor(miss), false)
  assert.equal(JSON.parse(tableFor(ok).store_load.values.me).session.panel.setting, 'accounts')
})

// #1688：換帳號前開的舊視窗讀數不收，數字會停在舊值；畫面要標出來，不能像現值
test('讀數過期（#1688）：5 小時那條 30 分、每週 6 小時；時間寫舊的那一窗（#2111 只寫時間）', () => {
  const MIN = 60_000
  const q = (five, week, o = {}) => rosterQuota(entry({ windows: [win('five_hour', 40, five), win('weekly', 72, week)], ...o }), { nodeLabel, now: NOW })
  // 邊界：5 小時那條 30 分鐘整還算新，31 分鐘舊
  assert.equal(q(30 * MIN, 30 * MIN).stale, false)
  assert.equal(q(30 * MIN, 30 * MIN).ageLabel, '30 分鐘前')
  const a = q(31 * MIN, 31 * MIN)
  assert.equal(a.stale, true)
  assert.equal(a.ageLabel, '31 分鐘前')
  // 每週那條 6 小時整還算新，6 小時又 1 分鐘舊；5 小時那條新的時候只有每週舊
  assert.equal(q(1 * MIN, 6 * H).stale, false)
  const w = q(1 * MIN, 6 * H + MIN)
  assert.equal(w.stale, true)
  assert.equal(w.ageLabel, '6 小時前', '寫舊的那一窗的時間，不被新的那窗蓋掉')
  // 只有 5 小時那條舊、每週新：標舊，時間寫 5 小時那條的
  const f = q(40 * MIN, 5 * MIN)
  assert.equal(f.stale, true)
  assert.equal(f.ageLabel, '40 分鐘前')
  // 兩條都新：不標
  assert.equal(q(5 * MIN, 5 * MIN).ageLabel, '5 分鐘前')
  assert.ok(!q(5 * MIN, 5 * MIN).ageLabel.includes('較舊'))
  // 其他廠牌一樣只寫時間
  const cx = rosterQuota(entry({ vendor: 'codex', windows: [win('w300', 40, 2 * H)] }), { nodeLabel, now: NOW })
  assert.equal(cx.stale, true)
  assert.equal(cx.ageLabel, '2 小時前')
})

// #1690：手機與設備卡的口徑（meta 標兩窗裡最舊的、oldText 帶提示句），Codex 5 小時窗不另訂門檻
test('手機與設備卡（#1690）：meta 仍標兩窗最舊的（#2111 不再有 oldText 標籤）', () => {
  const MIN = 60_000
  // 5 小時那條 40 分鐘前（過期）、每週 5 小時前（未過 6 小時）：meta 寫最舊的 5 小時前，不能讓每週那條看起來比實際新；ageLabel 仍寫過期那窗的 40 分鐘
  const q = rosterQuota(entry({ windows: [win('five_hour', 40, 40 * MIN), win('weekly', 72, 5 * H)] }), { nodeLabel, now: NOW })
  assert.equal(q.stale, true)
  assert.equal(q.meta, '5 小時前・工作機')
  assert.equal(q.ageLabel, '40 分鐘前')
  assert.ok(!('oldText' in q))
  const fresh = rosterQuota(entry({ windows: [win('five_hour', 40, 5 * MIN), win('weekly', 72, 5 * MIN)] }), { nodeLabel, now: NOW })
  const cx = rosterQuota(entry({ vendor: 'codex', windows: [win('w300', 40, 2 * H)] }), { nodeLabel, now: NOW })
})

// #1736：Ultra 沒有 5 小時窗，狀態列只送每週；後台還留著改方案前最後一筆 5 小時
test('沒有 5 小時窗的帳號（#1736）：舊 5 小時不列、不拖累標舊；有兩窗的照舊；真的舊還是舊', () => {
  const MIN = 60_000
  const q = (windows, o = {}) => rosterQuota(entry({ windows, ...o }), { nodeLabel, now: NOW })
  const labels = r => r.bars.map(b => b.label)
  // 只有每週、新的：沒有 5 小時條、不舊
  const only = q([win('weekly', 72, 5 * MIN)])
  assert.deepEqual(labels(only), ['每週'])
  assert.equal(only.stale, false)
  // 舊的 5 小時（4 小時前，同一台）＋新的每週：5 小時不列、不舊（電腦、手機同一份資料）
  const old = q([win('five_hour', 91, 4 * H, { resets_at: iso(NOW + H) }), win('weekly', 72, 5 * MIN)])
  assert.deepEqual(labels(old), ['每週'])
  assert.equal(old.stale, false)
  assert.equal(old.text, '每週剩 72%')
  assert.equal(old.parts.length, 1)
  assert.equal(old.fiveNote, FIVE_ONLY_WEEKLY_TEXT, '5 小時停了：原位寫一行說明，不默默不見')
  assert.equal(FIVE_ONLY_WEEKLY_TEXT, '這個帳號最近只回報每週額度')
  // 方案寫 Ultra：即使 5 小時讀數看起來不太舊也不列
  const ultra = q([win('five_hour', 91, 40 * MIN), win('weekly', 72, 5 * MIN)], { plan: 'claude_ultra' })
  assert.deepEqual(labels(ultra), ['每週'])
  assert.equal(ultra.stale, false)
  assert.equal(ultra.fiveNote, FIVE_ONLY_WEEKLY_TEXT)
  // 兩窗都在送：不變
  const both = q([win('five_hour', 40, 5 * MIN), win('weekly', 72, 5 * MIN)])
  assert.deepEqual(labels(both), ['5 小時', '每週'])
  assert.equal(both.stale, false)
  assert.equal('fiveNote' in both, false, '正常帳號不帶說明')
  assert.equal('fiveNote' in only, false, '本來就沒送 5 小時：不用說明')
  assert.equal('fiveNote' in q([win('five_hour', 40, 40 * MIN), win('weekly', 72, 5 * MIN)]), false)
  // 5 小時只比每週舊 35 分鐘（1 小時內）：照舊標舊
  const near = q([win('five_hour', 40, 40 * MIN), win('weekly', 72, 5 * MIN)])
  assert.equal(near.stale, true)
  // 不同電腦讀的舊 5 小時（換帳號前的舊視窗）：照舊標舊
  const other = q([win('five_hour', 40, 4 * H, { read_node: S }), win('weekly', 72, 5 * MIN)])
  assert.equal(other.stale, true)
  // 每週也很舊：還是舊
  const allOld = q([win('weekly', 72, 8 * H)])
  assert.equal(allOld.stale, true)
  // 其他廠牌不動
  const cx = rosterQuota(entry({ vendor: 'codex', windows: [win('five_hour', 40, 4 * H), win('weekly', 72, 5 * MIN)] }), { nodeLabel, now: NOW })
  assert.deepEqual(cx.bars.map(b => b.label), ['5 小時', '每週'])
})

test('「只回報每週額度」說明（#1736）：電腦設備卡與「我的帳號」、手機兩處樣板都有畫', () => {
  const panel = read('ui/lib/settings-panel.mjs'), html = read('ui/m.html')
  assert.equal(panel.match(/v-if="a\.quota\.fiveNote">\{\{ a\.quota\.fiveNote \}\}/g)?.length, 1, '電腦：只剩帳號頁一處（#2111 ⑦：設備頁的帳號改成一行，不畫額度）')
  assert.equal(html.match(/v-if="a\.quota\.fiveNote">\{\{ a\.quota\.fiveNote \}\}/g)?.length, 1, '手機：只剩帳號頁一處（#2111 ⑦）')
})
