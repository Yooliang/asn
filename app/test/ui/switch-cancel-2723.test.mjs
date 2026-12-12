import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { runAcctSwitch } from '../../ui/lib/mobile/mobile-acct.mjs'
import { SWITCH_CANCELLED_DETAIL, SWITCH_CANCEL_TEXT, SWITCH_NOT_TAKEN_TEXT, cancelFailText, createSwitchTracker, switchResultOf, switchRowKey } from '../../ui/lib/account/switch-result.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ID = 'S1'
const MAIL = 'z@example.test'

function phone(statusAt, { cancel = async () => ({ ok: true }) } = {}) {
  const ups = [], cancels = []
  let polls = 0
  let onSleep = async () => {}
  const t = {
    acctSwitch: async () => ({ id: ID }),
    acctStatus: async () => { polls++; return { switches: [{ id: ID, ...statusAt(polls) }] } },
    acctCancel: async id => { cancels.push(id); return cancel(id) },
  }
  const opts = { onUpdate: u => ups.push(u), sleep: async () => onSleep(), pollMax: 40 }
  return { t, ups, cancels, opts, setSleep: f => { onSleep = f }, get polls() { return polls } }
}
const lastWith = (ups, f) => [...ups].reverse().find(f)

test('手機：那台 30 秒還沒取走時，設備列下方除了「還沒收到」還有「取消切換」；按了就叫後台取消、結果是已取消', async () => {
  const p = phone(() => ({ status: 'pending' }))
  let pressed = false
  p.setSleep(async () => {
    const u = p.ups.at(-1)
    if (!pressed && u?.cancel) { pressed = true; await u.cancel.run() }
  })
  const out = await runAcctSwitch(p.t, 'W', MAIL, p.opts)
  const offered = p.ups.find(u => u.cancel)
  assert.ok(offered, '要有取消鈕')
  assert.equal(offered.note, SWITCH_NOT_TAKEN_TEXT)
  assert.equal(offered.cancel.label, SWITCH_CANCEL_TEXT.button)
  assert.equal(offered.cancel.aria, SWITCH_CANCEL_TEXT.aria)
  assert.ok(p.ups.slice(0, p.ups.indexOf(offered)).every(u => !u.cancel), '30 秒前不出現')
  assert.deepEqual(p.cancels, [ID])
  assert.ok(p.ups.some(u => u.note === SWITCH_CANCEL_TEXT.busy && !u.cancel), '取消中不能再按')
  assert.deepEqual({ phase: out.phase, text: out.text, done: out.done, fail: out.fail }, { phase: 'cancelled', text: SWITCH_CANCEL_TEXT.done, done: true, fail: { code: 'cancelled' } })
})

test('手機：按取消時那台剛好取走（後台回 taken）→ 告訴本人去那台按同意或不同意，取消鈕收掉，照舊等結果', async () => {
  const p = phone(n => ({ status: n <= 10 ? 'pending' : n <= 13 ? 'taken' : 'ok' }), { cancel: async () => { throw new Error('acct_switch_cancel HTTP 409 taken') } })
  let pressed = false
  p.setSleep(async () => { const u = p.ups.at(-1); if (!pressed && u?.cancel) { pressed = true; await u.cancel.run() } })
  const out = await runAcctSwitch(p.t, 'W', MAIL, p.opts)
  assert.equal(out.phase, 'done')
  const taken = p.ups.filter(u => u.note === SWITCH_CANCEL_TEXT.taken)
  assert.ok(taken.length >= 2, '回 taken 當下與之後查到 taken 都寫同一句')
  assert.ok(taken.every(u => !u.cancel), '那台收到了就沒有取消鈕')
})

test('手機：取消失敗（後台還沒支援或連線問題）寫原因、取消鈕留著可以再按一次', async () => {
  let n = 0
  const p = phone(() => ({ status: 'pending' }), { cancel: async () => { n++; if (n === 1) throw new Error('acct_switch_cancel HTTP 404 not_found'); return { ok: true } } })
  p.setSleep(async () => { const u = p.ups.at(-1); if (u?.cancel && n < 2) await u.cancel.run() })
  const out = await runAcctSwitch(p.t, 'W', MAIL, p.opts)
  const failed = p.ups.find(u => u.note === SWITCH_CANCEL_TEXT.fail(SWITCH_CANCEL_TEXT.unsupported))
  assert.ok(failed, '第一次失敗要寫原因')
  assert.ok(failed.cancel, '失敗後還能再按')
  assert.equal(n, 2)
  assert.equal(out.phase, 'cancelled')
})

test('手機：取消的回應還沒回來、狀態先查到「發起端取消了」→ 也算已取消，不寫成切換失敗', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const p = phone(n => (n <= 11 ? { status: 'pending' } : { status: 'failed', detail: SWITCH_CANCELLED_DETAIL }), { cancel: async () => { await gate; return { ok: true } } })
  let pressed = false
  p.setSleep(async () => { const u = p.ups.at(-1); if (!pressed && u?.cancel) { pressed = true; void u.cancel.run() } })
  const out = await runAcctSwitch(p.t, 'W', MAIL, p.opts)
  release()
  assert.equal(out.phase, 'cancelled')
  assert.equal(out.text, SWITCH_CANCEL_TEXT.done)
})

test('沒有取消出口的傳輸（電腦舊流程）不出現取消鈕，行為和以前一樣', async () => {
  const p = phone(n => ({ status: n <= 12 ? 'pending' : 'ok' }))
  delete p.t.acctCancel
  const out = await runAcctSwitch(p.t, 'W', MAIL, p.opts)
  assert.equal(out.phase, 'done')
  assert.ok(p.ups.every(u => !u.cancel))
})

test('設備列的結果：切換中帶著取消鈕時一起交給畫面；取消成功寫「已取消」（樣子同等待）、幾秒後自己收掉', async () => {
  const state = {}
  const timers = []
  const tr = createSwitchTracker({ state, setTimer: (fn, ms) => timers.push([fn, ms]) })
  const key = switchRowKey('claude', MAIL, 'W')
  const cancel = { label: SWITCH_CANCEL_TEXT.button, aria: SWITCH_CANCEL_TEXT.aria, run: () => {} }
  const seen = []
  await tr.press({ key, label: '工作機', run: async note => {
    note(SWITCH_NOT_TAKEN_TEXT, cancel); seen.push(switchResultOf(state, key))
    note(SWITCH_CANCEL_TEXT.busy, null); seen.push(switchResultOf(state, key))
    return { ok: false, fail: { code: 'cancelled' } }
  } })
  assert.deepEqual(seen[0], { phase: 'waiting', text: SWITCH_NOT_TAKEN_TEXT, cancel })
  assert.deepEqual(seen[1], { phase: 'waiting', text: SWITCH_CANCEL_TEXT.busy })
  assert.deepEqual(switchResultOf(state, key), { phase: 'waiting', text: SWITCH_CANCEL_TEXT.done })
  assert.equal(timers.length, 1)
  timers[0][0]()
  assert.equal(switchResultOf(state, key), null)
})

test('取消失敗的白話：taken、done、not_found 各一句；其他錯誤沿用切換的白話，不露英文代碼', () => {
  assert.equal(cancelFailText(new Error('acct_switch_cancel HTTP 409 taken')), SWITCH_CANCEL_TEXT.taken)
  assert.equal(cancelFailText('acct_switch_cancel HTTP 409 done'), SWITCH_CANCEL_TEXT.over)
  assert.equal(cancelFailText('acct_switch_cancel HTTP 404 not_found'), SWITCH_CANCEL_TEXT.fail(SWITCH_CANCEL_TEXT.unsupported))
  const other = cancelFailText('acct_switch_cancel HTTP 500 internal')
  assert.match(other, /^沒有取消成功：/)
  assert.doesNotMatch(other, /HTTP|internal/)
})

test('接線：出口 android_acct_cancel（只帶編號）、手機傳輸有 acctCancel、Rust 有登記指令並走 acct_switch_cancel；後台取消的原因與畫面認的同一句', async () => {
  const saved = globalThis.__TAURI__
  const calls = []
  globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return null } } }
  let m
  try { m = await import(`../../ui/lib/core/tauri.mjs?cancel=${Date.now()}`) } finally { globalThis.__TAURI__ = saved }
  await m.makeMobileAccountApi().cancel('i1')
  assert.deepEqual(calls, [['android_acct_cancel', { id: 'i1' }]])
  assert.ok(jsSource('ui/pages/m/m.js').includes('acctCancel: id => mobileAccountApi.cancel(id)'))
  assert.ok(jsSource('ui/pages/m/m.js').includes("note(u.note ?? '', u.cancel ?? null)"))
  const lib = srcModule('lib.rs')
  const handler = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)
  assert.ok(handler[1].includes('android::android_acct_cancel'))
  assert.match(srcModule('android/android.rs'), /pub async fn android_acct_cancel\(app: State<'_, App>, id: String\)[^{]*\{\n\s*relay_of\(&app\)\?\.acct_switch_cancel\(&id\)\.await/)
  assert.match(srcModule('relay/signed_calls.rs'), /self\.api\("acct_switch_cancel", Some\(build_acct_cancel_body\(id\)\?\)\)/)
  assert.ok(read('supabase', 'migrations', '20261214100000_acct_switch_cancel.sql').includes(`detail = '${SWITCH_CANCELLED_DETAIL}'`))
})

test('帳號卡：結果帶取消鈕時，那一列下方畫出按鈕（字與無障礙名稱由結果帶進來，不另寫一套）', () => {
  const card = read('app', 'ui', 'parts', 'account-card.mjs')
  assert.match(card, /<asn-button fixed class="dv-devcancel" v-if="resultOf\(b\.node\)\?\.cancel" :aria-label="resultOf\(b\.node\)\.cancel\.aria" @click="resultOf\(b\.node\)\.cancel\.run\(\)">\{\{ resultOf\(b\.node\)\.cancel\.label \}\}<\/asn-button>/)
  assert.match(read('app', 'ui', 'parts', 'style-settings.css'), /\.dv-devcancel\{/)
})
