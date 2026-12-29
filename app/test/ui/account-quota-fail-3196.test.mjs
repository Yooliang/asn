// #3196 某台電腦額度讀不到：後台名單 nodes[] 的 quota_fail、quota_ok_at 帶進 rosterView 的 usedOn；「額度只標最後讀到的那台」的既有規則不變。
// 設備列怎麼用 usedOn 畫出原因（accountDeviceRows 的 quotaNote）在 device-rows-2111.test.mjs，畫面在 account-card-2698.test.mjs。
// 這支只管資料從後台名單走到 usedOn 的那一段。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rosterQuota, rosterView } from '../../ui/lib/account/account-roster.mjs'

const NOW = Date.parse('2026-10-29T12:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const W = 'bbbbbbbb-0000-4000-8000-000000000002', S = 'aaaaaaaa-0000-4000-8000-000000000001'
const labels = { [W]: '工作機', [S]: '家用機' }
const nodeLabel = n => labels[n] ?? '未命名設備'
const win = (name, left, readAgo, o = {}) => ({ name, left_pct: left, resets_at: null, read_at: iso(NOW - readAgo), read_node: W, ...o })
const entry = (o = {}) => ({ vendor: 'claude', account: 'a@x.test', plan: 'max', windows: [win('five_hour', 40, 20 * 60_000), win('weekly', 72, 3 * H)], seen_at: iso(NOW - H), seen_node: W, nodes: [{ node: W, current: true, reported_at: iso(NOW - H) }], ...o })
const roster = accounts => ({ now: iso(NOW), accounts })
const usedOnOf = nodes => rosterView(roster([entry({ nodes })]), { nodeLabel, now: NOW }).vendors[0].accounts[0].usedOn

const FAILING_NODES = [
  { node: W, current: true, reported_at: iso(NOW - H) },
  { node: S, current: true, reported_at: iso(NOW - H), quota_fail: 'rate_limited', quota_ok_at: iso(NOW - 2 * H) },
]

test('#3196 usedOn：只有回報了 quota_fail 的那台多 quotaFail、quotaOkAt（毫秒）；reported_at 帶成 reportedAt（#8773）', () => {
  assert.deepEqual(usedOnOf(FAILING_NODES), [
    { node: W, label: '工作機', current: true, reportedAt: NOW - H },
    { node: S, label: '家用機', current: true, reportedAt: NOW - H, quotaFail: 'rate_limited', quotaOkAt: NOW - 2 * H },
  ])
  // 沒有 quota_ok_at、或解析不了：只有 quotaFail，不帶 quotaOkAt
  for (const at of [undefined, 'zzz', '', 7]) {
    assert.deepEqual(usedOnOf([{ node: S, current: true, quota_fail: 'timeout', quota_ok_at: at }]), [{ node: S, label: '家用機', current: true, quotaFail: 'timeout' }], `quota_ok_at=${JSON.stringify(at)}`)
  }
  // 恢復：後台不再帶，usedOn 回到修改前的樣子
  const healed = usedOnOf(FAILING_NODES.map(({ node, current, reported_at }) => ({ node, current, reported_at })))
  assert.deepEqual(healed, [{ node: W, label: '工作機', current: true, reportedAt: NOW - H }, { node: S, label: '家用機', current: true, reportedAt: NOW - H }])
  // 帶了沒見過的原因字串：當作「其他」；不是字串、空字串：當沒有問題
  const odd = v => usedOnOf([{ node: S, current: true, quota_fail: v }])[0]
  assert.equal(odd('something_new').quotaFail, 'unavailable')
  for (const v of ['', null, false, 0, 3, {}, []]) assert.ok(!('quotaFail' in odd(v)), JSON.stringify(v))
})

test('#3196 額度只標最後讀到的那台：nodes 帶了 quota_fail，額度、時間標籤、讀的是哪台都和沒帶時一模一樣', () => {
  const plainNodes = [{ node: W, current: true, reported_at: iso(NOW - H) }, { node: S, current: true, reported_at: iso(NOW - H) }]
  const plain = rosterView(roster([entry({ nodes: plainNodes })]), { nodeLabel, now: NOW }).vendors[0].accounts[0]
  const failing = rosterView(roster([entry({ nodes: FAILING_NODES })]), { nodeLabel, now: NOW }).vendors[0].accounts[0]
  assert.deepEqual(failing.quota, plain.quota, '額度整份相同')
  assert.deepEqual(failing.quota.readNodes, [W], '讀額度的還是 W，不因為 S 讀不到而改標別台')
  assert.equal(failing.quota.ageLabel, '3 小時前')
  assert.equal(failing.current, plain.current)
  assert.equal(failing.subLapsed, plain.subLapsed)
  // 直接問 rosterQuota 也一樣（手機設備卡與電腦切換對話框走這條）
  assert.deepEqual(rosterQuota(entry({ nodes: FAILING_NODES }), { nodeLabel, now: NOW }), rosterQuota(entry(), { nodeLabel, now: NOW }))
})
