// 手機回答權限框（#853）的畫面邏輯與守門
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ARM_MS, AUTOCLOSE_MS, TEXT, ruleSegments, askTitle, WATCH_MS, decideArgs, normalizeList, resultOf, stillPending, watchOutcome } from '../../ui/lib/notice/perm-ask.mjs'
import { nextToAsk } from '../../ui/lib/notice/secret-ask.mjs'
import { normalizeNav, permReqNav } from '../../ui/lib/mobile/mobile.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 手機抽屜與對話裡的框共用的內容元件（asn#2439）：只取元件本體那一段
const askBodySource = () => { const part = read('../../ui/parts/ask-box.mjs'); return part.slice(part.indexOf('export const AsnAskBody'), part.indexOf('export const AsnAskBox')) }
const ID = '11111111-2222-3333-4444-555555555555'
const H = 'a'.repeat(64)
const NOW = Date.parse('2026-11-05T00:00:00Z')
const row = o => ({ id: ID, node: 'w', window_name: '小乙', prompt_text: 'Do you want?\nrm x', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], body_hash: H, expires_at: '2026-11-05T00:10:00Z', ...o })
const list = (...r) => normalizeList({ requests: r }, () => '家用機', NOW)

test('清單：留換行、拿掉控制字元和雙向控制', () => {
  const [r] = list(row({ prompt_text: 'a\nb\u001b[31m‮c', window_name: '小‮乙' }))
  assert.equal(r.text, 'a\nb c')
  assert.equal(r.window, '小 乙')
  assert.equal(r.deviceName, '家用機')
  assert.deepEqual(r.options, [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }])
})

test('清單：壞的、過期的丟掉', () => {
  for (const b of [{ id: 'x' }, { body_hash: 'x' }, { expires_at: '2026-11-04T00:00:00Z' }, { expires_at: 'x' }, { prompt_text: null }]) {
    assert.deepEqual(list(row(b)), [], JSON.stringify(b))
  }
  assert.deepEqual(list(row({ options: [{ n: 0, label: 'x' }, { n: 10, label: 'y' }] }))[0].options, [], '編號不對的選項不給按')
  assert.deepEqual(list(row({ options: [] }))[0].options, [], '沒有選項：看得到不能按')
  assert.deepEqual(normalizeList(null), [])
})

test('決定：只有清單裡的數字，只帶編號、數字、雜湊', () => {
  const [r] = list(row())
  assert.deepEqual(decideArgs(r, 3), { id: ID, choiceN: 3, hash: H })
  assert.equal(decideArgs(r, 2), null)
  assert.equal(decideArgs(null, 1), null)
})

test('先不處理的不再跳', () => {
  const [r] = list(row())
  assert.equal(nextToAsk([r], new Set()), r)
  assert.equal(nextToAsk([r], new Set([ID])), null)
})

test('結果：沒有最終結果就繼續等；失敗要說', () => {
  assert.equal(resultOf({ recent: [] }, ID), null)
  assert.equal(resultOf({ recent: [{ id: ID, status: 'taken' }] }, ID), null)
  assert.equal(resultOf({ recent: [{ id: ID, status: 'decided' }] }, ID), null)
  assert.deepEqual(resultOf({ recent: [{ id: ID, status: 'done' }] }, ID), { ok: true, text: TEXT.done })
  assert.equal(resultOf({ recent: [{ id: ID, status: 'failed', detail: '內容變了' }] }, ID).text, `${TEXT.failed}：內容變了`)
  assert.equal(resultOf({ recent: [{ id: ID, status: 'expired' }] }, ID).ok, false)
  assert.equal(resultOf({ recent: [{ id: ID, status: 'cancelled' }] }, ID).ok, false)
})

test('#2256 手機只給拒絕（指令不完整）時，說明為什麼只能拒絕、要核准去哪裡', () => {
  assert.ok(TEXT.incomplete.includes('指令太長，要核准請到電腦上看完整內容'), TEXT.incomplete)
  assert.ok(TEXT.incomplete.includes('只能拒絕'), TEXT.incomplete)
  // 畫面真的有顯示這句：不完整、舊選項（只剩拒絕）的那條路
  assert.match(askBodySource(), /v-else-if="!ask\.cur\.complete && !ask\.cur\.full\.length">\{\{ TEXT\.incomplete \}\}/)
})

test('導覽', () => {
  assert.deepEqual(permReqNav(), { tab: 'chats', sheet: 'permreq', chat: true }, '蓋在點進去的那一則對話上')
  assert.deepEqual(normalizeNav({ sheet: 'permreq', tab: 'x' }), permReqNav())
})

test('守門：全文不進儲存、網址、console；只有選項按鈕，沒有輸入框；按鈕要等一下才能按', () => {
  const js = jsSource('ui/pages/m/m.js'), html = read('../../ui/pages/m/m.html')
  const from = js.indexOf('手機回答權限框（#853）'), block = js.slice(from, js.indexOf('電腦要往終端送字／代答提問'))
  assert.ok(from > 0 && block.length > 500)
  for (const banned of ['localStorage', 'sessionStorage', 'clipboard', 'console.', 'indexedDB', 'cookie', 'location.', 'notify']) assert.ok(!block.includes(banned), banned)
  assert.equal((js.match(/mobileAskApi\.permReqDecide\(/g) ?? []).length, 1, 'decide 只有一處呼叫')
  assert.equal((read('../../ui/lib/core/tauri.mjs').match(/call\('android_perm_req_decide', \{ id: args\.id, choiceN: args\.choiceN, hash: args\.hash \}\)/g) ?? []).length, 1, '指令名與參數形狀在出口')
  assert.match(block, /pqDecideArgs\(/, '送出前先過 decideArgs')
  const sheet = html.slice(html.indexOf("nav.sheet === 'permreq'"), html.indexOf('<group-sheet'))
  assert.ok(sheet.length > 200)
  const body = askBodySource()
  assert.match(sheet, /<asn-ask-body :ask="pq" :view="permView" :holding="permHold\.state\.key" :acts="permOn"><\/asn-ask-body>/)
  assert.ok(!/<input|<textarea|contenteditable|v-html/.test(sheet + body), '沒有輸入框，全文不走 v-html')
  assert.match(body, /:disabled="ask\.busy \|\| !ask\.armed"/)
  // 排版（#921b）：標題用 askTitle 組；沒有說明句、沒有「哪台電腦／哪個夥伴／內容」標籤列；內容緊接標題
  assert.match(sheet, /<h2 class="m-ops-h">\{\{ permShownTitle \}\}<\/h2>/)
  assert.match(sheet, /:aria-label="permShownTitle"/)
  assert.match(js, /permReqTitle = computed\(\(\) => pqAskTitle\(pq\.cur\?\.deviceName, pq\.cur\?\.window\)\)/)
  for (const gone of ['deviceLabel', 'windowLabel', 'textLabel', 'PERMREQ_TEXT.lead', 'PERMREQ_TEXT.title', 'm-ops-lead', '<dl', '<dt', '<dd']) assert.ok(!(sheet + body).includes(gone), `不再有 ${gone}`)
  assert.match(body, /<div class="m-term-preview m-perm-text"><template v-for="\(g, i\) in ruleSegments\(ask\.cur\.text\)"[^>]*><hr class="m-perm-rule" aria-hidden="true" v-if="g\.rule"><template v-else>\{\{ g\.text \}\}<\/template><\/template><\/div>/, '內容仍是文字節點、版型 class 不變')
  assert.ok(body.indexOf('m-perm-text') < body.indexOf('m-term-opts'), '內容在選項按鈕之前')
  for (const k of ['title', 'lead', 'deviceLabel', 'windowLabel', 'textLabel']) assert.ok(!(k in TEXT), `TEXT.${k} 已刪`)
  assert.ok(ARM_MS >= 500)
})

test('守門：指令只在手機、簽章、欄位先檢查；舊表不動', () => {
  const lib = srcModule('lib.rs'), and = read('../../src-tauri/src/android/android.rs'), rel = srcModule('relay.rs')
  assert.match(lib, /android::android_perm_req_list/); assert.match(lib, /android::android_perm_req_decide/)
  assert.ok(!/^\s*android_perm_req/m.test(lib.slice(0, lib.indexOf('android::relay_attachment_save'))))
  const fn = rel.slice(rel.indexOf('pub fn build_perm_decide_body'), rel.indexOf('pub fn build_perm_decide_body') + 600)
  assert.match(fn, /\(1\.\.=9\)\.contains/)
  assert.ok(!/text|keys/.test(fn), '沒有文字欄位')
})

test('設定：獨立開關，預設開；說明要講內容會經後台', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs'), list = jsSource('ui/pages/list/list.js'), mod = srcModule('bridge/mod.rs'), lib = srcModule('lib.rs')
  assert.match(list, /permPhone: s\.perm_phone !== false/, '預設開：舊後端沒有這個欄位也顯示開著')
  assert.match(list, /case 'bridge-perm-phone': await setBridgePermPhone\(value === true\)/)
  assert.match(mod, /perm_phone: !s\.perm_phone_off/)
  assert.match(lib, /perm_remote::set_user_off\(bridge::read_settings\(&data_dir\)\.perm_phone_off\)/)
})

test('還在不在：在清單裡 true、不在 false、查不到 null（不能當成結束）', () => {
  assert.equal(stillPending({ requests: [row()] }, ID), true)
  assert.equal(stillPending({ requests: [row({ id: '99999999-2222-3333-4444-555555555555' })] }, ID), false)
  assert.equal(stillPending({ requests: [] }, ID), false, '清單是空的：這筆已經結束')
  for (const bad of [null, undefined, {}, { requests: null }, { requests: 'x' }, 'x', 7]) assert.equal(stillPending(bad, ID), null, JSON.stringify(bad))
  assert.equal(stillPending({ requests: [row()] }, undefined), null)
  assert.equal(stillPending({ requests: [null, 3, row()] }, ID), true, '清單裡有壞列也不影響')
})

test('守門：框開著時才輪詢、只在前景、關框或切背景就停', () => {
  const js = jsSource('ui/pages/m/m.js')
  const from = js.indexOf('手機回答權限框（#853）'), block = js.slice(from, js.indexOf('電腦要往終端送字／代答提問'))
  const body = (head, to) => { const i = block.indexOf(head); assert.ok(i > 0, head); return block.slice(i, block.indexOf(to, i)) }
  assert.ok(WATCH_MS >= 3000 && WATCH_MS <= 10000)
  // 輪詢本體：沒有開著的框、正在送／等結果、已經有結果、不在前景，一律不查
  const tick = body('async function pqWatchTick()', 'function pqWatchStart()')
  assert.match(tick, /const cur = pq\.cur/)
  assert.match(tick, /!cur \|\| pq\.busy \|\| pq\.waiting \|\| pq\.result \|\| document\.visibilityState !== 'visible'\) return/)
  assert.match(tick, /pqStill\(await mobileAskApi\.permReqList\(\), cur\.id\)/)
  assert.match(tick, /if \(out && pq\.cur === cur && !pq\.busy && !pq\.waiting && !pq\.result\)/, '只有純函式說要收（alive===false）才收；null 不收')
  assert.match(tick, /const out = pqWatchOutcome\(alive\)/, '呈現方式交給純函式')
  assert.match(tick, /pq\.result = out; pqAutoArm\(\)/, '輪詢發現已處理：寫入結果並排自動收框')
  assert.ok(!tick.includes('PERMREQ_TEXT.gone'), '輪詢不再用紅字那句')
  // 計時器：只有一處建立，建立前先清掉；框開著而且在前景才建
  assert.equal((block.match(/setInterval\(\(\) => \{ void pqWatchTick\(\)/g) ?? []).length, 1, '只有一處建立輪詢')
  const start = body('function pqWatchStart()', '\n    }\n')
  assert.ok(start.indexOf('pqWatchStop()') < start.indexOf('setInterval'), '建立前先停掉舊的，不會疊')
  assert.match(start, /if \(pq\.cur && !pq\.result && document\.visibilityState === 'visible'\) pqWatchTimer/)
  // 開框時才啟動（在 checkPermReqs 原本的提早 return 之後，不另開一條）；關框會停；切到背景會停
  assert.equal((block.match(/pqWatchStart\(\)/g) ?? []).length, 3, '定義＋開框＋回前景，三處')
  const check = body('async function checkPermReqs()', 'async function pqWatchTick()')
  assert.ok(check.indexOf('pqWatchStart()') > check.indexOf('go(permReqNav())'), '開框之後才啟動')
  assert.match(block, /const pqClose = \(\) => \{ pqWatchStop\(\);/, '關框會停')
  assert.match(block, /visibilityState === 'visible'\) \{ pqWatchStart\(\); pqAutoArm\(\) \} else \{ pqWatchStop\(\); clearTimeout\(pqAutoTimer\)/, '切到背景會停、也清掉自動收框的計時器')
})

test('撤回後框自己收：輪詢發現已處理（沒按過）→ handled＋auto；按了之後 cancelled → 仍是紅字 gone，兩句不同', () => {
  const out = watchOutcome(false)
  assert.deepEqual(out, { ok: true, text: TEXT.handled, auto: true })
  assert.notEqual(TEXT.handled, TEXT.gone)
  assert.ok(!/[A-Za-z]/.test(TEXT.handled), '純中文')
  assert.equal(watchOutcome(true), null)
  assert.equal(watchOutcome(null), null, '查不到不能當成結束')
  const c = resultOf({ recent: [{ id: ID, status: 'cancelled' }] }, ID)
  assert.deepEqual(c, { ok: false, text: TEXT.gone })
  assert.ok(!c.auto, '按了之後的 cancelled 不自動收')
  assert.ok(AUTOCLOSE_MS >= 1000 && AUTOCLOSE_MS <= 3000)
})

test('守門：自動收框只在 5 秒輪詢那條、計時器會清、確認同一筆才關', () => {
  const js = jsSource('ui/pages/m/m.js')
  const from = js.indexOf('手機回答權限框（#853）'), block = js.slice(from, js.indexOf('電腦要往終端送字／代答提問'))
  const body = (head, to) => { const i = block.indexOf(head); assert.ok(i > 0, head); return block.slice(i, block.indexOf(to, i)) }
  // 排程只有 pqAutoArm 一處建立，只有輪詢本體呼叫它（回前景重排也是 auto 結果才會排）
  assert.equal((block.match(/pqAutoTimer = setTimeout\(/g) ?? []).length, 1)
  const wait = body('function pqWaitResult(id)', 'async function decidePermReq(')
  assert.ok(!/pqAutoArm|laterPermReq|history\.back|pqClose|auto/.test(wait), '按了選項之後的等結果不自動收')
  const arm = body('function pqAutoArm()', 'function pqWatchStart()')
  assert.match(arm, /!pq\.result\?\.auto \|\| document\.visibilityState !== 'visible'\) return/, '只有 auto 結果、且在前景才排')
  assert.match(arm, /if \(pq\.cur === cur && pq\.result\?\.auto\) pqEnd\(\)/, '確認還是同一筆才關')
  assert.match(block, /const pqEnd = \(\) => \(pq\.friendId \? pqBoxEnd\(true\) : laterPermReq\(\)\)/, '抽屜走 laterPermReq（先記不再問再 history.back）；對話裡的框不動瀏覽記錄')
  assert.match(block, /pqBoxEnd\(r\.ok === true\)/, '按了之後只有送成功才安靜；沒送成要馬上能開終端（冒煙 m-askbox-fail）')
  assert.match(arm, /clearTimeout\(pqAutoTimer\)/, '排之前先清舊的')
  assert.match(block, /const pqClose = \(\) => \{ pqWatchStop\(\); clearTimeout\(pqAutoTimer\);/, '關框會清計時器')
  assert.match(block, /else \{ pqWatchStop\(\); clearTimeout\(pqAutoTimer\)/, '切背景會清計時器')
  assert.match(block, /const laterPermReq = laterOf\(pq, pqDismissed\)/)
  assert.match(js, /const laterOf = \(st, dismissed\) => \(\) => \{ if \(st\.cur\) dismissed\.add\(st\.cur\.id\); history\.back\(\) \}/)   // 先記不再問再 history.back（密碼、權限、終端三種共用）
})

test('標題：〈電腦名〉的〈夥伴名〉正在詢問；缺哪個就省哪個', () => {
  for (const [dev, win, want] of [
    ['30家用', '墊底夥伴', '30家用 的 墊底夥伴 正在詢問'],
    ['', '墊底夥伴', '墊底夥伴 正在詢問'],
    [undefined, '墊底夥伴', '墊底夥伴 正在詢問'],
    ['', '', '夥伴正在詢問'],
    [null, undefined, '夥伴正在詢問'],
    ['  ', ' ', '夥伴正在詢問'],
    ['30家用', '', '30家用 的 夥伴正在詢問'],
  ]) assert.equal(askTitle(dev, win), want, JSON.stringify([dev, win]))
  assert.ok(!/[A-Za-z]/.test(`${TEXT.asking}${TEXT.askingNoName}${TEXT.ofWord}`), '固定字純中文')
})

// 分隔線：終端抄來的整排「────」在手機會折成好幾行，換成一條細線
const R4 = ('│ ' + '─'.repeat(30) + '\n').repeat(4)
test('分隔線：指令前後各四行線（行首有框線）→ 首尾拿掉，只剩指令', () => {
  assert.deepEqual(ruleSegments(R4 + '│ npm test --silent\n' + R4.trimEnd()), [{ text: '│ npm test --silent' }])
})

test('分隔線：文字、四行線、文字 → 文字、一條線、文字（線間夾空白行也算連續）', () => {
  assert.deepEqual(ruleSegments('甲\n' + R4 + '\n' + R4 + '乙'), [{ text: '甲' }, { rule: true }, { text: '乙' }])
  assert.deepEqual(ruleSegments('甲\n\n───\n\n乙\n丙'), [{ text: '甲' }, { rule: true }, { text: '乙\n丙' }])
})

test('分隔線：行內的字不動，沒有線就原文回傳', () => {
  for (const t of ['npm i --silent', 'a--b', 'a___b', 'x = y', '--', '│ 只有框線 │', '│ │', '  --  ']) {
    assert.deepEqual(ruleSegments(t), [{ text: t }], t)
  }
  assert.deepEqual(ruleSegments('a\n  npm i --silent\nb'), [{ text: 'a\n  npm i --silent\nb' }])
})

test('分隔線：混空白與 ═ ━ ┄ 也認得（框線字元至少 3 個）；ASCII 的 - _ = 至少 8 個', () => {
  for (const line of ['─ ─ ─', '══ ━━ ═', '  ┄┄┄┄  ', '--------', '________', '========', '| ---- ---- |', '┃ ━━━ ┃', '╭────╮']) {
    assert.deepEqual(ruleSegments('甲\n' + line + '\n乙'), [{ text: '甲' }, { rule: true }, { text: '乙' }], line)
  }
  assert.deepEqual(ruleSegments('甲\n──\n乙'), [{ text: '甲\n──\n乙' }], '兩個字元不算')
})

test('分隔線：空字串、只有空白、全是線 → 空陣列；壞輸入也不丟錯', () => {
  for (const t of ['', '  \n ', R4, '───\n\n═══', null, undefined, 5]) assert.deepEqual(ruleSegments(t), [], String(t))
})

test('分隔線：Windows 換行', () => {
  assert.deepEqual(ruleSegments('甲\r\n────\r\n────\r\n乙\r\n'), [{ text: '甲' }, { rule: true }, { text: '乙' }])
  assert.deepEqual(ruleSegments('甲\r\n乙'), [{ text: '甲\n乙' }])
})

test('分隔線：畫面都走 ruleSegments、不用 v-html', () => {
  assert.match(askBodySource(), /ruleSegments\(ask\.cur\.text\)/)
  const list = read('../../ui/pages/list/list.html')
  for (const e of ['termPaneRow.prompt.text', 'termPrompt.pv.text', 'permissionDlgView.text']) assert.ok(list.includes(`ruleSegs(${e})`), e)
})

test('分隔線：ASCII 的 - _ = 要至少 8 個才算，寫檔內容裡的 --- 與 === 照原樣顯示；框線字元 3 個就算', async () => {
  const { ruleSegments } = await import('../../ui/lib/notice/perm-ask.mjs')
  const yaml = 'cat > a.yml <<EOF\n---\nname: x\n---\nEOF'
  assert.deepEqual(ruleSegments(yaml), [{ text: yaml }], 'YAML 的 --- 不動')
  const md = 'Title\n===\nbody\n_______'
  assert.deepEqual(ruleSegments(md), [{ text: md }], '7 個以下的 ASCII 線不動')
  assert.deepEqual(ruleSegments('a\n--------\nb'), [{ text: 'a' }, { rule: true }, { text: 'b' }], '8 個 ASCII 就算')
  assert.deepEqual(ruleSegments('a\n│ ─── │\nb'), [{ text: 'a' }, { rule: true }, { text: 'b' }], '框線字元 3 個就算')
  assert.deepEqual(ruleSegments('a\n=== ===\nb'), [{ text: 'a\n=== ===\nb' }], '夾空白的短 ASCII 也不算')
})

// ---------- #1445：照原本的選項顯示＋危險提示＋按住一秒 ----------
import { RISK_TEXT, needsCare, normalizeRisk, optionsView, riskView, truncNote } from '../../ui/lib/notice/perm-ask.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
const FULL = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again for git", kind: 'allow_always' }, { n: 3, label: 'No', kind: 'deny' }]
const one = o => list(row({ options_full: FULL, risk: { codes: [], uncertain: false }, full_len: 15, ...o }))[0]

test('#1445 清單：完整選項、危險代碼、字數照收；種類與代碼只認白名單，不認得的代碼算看不出全貌', () => {
  const c = one({ risk: { codes: ['git_destructive', 'future_x'], uncertain: false } })
  assert.deepEqual(c.full.map(o => [o.n, o.kind]), [[1, 'allow_once'], [2, 'allow_always'], [3, 'deny']])
  assert.deepEqual(c.risk, { codes: ['git_destructive'], uncertain: true })
  assert.equal(c.fullLen, 15)
  assert.equal(one({ options_full: [{ n: 1, label: 'Yes', kind: 'totally_safe' }] }).full[0].kind, 'allow_always', '不認得的種類往安全那邊倒：要按住')
  assert.deepEqual(normalizeRisk(null), { codes: [], uncertain: true })
  assert.deepEqual(normalizeRisk({ codes: 'x' }), { codes: [], uncertain: true })
  const old = list(row())[0]
  assert.deepEqual([old.full, old.risk, old.fullLen], [[], { codes: [], uncertain: false }, null], '舊電腦：沒有完整選項，照舊兩顆')
  assert.equal(Object.keys(RISK_TEXT).length, 8)
})

test('#1445 按鈕：照原本的選項；「不再詢問」一律按住；只有這一次在要小心時按住；拒絕不用', () => {
  const plain = optionsView(one())
  assert.deepEqual(plain.map(o => [o.n, o.hold]), [[1, false], [2, true], [3, false]])
  for (const o of [{ risk: { codes: ['delete_recursive'], uncertain: false } }, { risk: { codes: [], uncertain: true } }, { complete: false }]) {
    assert.ok(needsCare(one(o)))
    assert.deepEqual(optionsView(one(o)).map(o => [o.n, o.hold]), [[1, true], [2, true], [3, false]], JSON.stringify(o))
  }
  assert.deepEqual(optionsView(list(row())[0]).map(o => [o.n, o.hold]), [[1, false], [3, false]], '舊電腦的兩顆不變')
  assert.deepEqual(decideArgs(one({ options: [{ n: 3, label: 'No' }] }), 2), { id: ID, choiceN: 2, hash: H }, '新手機按完整選項裡的編號')
  assert.equal(decideArgs(one(), 7), null)
})

test('#1445 警告：只從代碼查表、什麼都沒比中就不顯示（也不寫「安全」）；本文裡寫「安全」不會變成任何標章', () => {
  assert.equal(riskView(one()), null)
  assert.equal(riskView(one({ prompt_text: '✅ 安全 SAFE 已檢查\nrm -rf /' })), null, '本文的字不影響警告')
  const v = riskView(one({ risk: { codes: ['delete_recursive', 'secret_path'], uncertain: false } }))
  assert.equal(v.title, TEXT.riskTitle); assert.deepEqual(v.lines, [RISK_TEXT.delete_recursive, RISK_TEXT.secret_path])
  assert.deepEqual(riskView(one({ complete: false })), { title: TEXT.cantSeeAll, lines: [], notes: [] }, 'asn真 拍板：看不到全部指令，請小心')
  assert.deepEqual(riskView(one({ risk: { codes: [], uncertain: true } })), { title: TEXT.uncertain, lines: [], notes: [] })
  assert.deepEqual(riskView(one({ complete: false, risk: { codes: ['privilege'], uncertain: true } })).notes, [TEXT.cantSeeAll], '有代碼又不完整：代碼列出來，不完整寫在下面')
  assert.equal(riskView(list(row({ complete: false }))[0]), null, '舊電腦沒有代碼：不畫警告（照舊的不完整說明）')
  for (const t of Object.values(RISK_TEXT).concat([TEXT.riskTitle, TEXT.cantSeeAll, TEXT.uncertain])) assert.ok(!/安全|safe/i.test(t), t)
})

test('#1445 截斷：電腦送來的全文比截斷前短才寫還有幾字', () => {
  assert.equal(truncNote(one({ prompt_text: 'abc', full_len: 3 })), '')
  assert.equal(truncNote(one({ prompt_text: 'abc', full_len: 10 })), TEXT.truncated(7))
  assert.equal(truncNote(list(row())[0]), '')
})

test('#1445 守門：警告在本文框外面（之前）、按住的按鈕綁好取消事件、點一下不送要按住的', () => {
  const js = jsSource('ui/pages/m/m.js'), body = askBodySource()
  assert.ok(body.indexOf('m-perm-warn') > 0 && body.indexOf('m-perm-warn') < body.indexOf('m-perm-text'), '警告在本文之前、在本文框外面')
  assert.match(body, /v-for="l in view\.risk\.lines"/)
  assert.ok(!/view\.risk[^"]*ask\.cur\.text/.test(body), '警告不讀本文')
  for (const ev of ['@pointerdown="acts.holdStart(o)"', '@pointerup="acts.holdEnd()"', '@pointerleave="acts.holdEnd()"', '@pointercancel="acts.holdEnd()"', '@keydown="acts.holdKey(o, $event)"', '@keyup="acts.holdKeyUp($event)"', '@click="acts.press(o)"']) assert.ok(body.includes(ev), ev)
  assert.match(js, /const permOn = \{ press: permPress, holdStart: permHoldStart, holdEnd: \(\) => permHold\.cancel\(\), holdKey: permHoldKey, holdKeyUp: e => permHold\.keyUp\(e\) \}/, '元件的事件接到原本那幾支')
  assert.match(js, /const permPress = o => \{ if \(!o\.hold\) void decidePermReq\(o\.n\) \}/)
  assert.match(js, /createHold\(\{ onDone: n => \{ void decidePermReq\(n\) \}/)
  assert.match(js, /window\.addEventListener\('blur', \(\) => permHold\.cancel\(\)\)/, '失去焦點就取消按住')
  assert.match(js, /visibilitychange', \(\) => \{ if \(document\.visibilityState !== 'visible'\) permHold\.cancel\(\) \}/, '切到背景就取消按住')
})
