// 上下文用量：名單小字（70％顯示、80％變紅）與升破 80％的提醒（一次升破只提醒一次、降回去再升才再提醒）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTEXT_BANNER_MS, notifyPlan as mobilePlan } from '../../ui/lib/mobile/mobile.mjs'
import { notifyPlan as desktopPlan } from '../../ui/lib/settings/prefs.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { contextAlertText, contextLabel, createContextWatch, pctOf } from '../../ui/lib/account/context-usage.mjs'
import { memStore, sleep } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

test('pctOf：0～100 的數字四捨五入成整數，其餘當沒有', () => {
  assert.equal(pctOf(85), 85); assert.equal(pctOf(92.6), 93); assert.equal(pctOf(0), 0); assert.equal(pctOf(100), 100)
  for (const bad of [-1, 101, NaN, Infinity, '80', null, undefined, {}]) assert.equal(pctOf(bad), null, String(bad))
})

test('contextLabel：低於 70％不顯示；70～79 一般；80 以上標紅；沒有資料不顯示', () => {
  assert.equal(contextLabel({ contextPct: 69 }), null)
  assert.equal(contextLabel({}), null)
  assert.equal(contextLabel(null), null)
  assert.deepEqual(contextLabel({ contextPct: 70 }), { text: '上下文 70%', danger: false })
  assert.deepEqual(contextLabel({ contextPct: 79 }), { text: '上下文 79%', danger: false })
  assert.deepEqual(contextLabel({ contextPct: 80 }), { text: '上下文 80%', danger: true })
  assert.deepEqual(contextLabel({ contextPct: 95 }), { text: '上下文 95%', danger: true })
})

test('提醒文字', () => {
  assert.equal(contextAlertText('甲', 92), '甲 的上下文已用 92%，快要壓縮了')
})

test('升破偵測：第一次只記現況；升破一次提醒一次；降回 80 以下再升才再提醒；沒有資料不當成降回', () => {
  const w = createContextWatch()
  const at = (a, b) => [{ id: 'A', contextPct: a }, { id: 'B', contextPct: b }]
  assert.deepEqual(w.update(at(95, 50)), [], '程式剛開就很滿：不算剛升破')
  assert.deepEqual(w.update(at(96, 91)), [{ id: 'B', pct: 91 }], 'B 升破；A 本來就高，不重複')
  assert.deepEqual(w.update(at(97, 99)), [], '還在高處不再提醒')
  assert.deepEqual(w.update([{ id: 'A', contextPct: null }, { id: 'B', contextPct: null }]), [], '沒資料：不提醒')
  assert.deepEqual(w.update(at(98, 98)), [], '沒資料那輪不算降回去')
  assert.deepEqual(w.update(at(10, 79)), [], '壓縮後降回去')
  assert.deepEqual(w.update(at(90, 79)), [{ id: 'A', pct: 90 }], '再升上去才再提醒')
  assert.deepEqual(w.update(at(90, 90)), [{ id: 'B', pct: 90 }])
})

test('升破偵測：剛開機後才出現的新視窗一出現就 ≥80，提醒一次', () => {
  const w = createContextWatch()
  w.update([{ id: 'A', contextPct: 10 }])
  assert.deepEqual(w.update([{ id: 'A', contextPct: 10 }, { id: 'N', contextPct: 93 }]), [{ id: 'N', pct: 93 }])
})

test('#3292 開了自動交接：只在會交接的那一輪提醒一次；沒開或次數不明照舊', () => {
  const friends = (pct, compact, limit) => buildFriends([withCodes({ id: 'H', agents: [
    { name: 'H-甲', status: 'busy', context_pct: pct, usage: { here: 1, compact, ...(limit ? { compact_limit: limit } : {}) } },
  ] })], { selfNode: 'X', selfName: 'X-ASN' })
  const run = steps => { const w = createContextWatch(); return steps.map(s => w.update(friends(...s)).length) }
  assert.deepEqual(run([[10, 0, 5], [85, 1, 5], [40, 3, 5], [85, 3, 5], [40, 4, 5], [85, 4, 5], [90, 4, 5]]), [0, 0, 0, 0, 0, 1, 0], '設定 5 次：第 5 輪才提醒')
  assert.deepEqual(run([[10, 3, 5], [85, 3, 5], [85, 4, 5]]), [0, 0, 1], '次數比百分比晚到，仍提醒得到')
  assert.deepEqual(run([[10, 1], [85, 1]]), [0, 1], '沒開自動交接照舊')
  assert.deepEqual(run([[10, null, 5], [85, null, 5]]), [0, 1], '次數不明不吞掉提醒')
})

test('buildFriends：在線的帶 contextPct；離線、壞值、舊後台沒有欄位＝null', () => {
  const f = buildFriends([withCodes({ id: 'H', agents: [
    { name: 'H-甲', status: 'busy', context_pct: 85 },
    { name: 'H-乙', status: 'idle' },
    { name: 'H-丙', status: 'idle', context_pct: 'x' },
    { name: 'H-丁', status: 'idle', context_pct: 140 },
  ], offline_agents: [{ name: 'H-戊', partner_id: PID('H', 'H-戊'), status: 'offline', context_pct: 95, online: false }] })], { selfNode: 'X', selfName: 'X-ASN' })
  assert.deepEqual(f.map(x => [x.agent, x.contextPct]), [['H-甲', 85], ['H-乙', null], ['H-丙', null], ['H-丁', null], ['H-戊', null]])
})

test('手機提醒：前景跳橫幅（帶換班接手、停留較久、不震動）；背景不跳；正在看那位也要跳；一般訊息橫幅沒有換手', () => {
  const n = { kind: 'context', friend: { id: 'A', nick: '甲', status: 'busy', hue: 1 }, line: '甲 的上下文已用 92%，快要壓縮了' }
  const p = mobilePlan(n, { openId: '', foreground: true })
  assert.equal(p.banner.id, 'A'); assert.equal(p.banner.handover, true); assert.equal(p.banner.ms, CONTEXT_BANNER_MS); assert.equal(p.vibrate, 0)
  assert.equal(mobilePlan(n, { foreground: false }).banner, null)
  assert.equal(mobilePlan(n, { openId: 'A', foreground: true }).banner.id, 'A')
  const m = mobilePlan({ kind: 'msg', friend: n.friend, line: '嗨' }, { foreground: true })
  assert.equal(m.banner.handover, undefined)
})

test('電腦提醒：走既有的 toast，不出聲', () => {
  const n = { kind: 'context', friend: { id: 'A' }, line: 'x', toast: true }
  assert.deepEqual(desktopPlan(n, { toast: true, msg: true }, 'online'), { sound: null, toast: true })
  assert.deepEqual(desktopPlan(n, { toast: false }, 'online'), { sound: null, toast: false })
})

test('核心：名單升破 80％才發提醒事件，點開用的好友帶在事件上；降回去再升才再發', async () => {
  let members = []
  const roster = pct => [{ id: 'T', name: 'T機', agents: [{ name: 'T-甲', status: 'busy', cwd_label: 'p', context_pct: pct }] }]
  const transport = { list: async () => ({ members: members.map(withCodes) }), inbox: async () => ({ messages: [] }), ack: async () => ({}), sentStatus: async () => [] }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'S', windowName: 'S-ASN', now: () => 1 })
  const notes = []
  core.on('notify', n => { if (n.kind === 'context') notes.push(n) })
  const step = async pct => { members = roster(pct); await core.refreshRoster(); await sleep(5) }
  await step(60)
  await step(79); assert.equal(notes.length, 0)
  assert.equal(core.friends.get(fid('T', 'T-甲')).contextPct, 79)
  await step(92)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].friend.id, fid('T', 'T-甲')); assert.equal(notes[0].line, 'T-甲 的上下文已用 92%，快要壓縮了'); assert.equal(notes[0].toast, true)
  await step(97); assert.equal(notes.length, 1, '一次升破只提醒一次')
  await step(30); await step(91); assert.equal(notes.length, 2, '降回去再升才再提醒')
})

// 拆成獨立測試（原本接在上面那個測試的最後一行）：夥伴有代號之後，離開名單的視窗會留一列離線（好讓使用者按「喚醒」），
// 那一列沿用了舊的上下文用量（91）。疑似正式程式碼問題（core.mjs refreshRoster 的 contextPct 取值／mergeFriends 沒把離線列的用量清掉）→ 先維持紅
test('核心：視窗不在名單，用量不沿用舊值（離線留著的那一列也一樣）', async () => {
  let members = [{ id: 'T', name: 'T機', agents: [{ name: 'T-甲', status: 'busy', cwd_label: 'p', context_pct: 91 }] }]
  const transport = { list: async () => ({ members: members.map(withCodes) }), inbox: async () => ({ messages: [] }), ack: async () => ({}), sentStatus: async () => [] }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'S', windowName: 'S-ASN', now: () => 1 })
  await core.refreshRoster()
  assert.equal(core.friends.get(fid('T', 'T-甲')).contextPct, 91)
  members = [{ id: 'T', name: 'T機', agents: [] }]; await core.refreshRoster()
  assert.equal(core.friends.get(fid('T', 'T-甲'))?.contextPct ?? null, null, '視窗不在名單：用量不沿用舊值')
  await core.stop()
})

test('接線：電腦版與手機版名單都顯示用量小字；手機橫幅有「換班接手」按鈕並接到同一個換手流程', async () => {
  const { readFileSync } = await import('node:fs')
  const rd = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  for (const f of ['pages/list/list.html', 'pages/m/m.html']) assert.match(rd(f), /<span class="b-ctx" :class="\{ danger: contextLabel\(c\)\.danger \}" v-if="contextLabel\(c\)">\{\{ contextLabel\(c\)\.text \}\}<\/span>/, f)
  assert.match(rd('pages/m/m.html'), /<button class="m-banner-act"[^>]*v-if="banner\.handover" @click\.stop="bannerHandover">換班接手<\/button>/)
  const js = jsSource('ui/pages/m/m.js')
  assert.match(js, /async function bannerHandover\(\)[\s\S]*pickOp\('handover'\)/, '直接帶到換班接手的確認框')
  assert.match(js, /bannerHandover, contextLabel/, '要交給樣板')
  assert.match(rd('pages/list/list.js'), /contextLabel, avOf/, '電腦版要交給樣板')
})
