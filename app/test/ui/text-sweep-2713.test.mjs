import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { buildLocalNotices, runLocalConfirm, dismissNote, DISMISS_NOTE, DISMISS_NOTE_ONE } from '../../ui/lib/notice/notice-local.mjs'
import { FILL_NOT_LISTED } from '../../ui/lib/partner/keyless-watch.mjs'
import { BAD_REQUEST_TEXT, isBadRequest } from '../../ui/lib/notice/plain-errors.mjs'
import { opErrorText, opProgressView, isNoPartnerTarget, NO_PARTNER_WINDOW_HEAD, NO_PARTNER_ID_HEAD, OUTSIDE_CONFIG_HEAD, REMOVE_HALF_HEAD, KEY_SHARED_HEAD_NEW } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { briefWhy as briefWhyForTest } from '../../ui/lib/partner/partner-menu.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { TEXT, createTaskManager, initialState } from '../../ui/lib/tasks/task-manager.mjs'
import { PID } from '../fake-relay.mjs'
import { SOURCES, readTable } from '../../../ci/gen-i18n-catalog.mjs'
import { isRustTestFile, rustProd, rustProductionLines } from '../helpers/rust-source-scan.mjs'
export { rustProductionLines }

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
  const told = []
  const none = createTaskManager({ tell: (...a) => { told.push(a) }, api: {}, getFriends: () => [], getSelfNode: () => 'H', getOpsCtx: () => ({}), state: { ...initialState(), open: true } })
  return none.wake('').then(() => assert.deepEqual(told, [[TEXT.noCodeWake, 'fail']]))
})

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
  assert.ok(shared?.startsWith(KEY_SHARED_HEAD_NEW), `${shared}`)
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

const listFiles = dir => readdirSync(new URL(dir, rootUrl), { recursive: true }).map(f => f.replaceAll('\\', '/')).sort()
const isTail = (file, tail) => `/${file}`.endsWith(`/${tail}`)
const allowedIn = (allow, f, s) => Object.entries(allow).some(([tail, list]) => isTail(f, tail) && list.some(a => (a.startsWith('=') ? s === a.slice(1) : s.includes(a))))
const sharedTails = (tails, files) => tails.filter(t => files.filter(f => isTail(f, t)).length > 1)

const COPIED = '命令列印給 AI 看的話，編號要照抄進下一個指令'
const ZH_HANT_ALLOW = Object.fromEntries([
  'codex_mail.find',
  'codex_mail.find_name',
  'codex_mail.find_open',
  'codex_mail.room',
  'mail.send_ways',
  'room.open_bad_peer',
  'room.open_line',
  'room.open_no_peer',
  'room.open_not_yet',
  'room.open_owner',
  'room.open_usage',
  'room.pair_not_mine',
  'send.example',
  'send.pair_bad_ref',
  'send.pair_no_letter',
  'send.pair_not_member',
  'send.use_room_next',
  'who.rooms_unread',
].map(key => [key, COPIED]))
const zhHant = () => readTable(readFileSync(new URL(`../../../${SOURCES['zh-Hant']}`, import.meta.url), 'utf8'), SOURCES['zh-Hant'])
const allowedInCatalog = Object.keys(ZH_HANT_ALLOW).map(key => `=${JSON.stringify(zhHant()[key] ?? '').slice(1, -1)}`)

const UI_FILES = listFiles('ui/').filter(f => /\.m?js$/.test(f) && !f.startsWith('vendor/')).map(f => `ui/${f}`)
const UI_ALLOW_BY = [
  { why: '字串表合出來的檔，照 ZH_HANT_ALLOW 登記的鍵放行', files: { 'i18n/catalog.mjs': allowedInCatalog } },
  { why: '只進 log，不上畫面', files: { 'partner-ops.mjs': ['設定檔沒改'] } },
  { why: '給寫程式的人看的說明或檢查，不上畫面', files: { 'rust-events.mjs': ['{joined, by_node}（', '陣列 [{id,who,window,input,partnerId}]（'], 'setting-needs.mjs': ['ITEM_NEEDS 重複登記'] } },
  { why: '編號就是要給人看的：分辨同名的程序、兩台設備核對是不是同一件授權', files: { 'task-manager.mjs': ['程序編號', '（編號 ${o.pid}）'], 'auth-words.mjs': ['=（編號 ${id}）'], 'account/relogin-drawer.mjs': ['=${t}（編號 '] } },
  { why: '網頁版叫人重新整理瀏覽器頁面，或手機下拉的動作名稱', files: { 'web/web-boot-fail-tag.mjs': ['重新整理</button>'], 'web/web-login.mjs': ['重新整理這一頁就會接著登入'], 'browser-notify.mjs': ['請重新整理頁面再試一次'], 'settings-cats.mjs': ['=重新整理就是最新版'], 'update-panel.mjs': ['重新整理頁面就是最新版'], 'guides/settings.mjs': ['網頁版重新整理就是最新版'], 'mobile.mjs': ['=下拉重新整理', '=放開重新整理'] } },
  { why: '按鈕名稱就叫重新整理，說明文字要跟它同字', files: { 'cloud-channels.mjs': ['=重新整理', '再按「重新整理」'], 'device/web-sessions.mjs': ['=重新整理'], 'guides/partners.mjs': ['再按「重新整理」'] } },
  { why: '說明設備與帳號的關係，或指明要改哪個檔、看哪個檔', files: { 'host-approve.mjs': ['會被登記為你本人的設備', '這台之前登記過另一把金鑰', '一併登記為你本人的設備'], 'pi-setup.mjs': ['這會修改 pi 的設定檔'] } },
  { why: '以前沒掃過，句子還沒改成白話（#6848）', files: { 'device-rename.mjs': ['設定檔暫時讀不到，名字這次沒有存下來'], 'onboard.mjs': ['設定檔暫時讀不到，這次沒有存'], 'collab.mjs': ['但清單沒能重新整理'], 'term-ask.mjs': ['內容已經變了，請重新整理後再確認'], 'web-attach.mjs': ['=ASN 沒有給附件編號', '=附件編號格式不對'], 'web-commands.mjs': ['=夥伴編號格式不對：${partner}'] } },
]
const UI_ALLOW = Object.assign({}, ...UI_ALLOW_BY.map(g => g.files))
const isLogLine = line => /console\.|\blog\(|\bwarn\(/.test(line)
test('_2702_全域守門_app/ui 每支程式的中文句子不含內部詞', () => {
  assert.ok(UI_FILES.length >= 420, `只掃到 ${UI_FILES.length} 支，app/ui 可能沒掃全`)
  const hits = []
  for (const f of UI_FILES) for (const [i, line] of read(f).split('\n').entries()) {
    if (/^\s*(\/\/|\*|\/\*|import)/.test(line) || isLogLine(line)) continue
    for (const s of literals(line)) if (INTERNAL.test(s) && !allowedIn(UI_ALLOW, f, s)) hits.push(`${f}:${i + 1} ${s}`)
  }
  assert.deepEqual(hits, [])
})

const BG_OLD = /工作者|內建通道/
const BG_ALLOW = {
  'partner-ops.mjs': ['有兩位工作者的設定重複了', '關閉內建通道工作者：只結束這次執行的程序'],
}
test('#7940_守門_app/ui 中文句子不再寫工作者或內建通道_舊版比對與log除外', () => {
  const hits = []
  for (const f of UI_FILES) for (const [i, line] of read(f).split('\n').entries()) {
    if (/^\s*(\/\/|\*|\/\*|import)/.test(line) || isLogLine(line)) continue
    for (const s of literals(line)) if (BG_OLD.test(s) && !allowedIn(BG_ALLOW, f, s)) hits.push(`${f}:${i + 1} ${s}`)
  }
  assert.deepEqual(hits, [])
  const table = readTable(readFileSync(new URL(`../../../${SOURCES['zh-Hant']}`, import.meta.url), 'utf8'), SOURCES['zh-Hant'])
  assert.deepEqual(Object.entries(table).filter(([, v]) => BG_OLD.test(v)), [], '繁中字串表也不寫舊叫法')
  assert.equal(briefWhyForTest('這個內建通道的工作者已離線，現在不能「改名」'), '背景夥伴已離線')
  assert.ok(isNoPartnerTarget('有兩位工作者的設定重複了，ASN 分不清是哪一位'))
  assert.ok(isNoPartnerTarget('有兩位背景夥伴的設定重複了，ASN 分不清是哪一位'))
})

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

const RS_FILES = listFiles('src-tauri/src/').filter(f => f.endsWith('.rs') && !isRustTestFile(f.split('/').at(-1)) && !/(?:^|\/)(?:tests\/|testsupport\.rs$)/.test(f)).map(f => `src/${f}`)
const RS_SKIP_BY = [
  { why: '測試樣本或自我測試，不會出現在畫面', files: ['engines/golden.rs', 'term/golden.rs', 'bridge/forward_selftest.rs', 'launch/term_restart_real.rs'] },
  { why: '環境變數的登記表與開發期檢查，看的人是寫程式的人', files: ['flags/guard.rs', 'flags/read.rs', 'flags/table.rs', 'flags/test_var.rs', 'flags/test_var_guard.rs', 'util/envc.rs'] },
  { why: '命令列印出的話：編號、程序代號要照抄進下一個指令，登記是指令自己的說法', files: ['cli/attach_cmd.rs', 'cli/avatar_cmd.rs', 'cli/caller.rs', 'cli/card_request.rs', 'cli/confirm.rs', 'cli/recv.rs', 'cli/site_cmd.rs', 'cli/upload.rs', 'device/device_login.rs', 'device/key_bind.rs', 'src/headless.rs', 'shell/headless_remote.rs', 'login_phone/pair_cmd.rs', 'login_phone/run.rs'] },
  { why: '寫給 AI 看的信件格式、規則與授權往返，編號要照抄', files: ['bridge/attach.rs', 'bridge/forward_gate.rs', 'bridge/mail.rs', 'bridge/mail/reply.rs', 'core/misroute.rs', 'core/outbox.rs', 'engines/acp_approvals.rs', 'claude/claude_mail.rs'] },
  { why: '開視窗與終端服務，句子帶程序代號與窗格編號；哪些會上畫面還沒逐句分（#6848）', files: ['bridge/handoff.rs', 'vendors/codex/codex_trust.rs', 'launch/console.rs', 'launch/local.rs', 'local/headless_open.rs', 'launch/mux.rs', 'mux/stuck.rs', 'launch/mux_watch.rs', 'launch/prefs.rs', 'launch/stuck_prompt.rs', 'vendors/claude/claude_switch/linux_os.rs', 'vendors/claude/claude_switch/winapi.rs', 'term/helpers.rs', 'term/open.rs', 'term/store_ops.rs', 'launch/term_reclaim.rs', 'launch/term_spawn_recover.rs', 'wezterm/cli_ops.rs', 'mailroom/self_windows.rs', 'paths/datadir.rs', 'paths/home.rs', 'src/lib.rs'] },
  { why: '編號或參數格式不對的檢查；哪些會上畫面還沒逐句分（#6848）', files: ['acct_remote/reporting.rs', 'acct_remote/trust.rs', 'android/android.rs', 'pi/pi_control.rs', 'lib/relay_ui_cmds.rs', 'media/attach.rs', 'media/attach_cache.rs', 'media/saved_loc.rs', 'relay/builders.rs', 'secret_remote/wire.rs', 'view/term_remote.rs', 'view/view_remote.rs'] },
  { why: '以前沒掃過，句子還沒改成白話（#6848）', files: ['engines/acp_config.rs', 'bridge/mod.rs', 'mod/start_run.rs', 'partner_ops/handoff_wait.rs', 'partner_ops/mod_ops.rs', 'vendors/pi/pi_usage.rs', 'relay/errors.rs', 'relay/signed_calls.rs', 'settings/mod.rs', 'settings/raw.rs', 'shell/webview_watch.rs', 'claude/claude_mod.rs', 'claude/compact_window.rs', 'gemini/gemini_session.rs'] },
]
const RS_SKIP = RS_SKIP_BY.flatMap(g => g.files)
const RS_ALLOW = {
  'bridge/engines/acp_admin/fill.rs': ['缺少 workers 陣列', 'workers 位置對不上', '在原文裡不是物件', '備份之後、寫入之前設定檔被改過', '備份之後、寫入之前讀不到設定檔', '=補編號', '已替設定檔補固定編號', '設定檔讀不到', '設定檔不是 UTF-8', '設定檔不是合法的 JSON', '設定檔裡沒有這一筆', '設定檔裡有兩筆同一個固定編號', '沒有 name', '已改設定檔裡的名字'],
  'logging/ui_log.rs': ['=run() 要等 --after-pid', '=ui.log.1 是輪替前的整份舊記錄', '=ui.log 從新的一行開始', '=舊的 .1 被覆蓋成上一份 ui.log', '=只有 ui.log 與 ui.log.1 兩份'],
  'bridge/engines/acp_admin.rs': ['=名冊寫不進去', '=接手名冊寫不進去', '=名冊', '=接手名冊', '=設定檔寫不進去', '=設定檔'],
  'media/attach/upload.rs': ['=ASN 沒有給附件編號'],
}

const rsViolations = (f, src) => {
  const hits = []
  for (const [i, line] of rustProductionLines(src).entries()) {
    const code = line.replace(/"(?:\\.|[^"\\])*"/g, '""')
    if (/^\s*(\/\/|\*)/.test(line) || /\blog\(|elog!|eprintln|println|tracing::|warn!|info!|debug!|\.log\b|store\.note\(/.test(code)) continue
    for (const s of literals(line)) if (INTERNAL.test(s) && !allowedIn(RS_ALLOW, f, s)) hits.push(`${f}:${i + 1} ${s}`)
  }
  return hits
}
test('_2720_守門_句子裡提到記錄檔不能讓整行免檢_寫記錄的行照舊略過', () => {
  const hits = rsViolations('x.rs', ['const A: &str = "名冊壞了，請看 bridge.log";', 'self.log.line("名冊寫不進去");', 'const B: &str = "請看這台的 bridge.log";'].join('\n'))
  assert.deepEqual(hits, ['x.rs:1 名冊壞了，請看 bridge.log', 'x.rs:3 請看這台的 bridge.log'])
})
test('_2702_全域守門_Rust 每支正式程式的中文句子不含內部詞', () => {
  assert.ok(RS_FILES.length >= 480, `只掃到 ${RS_FILES.length} 支，src-tauri/src 可能沒掃全`)
  const hits = []
  for (const f of RS_FILES) if (!RS_SKIP.some(t => isTail(f, t))) hits.push(...rsViolations(f, read(`src-tauri/${f}`)))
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
test('#8752_守門掃描範圍_測試區塊跨行字串裡的大括號不騙過判斷_區塊後正式中文掃得到', () => {
  const sample = [
    '#[cfg(test)]',
    'mod tests {',
    '    fn f() {',
    '        let s = "第一行 {',
    '第二行 { {";',
    '        assert!(!s.is_empty());',
    '    }',
    '}',
    'fn after_tests() -> &\'static str { "找不到編號" }',
  ].join('\n')
  const prod = rustProductionLines(sample)
  assert.equal(prod.length, sample.split('\n').length, '行號與原檔對得上')
  assert.equal(prod[7], '', '測試區塊整段略過')
  assert.ok(prod[8].includes('after_tests'), '跨行字串裡的 { 不能讓測試區塊收不回來')
  assert.deepEqual(rsViolations('x.rs', sample), ['x.rs:9 找不到編號'])
})
test('_2702_守門掃描範圍_真實檔案的正式程式一行都沒被當成測試區塊跳過', () => {
  const lost = []
  for (const f of RS_FILES) {
    const src = read(`src-tauri/${f}`), scanned = rustProductionLines(src)
    for (const [i, line] of rustProd(src).split('\n').entries()) if (line.trim() && scanned[i] === '' && !/^\s*(?:#\[|(?:pub(?:\([^)]*\))?\s+)?mod\s)/.test(line)) lost.push(`${f}:${i + 1} ${line.trim()}`)
  }
  assert.deepEqual(lost, [])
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
  assert.deepEqual(sweepSourceProblems(RS_FILES, f => read(`src-tauri/${f}`)), [])
  assert.deepEqual(sharedTails(Object.keys(UI_ALLOW), UI_FILES), [], '放行的檔名不只一支，請在名字前加上資料夾')
  assert.deepEqual(sharedTails([...RS_SKIP, ...Object.keys(RS_ALLOW)], RS_FILES), [], '放行的檔名不只一支，請在名字前加上資料夾')
  assert.deepEqual(sharedTails(['b.mjs', 'x/c.mjs', 'gone.mjs'], ['a/b.mjs', 'd/b.mjs', 'x/c.mjs', 'y/c.mjs']), ['b.mjs'])
  assert.deepEqual(sweepSourceProblems([], () => 'x'), ['掃描清單是空的'])
  assert.deepEqual(sweepSourceProblems(['a.mjs', 'b.mjs', 'c.mjs'], f => { if (f === 'a.mjs') throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return f === 'b.mjs' ? ' \n' : 'const x = 1' }), ['a.mjs 讀不到（ENOENT）', 'b.mjs 是空的或只有空白'])
})
