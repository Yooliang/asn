// #2731 用量列「重新起算」的畫面與接線：電腦明細浮層裡的「重新起算」鈕（條上沒有任何鈕）、手機抽屜、接進 ChatPane 的送出（成功／失敗／連不上）、換夥伴歸零、卸載清計時器、兩個傳輸層的接線。
// 純邏輯（進位、日期、狀態機、送出判斷）在 usage-since-2731.test.mjs。真的掛載、不用真網路；日期都從本機時區的時間算，不寫死時區。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { clockText, stampFull } from '../../ui/lib/usage/usage-format.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { clearBar, paneResult } from '../helpers/pane-result.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { USAGE_TICK_MS } = await import('../../ui/lib/chat/chatpane/pane-usage.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID = 'p_' + 'a'.repeat(20), PID2 = 'p_' + 'b'.repeat(20)
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: PID, usage: u, ...o })
const mountPane = async propsFn => { const m = mountComponent(ChatPane, propsFn); await settle(m); return m }
const quiet = async fn => { const q = console.info; console.info = () => {}; try { return await fn() } finally { console.info = q } }
let skew = 0; const realNow = Date.now; Date.now = () => realNow() + skew
after(() => { Date.now = realNow })
let lastBar = { kind: 'ok', text: '' }
const click = async (m, sel) => { skew += 500; await m.trigger(m.find(sel), 'click'); await settle(m); lastBar = paneResult(m); clearBar(m); await settle(m) }
const okApi = t => { const calls = []; return { calls, api: { partnerUsageSince: async b => { calls.push(b); return { ok: true, since_at: new Date(t).toISOString(), since_total: 0 } } } } }

test('電腦：明細裡第一次按「重新起算」只進就地確認（鈕變琥珀、字變「再按一次確認」、鈕下一行說明取消方式），不送出；再按一次才送出，成功後綠色提示＋條上數字從 0 起（條上沒有任何小字）', async () => {
  const t = Date.now() - 60_000, { calls, api } = okApi(t)
  const m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: api }))
  try {
    assertNoEl(m, '.usage-bar > button', '條尾沒有鈕'); assert.equal(m.find('.usage-pop-since-btn').textContent.trim(), '重新起算'); assert.equal(m.find('.usage-tokens > b').textContent, '168 萬')
    await click(m, '.usage-pop-since-btn')
    assert.equal(calls.length, 0, '第一次按不送'); assert.ok(m.find('.usage-pop-since-btn.is-stale'), '琥珀色'); assert.equal(m.find('.usage-pop-since-btn').textContent.trim(), '再按一次確認')
    assert.equal(m.find('.usage-pop-since .usage-pop-small').textContent, '累積會從現在重新開始算，原來的總量仍在「全部」裡；3 秒內沒按就取消', '說明在鈕下面，電腦與手機同一句'); assert.equal(lastBar.text, '', '確認中不另跳提示')
    await click(m, '.usage-pop-since-btn')
    assert.deepEqual(calls, [{ node: 'M1', partner_id: PID }], '只送節點與夥伴代號')
    assert.deepEqual([lastBar.kind, lastBar.text], ['ok', `已從 ${clockText(t)} 重新起算`])
    assertNoEl(m, '.usage-pop-since-btn.is-stale'); assert.equal(m.find('.usage-pop-since-btn').textContent.trim(), '重新起算'); assert.equal(m.find('.usage-pop-since-btn').getAttribute('aria-disabled'), 'false'); assertNoEl(m, '.usage-pop-since .usage-pop-small', '確認的說明收掉')
    assert.equal(m.find('.usage-tokens > b').textContent, '0', '剛起算就是從 0 起'); assertNoEl(m, '.usage-since-mark', '起算日期不放條上'); assert.doesNotMatch(m.find('.usage-bar').cloneNode(true).textContent.replace(m.find('.usage-pop').textContent, ''), /起/)
    const rows = m.findAll('.usage-pop .usage-row').map(r => [r.querySelector('.usage-row-lab').textContent, r.querySelector('b').textContent, !!r.querySelector('svg.usage-ic-flag')])
    assert.deepEqual(rows, [[`自 ${stampFull(t, Date.now())} 起`, '0', true], ['全部（含起算前）', '168 萬', false], ['本視窗', '41 萬', false], ['其中子代理', '9 萬', false], ['之前的視窗', '127 萬', false]])
  } finally { m.unmount() }
})

test('電腦：起算成功後名單還是舊的就維持新起算點；名單帶回「不一樣的」起算時間就以後台那份為準（本機先蓋上去的不再用）', async () => {
  const t = Date.now() - 60_000, { api } = okApi(t); let props
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, usageApi: api })))
  try {
    await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn'); assert.equal(m.find('.usage-tokens > b').textContent, '0')
    props.friend.usage = U({ ageSec: 10 }); await settle(m)
    assert.equal(m.find('.usage-tokens > b').textContent, '0', '名單照樣還是舊的（後台還沒回報起算點）→ 仍用新起算點')
    const t2 = Date.now() - 2 * 86_400_000
    props.friend.usage = U({ firstAt: t2 - 86_400_000, sinceAt: t2, sinceTotal: 5_000 }); await settle(m)
    assert.equal(m.find('.usage-tokens > b').textContent, '5,000', '後台的起算量為準'); assert.equal(m.find('.usage-pop .usage-row-lab').textContent, `自 ${stampFull(t2, Date.now())} 起`, '明細第一行是後台那份的起算時間')
  } finally { m.unmount() }
})

test('電腦：已經按過的夥伴再按，確認說明改成「目前的起算點會被取代」；送出後改用新的起算時間', async () => {
  const t0 = Date.now() - 5 * 3600_000, t1 = Date.now() - 1000, { api } = okApi(t1)
  const m = await mountPane(V => V.reactive({ friend: F({}, U({ firstAt: t0 - 86_400_000, sinceAt: t0, sinceTotal: 70_000 })), log: [], noBar: true, usageApi: api }))
  try {
    assert.equal(m.find('.usage-tokens > b').textContent, '7 萬'); assert.equal(m.find('.usage-pop .usage-row-lab').textContent, `自 ${stampFull(t0, Date.now())} 起`)
    await click(m, '.usage-pop-since-btn'); assert.equal(m.find('.usage-pop-small').textContent, `目前的起算點（${stampFull(t0, Date.now())}）會被取代；3 秒內沒按就取消`)
    await click(m, '.usage-pop-since-btn'); assert.equal(m.find('.usage-tokens > b').textContent, '0'); assert.equal(m.find('.usage-pop .usage-row-lab').textContent, `自 ${stampFull(t1, Date.now())} 起`)
  } finally { m.unmount() }
})

test('電腦：送出失敗（後台回 ok:false、舊後台 404）：紅色提示、數字照舊、鈕恢復可按；原文只進記錄不上畫面', async () => {
  for (const reply of [async () => ({ ok: false, error: 'no_usage' }), async () => { throw new Error('HTTP 404 not_found') }]) {
    const api = { partnerUsageSince: reply }
    const m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: api }))
    try {
      await quiet(async () => { await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn') })
      assert.deepEqual([lastBar.kind, lastBar.text], ['fail', '重新起算沒有成功，請稍後再試'])
      assert.doesNotMatch(m.container.textContent, /404|not_found|no_usage|HTTP/); assert.equal(m.find('.usage-tokens > b').textContent, '168 萬', '數字照舊')
      assert.equal(m.find('.usage-pop-since-btn').getAttribute('aria-disabled'), 'false'); assertNoEl(m, '.usage-pop-since-btn.is-blocked'); assertNoEl(m, '.usage-pop-since-btn.is-busy', '失敗後可以再試')
      await click(m, '.usage-pop-since-btn'); assert.ok(m.find('.usage-pop-since-btn.is-stale'), '再按又從確認開始')
    } finally { m.unmount() }
  }
})

test('電腦：連不上（傳輸層丟出連線例外）：不跳提示、鈕變灰說原因；按灰鈕用提示說同一句且不再送；名單換新一輪（後台連得上了）就解除', async () => {
  let n = 0, props; const api = { partnerUsageSince: async () => { n++; throw new Error('連線失敗：dns error') } }
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, usageApi: api })))
  try {
    await quiet(async () => { await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn') })
    assert.equal(n, 1); assert.equal(lastBar.text, '', '連不上不跳提示（避免每次都吵）')
    const b = m.find('.usage-pop-since-btn'); assert.ok(b.className.includes('is-blocked')); assert.equal(b.getAttribute('aria-disabled'), 'true'); assert.equal(m.find('.usage-pop-small').textContent, '現在連不上，連線後才能重新起算', '連不上的一行在鈕上方'); assert.ok(b.previousElementSibling === m.find('.usage-pop-small'))
    await click(m, '.usage-pop-since-btn'); assert.equal(n, 1, '灰的不再送'); assert.deepEqual([lastBar.kind, lastBar.text], ['ok', '現在連不上，連線後才能重新起算'])
    assert.equal(m.find('.usage-tokens > b').textContent, '168 萬')
    props.friend.usage = U({ ageSec: 5 }); await settle(m)
    assertNoEl(m, '.usage-pop-since-btn.is-blocked', '新一輪名單來了＝後台連得上，解除'); assert.equal(m.find('.usage-pop-since-btn').getAttribute('aria-disabled'), 'false')
  } finally { m.unmount() }
})

test('電腦：送出到一半鈕轉圈變灰（起算中），按了只說明、不重送；回來後恢復', async () => {
  let release, n = 0; const api = { partnerUsageSince: () => new Promise(res => { n++; release = () => res({ ok: true, since_at: new Date().toISOString() }) }) }
  const m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: api }))
  try {
    await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn')
    const b = m.find('.usage-pop-since-btn'); assert.ok(b.className.includes('is-busy')); assert.equal(b.getAttribute('aria-disabled'), 'true'); assert.equal(b.textContent.trim(), '起算中…', '起算中：鈕字改「起算中…」'); assertNoEl(m, '.usage-pop-small', '起算中不另寫說明字，按了才用結果提示說')
    await click(m, '.usage-pop-since-btn'); assert.equal(n, 1); assert.deepEqual([lastBar.kind, lastBar.text], ['ok', '起算中…'])
    release(); await settle(m); clearBar(m); await settle(m); assertNoEl(m, '.usage-pop-since-btn.is-busy'); assert.equal(m.find('.usage-tokens > b').textContent, '0')
  } finally { m.unmount() }
})

test('電腦：沒接上送出命令（舊的傳輸層）就說要先更新；usageApi 與 agentApi 都可以提供命令，usageApi 優先', async () => {
  const m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try { await quiet(async () => { await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn') }); assert.deepEqual([lastBar.kind, lastBar.text], ['fail', '這個版本還不能重新起算，請先更新']) } finally { m.unmount() }
  const a = okApi(Date.now()), b = okApi(Date.now())
  const p = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: a.api, agentApi: b.api }))
  try { await click(p, '.usage-pop-since-btn'); await click(p, '.usage-pop-since-btn'); assert.deepEqual([a.calls.length, b.calls.length], [1, 0]) } finally { p.unmount() }
  const q = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, agentApi: b.api }))
  try { await click(q, '.usage-pop-since-btn'); await click(q, '.usage-pop-since-btn'); assert.equal(b.calls.length, 1, '電腦版的傳輸層放在 agentApi') } finally { q.unmount() }
})

test('連點兩下（400 毫秒內）：第二下忽略，不會衝過確認直接送出；隔了一下再按才送出', async () => {
  const { calls, api } = okApi(Date.now())
  const m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: api }))
  try {
    skew += 5000; const b = () => m.find('.usage-pop-since-btn')
    await m.trigger(b(), 'click'); await m.trigger(b(), 'click'); await settle(m)
    assert.equal(calls.length, 0, '連點的兩下只算一次「第一次按」'); assert.equal(b().textContent.trim(), '再按一次確認'); assert.ok(b().className.includes('is-stale'))
    await click(m, '.usage-pop-since-btn'); assert.equal(calls.length, 1, '隔了半秒再按才送出')
  } finally { m.unmount() }
})

test('換夥伴：對上一位的「再按一次確認」不會帶給下一位；新夥伴的第一次按還是第一次', async () => {
  const { calls, api } = okApi(Date.now()); let props
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, usageApi: api })))
  try {
    await click(m, '.usage-pop-since-btn'); assert.ok(m.find('.usage-pop-since-btn.is-stale'))
    props.friend = F({ id: 'M1/p2', partnerId: PID2 }); await settle(m)
    assertNoEl(m, '.usage-pop-since-btn.is-stale', '換人就歸零'); assert.equal(m.find('.usage-pop-since-btn').textContent.trim(), '重新起算')
    await click(m, '.usage-pop-since-btn'); assert.equal(calls.length, 0, '新夥伴第一次按只是確認'); assert.ok(m.find('.usage-pop-since-btn.is-stale'))
    await click(m, '.usage-pop-since-btn'); assert.deepEqual(calls, [{ node: 'M1', partner_id: PID2 }])
    calls.length = 0; props.friend = F(); await settle(m); await click(m, '.usage-pop-since-btn'); assert.ok(m.find('.usage-pop-since-btn.is-stale'))
    props.friend = F({ id: 'M1/p2', partnerId: PID2 }); await settle(m); props.friend = F(); await settle(m)
    assertNoEl(m, '.usage-pop-since-btn.is-stale', '離開再回來（3 秒內）也是歸零，不是還在等確認'); await click(m, '.usage-pop-since-btn'); assert.equal(calls.length, 0, '回來後第一次按仍只是確認')
  } finally { m.unmount() }
})

test('連不上之後名單沒有變：過一分鐘也能再按；卸載就清掉', async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout, open = new Map()
  globalThis.setTimeout = (fn, ms, ...x) => { if (ms !== USAGE_TICK_MS) return realSet(fn, ms, ...x); const h = Symbol('tick'); open.set(h, fn); return h }
  globalThis.clearTimeout = h => { if (!open.delete(h)) realClear(h) }
  const api = { partnerUsageSince: async () => { throw new Error('連線失敗：dns error') } }
  let m
  try {
    m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: api }))
    const press = () => quiet(async () => { await click(m, '.usage-pop-since-btn'); await click(m, '.usage-pop-since-btn') })
    await press()
    assert.ok(m.find('.usage-pop-since-btn.is-blocked'))
    assert.equal(open.size, 1)
    for (const fn of [...open.values()]) fn()
    open.clear()
    await settle(m)
    assertNoEl(m, '.usage-pop-since-btn.is-blocked')
    await press()
    assert.equal(open.size, 1)
    m.unmount()
    assert.equal(open.size, 0)
  } finally { m?.unmount(); globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear }
})

test('卸載時清掉等確認的計時器，不留下沒關的計時器（測試行程才結束得了）', async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout, open = new Set()
  globalThis.setTimeout = (fn, ms, ...a) => { const h = realSet(fn, ms, ...a); if (ms === 3000) open.add(h); return h }
  globalThis.clearTimeout = h => { open.delete(h); return realClear(h) }
  let m
  try {
    m = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageApi: okApi(Date.now()).api }))
    await click(m, '.usage-pop-since-btn'); assert.equal(open.size, 1, '按一下開始等 3 秒')
    m.unmount(); assert.equal(open.size, 0, '卸載就清掉')
  } finally { m?.unmount(); for (const h of open) realClear(h); globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear }
})

test('手機條上沒有任何鈕；抽屜裡「重新起算」整寬：第一次按變琥珀並在鈕下說明，再按送出，成功後明細第一列從 0 起；關抽屜歸零', async () => {
  const t = Date.now() - 60_000, { calls, api } = okApi(t)
  const Host = {
    components: { ChatPane, UsageSheet },
    props: ['friend', 'api'],
    setup() { const { ref, computed } = globalThis.Vue, pane = ref(null); return { pane, view: computed(() => pane.value?.usageV ?? null), since: () => pane.value?.usageSince?.(), recalc: () => pane.value?.usageRecalc?.(), reset: () => pane.value?.usageSinceReset?.() } },
    template: '<div><chat-pane ref="pane" :friend="friend" :log="[]" :no-bar="true" :phone="true" :usage-api="api"></chat-pane><usage-sheet v-if="view" :view="view" @since="since" @recalc="recalc"></usage-sheet><i class="reset-probe" @click="reset"></i></div>',
  }
  const m = mountComponent(Host, { friend: F(), api }); await settle(m)
  try {
    assertNoEl(m, '.usage-bar button', '條上不放鈕')
    const btn = () => m.find('.usage-sheet-since-btn'); assert.equal(btn().textContent.trim(), '重新起算')
    await click(m, '.usage-sheet-since-btn'); assert.equal(calls.length, 0); assert.equal(btn().textContent.trim(), '再按一次確認'); assert.ok(btn().className.includes('is-stale'))
    assert.equal(m.find('.usage-sheet-since-ask').textContent, '累積會從現在重新開始算，原來的總量仍在「全部」裡；3 秒內沒按就取消')
    await click(m, '.reset-probe'); assert.equal(btn().textContent.trim(), '重新起算'); assertNoEl(m, '.usage-sheet-since-ask', '抽屜關掉＝確認歸零')
    await click(m, '.usage-sheet-since-btn'); await click(m, '.usage-sheet-since-btn'); assert.deepEqual(calls, [{ node: 'M1', partner_id: PID }])
    assert.deepEqual([lastBar.kind, lastBar.text], ['ok', `已從 ${clockText(t)} 重新起算`])
    assert.equal(m.find('.usage-sheet .usage-row b').textContent, '0'); assert.match(m.find('.usage-sheet .usage-row').textContent, new RegExp(`自 ${stampFull(t, Date.now()).replace('/', '\\/')} 起`))
  } finally { m.unmount() }
})

test('手機：失敗在鈕上方留一行紅字、連不上留一行說明；下一次嘗試把舊的失敗句拿掉', async () => {
  let mode = 'fail'; const api = { partnerUsageSince: async () => { if (mode === 'fail') return { ok: false }; throw new Error('連線失敗') } }
  const Host = {
    components: { ChatPane, UsageSheet },
    props: ['friend', 'api'],
    setup() { const { ref, computed } = globalThis.Vue, pane = ref(null); return { pane, view: computed(() => pane.value?.usageV ?? null), since: () => pane.value?.usageSince?.() } },
    template: '<div><chat-pane ref="pane" :friend="friend" :log="[]" :no-bar="true" :phone="true" :usage-api="api"></chat-pane><usage-sheet v-if="view" :view="view" @since="since"></usage-sheet></div>',
  }
  const m = mountComponent(Host, { friend: F(), api }); await settle(m)
  try {
    await quiet(async () => { await click(m, '.usage-sheet-since-btn'); await click(m, '.usage-sheet-since-btn') })
    assert.equal(m.find('.usage-sheet-since-bad').textContent, '重新起算沒有成功，請稍後再試')
    mode = 'offline'; await quiet(async () => { await click(m, '.usage-sheet-since-btn'); await click(m, '.usage-sheet-since-btn') })
    assertNoEl(m, '.usage-sheet-since-bad', '新的一次嘗試把舊的失敗句拿掉'); assert.equal(m.find('.usage-sheet-since-off').textContent, '現在連不上，連線後才能重新起算')
    assert.equal(m.find('.usage-sheet-since-btn').getAttribute('aria-disabled'), 'true')
  } finally { m.unmount() }
})

test('明細裡兩顆鈕的鍵盤與輔助說明：電腦的明細是可操作的小視窗（role=dialog、有名稱），累積那格能 Tab 進去、按 Esc 收；「重新起算」是原生按鈕、灰鈕用 aria-disabled 不是 disabled；條上沒有任何鈕', async () => {
  const v = usageView(F(), { account: null })
  const m = mountComponent(UsageBar, { view: v })
  try {
    const cell = m.find('.usage-tokens'), pop = m.find('.usage-pop'), b = m.find('.usage-pop-since-btn')
    assert.equal(cell.getAttribute('tabindex'), '0', '累積那格能 Tab 到、點一下取得焦點，浮層才釘得住'); assert.equal(pop.getAttribute('role'), 'dialog'); assert.equal(pop.getAttribute('aria-label'), '累積 token 明細')
    assert.equal(b.getAttribute('disabled'), null); assert.equal(b.getAttribute('type'), 'button'); assert.equal(b.tagName, 'BUTTON'); assertNoEl(m, '.usage-bar > button')
    assert.equal(m.find('.usage-pop .usage-pop-since-btn svg.usage-ic-flag') !== null, true, '鈕上有旗子圖示')
    b.focus(); assert.ok(m.container.ownerDocument.activeElement === b)
    assert.equal(cell.classList.contains('is-dismissed'), false)
    await m.trigger(cell, 'keydown', { key: 'Escape' }); assert.ok(m.container.ownerDocument.activeElement !== b, '按 Esc 把焦點放掉，浮層（靠 :focus-within）就收')
    assert.equal(cell.classList.contains('is-dismissed'), true, '滑鼠還停在累積格上（:hover 仍成立）也要收：加 is-dismissed 壓過 :hover')
    await m.trigger(cell, 'mouseleave'); assert.equal(cell.classList.contains('is-dismissed'), false, '滑鼠離開就解除，下次停住照常出現')
    await m.trigger(cell, 'keydown', { key: 'Escape' }); assert.equal(cell.classList.contains('is-dismissed'), true); await m.trigger(cell, 'focusin'); assert.equal(cell.classList.contains('is-dismissed'), false, '再次取得焦點（Tab 或按一下）就解除')
    await m.trigger(cell, 'keydown', { key: 'Escape' }); assert.equal(cell.classList.contains('is-dismissed'), true); await m.trigger(cell, 'mouseenter'); assert.equal(cell.classList.contains('is-dismissed'), false, '點一下釘住、滑鼠移開再按 Esc：滑鼠本來就不在格上，下次移上去（mouseenter）浮層要出現，不用先離開再進來')
  } finally { m.unmount() }
  const s = mountComponent(UsageSheet, { view: usageView(F(), { since: { offline: true } }) })
  try { assert.equal(s.find('.usage-sheet-since-btn').getAttribute('disabled'), null); assert.equal(s.find('.usage-sheet-since-btn').getAttribute('aria-disabled'), 'true') } finally { s.unmount() }
})

test('Rust 命令必走本人簽章：電腦與手機的重新起算命令都先取憑證再交給 partner_usage_since_signed（不走不簽章的路），簽章函式沒憑證在打後台前就回錯，兩個清單都登記', () => {
  const rust = f => fs.readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(rust('lib/relay_ui_cmds.rs'), /pub\(super\) async fn relay_partner_usage_since\b[\s\S]*?signing_token\(&auth\)\.await[\s\S]*?partner_usage_since_signed\(&body, token\.as_deref\(\)\)/)
  assert.match(rust('android/android.rs'), /pub async fn android_partner_usage_since\b[\s\S]*?signing_token\(&auth\)\.await[\s\S]*?partner_usage_since_signed\(&body, token\.as_deref\(\)\)/)
  assert.match(rust('relay/signed_calls.rs'), /pub async fn partner_usage_since_signed\b[\s\S]*?build_partner_usage_since_body\(body\)\?;[\s\S]*?signed_required\("partner_usage_since", Some\(b\), token, crate::err_code::signed_out\("[^"]*"\)\)/, '先擋格式、再要憑證、最後才打後台')
  const lib = rust('lib.rs'); assert.match(lib, /relay_ui_cmds::\{[^}]*relay_partner_usage_since[^}]*\}/, '電腦：匯入'); assert.match(lib, /\brelay_partner_usage_since,/, '電腦：登記進命令清單'); assert.match(lib, /android::android_partner_usage_since/, '手機：登記進手機的命令清單')
})

test('接線：電腦（invoke）與手機（call）各一條送出命令；手機抽屜的 ChatPane 用它、關抽屜時歸零；m.html／m.js 接上事件', () => {
  const tauri = read('ui/lib/core/tauri.mjs')
  assert.match(tauri, /partnerUsageSince: body => invoke\('relay_partner_usage_since', \{ body \}\)/); assert.match(tauri, /partnerUsageSince: body => call\('android_partner_usage_since', \{ body \}\)/)
})
