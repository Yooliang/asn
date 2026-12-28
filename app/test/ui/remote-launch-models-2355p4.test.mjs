// #2355 P4：替別台電腦開新夥伴帶型號、開好後顯示實際型號、手機切換模型接上清單。
import { test, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CODE_TEXT, MODEL_PICK_ERR, NO_MODEL_REPORTED_TEXT, buildLaunchRequest, launchErrorText, launchFormError, launchProgressView, modelUsedOf } from '../../ui/lib/mobile/mobile-launch.mjs'
import { launchModelView, pickKeptWhenShown, pickedModel, remoteLaunchModelChoice, remoteModelVendors, usedModelLabel, ownProgramOf } from '../../ui/lib/launch/remote-launch-models.mjs'
import { createModelLoader } from '../../ui/lib/launch/local-models.mjs'
import { acpListVendor, acpListWhere } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { collectLaunchModelUsed } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { messageParts } from '../../ui/lib/notice/notify.mjs'
import { launchOkSlots } from '../../ui/lib/notice/toast-notify.mjs'
import { NARROW_RE, NONE_TEXT, REMOTE_REFRESH_HINT, REMOTE_RETRY_LABEL, modelState, remoteView } from '../../ui/lib/launch/remote-models.mjs'
import { NO_ENGINE_NOTE } from '../../ui/lib/launch/model-catalog.mjs'
import * as Vue from 'vue'; import { jsSource } from '../helpers/js-module.mjs'

const logs = []
mock.method(console, 'info', (...a) => { logs.push(a.join(' ')) })
afterEach(() => { logs.length = 0 })
const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const GEM = { vendor: 'gemini', status: 'ok', models: [{ id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }, { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' }] }
const launcher = (extra = {}) => ({
  profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }, { id: 'gemini', engine: 'acp', mode: 'background' }, { id: 'codex', engine: 'codex' }, { id: 'gemini-term', engine: 'agy', mode: 'term' }, { id: 'pi', engine: 'pi' }, { id: 'mine', engine: '' }],
  cwd_allow: ['D:/work'], launch_model: true, models: [GEM, { vendor: 'codex', status: 'ok', models: [{ id: 'gpt-x', name: 'GPT X' }] }], ...extra,
})
const row = (id, profileId = id) => ({ id, profileId })

// Rust 測試（bridge/tests/rooms_launch.rs）用真的 Launcher::summary／report_value() 讀 agy 實機清單產出、逐字比對的 golden；
// 這裡的契約測試吃它，不在 JS 裡手寫一份「Rust 大概會送這樣」的鏡像
const GOLDEN = JSON.parse(read('../shared/test-vectors/launcher-summary-models-2355p4.json'))
const goldenLauncher = (extra = {}) => ({ ...launcher(), launch_model: GOLDEN.launch_model, models: GOLDEN.models, ...extra })

// ---- 下拉出不出現、出什麼 ----
test('Claude 開成視窗＝四個別名；Gemini 內建通道＝向摘要讀的清單', () => {
  const c = remoteLaunchModelChoice(launcher(), row('claude'), 'term')
  assert.equal(c.show, true); assert.equal(c.kind, 'aliases')
  assert.deepEqual(c.models.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku'])
  assert.ok(c.models.every(m => m.label.endsWith('別名（最新版）')))
  const g = remoteLaunchModelChoice(launcher(), row('gemini'), 'acp')
  assert.deepEqual({ show: g.show, kind: g.kind, vendor: g.vendor }, { show: true, kind: 'list', vendor: 'gemini' })
})

test('那台沒有回報 launch_model：不出下拉，只寫一句說明（不讓使用者選了才被擋）', () => {
  for (const l of [launcher({ launch_model: false }), launcher({ launch_model: undefined }), (({ launch_model, ...r }) => r)(launcher())]) {
    for (const [r, run] of [[row('claude'), 'term'], [row('gemini'), 'acp']]) {
      const c = remoteLaunchModelChoice(l, r, run)
      assert.equal(c.show, false); assert.equal(c.note, NONE_TEXT); assert.deepEqual(c.models, [])
    }
  }
})

test('#1917 哪幾家能選由那台說了算：舊版沒回這一項只當 Claude、Gemini 能選；說能選的才出下拉', () => {
  assert.deepEqual(remoteModelVendors(goldenLauncher({ launch_model_vendors: GOLDEN.launch_model_vendors })), GOLDEN.launch_model_vendors)
  for (const launch_model_vendors of [undefined, null, 'grok']) assert.deepEqual(remoteModelVendors(launcher({ launch_model_vendors })), ['claude', 'gemini'])
  assert.deepEqual(remoteModelVendors(launcher({ launch_model: false, launch_model_vendors: ['claude'] })), [])
  const NOT_TAKEN_TEXT = '那台電腦現在不能替這一家選型號，會用它自己的設定'
  const pick = (launch_model_vendors, id, run) => remoteLaunchModelChoice(launcher({ launch_model_vendors }), row(id), run)
  assert.deepEqual([pick(undefined, 'codex', 'term').show, pick(undefined, 'codex', 'term').note], [false, '那台電腦的 ASN 版本較舊，不能選型號，請先更新'])
  assert.equal(pick(['codex'], 'codex', 'term').show, true)
  for (const [id, run] of [['claude', 'term'], ['gemini', 'acp']]) {
    assert.equal(pick(undefined, id, run).show, true)
    assert.deepEqual([pick(['codex'], id, run).show, pick(['codex'], id, run).note], [false, NOT_TAKEN_TEXT])
  }
})

test('不出下拉的：asn終端、經 pi、Grok 都沒有型號下拉也沒有說明；Codex 那台還不收就說要更新；沒寫 engine 的自訂設定說明原因', () => {
  for (const [r, run] of [[row('gemini'), 'term'], [row('claude'), 'pi'], [row('gemini'), 'pi'], [row('grok'), 'acp']]) {
    const c = remoteLaunchModelChoice(launcher(), r, run)
    assert.equal(c.show, false, `${r.id}/${run}`); assert.equal(c.note, '', `${r.id}/${run}`)
  }
  // 摘要裡 claude 這個設定沒寫 engine：後台的 profile 會被電腦端拒絕，所以說明、不出下拉
  const noEngine = launcher({ profiles: [{ id: 'claude', mode: 'window' }] })
  const c = remoteLaunchModelChoice(noEngine, row('claude'), 'term')
  assert.equal(c.show, false); assert.equal(c.note, NO_ENGINE_NOTE)
})

test('清單狀態：ready／stale／pending／unavailable／none 各自的說明（別台）；stale 與讀不到有「再查一次」與定期更新的說明', () => {
  const view = (entry, l = launcher()) => launchModelView(remoteLaunchModelChoice(l, row('gemini'), 'acp'), (() => {
    const s = remoteView({ ...modelState({ models: [entry] }, 'gemini', { where: 'remote', narrow: true }), loading: false })
    return s
  })())
  const ready = view(GEM)
  assert.equal(ready.note, ''); assert.equal(ready.canRetry, false); assert.equal(ready.models.length, 2)
  const stale = view({ ...GEM, stale: true, age_s: 900, code: 'timeout' })
  assert.match(stale.note, /^清單是 15 分鐘前讀到的，剛才重新讀取失敗。/); assert.ok(stale.note.includes(REMOTE_REFRESH_HINT))
  assert.equal(stale.canRetry, true); assert.equal(stale.retryLabel, REMOTE_RETRY_LABEL)
  const gone = view({ vendor: 'gemini', status: 'unavailable', code: 'not_logged_in', models: [] })
  assert.ok(gone.note.startsWith('讀不到型號清單：Gemini 還沒登入（到那台電腦登入後再試）')); assert.ok(gone.note.includes(REMOTE_REFRESH_HINT))
  assert.doesNotMatch(gone.note, /not_logged_in/, '代碼不上畫面')
  assert.deepEqual(gone.models, [])
  const pend = view({ vendor: 'gemini', status: 'pending', models: [] })
  assert.equal(pend.note, '正在讀取型號清單…'); assert.equal(pend.canRetry, false)
  // 舊電腦：摘要沒有 models（也就沒有 launch_model）→ 版本較舊的說明
  const old = launchModelView(remoteLaunchModelChoice(launcher({ launch_model: false, models: undefined }), row('gemini'), 'acp'), null)
  assert.equal(old.note, NONE_TEXT); assert.equal(old.show, false)
})

test('窄規則：切換模型的格式限制不收的型號先不列（筆數寫進 console）', () => {
  const l = { models: [{ vendor: 'gemini', status: 'ok', models: [{ id: 'a/b', name: 'x' }, { id: 'gemini-a', name: 'A' }] }] }
  const s = modelState(l, 'gemini', { where: 'remote', narrow: true })
  assert.deepEqual(s.models.map(m => m.id), ['gemini-a'])
  assert.ok(logs.some(x => x.includes('1 筆因切換模型的格式限制')))
})

test('選的型號必須還在目前的清單裡，否則算沒選（清單換了不能偷帶舊的）', () => {
  const v = { show: true, models: [{ id: 'opus' }, { id: 'haiku' }] }
  assert.equal(pickedModel(v, 'opus'), 'opus'); assert.equal(pickedModel(v, 'gone'), ''); assert.equal(pickedModel(v, ''), '')
  assert.equal(pickedModel({ show: false, models: [{ id: 'opus' }] }, 'opus'), '', '不出下拉就不帶')
})

// ---- 送出的請求 ----
const F = { node: 'H', name: ' 小格 ', cwd: 'D:/work', first: '', profile: 'gemini' }
test('buildLaunchRequest：背景 Gemini、Claude 視窗帶 model；asn終端與經 pi 不帶；不指定就沒有這個鍵（不送 null）', () => {
  const l = launcher()
  const acp = buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: l, model: 'gemini-4-argon-high' })
  assert.equal(acp.model, 'gemini-4-argon-high'); assert.equal(acp.profile, 'gemini')
  const claude = buildLaunchRequest({ ...F, profile: 'claude' }, { run: 'term', row: row('claude'), launcher: l, model: 'opus' })
  assert.deepEqual({ p: claude.profile, m: claude.model }, { p: 'claude', m: 'opus' })
  const term = buildLaunchRequest(F, { run: 'term', row: row('gemini'), launcher: l, model: 'gemini-4-argon-high' })
  assert.equal(term.profile, 'gemini-term'); assert.equal('model' in term, false, 'asn終端不帶（電腦端會拒絕）')
  for (const none of ['', undefined, null]) assert.equal('model' in buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: l, model: none }), false, String(none))
  assert.equal('model' in buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: l, model: 'a b' }), false, '格式不合的不送')
  // 經 pi：model 與 pi_provider／pi_model 不並存（後台會 bad_model）。用一份確定能成功的 pi 資料（Claude 在那台 pi 有 anthropic 的模型）
  const piL = { ...l, pi_models: [{ provider: 'anthropic', model: 'claude-sonnet-5' }] }
  const pi = buildLaunchRequest({ ...F, profile: 'claude', piModel: '' }, { run: 'pi', row: row('claude'), launcher: piL, model: 'opus' })
  assert.ok(pi, '這份 pi 資料要真的產生請求，下面的斷言才有意義')
  assert.deepEqual({ p: pi.profile, prov: pi.pi_provider, m: pi.pi_model }, { p: 'pi', prov: 'anthropic', m: 'claude-sonnet-5' })
  assert.equal('model' in pi, false, '經 pi 不帶 model')
})

test('buildLaunchRequest 自己再擋一次：Codex、沒寫 engine 的設定、那台沒有 launch_model 帶了 model 一律不送（呼叫端漏了也不會送出），原因寫進 console', () => {
  const l = launcher()
  // Codex：任何開法都不能帶
  for (const run of ['term', 'acp', 'pi']) {
    logs.length = 0
    const r = buildLaunchRequest({ ...F, profile: 'codex' }, { run, row: row('codex'), launcher: l, model: 'gpt-x' })
    assert.equal(r === null ? false : 'model' in r, false, `codex/${run}`)
    if (run !== 'pi') assert.ok(logs.some(x => x.includes('不能指定型號')), `codex/${run} 要有 console 記錄`)
  }
  // 沒寫 engine 的自訂設定
  const noEngine = launcher({ profiles: [{ id: 'claude', mode: 'window' }] })
  assert.equal('model' in buildLaunchRequest({ ...F, profile: 'claude' }, { run: 'term', row: row('claude'), launcher: noEngine, model: 'opus' }), false)
  // 那台沒有 launch_model（舊版）
  const old = launcher({ launch_model: undefined })
  assert.equal('model' in buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: old, model: 'gemini-4-argon-high' }), false)
  // 沒有 row／沒有 launcher
  assert.equal('model' in buildLaunchRequest(F, { run: 'acp', row: null, launcher: l, model: 'x' }), false)
  assert.equal('model' in buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: null, model: 'x' }), false)
  // 對照：能帶的照樣帶
  assert.equal(buildLaunchRequest(F, { run: 'acp', row: row('gemini'), launcher: l, model: 'gemini-4-argon-high' }).model, 'gemini-4-argon-high')
})

test('契約：Rust 真的送出的摘要（golden）→ 下拉狀態；窄規則用正式程式的 NARROW_RE，不另寫一份', () => {
  const l = goldenLauncher()
  assert.equal(GOLDEN.launch_model, true)
  const gem = GOLDEN.models.find(m => m.vendor === 'gemini')
  assert.ok(gem.models.length > 3, 'golden 的 gemini 清單讀得到')
  const c = remoteLaunchModelChoice(l, row('gemini'), 'acp')
  assert.deepEqual({ show: c.show, kind: c.kind, vendor: c.vendor }, { show: true, kind: 'list', vendor: 'gemini' })
  const state = modelState(l, 'gemini', { where: 'remote', narrow: true })
  assert.equal(state.state, 'ready')
  assert.deepEqual(state.models.map(m => m.id), gem.models.map(m => m.id).filter(id => NARROW_RE.test(id)))
  const view = launchModelView(c, { ...state, loading: false })
  assert.ok(view.models.length > 3 && view.note === '')
  // Claude：golden 裡是「不支援」，下拉用別名
  const claude = remoteLaunchModelChoice(l, row('claude'), 'term')
  assert.deepEqual([claude.show, claude.kind], [true, 'aliases'])
  // 少了旗標（舊電腦）：不出下拉
  const { launch_model: _x, ...rest } = l
  assert.deepEqual(remoteLaunchModelChoice(rest, row('gemini'), 'acp').show, false)
  // golden 裡的顯示名，開好後查得到
  assert.equal(usedModelLabel(l, 'gemini-4-argon-high'), 'Gemini 4 Argon (High)')
})

test('旗標消失、選擇清掉：下拉不顯示時 pickKeptWhenShown 回空字串；下拉還在就保留。接上 Vue 的 watch，旗標一沒、選擇就清（手機與電腦版同一個函式）', async () => {
  const shown = { show: true, models: [{ id: 'opus' }] }
  assert.equal(pickKeptWhenShown(shown, 'opus'), 'opus')
  assert.equal(pickKeptWhenShown({ show: false, models: [] }, 'opus'), '')
  assert.equal(pickKeptWhenShown(null, 'opus'), '')
  // 接線的樣子（跟 m.js、list.js 同一條）：選了型號 → 那台的 launch_model 變成不是 true → 下拉消失，選擇也要清掉，送出不再被擋
  const lch = Vue.reactive({ model: '' })
  const launcherRef = Vue.ref(launcher())
  const view = Vue.computed(() => launchModelView(remoteLaunchModelChoice(launcherRef.value, row('claude'), 'term'), null))
  const pick = Vue.computed(() => pickedModel(view.value, lch.model))
  Vue.watch(() => view.value.show, () => { lch.model = pickKeptWhenShown(view.value, lch.model) })
  lch.model = 'opus'
  await Vue.nextTick()
  assert.equal(pick.value, 'opus'); assert.equal(lch.model, 'opus', '下拉還在：選擇保留')
  launcherRef.value = launcher({ launch_model: false })
  await Vue.nextTick()
  assert.equal(view.value.show, false)
  assert.equal(lch.model, '', '下拉不見，選擇一起清掉')
  assert.equal(launchFormError({ ...F, name: 'abc' }, { ok: true, reason: '' }, { run: 'term', modelOk: !lch.model || !!pick.value }), '', '不再被「請重新選一次型號」擋下')
})

test('接線：手機與電腦版都在下拉不顯示時清掉選擇', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /watch\(\(\) => launchModel\.value\.show, \(\) => \{ const kept = pickKeptWhenShown\(launchModel\.value, partnerDlg\.model\); if \(kept !== partnerDlg\.model\) partnerDlg\.model = kept \}\)/)
})

test('launchFormError：選的型號不在清單裡就請他重選', () => {
  const elig = { ok: true, reason: '' }
  const f = { ...F, first: '', name: 'abc' }
  assert.equal(launchFormError(f, elig, { run: 'acp', modelOk: false }), MODEL_PICK_ERR)
  assert.equal(launchFormError(f, elig, { run: 'acp', modelOk: true }), '')
  assert.equal(launchFormError(f, elig, { run: 'acp' }), '', '沒給＝沒選型號')
})

// ---- 錯誤文案 ----
test('bad_model、model_unsupported 的中文跟後台 launch.ts 逐字相同（不另外寫一份）', () => {
  const ts = read('../supabase/functions/_shared/launch.ts')
  for (const code of ['bad_model', 'model_unsupported']) {
    const m = new RegExp(`^  ${code}: "([^"]+)",$`, 'm').exec(ts)
    assert.ok(m, `launch.ts 找不到 ${code}`)
    assert.equal(CODE_TEXT[code], m[1], `${code} 要跟 launch.ts 逐字相同`)
    assert.equal(launchErrorText(`launch HTTP 400 ${code}`), m[1])
  }
})

const between = (text, from, to) => {
  const start = text.indexOf(from)
  assert.ok(start >= 0, `找不到「${from}」`)
  const end = text.indexOf(to, start + from.length)
  assert.ok(end > start, `「${from}」後面找不到結尾`)
  return text.slice(start, end)
}
const codesIn = (text, re) => [...new Set([...text.matchAll(re)].map(m => m[1]))].sort()
const RUST_ARM = /^\s*"([a-z_]+)"(?: if [^=]+)? =>/gm
const JS_KEY = /^ {2}(\w+):/gm
const TS_SENT = /(?:error: |fail\()"(\w+)"/g
const sqlCodes = name => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url)
  const head = new RegExp(`create or replace function\\s+(?:public\\.)?${name}\\s*\\(`, 'gi')
  let body = ''
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(new URL(file, dir), 'utf8')
    for (const m of sql.matchAll(head)) {
      const rest = sql.slice(m.index), quote = /\$\w*\$/.exec(rest)
      body = rest.slice(0, rest.indexOf(quote[0], quote.index + quote[0].length))
    }
  }
  assert.ok(body, `migrations 裡找不到 ${name}`)
  return codesIn(body, /'error'\s*,\s*'(\w+)'/g)
}
const launchTs = () => read('../supabase/functions/_shared/launch.ts')
const launchRs = () => read('src-tauri/src/launch/mod.rs')

test('#6530 開窗：後台、手機與網頁、電腦版三份文字的代碼一個不多一個不少', () => {
  const backend = codesIn(between(launchTs(), 'const ERROR_TEXT', '\n};'), JS_KEY)
  assert.ok(backend.includes('internal'))
  assert.deepEqual(Object.keys(CODE_TEXT).sort(), backend, '手機與網頁的 CODE_TEXT')
  assert.deepEqual(codesIn(between(launchRs(), 'pub fn launch_error_text', '\n}\n'), RUST_ARM), backend, '電腦版的 launch_error_text')
})

test('#6530 開窗：後台與資料庫送得出來的代碼都有句子，不會只看到「請稍後再試」', () => {
  const sent = codesIn(launchTs(), TS_SENT), db = sqlCodes('asn_relay_launch')
  assert.ok(sent.includes('bad_request') && db.includes('name_taken'))
  assert.deepEqual([...sent, ...db].filter(c => !Object.hasOwn(CODE_TEXT, c)), [])
})

test('#6530 取消開窗：手機與網頁、電腦版的代碼相同，後台與資料庫送得出來的都有句子', () => {
  const phone = codesIn(between(read('ui/lib/mobile/mobile-launch.mjs'), 'const CANCEL_CODE_TEXT', '\n}'), JS_KEY)
  assert.deepEqual(codesIn(between(launchRs(), 'pub fn launch_cancel_error_text', '\n}\n'), RUST_ARM), phone, '電腦版的 launch_cancel_error_text')
  const sent = codesIn(between(launchTs(), 'if (action === "launch_cancel") {', '\n  }\n'), TS_SENT), db = sqlCodes('asn_relay_launch_cancel')
  assert.ok(sent.includes('bad_request') && db.includes('forbidden'))
  assert.deepEqual([...sent, ...db].filter(c => !phone.includes(c)), [])
})

test('開好後顯示實際型號：用那台回報的 model_used；沒有回報就不提型號，也不拿選的值頂替', () => {
  const done = { status: 'ok', model_used: 'gemini-4-argon-high' }
  assert.equal(launchProgressView(done, true, '小格').text, '「小格」已經開好了（型號：gemini-4-argon-high），可以直接對話。')
  assert.equal(launchProgressView(done, false, '小格').text, '啟動好了（型號：gemini-4-argon-high），等新夥伴上線…')
  // 沒指定型號：跟以前一樣
  assert.equal(launchProgressView({ status: 'ok' }, true, '小格').text, '「小格」已經開好了，可以直接對話。')
  // 有選型號、那台沒回報 model_used：照實說，不寫成已套用、不把選的值寫上去
  const t = launchProgressView({ status: 'ok' }, true, '小格', '', { picked: 'opus' }).text
  assert.equal(t, '「小格」已經開好了，可以直接對話。（那台沒有回報實際使用的型號）'); assert.equal(NO_MODEL_REPORTED_TEXT, '（那台沒有回報實際使用的型號）'); assert.ok(!t.includes('opus'))
  // 名單上那個新視窗回報的模型也叫「型號」（畫面上不再有「模型：」）
  assert.equal(launchProgressView(null, true, '小格', 'sonnet').text, '「小格」已經開好了（型號：sonnet），可以直接對話。')
  // 顯示名：呼叫端用那台的清單查到的名字；沒給就用代號
  assert.equal(launchProgressView(done, true, '小格', '', { label: 'Gemini 4 Argon (High)' }).text, '「小格」已經開好了（型號：Gemini 4 Argon (High)），可以直接對話。')
  assert.equal(launchProgressView(done, false, '小格', '', { label: 'Gemini 4 Argon (High)' }).text, '啟動好了（型號：Gemini 4 Argon (High)），等新夥伴上線…')
  assert.equal(launchProgressView({ status: 'ok' }, true, '小格', '', { label: 'X' }).text, '「小格」已經開好了，可以直接對話。', '沒有實際型號就不顯示 label')
  // 這一輪沒查到（row 是 null）時沿用之前拿到的
  assert.equal(launchProgressView(null, true, '小格', '', { used: 'opus' }).text, '「小格」已經開好了（型號：opus），可以直接對話。')
  // model_used 優先於名單上那個視窗回報的模型
  assert.equal(launchProgressView(done, true, '小格', 'other').text, '「小格」已經開好了（型號：gemini-4-argon-high），可以直接對話。')
  // 壞的 model_used 不採用
  assert.equal(modelUsedOf({ model_used: 'a b' }), ''); assert.equal(modelUsedOf({ model_used: 5 }), ''); assert.equal(modelUsedOf(null, 'x'), 'x')
})

test('實際型號的顯示名：用那台的清單（launcher.models）查 name；Claude 別名用別名名稱；查不到顯示代號並把代號寫進 console', () => {
  const l = launcher()
  assert.equal(usedModelLabel(l, 'gemini-4-argon-high'), 'Gemini 4 Argon (High)')
  assert.equal(usedModelLabel(l, ' gemini-4-argon-high '), 'Gemini 4 Argon (High)', '空白不影響')
  assert.equal(usedModelLabel(l, 'opus'), 'Opus', 'Claude 沒有清單：用別名名稱')
  assert.equal(logs.length, 0, '查到了就不寫 console')
  assert.equal(usedModelLabel(l, 'gemini-9-unknown'), 'gemini-9-unknown')
  assert.ok(logs.some(x => x.includes('gemini-9-unknown')), '查不到：代號寫進 console')
  assert.equal(usedModelLabel(null, 'x1'), 'x1'); assert.equal(usedModelLabel(l, ''), ''); assert.equal(usedModelLabel(l, undefined), '')
})

test('電腦版開好提示：只有那台回報了 model_used 才通知，內容是實際型號的顯示名；用右下角提示，不是擋畫面的對話框', () => {
  const track = [{ id: 'a', node: 'Q', name: '小格', model: 'gemini-x' }, { id: 'b', node: 'Q', name: '小文', model: 'opus' }, { id: 'c', node: 'Q', name: '小武', model: '' }]
  const launches = [{ id: 'a', status: 'ok', model_used: 'gemini-4-argon-high' }, { id: 'b', status: 'ok' }, { id: 'c', status: 'ok', model_used: 'a b' }, { id: 'd', status: 'failed', model_used: 'opus' }]
  const got = collectLaunchModelUsed(launches, track)
  assert.deepEqual(got, [{ id: 'a', node: 'Q', name: '小格', modelUsed: 'gemini-4-argon-high' }], '沒回報的（b）、格式不對的（c）、失敗的（d）都不通知；也不拿選的 gemini-x 頂替')
  assert.deepEqual(messageParts('launch_ok', launchOkSlots('小格', 'Gemini 4 Argon (High)')), { title: '「小格」在那台開好了', text: '型號：Gemini 4 Argon (High)' })
  assert.equal(messageParts('launch_ok', launchOkSlots('', 'x')).title, '「夥伴」在那台開好了')
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /for \(const ok of collectLaunchModelUsed\(rows, trackSnap\)\) showLaunchOkToast\(ok\)/, 'pollLaunchResults 接上開好的提示')
  assert.match(list, /const rows = \(body\?\.launches \?\? \[\]\)\.filter\(r => launchTrack\.value\.some\(t => t\.id === r\.id\) && !dialogWatching\(partnerDlg, r\.id\)\)/, '對話框看過結果或還在等的那一筆不跳（#2739）')
  assert.doesNotMatch(list, /launchOkNoticeText/, '不再用擋畫面的對話框')
  assert.match(list, /function showLaunchOkToast\(ok\) \{[\s\S]*?usedModelLabel\(remoteLaunchers\.value\[ok\.node\], ok\.modelUsed\)[\s\S]*?notifyLaunchOk\(/, '顯示名用那台的清單查、用右下角提示')
  assert.match(list, /model: body\.model \?\? ''/, '追蹤項目記下送出的型號')
})

function rig(answers) {
  const timers = [], calls = [], seen = []
  const loader = createModelLoader({
    where: 'remote', vendorLabel: v => v,
    fetch: async a => { calls.push(a); const x = answers.shift(); if (x instanceof Error) throw x; return x },
    onChange: (v, view) => seen.push({ v, ...view }),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimer: () => {},
  })
  return { loader, timers, calls, seen, last: () => seen[seen.length - 1] }
}
const src = e => ({ models: [e] })

test('別台的讀取器：讀不到時寫「那台」、按鈕叫「再查一次」並說明會定期更新；再問會重新向後台拿', async () => {
  const r = rig([src({ vendor: 'gemini', status: 'unavailable', code: 'not_installed', models: [] }), src(GEM)])
  await r.loader.load('gemini')
  assert.ok(r.last().note.startsWith('讀不到型號清單：那台電腦沒有安裝 Gemini')); assert.ok(r.last().note.includes(REMOTE_REFRESH_HINT))
  assert.equal(r.last().retryLabel, REMOTE_RETRY_LABEL); assert.equal(r.last().canRetry, true)
  await r.loader.load('gemini', { force: true })
  assert.equal(r.last().state, 'ready'); assert.equal(r.last().note, '')
  assert.deepEqual(r.calls[1], { vendor: 'gemini', force: true, retry: false })
})

test('別台的讀取器：pending 自動再問（retry:true 要重新向後台拿）；連問都 pending 就當讀不到並可再查一次', async () => {
  const p = src({ vendor: 'gemini', status: 'pending', models: [] })
  const r = rig([p, p, p, p, src(GEM)])
  await r.loader.load('gemini')
  assert.equal(r.last().state, 'pending'); assert.equal(r.calls[0].retry, false)
  for (let i = 0; i < 3; i++) { r.timers.at(-1).fn(); await new Promise(x => setImmediate(x)) }
  assert.deepEqual(r.calls.map(c => c.retry), [false, true, true, true])
  assert.equal(r.last().state, 'unavailable'); assert.ok(r.last().note.includes('那台電腦還在')|| r.last().note.includes('讀取逾時'))
  assert.equal(r.last().retryLabel, REMOTE_RETRY_LABEL)
  await r.loader.load('gemini', { force: true })
  assert.equal(r.last().state, 'ready')
})

test('別台的讀取器：fetch 丟錯誤＝讀不到（有白話、有再查一次），不是「版本較舊」', async () => {
  const r = rig([new Error('boom')])
  await r.loader.load('gemini')
  assert.equal(r.last().state, 'unavailable'); assert.equal(r.last().canRetry, true); assert.doesNotMatch(r.last().note, /較舊/)
})

// ---- 切換模型讀哪裡 ----
test('acpListWhere：工作者在這台＝本機、在別台＝摘要；Grok、沒有讀的管道、不知道自己是哪台＝輸入框；acpListVendor 的老行為不變', () => {
  const g = { node: 'W', engine: 'gemini', agent: 'x' }
  assert.equal(acpListWhere(g, { selfNode: 'H', canReadRemote: true }), 'remote')
  assert.equal(acpListWhere(g, { selfNode: 'H' }), '', '沒有讀別台的管道')
  assert.equal(acpListWhere({ ...g, node: 'H' }, { selfNode: 'H', canReadRemote: true }), 'local')
  assert.equal(acpListWhere({ ...g, node: 'H' }, { selfNode: 'H', canReadLocal: false, canReadRemote: true }), '')
  assert.equal(acpListWhere({ ...g, engine: 'grok' }, { selfNode: 'H', canReadRemote: true }), '')
  assert.equal(acpListWhere(g, { selfNode: '', canReadRemote: true }), '')
  assert.equal(acpListVendor({ ...g, node: 'H' }, { selfNode: 'H' }), 'gemini'); assert.equal(acpListVendor(g, { selfNode: 'H' }), '')
})

test('接線：手機開新夥伴有型號下拉與「再查一次」、電腦版別台也有；手機切換模型的 Gemini 清單讀摘要', () => {
  const list = jsSource('ui/pages/list/list.js'), lhtml = read('ui/pages/list/list.html')
  const track = read('ui/lib/mobile/launch-track.mjs')
  assert.match(track, /launchProgressView\(row, appeared, t\.name,[\s\S]*?\{ used, picked: t\.model, label \}\)/, '進度顯示實際型號（顯示名）')
  assert.match(track, /label = usedModelLabel\(launcherOf\(\), used\)/, '顯示名用那台的清單查')
  assert.match(list, /trackLaunch\(t, \{\n\s*api, friends: \(\) => friends\.value, launcherOf: \(\) => remoteLaunchers\.value\[t\.node\],/, '清單是那台回報的')
  assert.match(list, /remoteLaunchModelChoice\(dlgRemoteLauncher\.value, dlgRow\.value, dlgAuto\.value\.run\)/)
  assert.match(list, /model = launchModelPick\.value\n[\s\S]*remoteLaunchRequest\([^\n]*, model \}\)/, '電腦版別台送出帶型號')
  assert.match(read('ui/lib/partner/partner-ops-ui.mjs'), /machinesByNode\(await props\.api\.launchers\(\)\)\[props\.friend\.node\]/, '別台工作者的清單向後台問 launchers')
})

test('守門：電腦版送出別台前，選的型號已不在清單裡就擋下（不悄悄改成不指定型號），且擋在組請求之前', () => {
  const list = jsSource('ui/pages/list/list.js')
  const guard = list.indexOf('if (partnerDlg.model && !launchModelPick.value) { partnerDlg.error = MODEL_PICK_ERR; return }')
  assert.ok(guard > 0, '送出時要有「選了卻不在清單」的把關')
  const build = list.indexOf('remoteLaunchRequest({ node, profile', guard)
  assert.ok(build > guard && list.indexOf('localLaunchRequest(auto', guard) > guard, '把關要在組這台、別台的請求之前')
})

test('守門：換電腦時型號清單重置——電腦版 watch 要盯 partnerDlg.node 並清掉兩個讀取器與兩份結果', () => {
  const list = jsSource('ui/pages/list/list.js')
  const m = list.match(/watch\(\(\) => \[partnerDlg\.open, partnerDlg\.node\], \(\) => \{([^\n]*)\}\)/)
  assert.ok(m, 'watch 的來源要含 partnerDlg.open 與 partnerDlg.node')
  for (const part of ['modelLoader.reset()', 'remoteModelLoader.reset()', 'launchModelViews.value = {}', 'remoteModelViews.value = {}']) {
    assert.ok(m[1].includes(part), `換電腦要清：${part}`)
  }
})

test('#1917 自己的程式裝了沒、登入了沒：看那台回報的背景開法；舊版沒回報就當沒裝，沒說登入就是不知道', () => {
  const of = (...profiles) => ownProgramOf({ profiles }, 'minimax')
  assert.deepEqual(of({ id: 'minimax', engine: 'minimax', mode: 'background', login: 'in' }), { installed: true, login: 'in' })
  assert.deepEqual(of({ id: 'minimax', engine: 'minimax', mode: 'background', login: 'out' }), { installed: true, login: 'out' })
  for (const login of ['unknown', 'yes', undefined]) assert.deepEqual(of({ id: 'minimax', engine: 'minimax', mode: 'background', login }), { installed: true, login: 'unknown' })
  for (const p of [{ id: 'pi', engine: 'pi', mode: 'window' }, { id: 'minimax', engine: 'minimax', mode: 'term' }, null]) assert.deepEqual(of(p), { installed: false, login: 'unknown' })
  assert.deepEqual(of({ id: 'minimax', engine: 'acp', mode: 'background', login: 'in' }), { installed: true, login: 'in' }, '電腦端回報背景程式時 engine 是 acp')
  assert.deepEqual(ownProgramOf(null, 'minimax'), { installed: false, login: 'unknown' })
})
