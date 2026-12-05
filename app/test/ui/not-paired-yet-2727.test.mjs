// #2727：手機開的新視窗，電腦目錄發的編號與後台另發的編號沒對上。
// 視窗剛開不久、電腦還沒和後台對上號：名單上有這個視窗卻沒有夥伴代號時，手機不送操作（認人只認代號、不拿名字送），
// 把「這個視窗剛開不久…請先在電腦上處理」寫在「⋯」選單最上方；電腦端收到認不得的代號、而且有剛開的視窗時，退回的也是這一句。
// 句子取自 Rust 原始碼，不是測試自己造的字串。這是死路句：不接「再按一次就會重試」、不叫人稍後再試、不叫人重新整理名單。
// 還原驗證：partner-ops.mjs 拿掉 menuItems 的「沒有代號」那一行 → 選單兩支變紅；拿掉 progressView 的 isNotPairedYet 那一行 → 狀態列兩支變紅；
// Rust 或畫面端的句子改一個字 → 「逐字相同」變紅；partner-menu.mjs 的 briefWhy 把這句縮短 → 「不縮短」變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MENU_KEYS, NOT_PAIRED_YET_TEXT, ONLINE_OPS, buildOpRequest, isNotPairedYet, menuItems, opFormError, progressView, sharedWhy } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { PID, fid } from '../fake-relay.mjs'

const MACH = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\Github\\asn'] }, online: true }] })
const ctx = { machines: MACH, loaded: true, signedIn: true, asn: { H: [{ window_name: 'H-ASN' }] } }
const W = (agent, extra = {}) => ({ id: fid('H', agent), node: 'H', partnerId: PID('H', agent), agent, nick: agent, status: 'online', engine: 'claude', kind: 'claude', device: '設備H', ...extra })
// 剛開的視窗：後台沒有替它另發編號，手機的名單列沒有夥伴代號
const FRESH = (extra = {}) => W('新視窗', { partnerId: undefined, ...extra })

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
  assert.ok(view.rows.filter(r => !r.ok).every(r => r.why === ''), '各項不重複寫')
  assert.equal(briefWhy(NOT_PAIRED_YET_TEXT), NOT_PAIRED_YET_TEXT, '電腦版右鍵、更多選單的 20 字縮短不能把這句截掉')
  const desk = buildPartnerMenu(FRESH(), ctx, 'context')
  assert.ok(desk.some(r => r.reason === NOT_PAIRED_YET_TEXT), '電腦版名單右鍵也是同一句')
})

test('#2727 電腦退回這一句：進度＋手機狀態列的組合，任何操作都標不可重試，不接重試句也不叫人重新整理', () => {
  for (const op of ['close', 'rename', 'remove', 'info', 'model', 'handover']) {
    const v = progressView({ status: 'failed', detail: rustSentence() }, { op })
    assert.equal(v.noRetry, true, op)
    const b = runBanner({ op, view: v })
    assert.match(b.text, /請先在電腦上處理/, op)
    assert.doesNotMatch(b.text, /再按一次就會重試|稍後再|重新整理/, op)
    assert.equal(b.text, `沒有成功：${NOT_PAIRED_YET_TEXT}`, op)
  }
  assert.equal(isNotPairedYet(`  ${NOT_PAIRED_YET_TEXT}\n`), true, '前後空白也算')
  assert.equal(isNotPairedYet('這台電腦認不得這位夥伴（可能已經關了很久），請重新整理名單再試'), false)
})

test('#2727 對照：一般失敗還是接「再按一次就會重試」，只有這句是死路', () => {
  const b = runBanner({ op: 'close', view: progressView({ status: 'failed', detail: '這台電腦認不得這位夥伴（可能已經關了很久），請重新整理名單再試' }, { op: 'close' }) })
  assert.match(b.text, /再按一次就會重試$/)
})
