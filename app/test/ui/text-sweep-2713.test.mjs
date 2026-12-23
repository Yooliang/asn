// #2713 審查後的全域用字掃描：單複數、「這台電腦」、死路上的「再試」、內部詞。每條都是「拿掉修正就紅」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildLocalNotices, runLocalConfirm, dismissNote, DISMISS_NOTE, DISMISS_NOTE_ONE } from '../../ui/lib/notice/notice-local.mjs'
import { FILL_NOT_LISTED } from '../../ui/lib/partner/keyless-watch.mjs'
import { BAD_REQUEST_TEXT, isBadRequest } from '../../ui/lib/notice/plain-errors.mjs'
import { opErrorText, opProgressView, isNoPartnerTarget, NO_PARTNER_WINDOW_HEAD, NO_PARTNER_ID_HEAD, OUTSIDE_CONFIG_HEAD, REMOVE_HALF_HEAD, KEY_SHARED_HEAD } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { TEXT, createTaskManager, initialState } from '../../ui/lib/tasks/task-manager.mjs'
import { PID } from '../fake-relay.mjs'
import { SOURCES, readTable } from '../../../ci/gen-i18n-catalog.mjs'

const rootUrl = new URL('../../', import.meta.url)
const read = f => readFileSync(new URL(f, rootUrl), 'utf8').replace(/\r\n/g, '\n')
const quietInfo = async fn => { const i = console.info; console.info = () => {}; try { return await fn() } finally { console.info = i } }

test('_2702_補好但沒放回名單_第一行寫這台電腦', () => {
  const [row] = buildLocalNotices({ keyless: { removable: [], config: [], stuck: { names: ['甲'], text: FILL_NOT_LISTED } } })
  assert.ok(row.lines[0].startsWith('這台電腦上，甲：'), row.lines[0])
  // 前面已經有一行「這台電腦上」時不重複
  const [two] = buildLocalNotices({ keyless: { removable: [], config: ['乙'], stuck: { names: ['甲'], text: FILL_NOT_LISTED } } })
  assert.ok(two.lines[0].startsWith('這台電腦上，')); assert.ok(!two.lines[1].startsWith('這台電腦上'))
})

test('_2702_關掉的說明單複數分開_1 位寫這一位_2 位以上寫這幾位', () => {
  assert.equal(dismissNote(1), DISMISS_NOTE_ONE); assert.equal(dismissNote(2), DISMISS_NOTE)
  assert.doesNotMatch(DISMISS_NOTE_ONE, /這幾位/)
  const one = buildLocalNotices({ keyless: { removable: ['甲'], config: [] } })[0]
  assert.doesNotMatch(one.note, /這幾位/); assert.match(one.note, /這一位/)
  const many = buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] } })[0]
  assert.match(many.note, /這幾位/)
  const un1 = buildLocalNotices({ unnumberedList: [{ node: 'N', name: 'a' }] })[0]
  assert.doesNotMatch(un1.note, /這幾位/); assert.doesNotMatch(un1.text, /這幾位|它們/); assert.match(un1.text, /這一位現在不在名單上/)
  const un2 = buildLocalNotices({ unnumberedList: [{ node: 'N', name: 'a' }, { node: 'N', name: 'b' }] })[0]
  assert.match(un2.text, /這幾位現在不在名單上/); assert.match(un2.note, /這幾位/)
})

test('_2702_標題人數用去重後的唯一人數_重複項不會讓標題與單複數對不上', () => {
  const dup = [{ node: 'N', name: 'a' }, { node: 'N', name: 'a' }]
  const [r] = buildLocalNotices({ unnumberedList: dup })
  assert.equal(r.title, '有 1 位夥伴暫時不在名單上'); assert.match(r.text, /這一位現在不在名單上/); assert.doesNotMatch(r.text, /這幾位/)
  const [r3] = buildLocalNotices({ unnumberedList: [...dup, { node: 'N', name: 'b' }, { node: 'M', name: 'a' }] })
  assert.equal(r3.title, '有 3 位夥伴暫時不在名單上'); assert.match(r3.text, /這幾位/)
})

test('_2702_名字夾在中文句子裡_英文名前後留一個空格_中文名不留', () => {
  const T = (keyless) => buildLocalNotices({ keyless: { removable: [], config: [], ...keyless } })[0].lines.join('\n')
  assert.match(T({ config: ['Gemini'] }), /^這台電腦上，Gemini 的設定不完整/)
  assert.match(T({ config: ['甲'] }), /^這台電腦上，甲的設定不完整/); assert.doesNotMatch(T({ config: ['甲'] }), /甲 的/)
  assert.match(T({ config: ['甲', '乙'] }), /^這台電腦上，甲、乙這 2 位的設定/)
  assert.match(T({ config: ['Gemini', 'Grok'] }), /^這台電腦上，Gemini、Grok 這 2 位的設定/)
  assert.match(T({ removable: ['Gemini'] }), /有 1 位舊的 Gemini 夥伴/)
  assert.match(T({ removable: ['甲'] }), /有 1 位舊的甲夥伴/); assert.doesNotMatch(T({ removable: ['甲'] }), /的 甲|甲 夥伴/)
  assert.match(T({ removable: ['甲', 'Grok'] }), /舊的甲、Grok 夥伴/)
})

test('_2702_結果提示單複數_補好 1 位寫它_移除失敗剩 1 位不寫有些', async () => {
  const seen = []
  await runLocalConfirm({ id: 'fill' }, { watch: { fill: async () => ({ ok: true, count: 1 }) }, keyless: {}, show: (k, t) => seen.push(t) })
  await runLocalConfirm({ id: 'fill' }, { watch: { fill: async () => ({ ok: true, count: 2 }) }, keyless: {}, show: (k, t) => seen.push(t) })
  await runLocalConfirm({ id: 'remove' }, { watch: { remove: async () => true }, keyless: { failed: true, removable: ['甲'] }, show: (k, t) => seen.push(t) })
  assert.match(seen[0], /它回到名單/); assert.doesNotMatch(seen[0], /它們/)
  assert.match(seen[1], /它們回到名單/)
  assert.doesNotMatch(seen[2], /有些/); assert.match(seen[2], /這位舊夥伴/)
})

test('_2702_送出內容不合格_夥伴操作與帳號切換同一句_不接重試', async () => {
  assert.ok(isBadRequest('partner_op HTTP 400 bad_request'))
  assert.equal(opErrorText('partner_op HTTP 400 bad_request'), BAD_REQUEST_TEXT)
  assert.equal(acctErrorText(new Error('acct_switch HTTP 400 bad_request')), BAD_REQUEST_TEXT)
  assert.equal(switchFailReason({ error: 'HTTP 400 bad_request' }), BAD_REQUEST_TEXT)
  assert.match(BAD_REQUEST_TEXT, /更新到最新版/); assert.doesNotMatch(BAD_REQUEST_TEXT, /不合格|再按|重試/)
  const friend = { node: 'H', agent: '小文', partnerId: PID('H', '小文'), status: 'online', engine: 'claude' }
  const v = await quietInfo(() => runPartnerOp({ partnerOp: async () => { throw new Error('partner_op HTTP 400 bad_request') } }, friend, 'rename', { newName: '新名' }))
  assert.equal(v.text, `沒有成功：${BAD_REQUEST_TEXT}`); assert.equal(v.noRetry, true,'再按一次不會好，手機不接「再按一次就會重試」')
  // 暫時性的失敗照舊可重試
  const t = await quietInfo(() => runPartnerOp({ partnerOp: async () => { throw new Error('partner_op HTTP 500 internal') } }, friend, 'rename', { newName: '新名' }))
  assert.ok(!t.noRetry)
  // 三處不再各寫一份
  for (const f of ['ui/lib/partner/partner-ops.mjs', 'ui/lib/account/acct-error.mjs', 'ui/lib/account/switch-result.mjs']) assert.match(read(f), /bad_request: BAD_REQUEST_TEXT/, f)
})

test('_2702_帳號錯誤不顯示錯誤代碼與英文原文', () => {
  assert.doesNotMatch(acctErrorText(new Error('acct_switch HTTP 502 weird')), /502|錯誤代碼/)
  assert.doesNotMatch(acctErrorText(new Error('socket hang up')), /socket/)
  assert.doesNotMatch(switchFailReason({ code: 'no_id' }), /登記|代號|編號|名單|重新整理/)
})

test('_2702_手機帳號切換沒收到_只留 switchFailReason 一份句子', () => {
  assert.doesNotMatch(read('ui/lib/mobile/mobile-acct.mjs'), /後台沒有收到這次切換/)
  assert.match(read('ui/lib/mobile/mobile-acct.mjs'), /switchFailReason\(\{ code: 'no_id' \}\)/)
})

test('_2702_叫醒與曾經開過的舊版視窗_句子不叫人去關掉（視窗已經關了）', () => {
  assert.equal(TEXT.noCodeWake, '這位是舊版開的，不能從這裡叫醒；請到那台電腦重新開一個')
  assert.doesNotMatch(TEXT.noCodeWake, /關掉/); assert.match(TEXT.noCode, /關掉/)
  const src = read('ui/lib/tasks/task-manager.mjs')
  assert.equal([...src.matchAll(/TEXT\.noCodeWake/g)].length, 2, '叫醒與曾經開過兩處')
  const none = createTaskManager({ api: {}, getFriends: () => [], getSelfNode: () => 'H', getOpsCtx: () => ({}), state: { ...initialState(), open: true } })
  return none.wake('').then(() => assert.equal(none.state.wakeNote, TEXT.noCodeWake))
})

// 還原驗證：拿掉 opProgressView 裡 isNoPartnerTarget 那一行，組合後的畫面會多出「，再按一次就會重試」而紅
test('_2702_找不到夥伴視窗與找不到對象_走完 opProgressView 加 runBanner 不再接重試句', () => {
  const rs = read('src-tauri/src/bridge/partner_ops.rs')
  for (const [name, head] of [['NO_PARTNER_WINDOW', NO_PARTNER_WINDOW_HEAD], ['NO_PARTNER_ID', NO_PARTNER_ID_HEAD]]) {
    const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(rs)
    assert.ok(m && m[1].startsWith(head), `${name} 與前端句首同字：${m?.[1]}`)
    const v = opProgressView({ status: 'failed', detail: m[1] }, { op: 'rename' })
    assert.equal(v.noRetry, true)
    const b = runBanner({ op: 'rename', name: '小文', view: v })
    assert.equal(b.text, `沒有成功：${m[1]}`); assert.doesNotMatch(b.text, /再按一次就會重試/)
  }
  // 對照：一般失敗（會好的）照舊接重試句，證明上面不是 runBanner 永遠不接
  assert.match(runBanner({ view: opProgressView({ status: 'failed', detail: '電腦忙著' }, { op: 'rename' }) }).text, /再按一次就會重試/)
  // 送出當下就丟出同一句的路徑
  assert.ok(isNoPartnerTarget('找不到這位夥伴的視窗，可能已經關閉了。'))
})

test('_2702_另外設定的夥伴改名與移除被擋_走完 opProgressView 加 runBanner 不接重試句、說去那台電腦的設定裡改', () => {
  const rs = read('src-tauri/src/bridge/engines/acp_admin.rs')
  const sentences = [...rs.matchAll(/const (?:RENAME|REMOVE)_OUTSIDE_CONFIG: &str = "(這位是另外設定的[^"]*)";/g)].map(m => m[1])
  assert.equal(sentences.length, 2, `Rust 端兩句都找得到：${sentences}`)
  assert.ok(sentences.every(s => s.startsWith(OUTSIDE_CONFIG_HEAD)), '與前端句首同字')
  for (const [op, s] of [['rename', sentences.find(x => x.includes('改名'))], ['remove', sentences.find(x => x.includes('移除'))]]) {
    assert.ok(s, op)
    const v = opProgressView({ status: 'failed', detail: s }, { op })
    assert.equal(v.noRetry, true, op)
    const b = runBanner({ op, name: '小文', view: v })
    assert.match(b.text, /請到那台電腦/, op)
    assert.doesNotMatch(b.text, /再按一次就會重試|稍後再/, op)
  }
})

test('_2702_移除半途失敗與設定重複_走完 opProgressView 加 runBanner 不接重試句', () => {
  const admin = read('src-tauri/src/bridge/engines/acp_admin.rs')
  const half = [...admin.matchAll(/const REMOVE_HALF_\w+: &str = "([^"]+)";/g)].map(m => m[1])
  const shared = /pub const KEY_SHARED: &str = "([^"]+)";/.exec(admin)?.[1]
  assert.equal(half.length, 3, `三句都找得到：${half}`)
  assert.ok(half.every(s => s.startsWith(REMOVE_HALF_HEAD)), '與前端句首同字')
  assert.ok(shared?.startsWith(KEY_SHARED_HEAD), `${shared}`)
  for (const s of [...half, shared]) {
    assert.ok(s.length <= 80, s)
    const v = opProgressView({ status: 'failed', detail: s }, { op: 'remove' })
    assert.equal(v.noRetry, true, s)
    const b = runBanner({ op: 'remove', name: '小文', view: v })
    assert.ok(b.text.includes(s), `${b.text}`)
    assert.doesNotMatch(b.text, /再按一次就會重試|稍後再|重新整理|重啟/, s)
    assert.doesNotMatch(s, /\.json|編號|名冊|worker|partner|重新整理/, s)
  }
})

test('_2702_群組的資料格式不對與夥伴操作同一句', () => {
  assert.match(read('ui/lib/rooms/groups.mjs'), /bad_request: BAD_REQUEST_TEXT/)
})

// ---------- 全域字串守門 ----------
const INTERNAL = /編號|名冊|登記|舊筆|設定檔|agents\.json|\.log\b|bad_request|HTTP \d|無頭|worker|partner|重新整理|\bpid\b/
const stripComments = line => line.replace(/\/\/.*$/, '')
const literals = line => [...stripComments(line).matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map(m => m[2]).filter(s => /[一-鿿]/.test(s))

// 使用者看得到的白話檔（#2702／#2710／#2704 流程）：字串常數與句子不得含內部詞。log、console 那幾行不算。
// 白名單：{ 檔案: [允許的句子片段] }，每項寫原因
const UI_FILES = ['ui/lib/notice/notice-local.mjs', 'ui/lib/notice/plain-errors.mjs', 'ui/lib/partner/keyless-watch.mjs', 'ui/lib/partner/archive.mjs', 'ui/lib/account/acct-error.mjs', 'ui/lib/account/switch-result.mjs', 'ui/lib/mobile/mobile-acct.mjs', 'ui/lib/partner/partner-ops.mjs', 'ui/lib/rooms/groups.mjs', 'ui/lib/partner/partner-ops-ui.mjs', 'ui/lib/launch/model-switch.mjs', 'ui/lib/mobile/mobile-launch.mjs', 'ui/lib/tasks/task-manager.mjs']
const UI_ALLOW = {
  // v.log 陣列的內容只進 log、不上畫面（畫面句是同一行的 v.text）；測試 partner-ops.test 釘住「設定檔沒改改放 log」
  'ui/lib/partner/partner-ops.mjs': ['設定檔沒改'],
  // 任務管理本來就列出程序編號，讓人分辨同名的程序
  'ui/lib/tasks/task-manager.mjs': ['程序編號', '（編號 ${o.pid}）'],
}
// log 行不算；用字界 \blog\( 只擋 log( 本身，dialog( 這類名字結尾剛好是 log 的呼叫不會被誤放過
const isLogLine = line => /console\.|\blog\(|\bwarn\(/.test(line)
test('_2702_全域守門_使用者可見的白話檔不含內部詞', () => {
  const hits = []
  for (const f of UI_FILES) for (const [i, line] of read(f).split('\n').entries()) {
    if (/^\s*(\/\/|\*|\/\*|import)/.test(line) || isLogLine(line)) continue
    for (const s of literals(line)) if (INTERNAL.test(s) && !(UI_ALLOW[f] ?? []).some(a => s.includes(a))) hits.push(`${f}:${i + 1} ${s}`)
  }
  assert.deepEqual(hits, [])
})

const ZH_HANT_ALLOW = {}
export function zhHantInternalHits(table, allow = ZH_HANT_ALLOW) {
  return Object.entries(table).filter(([key, text]) => INTERNAL.test(text) && !(key in allow)).map(([key, text]) => `${key} ${text}`)
}
test('#6707_全域守門_繁中字串表每個值不含內部詞_放行以鍵名登記', () => {
  const file = SOURCES['zh-Hant']
  const table = readTable(readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8'), file)
  assert.ok(Object.keys(table).length > 0, '繁中字串表讀起來是空的')
  assert.deepEqual(zhHantInternalHits(table), [])
  assert.deepEqual(Object.keys(ZH_HANT_ALLOW).filter(key => !(key in table) || !INTERNAL.test(table[key])), [], '放行清單有對不到現行字串表的鍵')
  assert.deepEqual(zhHantInternalHits({ 'x.y': '請看名冊' }), ['x.y 請看名冊'])
  assert.deepEqual(zhHantInternalHits({ 'x.y': '請看名冊' }, { 'x.y': '理由' }), [])
})

const RS_FILES = ['bridge/engines/acp.rs', 'bridge/engines/acp_admin.rs', 'bridge/engines/acp_admin/fill.rs', 'bridge/engines/mod.rs', 'bridge/partner_ops.rs', 'bridge/partner_ops/addressed.rs', 'bridge/partner_ops/resume_ops.rs', 'bridge/engines/partner_queue.rs', 'bridge/engines/pi_adopt.rs', 'bridge/engines/acp_worker.rs', 'bridge/engines/acp_worker/admin.rs', 'bridge/engines/grok_adopt.rs', 'bridge/partner_ops/engine_ops.rs', 'launch/awaiting.rs', 'bridge/launcher/cancel.rs', 'launch/stuck_resume.rs', 'launch/auto_resume.rs', 'bridge/core/identity/withheld.rs', 'launch/switch.rs', 'launch/term_adopt.rs', 'launch/win_term.rs', 'bridge/engines/pi.rs', 'launch/mod.rs', 'accounts/account.rs']
const RS_ALLOW = {
  'bridge/engines/acp_admin/fill.rs': ['缺少 workers 陣列', 'workers 位置對不上', '在原文裡不是物件', '備份之後、寫入之前設定檔被改過', '備份之後、寫入之前讀不到設定檔', '=補編號', '已替設定檔補固定編號', '設定檔讀不到', '設定檔不是 UTF-8', '設定檔不是合法的 JSON', '設定檔裡沒有這一筆', '設定檔裡有兩筆同一個固定編號', '沒有 name', '已改設定檔裡的名字'],
  'bridge/engines/acp_admin.rs': ['=名冊寫不進去', '=接手名冊寫不進去', '=名冊', '=接手名冊', '=設定檔寫不進去', '=設定檔'],
}
const rsAllowed = (f, s) => (RS_ALLOW[f] ?? []).some(a => (a.startsWith('=') ? s === a.slice(1) : s.includes(a)))

/**
 * 只略過「#[cfg(test)] 緊接 mod 名字 { ... }」的內嵌測試區塊（逐行追蹤大括號深度，字串與字元字面值裡的括號不算）。
 * `#[cfg(test)] mod xxx;`（測試在別的檔）只略過那兩行；#[cfg(test)] 掛在函式、trait 方法上的不當成測試區塊，後面照掃。
 * 回傳與原檔同樣行數的陣列（被略過的行換成空字串），行號才對得上原檔
 */
// 限制：braces() 不處理 raw string（r#"…"#）；字串裡有不成對的大括號時深度會算錯，目前被掃的檔案沒有這種寫法
export function rustProductionLines(src) {
  const lines = src.split('\n'), out = []
  const braces = l => { const t = l.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])'/g, "''").replace(/\/\/.*$/, ''); return (t.match(/\{/g) ?? []).length - (t.match(/\}/g) ?? []).length }
  for (let i = 0; i < lines.length; i++) {
    const inlineMod = /^\s*#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*(\{|;)?/.exec(lines[i])
    let modLine = -1
    if (inlineMod) modLine = i
    else if (/^\s*#\[cfg\(test\)\]\s*$/.test(lines[i])) {
      let j = i + 1
      while (j < lines.length && /^\s*(#\[.*\]\s*)?$/.test(lines[j])) j++   // 中間夾空行或別的屬性
      if (j < lines.length && /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*(\{|;)/.test(lines[j])) modLine = j
    }
    if (modLine < 0) { out.push(lines[i]); continue }
    for (let k = i; k < modLine; k++) { out.push(''); i = k }   // 屬性行本身
    i = modLine
    out.push('')
    if (/;\s*(\/\/.*)?$/.test(lines[modLine]) && !/\{/.test(lines[modLine])) continue   // mod xxx;
    let depth = braces(lines[modLine])
    while (depth > 0 && i + 1 < lines.length) { i++; depth += braces(lines[i]); out.push('') }
  }
  return out
}
const rsViolations = (f, src) => {
  const hits = []
  for (const [i, line] of rustProductionLines(src).entries()) {
    // 「是不是寫記錄的行」只看程式碼，字串內容先拿掉：句子裡提到 bridge.log 不能讓整行免檢
    const code = line.replace(/"(?:\\.|[^"\\])*"/g, '""')
    if (/^\s*(\/\/|\*)/.test(line) || /\blog\(|elog!|eprintln|println|tracing::|warn!|info!|debug!|\.log\b|store\.note\(/.test(code)) continue   // store.note(…) 是寫進 ui／bridge log 的出口
    for (const s of literals(line)) if (INTERNAL.test(s) && !rsAllowed(f, s)) hits.push(`${f}:${i + 1} ${s}`)
  }
  return hits
}
test('_2720_守門_句子裡提到記錄檔不能讓整行免檢_寫記錄的行照舊略過', () => {
  const hits = rsViolations('x.rs', ['const A: &str = "名冊壞了，請看 bridge.log";', 'self.log.line("名冊寫不進去");', 'const B: &str = "請看這台的 bridge.log";'].join('\n'))
  assert.deepEqual(hits, ['x.rs:1 名冊壞了，請看 bridge.log', 'x.rs:3 請看這台的 bridge.log'])
})
test('_2702_全域守門_Rust 回給畫面的白話句不含內部詞', () => {
  const hits = []
  for (const f of RS_FILES) hits.push(...rsViolations(f, read(`src-tauri/src/${f}`)))
  assert.deepEqual(hits, [])
})

// 還原驗證：把 rustProductionLines 換回「第一個 #[cfg(test)] 之後全不掃」，這三條會紅（樣本裡後面的違規句掃不到）
test('_2702_守門掃描範圍_cfg(test) 掛在函式或 mod 外部檔宣告上時，後面的違規句照樣掃到', () => {
  const sample = [
    'trait T {',
    '    #[cfg(test)]',
    '    fn probe(&self);',
    '}',
    '#[cfg(test)]',
    'mod golden;',
    'fn user_text() -> &\'static str { "找不到編號" }',
    '#[cfg(test)]',
    'mod tests {',
    '    fn f() { let s = "{"; let t = "編號"; }',
    '    #[test] fn g() { assert!(true); }',
    '}',
    'fn after_tests() -> &\'static str { "bad_request 來了" }',
  ].join('\n')
  const prod = rustProductionLines(sample)
  assert.equal(prod.length, sample.split('\n').length, '行號與原檔對得上')
  assert.ok(prod[2].includes('fn probe'), 'trait 方法上的 cfg(test) 不是測試區塊，不略過')
  assert.equal(prod[5], ''); assert.equal(prod[9], '', '測試區塊整段略過（含字串裡的大括號）')
  const hits = rsViolations('x.rs', sample)
  assert.equal(hits.length, 2, hits.join('\n')); assert.match(hits[0], /x\.rs:7 找不到編號/); assert.match(hits[1], /x\.rs:13 bad_request/)
})
test('_2702_守門掃描範圍_真實檔案掃到的行數不是只有第一個 cfg(test) 之前那一小段', () => {
  for (const f of RS_FILES) {
    const src = read(`src-tauri/src/${f}`), all = src.split('\n').length, scanned = rustProductionLines(src).filter(l => l !== '').length
    const firstCut = src.split('\n').findIndex(l => l.includes('#[cfg(test)]'))
    const lastMod = src.split('\n').findLastIndex(l => /^\s*mod\s+\w+\s*\{/.test(l) || /^\s*#\[cfg\(test\)\]/.test(l))
    assert.ok(scanned > 0, f)
    // 守門以前在第一個 cfg(test) 截斷：acp_admin.rs 第 26 行就截了。現在掃到的行數要比那個截斷點大得多（或整檔沒有 cfg(test)）
    if (firstCut >= 0 && firstCut < all / 2) assert.ok(scanned > firstCut + 20 || scanned >= all * 0.3, `${f}: 掃 ${scanned}／${all} 行，第一個 cfg(test) 在 ${firstCut + 1}（最後一個在 ${lastMod + 1}）`)
  }
})

export function sweepSourceProblems(files, readOne) {
  if (!Array.isArray(files) || files.length === 0) return ['掃描清單是空的']
  const problems = []
  for (const f of files) {
    let src
    try { src = readOne(f) } catch (e) { problems.push(`${f} 讀不到（${e.code || e.message}）`); continue }
    if (typeof src !== 'string' || src.trim() === '') problems.push(`${f} 是空的或只有空白`)
  }
  return problems
}
test('#6708_全域守門_UI_FILES與RS_FILES每支都存在且不是空的_清單空了也紅', () => {
  assert.deepEqual(sweepSourceProblems(UI_FILES, f => read(f)), [])
  assert.deepEqual(sweepSourceProblems(RS_FILES, f => read(`src-tauri/src/${f}`)), [])
  assert.deepEqual(Object.keys(UI_ALLOW).filter(f => !UI_FILES.includes(f)), [])
  assert.deepEqual(Object.keys(RS_ALLOW).filter(f => !RS_FILES.includes(f)), [])
  assert.deepEqual(sweepSourceProblems([], () => 'x'), ['掃描清單是空的'])
  assert.deepEqual(sweepSourceProblems(['a.mjs', 'b.mjs', 'c.mjs'], f => { if (f === 'a.mjs') throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return f === 'b.mjs' ? ' \n' : 'const x = 1' }), ['a.mjs 讀不到（ENOENT）', 'b.mjs 是空的或只有空白'])
})
