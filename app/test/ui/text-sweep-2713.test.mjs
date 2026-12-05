// #2713 審查後的全域用字掃描：單複數、「這台電腦」、死路上的「再試」、內部詞。每條都是「拿掉修正就紅」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildLocalNotices, runLocalConfirm, dismissNote, DISMISS_NOTE, DISMISS_NOTE_ONE } from '../../ui/lib/notice/notice-local.mjs'
import { FILL_NOT_LISTED } from '../../ui/lib/partner/keyless-watch.mjs'
import { BAD_REQUEST_TEXT, isBadRequest } from '../../ui/lib/notice/plain-errors.mjs'
import { opErrorText, progressView, isNoPartnerTarget, NO_PARTNER_WINDOW_HEAD, NO_PARTNER_ID_HEAD } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { PID } from '../fake-relay.mjs'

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
  assert.match(BAD_REQUEST_TEXT, /更新到最新版/); assert.match(BAD_REQUEST_TEXT, /告訴管理者/); assert.doesNotMatch(BAD_REQUEST_TEXT, /不合格|再按|重試/)
  const friend = { node: 'H', agent: '小文', partnerId: PID('H', '小文'), status: 'online', engine: 'claude' }
  const v = await quietInfo(() => runPartnerOp({ partnerOp: async () => { throw new Error('partner_op HTTP 400 bad_request') } }, friend, 'rename', { newName: '新名' }))
  assert.equal(v.text, BAD_REQUEST_TEXT); assert.equal(v.noRetry, true, '再按一次不會好，手機不接「再按一次就會重試」')
  // 暫時性的失敗照舊可重試
  const t = await quietInfo(() => runPartnerOp({ partnerOp: async () => { throw new Error('partner_op HTTP 500 internal') } }, friend, 'rename', { newName: '新名' }))
  assert.ok(!t.noRetry)
  // 三處不再各寫一份
  for (const f of ['ui/lib/partner/partner-ops.mjs', 'ui/lib/account/acct-error.mjs', 'ui/lib/account/switch-result.mjs']) assert.match(read(f), /bad_request: BAD_REQUEST_TEXT/, f)
})

test('_2702_帳號錯誤不顯示錯誤代碼與英文原文', () => {
  assert.doesNotMatch(acctErrorText(new Error('acct_switch HTTP 502 weird')), /502|錯誤代碼/)
  assert.doesNotMatch(acctErrorText(new Error('socket hang up')), /socket/)
  assert.doesNotMatch(switchFailReason({ code: 'no_id' }), /編號/)
})

// 還原驗證：拿掉 progressView 裡 isNoPartnerTarget 那一行，組合後的畫面會多出「，再按一次就會重試」而紅
test('_2702_找不到夥伴視窗與找不到對象_走完 progressView 加 runBanner 不再接重試句', () => {
  const rs = read('src-tauri/src/bridge/partner_ops.rs')
  for (const [name, head] of [['NO_PARTNER_WINDOW', NO_PARTNER_WINDOW_HEAD], ['NO_PARTNER_ID', NO_PARTNER_ID_HEAD]]) {
    const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(rs)
    assert.ok(m && m[1].startsWith(head), `${name} 與前端句首同字：${m?.[1]}`)
    const v = progressView({ status: 'failed', detail: m[1] }, { op: 'rename' })
    assert.equal(v.noRetry, true)
    const b = runBanner({ op: 'rename', name: '小文', view: v })
    assert.equal(b.text, `沒有成功：${m[1]}`); assert.doesNotMatch(b.text, /再按一次就會重試/)
  }
  // 對照：一般失敗（會好的）照舊接重試句，證明上面不是 runBanner 永遠不接
  assert.match(runBanner({ view: progressView({ status: 'failed', detail: '電腦忙著' }, { op: 'rename' }) }).text, /再按一次就會重試/)
  // 送出當下就丟出同一句的路徑
  assert.ok(isNoPartnerTarget('找不到這位夥伴的視窗，可能已經關閉了。'))
})

test('_2702_群組的資料格式不對與夥伴操作同一句', () => {
  assert.match(read('ui/lib/rooms/groups.mjs'), /bad_request: BAD_REQUEST_TEXT/)
})

// ---------- 全域字串守門 ----------
const INTERNAL = /編號|名冊|登記|舊筆|設定檔|agents\.json|bad_request|HTTP \d|無頭|worker|partner/
const stripComments = line => line.replace(/\/\/.*$/, '')
const literals = line => [...stripComments(line).matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map(m => m[2]).filter(s => /[一-鿿]/.test(s))

// 使用者看得到的白話檔（#2702／#2710／#2704 流程）：字串常數與句子不得含內部詞。log、console 那幾行不算。
// 白名單：{ 檔案: [允許的句子片段] }，每項寫原因
const UI_FILES = ['ui/lib/notice/notice-local.mjs', 'ui/lib/notice/plain-errors.mjs', 'ui/lib/partner/keyless-watch.mjs', 'ui/lib/partner/archive.mjs', 'ui/lib/account/acct-error.mjs', 'ui/lib/account/switch-result.mjs', 'ui/lib/mobile/mobile-acct.mjs']
const UI_ALLOW = {}
test('_2702_全域守門_使用者可見的白話檔不含內部詞', () => {
  const hits = []
  for (const f of UI_FILES) for (const [i, line] of read(f).split('\n').entries()) {
    if (/^\s*(\/\/|\*|\/\*|import)/.test(line) || /console\.|log\(|warn\(/.test(line)) continue
    for (const s of literals(line)) if (INTERNAL.test(s) && !(UI_ALLOW[f] ?? []).some(a => s.includes(a))) hits.push(`${f}:${i + 1} ${s}`)
  }
  assert.deepEqual(hits, [])
})

const RS_FILES = ['bridge/engines/acp.rs', 'bridge/engines/acp_admin.rs', 'bridge/engines/acp_admin/fill.rs', 'bridge/engines/mod.rs', 'bridge/partner_ops.rs', 'bridge/partner_ops/addressed.rs', 'bridge/partner_ops/resume_ops.rs']
const RS_ALLOW = {
  'bridge/partner_ops.rs': ['PI_CODING_AGENT_DIR'],   // 使用者要自己設的環境變數名，只能照原樣寫
  // 補設定的 fail(原因, 畫面句)：原因只進 log，畫面顯示的是 FILL_* 白話常數
  'bridge/engines/acp_admin/fill.rs': ['缺少 workers 陣列', 'workers 位置對不上', '在原文裡不是物件', '備份之後、寫入之前設定檔被改過', '備份之後、寫入之前讀不到設定檔'],
}
test('_2702_全域守門_Rust 回給畫面的白話句不含內部詞', () => {
  const hits = []
  for (const f of RS_FILES) {
    const src = read(`src-tauri/src/${f}`)
    const cut = src.indexOf('#[cfg(test)]')
    for (const [i, line] of (cut >= 0 ? src.slice(0, cut) : src).split('\n').entries()) {
      if (/^\s*(\/\/|\*)/.test(line) || /log\(|eprintln|println|tracing::|warn!|info!|debug!|\.log\b/.test(line)) continue
      for (const s of literals(line)) if (INTERNAL.test(s) && !(RS_ALLOW[f] ?? []).some(a => s.includes(a))) hits.push(`${f}:${i + 1} ${s}`)
    }
  }
  assert.deepEqual(hits, [])
})
