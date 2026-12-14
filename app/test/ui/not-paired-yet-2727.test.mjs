// #2727：手機開的新視窗，電腦目錄發的編號與後台另發的編號沒對上。
// 視窗剛開不久、電腦還沒和後台對上號：名單上有這個視窗卻沒有夥伴代號時，手機不送操作（認人只認代號、不拿名字送），
// 把「這個視窗剛開不久…請先在電腦上處理」寫在「⋯」選單最上方；電腦端收到認不得的代號、而且有剛開的視窗時，退回的也是這一句。
// 句子取自 Rust 原始碼，不是測試自己造的字串。這是死路句：不接「再按一次就會重試」、不叫人稍後再試、不叫人重新整理名單。
// 還原驗證：partner-ops.mjs 拿掉 menuItems 的「沒有代號」那一行 → 選單兩支變紅；把 NO_RETRY_HEADS 的 NOT_PAIRED_YET_TEXT 拿掉 → 狀態列兩支變紅；
// Rust 或畫面端的句子改一個字 → 「逐字相同」變紅；partner-menu.mjs 的 briefWhy 把這句縮短 → 「不縮短」變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MENU_KEYS, NOT_PAIRED_YET_DESKTOP_TEXT, NOT_PAIRED_YET_TEXT, notPairedYetText, ONLINE_OPS, PI_OPS, REASON, buildOpRequest, isNoPartnerTarget, menuItems, opFormError, opProgressView, sharedWhy } from '../../ui/lib/partner/partner-ops.mjs'
import { archiveNoCodeText } from '../../ui/lib/partner/archive.mjs'
import { briefWhy, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { PID, fid } from '../fake-relay.mjs'

const MACH = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\Github\\asn'] }, online: true }] })
// ctx＝手機的選單設定（use-ops-requests 的 opsCtx 帶 phone: true）；deskCtx＝電腦版（沒帶 phone，#2735 起剛開不久那句依平台取字）
const ctx = { machines: MACH, loaded: true, signedIn: true, phone: true, asn: { H: [{ window_name: 'H-ASN' }] } }
const deskCtx = { machines: MACH, loaded: true, signedIn: true, asn: { H: [{ window_name: 'H-ASN' }] } }
const W = (agent, extra = {}) => ({ id: fid('H', agent), node: 'H', partnerId: PID('H', agent), agent, nick: agent, status: 'online', engine: 'claude', kind: 'claude', device: '設備H', ...extra })
// 真實名單裡「沒有夥伴代號、卻列在畫面上」的只有兩種（buildFriends 會把在線、非程序條目、沒有合法代號的列丟掉，只進 skipped）：
// 1. 電腦版名單的「啟動中」暫時列（pendingFriend 產生，還沒有代號；只在電腦版名單，手機名單沒有這種列）；
// 2. 沒帶 kind、名字是程序名樣子、引擎 claude 或 pi 的舊程序名條目（以程序編號為鍵；手機只有這一種）。手機的主要保護是電腦端退回句＋NO_RETRY_HEADS。
// FRESH 用第 1 種真的產生器；LEGACY 用真的名單資料丟進 buildFriends 得到第 2 種
const FRESH = (extra = {}) => ({ ...pendingFriend({ node: 'H', device: '設備H', name: '新視窗', profileId: 'claude', mode: 'new', launchDisplay: 'foreground', t0: 1 }), ...extra })
const MEMBERS = agents => [{ id: 'H', name: '設備H', agents }]
const LEGACY = () => buildFriends(MEMBERS([{ name: 'codex #301（前景）', online: true, engine: 'claude' }]), { selfNode: 'P', selfName: '' })[0]

function rustSentence() {
  const m = /const NOT_PAIRED_YET: &str = "([^"]+)";/.exec(srcModule('bridge/partner_ops/addressed.rs'))
  assert.ok(m, '找得到 Rust 常數 NOT_PAIRED_YET')
  return m[1]
}

test('#2727 畫面端的句子和 Rust 的 NOT_PAIRED_YET 逐字相同，也是議題寫定的那一句', () => {
  assert.equal(rustSentence(), NOT_PAIRED_YET_TEXT)
  assert.equal(NOT_PAIRED_YET_TEXT, '這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理')
})

test('#2727 死路句：講得出怎麼辦（先在電腦上處理），不接重試、不叫人稍後再試、不叫人重新整理名單，沒有內部名詞', () => {
  assert.match(NOT_PAIRED_YET_TEXT, /請先在電腦上處理/)
  assert.doesNotMatch(NOT_PAIRED_YET_TEXT, /再按一次|稍後再|重新整理|p_[0-9a-f]|\.json|session|partner|目錄|[A-Za-z]{3,}/)
})

// 還原驗證：roster.mjs 的 buildFriends 改成「沒代號的在線視窗也列出來」→ 第一段變紅（那時真實名單才會出現沒代號的列）；
// partner-ops.mjs 的 unpairedReason 拿掉 → 後兩段變紅
test('#2727 真實名單資料：在線 claude、partner_id 為 null 的列進 buildFriends 會被丟掉（只進 skipped），所以反灰只涵蓋啟動中的列與沒帶 kind 的舊程序名條目', () => {
  const skipped = []
  const rows = buildFriends(MEMBERS([{ name: 'T-新', online: true, engine: 'claude', partner_id: null }]), { selfNode: 'P', selfName: '' }, skipped)
  assert.deepEqual(rows, [], '沒有合法代號的在線視窗不列成好友')
  assert.deepEqual(skipped, [{ node: 'H', name: 'T-新' }], '只記進 skipped（畫面寫「有 N 位還沒登記好」）')
  // 真正會吃到那一句的：電腦版名單的啟動中暫時列（手機名單沒有）
  assert.ok(FRESH().pending && !FRESH().partnerId)
  for (const i of menuItems(FRESH(), ctx).filter(i => ONLINE_OPS.includes(i.key))) assert.deepEqual([i.ok, i.reason], [false, NOT_PAIRED_YET_TEXT], i.key)
  // 與沒帶 kind 的舊程序名條目（名單把它列成以程序編號為鍵的好友，沒有代號）
  const legacy = LEGACY()
  assert.ok(legacy && !legacy.partnerId && !legacy.entryKind, '前提：真的名單資料給出沒代號、沒 kind 的列')
  for (const i of menuItems(legacy, ctx).filter(i => ONLINE_OPS.includes(i.key))) assert.deepEqual([i.ok, i.reason], [false, NOT_PAIRED_YET_TEXT], i.key)
  // 有 kind＝process 的程序條目走自己的說明，不吃這一句
  const proc = buildFriends(MEMBERS([{ name: 'codex #301（前景）', online: true, kind: 'process', engine: 'codex' }]), { selfNode: 'P', selfName: '' })[0]
  assert.ok(menuItems(proc, ctx).every(i => i.reason !== NOT_PAIRED_YET_TEXT))
})

test('#2727 名單上的視窗沒有代號：五個線上操作全部反灰，原因就是那一句；有代號的視窗照常能用', () => {
  const items = menuItems(FRESH(), ctx)
  assert.deepEqual(items.map(i => i.key), MENU_KEYS)
  for (const i of items.filter(i => ONLINE_OPS.includes(i.key))) assert.deepEqual([i.ok, i.reason], [false, NOT_PAIRED_YET_TEXT], i.key)
  assert.ok(menuItems(W('老視窗'), ctx).filter(i => ONLINE_OPS.includes(i.key)).every(i => i.ok), '有代號的照常能用')
  // 不拿名字送：反灰就不會走到 buildOpRequest；萬一走到，表單檢查也擋下來並回同一句
  assert.equal(opFormError(FRESH(), 'close', {}, items.find(i => i.key === 'close')), NOT_PAIRED_YET_TEXT)
  assert.equal(buildOpRequest(W('老視窗'), 'close').partner_id, PID('H', '老視窗'))
})

test('#2727 只動「沒有代號的在線視窗」：離線的喚醒、自己開的程序條目、內建通道工作者不受影響', () => {
  const offline = menuItems(FRESH({ status: 'offline' }), ctx)
  assert.ok(offline.every(i => i.reason !== NOT_PAIRED_YET_TEXT), '離線視窗走原本的說明')
  const proc = menuItems(FRESH({ entryKind: 'process', engine: 'grok', agent: 'grok #1（前景）', receivable: false }), ctx)
  assert.ok(proc.every(i => i.reason !== NOT_PAIRED_YET_TEXT), '本機程序條目本來就沒有代號')
  const acp = menuItems(FRESH({ engine: 'gemini', kind: 'acp', entryKind: undefined }), ctx)
  assert.ok(acp.every(i => i.reason !== NOT_PAIRED_YET_TEXT))
})

test('#2727 手機「⋯」選單：五項共用的原因合成最上方一行，寫的是完整的那一句', () => {
  const rows = buildPartnerMenu(FRESH(), ctx, 'phone')
  const view = sharedWhy(rows)
  assert.deepEqual(view.notes.filter(n => n === NOT_PAIRED_YET_TEXT), [NOT_PAIRED_YET_TEXT], '選單最上方的說明就是那一句')
  assert.ok(view.rows.filter(r => !r.ok && r.key !== 'archive').every(r => r.why === ''), '各項不重複寫（封存的原因不同，#2742 另有自己那一句，留在它那一列）')
  assert.equal(view.rows.find(r => r.key === 'archive').why, archiveNoCodeText('archive'), '封存那一列真的留著自己的原因句')
  assert.ok(!view.notes.includes(archiveNoCodeText('archive')), '封存的句子只有一列用，不會混進最上方合成的那一行')
  assert.equal(briefWhy(NOT_PAIRED_YET_TEXT), NOT_PAIRED_YET_TEXT, '電腦版右鍵、更多選單的 20 字縮短不能把這句截掉')
})

// #2735（#2732 的後續）：電腦版使用者本來就在電腦上，「不能從手機操作、請先在電腦上處理」文意不通；電腦版與手機各取各的句子（同一份常數、依平台取字）。
// 還原驗證：partner-ops.mjs 的 notPairedYetText 改回一律回手機句 → 電腦版那幾支變紅；改成一律回電腦句 → 手機那幾支變紅
test('#2735 電腦版取電腦句（逐字）：名單右鍵、管理、更多選單、詳情與表單檢查都是同一句，不提手機、不叫人稍後再試', () => {
  assert.equal(NOT_PAIRED_YET_DESKTOP_TEXT, '這個視窗剛開不久，還沒和後台對上號，暫時不能操作')
  assert.doesNotMatch(NOT_PAIRED_YET_DESKTOP_TEXT, /手機|稍後|重新整理|再按一次|再試|請先在電腦上處理/)
  for (const i of menuItems(FRESH(), deskCtx).filter(i => ONLINE_OPS.includes(i.key))) assert.deepEqual([i.ok, i.reason], [false, NOT_PAIRED_YET_DESKTOP_TEXT], i.key)
  for (const surface of ['context', 'panel', 'more']) {
    const rows = buildPartnerMenu(FRESH(), deskCtx, surface).filter(r => ['p:info', 'p:rename', 'p:close', 'p:handover'].includes(r.key))
    assert.equal(rows.length, 4, surface)
    for (const r of rows) assert.deepEqual([r.ok, r.reason], [false, NOT_PAIRED_YET_DESKTOP_TEXT], `${surface} ${r.key}`)
  }
  assert.equal(briefWhy(NOT_PAIRED_YET_DESKTOP_TEXT), NOT_PAIRED_YET_DESKTOP_TEXT, '電腦句也不被 20 字縮短截掉')
  assert.ok(NOT_PAIRED_YET_DESKTOP_TEXT.length > 20, '前提：這句超過 20 字，例外才有意義')
  const items = menuItems(FRESH(), deskCtx)
  assert.equal(opFormError(FRESH(), 'close', {}, items.find(i => i.key === 'close')), NOT_PAIRED_YET_DESKTOP_TEXT)
})

test('#2735 手機維持原句（逐字，也是 Rust 退回的那句）：手機的選單入口不論 ctx 有沒有帶 phone 都取手機句', () => {
  assert.equal(notPairedYetText({ phone: true }), NOT_PAIRED_YET_TEXT)
  assert.equal(notPairedYetText({}), NOT_PAIRED_YET_DESKTOP_TEXT)
  assert.equal(notPairedYetText(undefined), NOT_PAIRED_YET_DESKTOP_TEXT)
  for (const i of menuItems(FRESH(), ctx).filter(i => ONLINE_OPS.includes(i.key))) assert.equal(i.reason, '這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理', i.key)
  const rows = buildPartnerMenu(FRESH(), deskCtx, 'phone').filter(r => ONLINE_OPS.includes(r.key))
  assert.ok(rows.length >= 4)
  for (const r of rows) assert.equal(r.reason, NOT_PAIRED_YET_TEXT, `phone ${r.key}`)
})

test('#2735 手機的選單設定（opsCtx）真的帶 phone: true；沒帶就會取到電腦句', () => {
  const src = readFileSync(new URL('../../ui/pages/m/use-ops-requests.mjs', import.meta.url), 'utf8')
  const line = src.split('\n').find(l => l.includes('const opsCtx = computed('))
  assert.ok(line, '找得到手機的 opsCtx')
  assert.match(line, /phone: true/)
})

test('#2735 電腦句也是死路句：真的退回到電腦版（極少見的競態）時一樣標不可重試、不接重試句', () => {
  const v = opProgressView({ status: 'failed', detail: NOT_PAIRED_YET_DESKTOP_TEXT }, { op: 'close' })
  assert.equal(v.noRetry, true)
  assert.equal(v.text, `沒有成功：${NOT_PAIRED_YET_DESKTOP_TEXT}`)
  assert.equal(isNoPartnerTarget(NOT_PAIRED_YET_DESKTOP_TEXT), true)
})

test('#2727 電腦退回這一句：進度＋手機狀態列的組合，任何操作都標不可重試，不接重試句也不叫人重新整理', () => {
  for (const op of ['close', 'rename', 'remove', 'info', 'model', 'handover']) {
    const v = opProgressView({ status: 'failed', detail: rustSentence() }, { op })
    assert.equal(v.noRetry, true, op)
    const b = runBanner({ op, view: v })
    assert.match(b.text, /請先在電腦上處理/, op)
    assert.doesNotMatch(b.text, /再按一次就會重試|稍後再|重新整理/, op)
    assert.equal(b.text, `沒有成功：${NOT_PAIRED_YET_TEXT}`, op)
  }
  assert.equal(isNoPartnerTarget(`  ${NOT_PAIRED_YET_TEXT}\n`), true, '前後空白也算（與其他死路句同一份句首辨認）')
  assert.equal(isNoPartnerTarget('電腦端回報失敗'), false)
  // 反例取 Rust 原始碼裡「認不得這位夥伴」那句（不是剛開不久；也不在 NO_RETRY_HEADS 清單內，認不得走另一條），不手抄
  const unknown = /const UNKNOWN_PARTNER: &str = "([^"]+)";/.exec(srcModule('bridge/partner_ops/addressed.rs'))
  assert.ok(unknown, '找得到 Rust 常數 UNKNOWN_PARTNER')
  assert.equal(isNoPartnerTarget(unknown[1]), false, '認不得這位夥伴那句不是「剛開不久」，不能被 isNoPartnerTarget 當成剛開不久那句')
})

test('#2727 pi 視窗沒有代號：pi 能做的線上操作反灰成同一句；pi 本來就不做的照原本的說明', () => {
  const pi = FRESH({ engine: 'pi', kind: 'pi' })
  for (const i of menuItems(pi, ctx).filter(i => PI_OPS.includes(i.key))) assert.deepEqual([i.ok, i.reason], [false, NOT_PAIRED_YET_TEXT], i.key)
  for (const i of menuItems(pi, ctx).filter(i => !PI_OPS.includes(i.key) && ONLINE_OPS.includes(i.key))) assert.notEqual(i.reason, NOT_PAIRED_YET_TEXT, `${i.key} 用 pi 自己的說明`)
  assert.ok(menuItems(W('老pi', { engine: 'pi', kind: 'pi' }), ctx).filter(i => PI_OPS.includes(i.key)).every(i => i.ok), '有代號的 pi 照常能用')
})

// 反灰原因的優先序（實際行為，鎖住）：登入失效、電腦離線、電腦沒開放遠端管理、設定還沒查到，都排在「剛開不久」之前；
// 詳情（info）不需要電腦開放遠端管理，所以電腦沒開放時詳情仍是「剛開不久」；視窗離線時走離線的說明，不講剛開不久
test('#2727 反灰原因優先序：登入失效／電腦離線／沒開放／設定沒查到都先於剛開不久；詳情不看開放', () => {
  const reasonOf = (friend, c, key) => menuItems(friend, c).find(i => i.key === key).reason
  const signedOut = { ...ctx, signedIn: false }
  for (const key of ONLINE_OPS) assert.equal(reasonOf(FRESH(), signedOut, key), REASON.needLogin, `登入失效 ${key}`)
  const pcOffline = { ...ctx, machines: machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\Github\\asn'] }, online: false }] }) }
  for (const key of ONLINE_OPS) assert.equal(reasonOf(FRESH(), pcOffline, key), REASON.offline, `電腦離線 ${key}`)
  const closed = { ...ctx, machines: machinesByNode({ machines: [{ node: 'H', launcher: null, online: true }] }) }
  assert.equal(reasonOf(FRESH(), closed, 'close'), REASON.closed, '沒開放遠端管理：先講這個')
  assert.equal(reasonOf(FRESH(), closed, 'info'), NOT_PAIRED_YET_TEXT, '詳情不需要開放遠端管理，只剩剛開不久')
  assert.equal(reasonOf(FRESH(), { ...ctx, loaded: false, checking: true }, 'close'), REASON.checking, '設定還沒查到：先講查詢中')
  assert.notEqual(reasonOf(FRESH({ status: 'offline' }), ctx, 'close'), NOT_PAIRED_YET_TEXT, '視窗離線走離線的說明')
})

test('#2727 對照：一般失敗還是接「再按一次就會重試」，只有這句是死路', () => {
  const b = runBanner({ op: 'close', view: opProgressView({ status: 'failed', detail: '電腦端沒做成這個操作' }, { op: 'close' }) })
  assert.match(b.text, /再按一次就會重試$/)
})
