import { UI_SCALE_LABEL, normalizeUiScale } from '../../ui/lib/settings/ui-scale.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import { jsSource } from '../helpers/js-module.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { DEFAULT_PREFS, normalizePrefs } from '../../ui/lib/mobile/mobile.mjs'
import { AGENT_INSTALL_UI } from '../../ui/lib/core/flags.mjs'
import { DEFAULT_DIMS, DEFAULT_SORT_BY, DIMS, SORT_BYS } from '../../ui/lib/roster/dims.mjs'
import { DEFAULT_SKIN, SKIN_LABEL } from '../../ui/lib/settings/skin.mjs'
import { FRAME_LABEL, CLOSE_LABEL, NOTIFY_ITEMS, normalizeFrame, normalizeClose, notifyFromSaved } from '../../ui/lib/settings/prefs.mjs'
import { MODE_LABEL, DP_LABEL, BUBBLE_LABEL, TOOLBAR_LABEL, DEFAULT_LOOK, LIST_PANE_W, normalizeMode } from '../../ui/lib/roster/merge.mjs'
import { DEFAULT_CFG, STT_LANG_LABEL, STT_MODEL_LABEL } from '../../ui/lib/voice/voice-prefs.mjs'
import { normalizeLaunchPrefs } from '../../ui/lib/launch/launch-prefs.mjs'
import { autoCheckFromSaved } from '../../ui/lib/update/update.mjs'
import { normalizeNowPlaying } from '../../ui/lib/roster/now-playing.mjs'
import { LAUNCH_INSTALL_BTN } from '../../ui/lib/core/flags.mjs'
import { RESUME_WAIT_MS, ASN_RESTART_WAIT_MS } from '../../ui/lib/tasks/task-manager.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { avatarStyleOf } from '../../ui/lib/avatar/avatar-styles.mjs'
import { LAUNCH_PREFS_FIELDS, ME_FIELDS_DESKTOP, ME_FIELDS_MOBILE, ME_FIELDS_PENDING, ONBOARD_FIELDS } from '../../ui/lib/core/storage-keys.mjs'
import { ITEM_NEEDS, isRegistered, missingCatNeeds, settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { COLS, bridgeDefault, checkList, colOf, diffOps, dropRow, editRow, fmtErrors, parseList, parsePlatform, rustConst, rustDocs, scanOpLiterals } from '../settings-list-check.mjs'

export { parseList }

const ROOT = new URL('../../', import.meta.url)
const DOC = new URL('../../../docs/設定值清單.md', import.meta.url)
// Rust 檔切成「本檔＋同名資料夾的子模組」之後，錨點可能在子模組裡：src-tauri/src 底下的 .rs 讀整個模組
const SRC_PREFIX = 'src-tauri/src/'
const readFile = rel => {
  const f = new URL(rel, ROOT)
  if (!fs.existsSync(f)) return null
  return rel.startsWith(SRC_PREFIX) && rel.endsWith('.rs') ? srcModule(rel.slice(SRC_PREFIX.length)) : /\.m?js$/.test(rel) ? jsSource(rel) : fs.readFileSync(f, 'utf8')
}

const doc = fs.readFileSync(DOC, 'utf8')
const BRIDGE = 'src-tauri/src/bridge/mod.rs'
const DOCS_RS = 'src-tauri/src/settings/docs.rs'

// 預設值要比對的項目：cell 是對「預設值」欄的要求；code 是「程式裡真的有這個預設」的證據（檔案＋正規式）。
// 比不了的列，在清單的預設值欄標〔人工：原因〕（見檢查核心）。
const dimLabel = k => DIMS.find(d => d.key === k).label
const bridgeOn = (token, field) => ({ token, startsWith: bridgeDefault(readFile(BRIDGE), field) === 'false' ? '開' : '關', code: [[BRIDGE, new RegExp(`impl Default for BridgeSettings[\\s\\S]*?\\b${field}: false`)]] })
const defaults = () => {
  const n = notifyFromSaved({})
  assert.ok(NOTIFY_ITEMS.every(i => n[i.key] === true), '通知預設不是全開了，清單要改')
  const lp = normalizeLaunchPrefs(null)
  return [
    { token: 'tabDim', includes: [dimLabel(DEFAULT_DIMS.tabDim)] },
    { token: 'groupDim', includes: [dimLabel(DEFAULT_DIMS.groupDim)] },
    { token: 'file.me.groupOrder', includes: ['空清單'] },
    { token: 'sortBy', startsWith: SORT_BYS.find(s => s.key === DEFAULT_SORT_BY).label },
    { token: 'rowLine', startsWith: '沒選過' },
    { token: 'skin', includes: [SKIN_LABEL[DEFAULT_SKIN]] },
    { token: 'avatar-style',startsWith: avatarStyleOf(undefined).name },
    { token: 'frame', includes: [FRAME_LABEL[normalizeFrame(undefined)]] },
    { token: 'uiScale', includes: [UI_SCALE_LABEL[normalizeUiScale(undefined)]] },
    { token: 'closeTo', includes: [CLOSE_LABEL[normalizeClose(undefined)]] },
    { token: 'mode', includes: [MODE_LABEL[normalizeMode(undefined)]] },
    { token: 'app.list-pane-w', startsWith: String(LIST_PANE_W), code: [['ui/lib/roster/merge.mjs', new RegExp(`export const LIST_PANE_W = ${LIST_PANE_W}`)]] },
    { token: 'dpMode', includes: [DP_LABEL[DEFAULT_LOOK.dpMode]] },
    { token: 'bubble', includes: [BUBBLE_LABEL[DEFAULT_LOOK.bubble]] },
    { token: 'toolbar', includes: [TOOLBAR_LABEL[DEFAULT_LOOK.toolbar]] },
    { token: 'notify', startsWith: '全開' },
    { token: 'voice-save', includes: [STT_LANG_LABEL[DEFAULT_CFG.stt_lang], STT_MODEL_LABEL[DEFAULT_CFG.stt_model], `自動念：${DEFAULT_CFG.tts_auto ? '開' : '關'}`] },
    { token: 'launch-max', startsWith: String(lp.maxPerHour), includes: [`同為 ${lp.maxPerHour}`], code: [['src-tauri/src/launch/config.rs', new RegExp(`const DEFAULT_MAX_PER_HOUR: u32 = ${lp.maxPerHour};`)]] },
    { token: 'autoCheck', startsWith: autoCheckFromSaved(undefined) ? '開' : '關' },
    { token: 'now-playing', startsWith: normalizeNowPlaying(undefined) ? '開' : '關' },
    { token: 'app.other-account-auto', startsWith: '開', code: [['../supabase/migrations/20261207210000_other_account_auto.sql', /'other_account_auto'\) is distinct from 'false'::jsonb/]] },
    { token: 'app.web-idle', startsWith: '4 小時', code: [['../supabase/functions/_shared/web_idle.ts', /WEB_IDLE_DEFAULT = 240;/]] },
    { token: 'app.photo-location', startsWith: '關', code: [['../supabase/functions/_shared/account_security_start.json', /"keep_photo_location": false/]] },
    { token: 'app.screen-reading', startsWith: '開', code: [['../supabase/functions/_shared/account_security_start.json', /"screen_reading": true/]] },
    { token: 'launch-remote-control', startsWith: '關', code: [['../supabase/functions/_shared/account_security_start.json', /"remote_control": false/]] },
    { token: 'app.notice-levels', startsWith: '後台各種類的基本分數', code: [['../supabase/migrations/20261216130000_notice_priority.sql', /\('app_crash', 80, true\)/]] },
    { token: 'app.me-status', includes: ['在線'], code: [['ui/pages/list/list.js', /reactive\(\{ psm: '', status: 'online'/]] },
    { token: 'app.me-psm', startsWith: '空白', code: [['ui/pages/list/list.js', /reactive\(\{ psm: '', status: 'online'/]] },
    { token: 'known-login-ok', startsWith: '關', code: [['src-tauri/src/device/device_id.rs', /login_ok: false/]] },
    { token: 'acct-allow-switch', startsWith: '開', code: [['../supabase/functions/_shared/account_security_start.json', /"allow_switch": true/]] },
    { token: 'file.quota-readers.grok_usage', startsWith: '三個都開', code: [['src-tauri/src/settings/docs.rs', /grok_usage: true,\s*agy_usage: true,\s*minimax: Vec::new\(\),\s*extra_claude_usage: true,/]] },
    { token: 'quota-mm-add', includes: [`最多 ${rustConst(readFile('src-tauri/src/vendors/minimax/minimax_quota.rs'), 'MAX_MINIMAX')} 個`] },
    { token: 'launch-install-ask', includes: [`LAUNCH_INSTALL_BTN = ${LAUNCH_INSTALL_BTN}`] },
    { token: 'bridge-launch', startsWith: '開', code: [['../supabase/functions/_shared/account_security_start.json', /"remote_launch": true/]] },
    bridgeOn('bridge-auto-resume', 'auto_resume_off'),
    bridgeOn('bridge-screen-watch', 'screen_watch_off'),
    bridgeOn('bridge-status-nudge', 'status_nudge_off'),
    { token: 'bridge-perm-phone', startsWith: '開', code: [['../supabase/functions/_shared/account_security_start.json', /"perm_phone": true/]] },
    { token: 'bridge-mobile-view', startsWith: '開', code: [['../supabase/functions/_shared/account_security_start.json', /"mobile_view": true/]] },
    { ...bridgeOn('bridge-compact', 'compact_handoff_off'), includes: [`${rustConst(readFile('src-tauri/src/bridge/compact.rs'), 'N_DEFAULT')} 次`] },
    { token: 'bridge-unaddressed', startsWith: '空白', code: [[BRIDGE, /impl Default for BridgeSettings[\s\S]*?\bunaddressed_to: String::new\(\)/]] },
    ...['device-move:deviceOrder', 'device-show:deviceShown', 'device-remove:deviceRemoved', 'device-restore:deviceRemoved'].map(s => {
      const [token, field] = s.split(':')
      return { token, startsWith: '空', code: [['ui/lib/device/device-order.mjs', new RegExp(`${field}: normalizeKeys\\(saved\\?\\.${field}\\)`)]] }
    }),
    { token: 'bridge-term-server', includes: ['Windows 開', 'Linux 固定開'], code: [[BRIDGE, /impl Default for BridgeSettings[\s\S]*?\bterm_server_off: false, term_server_on: false/]] },
    { token: 'launch-cwd-add', startsWith: lp.cwdAllow.length === 0 ? '空清單' : '' },
    { token: 'tm-open', includes: [`最多等 ${RESUME_WAIT_MS / 1000} 秒`, `最多等 ${ASN_RESTART_WAIT_MS / 1000} 秒`] },
    { token: 'flag.LOG_REPORT_ROOM', startsWith: '空白', code: [['src-tauri/src/logging/log_report.rs', /pub const RECIPIENT_ROOM: &str = "";/]] },
    { token: 'file.me.autoAddClaude', startsWith: '開', code: [['ui/pages/list/list.js', /const autoAddClaude = ref\(true\)/]] },
    { token: 'file.pi-auto.auto', startsWith: '允許自動安裝＝開', code: [[DOCS_RS, /PiAutoDoc \{ auto: true, done: false/]] },
    { token: 'file.bridge.enabled', startsWith: '檔案裡預設關', code: [[DOCS_RS, /enabled: false,\s*allow_takeover: false/]] },
  ]
}

// 存檔欄位的標準答案（#1853 第 2 張）：
//  - 各設定檔（bridge、voice…）的欄位：直接解析 Rust 的 docs.rs，不用前端抄的那份（前端那份由 storage-keys.test.mjs 對齊 Rust）
//  - asn-me.json（me）：Rust 不宣告欄位，以前端存檔那一行為準（常數由 prefs-keys.test.mjs 對原始碼鎖住）
//  - localStorage（local）：唯一來源是 local-prefs.mjs 的 LOCAL_KEYS
const filesTruth = (docsRs = readFile(DOCS_RS)) => ({
  ...Object.fromEntries(Object.entries(rustDocs(docsRs)).map(([name, fields]) => [name, name === 'launch-prefs' ? LAUNCH_PREFS_FIELDS : fields])),
  me: [...new Set([...ME_FIELDS_DESKTOP, ...ME_FIELDS_MOBILE, ...ME_FIELDS_PENDING])].sort(),
  onboard: ONBOARD_FIELDS,
  local: LOCAL_KEYS,
})

// needs 的標準答案（#1853 第 3 張）：每個標記需要的能力、有沒有登記、各平台的能力表
const needsTruth = () => ({
  of: settingNeeds,
  registered: isRegistered,
  itemKeys: Object.keys(ITEM_NEEDS),
  missingCats: missingCatNeeds(SETTING_CATS.map(c => c.key)),
  caps: { desktop: capsDesktop, mobile: capsAndroid, web: capsWeb },
})

const truth = () => ({
  ops: SETTING_OPS,
  cats: SETTING_CATS,
  mobileCats: MOBILE_SETTING_KEYS,
  prefs: { keys: [...new Set([...Object.keys(DEFAULT_PREFS), ...Object.keys(normalizePrefs({}))])], defaults: normalizePrefs({}), skinLabel: SKIN_LABEL[normalizePrefs({}).skin] },
  flags: { AGENT_INSTALL_UI },
  defaults: defaults(),
  files: filesTruth(),
  needs: needsTruth(),
  readFile,
})

const T = truth()
const real = checkList(doc, T)
const kinds = (text, t = T) => new Set(checkList(text, t).errors.map(e => e.kind))

test('#1853 設定值清單：結構、指令、手機偏好、分類、旗標、預設值、平台欄、錨點全部對得上程式', () => {
  assert.equal(real.errors.length, 0, `\n${fmtErrors(real.errors)}`)
})

test('#1853 手機偏好至少有 6 個鍵（防止取鍵的辦法壞了卻沒人發現）', () => {
  assert.ok(T.prefs.keys.length >= 6)   // 6 個：震動×2、自動檢查、推播、外觀、釘選（#1776 拿掉 ghRefs）
})

test('#1853 checkList 輸出 { token, cat, platforms }，給之後的合約表（#1763）用', () => {
  const e = real.entries.find(x => x.token === 'skin')
  assert.equal(e.cat, 'look')
  assert.equal(e.platforms.desktop.has, true)
  assert.equal(e.platforms.mobile.has, true)
  assert.equal(e.platforms.web.has, true)
  const f = real.entries.find(x => x.token === 'frame')
  assert.equal(f.platforms.mobile.has, false)
  assert.ok(f.platforms.mobile.reason.includes('外框'))
  assert.ok(real.entries.length >= 100)
  for (const x of real.entries) assert.ok(x.cat, `${x.token} 沒有分類`)
})

// ---- 指令：SETTING_OPS 跟元件原始碼實際送出的一致 ----
// 工作管理員的 tm-* 看起來像動態組字，其實都是 task-tree-view.mjs 裡的字面（$emit('act', 'tm-ask', …)），
// 所以直接掃原始碼就能列舉，不必把正式程式改成常數陣列。
test('#1853 SETTING_OPS 跟元件原始碼實際送出的指令一致（含 tm-* 七個）', () => {
  const src = f => readFile(f) ?? assert.fail(`缺 ${f}`)
  const sent = new Set([
    ...scanOpLiterals(src('ui/lib/settings/settings-panel.mjs')),
    ...scanOpLiterals(src('ui/parts/device-desk.mjs')),
    ...scanOpLiterals(src('ui/parts/deepseek-balance.mjs')),
    ...scanOpLiterals(src('ui/parts/pi-logins.mjs')),
    ...scanOpLiterals(src('ui/parts/minimax-accounts.mjs')),
    ...scanOpLiterals(src('ui/parts/device-detail.mjs')),
    ...scanOpLiterals(src('ui/lib/tasks/task-tree-view.mjs')),
    ...scanOpLiterals(src('ui/lib/account/quota-readers.mjs'), { opProps: true }),
    ...lookItems(capsDesktop, LOOK_CUSTOM.desktop).map(i => i.key),
    ...scanOpLiterals(src('ui/parts/look-panel.mjs')),
  ])
  for (const op of ['tm-handover', 'tm-ask', 'tm-adopt', 'tm-view', 'tm-restart-ask', 'tm-restart-cancel', 'tm-restart-confirm']) assert.ok(sent.has(op), `掃不到 ${op}`)
  assert.deepEqual(diffOps(sent, SETTING_OPS), [])
})

test('#1853 每個設定指令在名單視窗的樞紐（list.js）都有 case', () => {
  const hub = readFile('ui/pages/list/list.js')
  const miss = SETTING_OPS.filter(op => !hub.includes(`case '${op}':`))
  assert.deepEqual(miss, [], '這些指令元件會送、樞紐卻沒接')
})

// ---- 還原驗證：把清單（或標準答案）故意改壞，每一種都要報出對應的錯 ----
test('還原驗證：刪掉一列（指令、手機偏好、分類）→ 報缺列', () => {
  assert.ok(kinds(dropRow(doc, 'autostart')).has('op-missing'))
  assert.ok(kinds(dropRow(doc, 'prefs.push')).has('pref-missing'))
  assert.ok(kinds(dropRow(doc, 'cat.notify')).has('cat-missing'))
})

test('還原驗證：清單多寫一個程式沒有的指令／偏好／分類 → 報多出來', () => {
  const bad = (text, extra) => text.replace('| `autostart` |', `${extra}\n| \`autostart\` |`)
  const row = tok => `| \`${tok}\` | x | 開關 | 關 | 這台自己 | 有 | 無（未做）：手機沒有 | 無（未做）：尚無網頁版 | 《ui/pages/list/list.js#case 'skin':》 |`
  assert.ok(kinds(bad(doc, row('not-a-real-op'))).has('op-extra'))
  assert.ok(kinds(bad(doc, row('prefs.ghost'))).has('pref-extra'))
  assert.ok(kinds(bad(doc, row('cat.ghost'))).has('cat-extra'))
})

test('還原驗證：改掉一個預設值 → 報預設值不符（標籤比對、程式比對、布林、數字各一種）', () => {
  const cell = tok => colOf(parseList(doc).find(r => r.tokens.includes(tok)), '預設值')
  assert.ok(kinds(editRow(doc, 'tabDim', '預設值', '不是任何選項')).has('default'))
  assert.ok(kinds(editRow(doc, 'launch-max', '預設值', cell('launch-max').replace(/^6/, '7'))).has('default'))
  assert.ok(kinds(editRow(doc, 'bridge-screen-watch', '預設值', cell('bridge-screen-watch').replace(/^開/, '關'))).has('default'))
  assert.ok(kinds(editRow(doc, 'prefs.push', '預設值', '關')).has('pref-default'))
  assert.ok(kinds(editRow(doc, 'prefs.skin', '預設值', '沒有這個外觀')).has('pref-default'))
  assert.ok(kinds(editRow(doc, 'flag.AGENT_INSTALL_UI', '預設值', '目前：開（假的）')).has('flag'))
})

test('還原驗證：程式端的預設改了（標準答案改掉）→ 清單變紅', () => {
  assert.ok(kinds(doc, { ...T, defaults: [...T.defaults, { token: 'frame', includes: ['不存在的標籤'] }] }).has('default'))
  assert.ok(kinds(doc, { ...T, readFile: rel => (rel === BRIDGE ? '' : readFile(rel)) }).has('default-code'))
})

test('還原驗證：預設值沒比對、也沒標〔人工：原因〕→ 報未涵蓋；標了但原因空白也不行', () => {
  assert.ok(kinds(editRow(doc, 'autostart', '預設值', '關')).has('default-uncovered'))
  assert.ok(kinds(editRow(doc, 'autostart', '預設值', '關〔人工：〕')).has('default-uncovered'))
  assert.equal(kinds(editRow(doc, 'autostart', '預設值', '關〔人工：系統登錄值，程式沒有預設〕')).has('default-uncovered'), false)
})

test('還原驗證：清空某個平台欄、平台欄只寫「無」、原因寫「同上」、亂寫 → 各報錯', () => {
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '')).has('platform-empty'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.web, '')).has('platform-empty'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '無')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.web, '無')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '無（同上）')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.desktop, '也許')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'cat.notify', COLS.web, '無')).has('platform-bad'))
})

test('還原驗證：平台欄規則本身（parsePlatform）：只認「有」「無（平台）：原因」「無（未做）：原因」', () => {
  assert.equal(parsePlatform('有').has, true)
  assert.equal(parsePlatform('有（只有 Windows）').ok, true)
  assert.deepEqual(parsePlatform('無（平台）：手機沒有系統匣'), { ok: true, has: false, kind: 'platform', reason: '手機沒有系統匣' })
  assert.deepEqual(parsePlatform('無（未做）：手機版還沒做'), { ok: true, has: false, kind: 'todo', reason: '手機版還沒做' })
  for (const s of ['', '無', '無：', '無（同上）', '無：同上', '沒有', '無（平台）', '無（平台）：', '無（平台）：同上', '無（未做）：無', '無（其他）：手機沒有系統匣']) assert.equal(parsePlatform(s).ok, false, s)
})

// ---- 平台欄與能力表雙向比對、同一列需求相同、沒登記就紅（#1853 第 3 張）----
const withNeeds = patch => ({ ...T, needs: { ...T.needs, ...patch } })
const needsOver = (map) => token => (token in map ? map[token] : settingNeeds(token))

test('#1853 平台欄：舊寫法「無：原因」「無（原因）」不再接受', () => {
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '無：手機沒有視窗外框')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '無（手機沒有視窗外框）')).has('platform-bad'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.web, '無（尚無網頁版）')).has('platform-bad'))
  assert.ok(!kinds(editRow(doc, 'frame', COLS.mobile, '無（平台）：手機沒有視窗外框')).has('platform-bad'))
})

test('還原驗證：標「無（平台）」的列，needs 都被該平台滿足 → 紅（把 frame 的需求拿掉）', () => {
  const k = kinds(doc, withNeeds({ of: needsOver({ frame: [], 'file.me.frame': [] }) }))
  assert.ok(k.has('platform-not-platform'))
})

test('還原驗證：needs 都滿足的列標成「無（平台）」→ 紅（skin 手機、網頁）', () => {
  assert.ok(kinds(editRow(doc, 'skin', COLS.mobile, '無（平台）：手機做不到')).has('platform-not-platform'))
  assert.ok(kinds(editRow(doc, 'skin', COLS.web, '無（平台）：網頁做不到')).has('platform-not-platform'))
})

test('還原驗證：標「有」或「無（未做）」但 needs 該平台滿足不了 → 紅（frame 手機）', () => {
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '有')).has('platform-has-unmet'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.mobile, '無（未做）：手機還沒做')).has('platform-todo-unmet'))
  assert.ok(kinds(editRow(doc, 'frame', COLS.web, '有')).has('platform-has-unmet'))
})

test('還原驗證：同一列兩個代號 needs 不同 → 紅（frame 與 file.me.frame、closeTo 與 file.me.closeTo）', () => {
  assert.ok(kinds(doc, withNeeds({ of: needsOver({ 'file.me.frame': [] }) })).has('needs-row-mismatch'))
  assert.ok(kinds(doc, withNeeds({ of: needsOver({ 'file.me.closeTo': ['tray', 'bridge'] }) })).has('needs-row-mismatch'))
})

test('還原驗證：沒在 needs 登記就紅（類別、項目標記、登記了清單沒有的）', () => {
  const noFrame = Object.fromEntries(Object.entries({ ...ITEM_NEEDS }).filter(([t]) => t !== 'frame'))
  assert.deepEqual(missingCatNeeds(['voice', 'me'], { 'cat.me': [] }), ['cat.voice'])
  assert.ok(kinds(doc, withNeeds({ missingCats: ['cat.voice'] })).has('needs-cat-missing'))
  assert.ok(kinds(doc, withNeeds({ registered: t => t in noFrame || t.startsWith('cat.') })).has('needs-unregistered'))
  assert.ok(kinds(doc, withNeeds({ itemKeys: [...T.needs.itemKeys, 'ghost-op'] })).has('needs-extra'))
  assert.ok(kinds(doc, { ...T, needs: undefined }).has('needs-truth'))
})

test('#1853 needs 標準答案取得到（登記表與類別表都有內容、清單每個標記都有登記）', () => {
  assert.ok(T.needs.itemKeys.length >= 150)
  assert.deepEqual(T.needs.missingCats, [])
  for (const e of real.entries) assert.ok(isRegistered(e.token), `${e.token} 沒登記 needs`)
})

test('還原驗證：錨點——內容對不上、檔案不存在、沒寫錨點、還在用行號 → 各報錯', () => {
  assert.ok(kinds(editRow(doc, 'skin', '誰會讀它', '《ui/lib/settings/skin.mjs＃這段話絕對不在檔案裡》')).has('anchor-miss'))
  assert.ok(kinds(editRow(doc, 'skin', '誰會讀它', '《ui/lib/no-such-file.mjs＃applySkin》')).has('anchor-file'))
  assert.ok(kinds(editRow(doc, 'skin', '誰會讀它', '每個視窗開起來先套樣式')).has('anchor-none'))
  assert.ok(kinds(editRow(doc, 'skin', '誰會讀它', '《ui/lib/settings/skin.mjs＃applySkin》ui/lib/settings/skin.mjs:15')).has('anchor-linenum'))
  assert.ok(kinds(editRow(doc, 'skin', '預設值', '復古 Aero（ui/lib/settings/skin.mjs:8）')).has('anchor-linenum'))
})

test('還原驗證：錨點的真實案例——bridge-launch 的預設位置曾經寫成 mod.rs:110，實際在 Default 初值', () => {
  const r = parseList(doc).find(x => x.tokens.includes('bridge-launch'))
  assert.ok(colOf(r, '預設值').includes('《src-tauri/src/bridge/mod.rs＃'))
  assert.ok(readFile(BRIDGE).includes(colOf(r, '預設值').match(/《src-tauri\/src\/bridge\/mod\.rs＃([^》]+)》/)[1]))
})

test('還原驗證：表格結構——欄數不對、標記重複、列數太少 → 報錯', () => {
  assert.ok(kinds(doc.replace('| `autostart` | 登入時自動啟動 ASN | 開關 |', '| `autostart` | 登入時自動啟動 ASN |')).has('row-shape'))
  assert.ok(kinds(doc.replace('| `autostart` |', '| `autostart` `skin` |')).has('dup'))
  assert.ok(kinds('| 指令／鍵 | 預設值 |\n|---|---|\n| `skin` | 復古 |').has('row-count'))
})

test('還原驗證：手機欄跟 MOBILE_SETTING_KEYS 不一致、標題不同、電腦欄不是「有」→ 報錯', () => {
  assert.ok(kinds(doc, { ...T, mobileCats: [...MOBILE_SETTING_KEYS, 'window'] }).has('cat-mobile'))
  assert.ok(kinds(doc, { ...T, mobileCats: MOBILE_SETTING_KEYS.filter(k => k !== 'me') }).has('cat-mobile'))
  assert.ok(kinds(editRow(doc, 'cat.me', '標題', '別的標題')).has('cat-title'))
  assert.ok(kinds(editRow(doc, 'cat.me', COLS.desktop, '無：假的原因')).has('cat-desktop'))
})

test('還原驗證：元件多送、少送指令（掃原始碼）→ diffOps 報錯', () => {
  assert.deepEqual(diffOps(scanOpLiterals("act('a'); $emit('act', 'b', 1); { op: 'c' }", { opProps: true }), ['a', 'b', 'c']), [])
  assert.deepEqual(diffOps(scanOpLiterals("act('a'); { op: 'c' }; emits: ['act', 'avatar-file']"), ['a']), [], 'op: 屬性與 emits 宣告不算送出的指令（沒開 opProps）')
  assert.deepEqual(diffOps(scanOpLiterals("emit('pick', { key: 'groupOrder', value: [] })"), ['groupOrder']), [], '外觀元件直接送出的 key 也算送出的指令（#3301）')
  assert.deepEqual(diffOps(scanOpLiterals("act('a'); act('zz')"), ['a']).map(e => e.kind), ['ops-not-registered'])
  assert.deepEqual(diffOps(scanOpLiterals("act('a')"), ['a', 'gone']).map(e => e.kind), ['ops-not-sent'])
})

test('還原驗證：#2163 環境變數節、#2321 前端旗標節（表頭不含「指令／鍵」）不被解析、不互相干擾', () => {
  const extra = `${doc}\n\n## 前端旗標\n\n| 旗標 | 預設 | 用途 |\n|---|---|---|\n| \`flag.AGENT_INSTALL_UI\` | 關 | 重列也不算重複 |\n`
  assert.equal(parseList(extra).length, parseList(doc).length)
  assert.equal(kinds(extra).has('dup'), false)
  assert.ok(parseList(doc).every(r => !r.tokens.some(t => t.startsWith('ASN_'))), '環境變數節的名稱不能被解析成設定標記')
})

// ---- 存檔欄位層（#1853 第 2 張）----
// 拿掉清單裡的一個標記（標記在別的設定列的第一欄，不是單獨一列）
const withoutToken = (text, tok) => {
  const row = parseList(text).find(r => r.tokens.includes(tok))
  assert.ok(row, `清單裡找不到 ${tok}`)
  const lines = text.split('\n')
  lines[row.line - 1] = lines[row.line - 1].replace(` \`${tok}\``, '')   // 只動表格那一列（說明文字裡也會提到標記）
  return lines.join('\n')
}

test('#1853 存檔欄位：標準答案取得到（Rust 具名 Doc、asn-me.json、localStorage 都有東西）', () => {
  const f = T.files
  assert.ok(f.bridge.length >= 15, `bridge 的欄位只剩 ${f.bridge.length} 個`)
  assert.deepEqual(f.voice, ['tts_voice', 'tts_auto', 'stt_lang', 'stt_model'])
  assert.ok(f.me.includes('autoAddClaude') && f.me.includes('navTab') && f.me.includes('pendingDeviceName'))
  assert.deepEqual([...f.local], [...LOCAL_KEYS])
  assert.ok(Object.keys(f).length >= 11)
})

test('還原驗證：清單少登記一個存檔欄位（程式有、清單沒有）→ file-missing', () => {
  assert.ok(kinds(withoutToken(doc, 'file.bridge.compact_handoff_n')).has('file-missing'))   // 在別的設定列的第一欄
  assert.ok(kinds(withoutToken(doc, 'file.me.skin')).has('file-missing'))
  assert.ok(kinds(dropRow(doc, 'file.me.session')).has('file-missing'))                          // 內部存檔欄位那一節整列
  assert.ok(kinds(withoutToken(doc, 'file.local.asnSkin')).has('file-missing'))
})

test('還原驗證：LOCAL_KEYS 加一個鍵卻沒登記 → file-missing', () => {
  const t = { ...T, files: { ...T.files, local: [...LOCAL_KEYS, 'asnNewThing'] } }
  assert.ok(kinds(doc, t).has('file-missing'))
  assert.equal(kinds(doc, { ...T, files: { ...T.files, local: [...LOCAL_KEYS] } }).has('file-missing'), false)
})

test('還原驗證：Rust 端改一個鍵名／多一個／少一個欄位 → 清單跟著變紅（改名後舊標記變成多出來的）', () => {
  const rs = readFile(DOCS_RS)
  const renamed = rs.replace('pub compact_handoff_n: u32', 'pub compact_handoff_count: u32')
  assert.notEqual(renamed, rs)
  const k = kinds(doc, { ...T, files: filesTruth(renamed) })
  assert.ok(k.has('file-missing') && k.has('file-extra'))
  const added = rs.replace('pub remote_allow_install: bool,', 'pub remote_allow_install: bool,\n        pub brand_new_field: bool,')
  assert.ok(kinds(doc, { ...T, files: filesTruth(added) }).has('file-missing'))
  const removed = rs.replace(/\n\s*pub tts_auto: bool,/, '')
  assert.notEqual(removed, rs)
  assert.ok(kinds(doc, { ...T, files: filesTruth(removed) }).has('file-extra'))
})

test('還原驗證：清單寫了程式沒有的存檔欄位（反方向）→ file-extra', () => {
  assert.ok(kinds(doc.replace('| `file.bridge.enabled` |', '| `file.bridge.enabled` `file.bridge.ghost` |')).has('file-extra'))
  assert.ok(kinds(doc.replace('| `file.onboard.done` |', '| `file.onboard.done` `file.nofile.x` |')).has('file-extra'))
})

test('還原驗證：rustDocs 解析 docs.rs（欄位、檔名、不含 extra）', () => {
  const rs = readFile(DOCS_RS), d = rustDocs(rs)
  assert.deepEqual(d['pi-auto'], ['auto', 'done'])
  assert.deepEqual(d['launch-prefs'], [])
  assert.ok(d.settings.includes('window_name') && !d.settings.includes('extra'))
  assert.equal(Object.keys(d).length, rs.match(/\bDoc for \w+/g).length, 'docs.rs 宣告的設定檔要每個都解析得到')
  assert.ok(Object.keys(d).length >= 8, `設定檔只剩 ${Object.keys(d).length} 個`)
})
