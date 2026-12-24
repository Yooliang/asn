// 手機版「對話」分頁（最後使用的那一位）與「⋯」選單的純邏輯，以及頁面接線的守門。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EMPTY_CHAT_TEXT, LOADING_CHAT_TEXT, MODEL_NOTE, OP_STEP, chatPageState, clearRun, moveRun, normalizeLastChat, opStep, runBanner, runFor, setRun, showsInSheet } from '../../ui/lib/mobile/mobile-ops.mjs'
import * as mobileOps from '../../ui/lib/mobile/mobile-ops.mjs'
import { MODEL_RE, OPS, buildOpRequest, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { switchModelsFor } from '../../ui/lib/launch/model-catalog.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid } from '../fake-relay.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 好友的對話鍵是「節點/代號」（#2479），不是「節點/名字」；改名不換鍵
const F = (node, agent, extra = {}) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: `設備${node}`, ...extra })

test('對話分頁：記得最後使用的那一位；從來沒開過、記的那位不在名單上顯示提示；名單還沒載入顯示載入中', () => {
  const fl = [F('H', '小文'), F('W', '小武')]
  assert.deepEqual(chatPageState(fl, fid('W', '小武')), { kind: 'friend', friend: fl[1], text: '' })
  assert.deepEqual(chatPageState(fl, ''), { kind: 'empty', friend: null, text: EMPTY_CHAT_TEXT })
  assert.equal(EMPTY_CHAT_TEXT, '從夥伴分頁點一位開始對話')
  assert.equal(chatPageState(fl, fid('X', '不在了')).kind, 'empty')
  assert.equal(chatPageState(fl, 'W/小武').kind, 'empty', '舊格式（節點/名字）的最後聊天對象當沒有，不會去名單裡找名字相同的人')
  const merged = [...fl, { ...F('Q', '終端服務收發室'), mergedInto: '~notice' }]
  assert.deepEqual(chatPageState(merged, fid('Q', '終端服務收發室')), { kind: 'empty', friend: null, text: EMPTY_CHAT_TEXT }, '已併進「通知」的舊收發室列不再開在對話頁（#895）')
  assert.deepEqual(chatPageState([], fid('W', '小武')), { kind: 'loading', friend: null, text: LOADING_CHAT_TEXT })
  assert.equal(chatPageState([], '').kind, 'empty', '沒記過人就不用等名單')
  for (const bad of [null, undefined, 5, {}, [], 'x'.repeat(201)]) assert.equal(normalizeLastChat(bad), '', String(bad))
  assert.equal(normalizeLastChat(fid('H', '小文')), fid('H', '小文'))
  assert.equal(normalizeLastChat('H/小文'), '', '舊格式的鍵不收')
  assert.equal(normalizeLastChat('H/proc:30784'), 'H/proc:30784', '程式條目的鍵收')
  assert.equal(normalizeLastChat('room:abc'), 'room:abc'); assert.equal(normalizeLastChat('notice:Q'), 'notice:Q')
})

test('「⋯」選單：項目與可按條件完全來自 partner-ops.menuItems（項目固定，可用的在線五項、離線只有喚醒）', () => {
  const machines = { H: { node: 'H', online: true, launcher: { profiles: [{ id: 'claude' }] } }, C: { node: 'C', online: true, launcher: null } }
  const ctx = { machines, loaded: true, signedIn: true, nonWindowNodes: ['P'] }
  assert.deepEqual(menuItems(F('H', '小文'), ctx).filter(i => i.ok).map(i => i.key), ['model', 'info', 'rename', 'handover', 'close'])
  assert.deepEqual(menuItems(F('H', '小離', { status: 'offline' }), ctx).filter(i => i.ok).map(i => i.key), ['resume'])
  assert.deepEqual(menuItems(F('P', '手機'), ctx), [], '手機自己不顯示「⋯」')
  assert.deepEqual(menuItems(F('H', '正見群', { room: true }), ctx), [])
  const closed = menuItems(F('C', '小乙'), ctx)
  assert.equal(closed.find(i => i.key === 'info').ok, true, '詳情唯讀，不需開放')
  assert.ok(closed.filter(i => i.key !== 'info').every(i => !i.ok && /[一-鿿]/.test(i.reason)), '不能按的有中文原因')
  // 每個項目都有下一步，且涵蓋所有動作
  assert.deepEqual(Object.keys(OP_STEP).sort(), [...OPS].sort())
  assert.equal(opStep('rename'), 'form'); assert.equal(opStep('model'), 'pick'); assert.equal(opStep('close'), 'confirm'); assert.equal(opStep('handover'), 'confirm')
  assert.equal(opStep('info'), 'run'); assert.equal(opStep('resume'), 'run'); assert.equal(opStep('x'), '')
  assert.equal(showsInSheet('info'), true); assert.equal(showsInSheet('close'), false)
})

test('切換模型：手機列 Claude 的四個別名（fable／opus／sonnet／haiku，跟電腦版同一份），都過後台的模型名稱規則，並註明是會指向最新版的別名', () => {
  const ms = switchModelsFor('claude')
  assert.deepEqual(ms.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku'])
  for (const m of ms) assert.match(m.id, MODEL_RE)
  assert.match(MODEL_NOTE, /別名/)
  assert.match(MODEL_NOTE, /最新版/)
  assert.deepEqual(buildOpRequest(F('H', '小文'), 'model', { model: 'sonnet' }), { node: 'H', op: 'model', partner_id: PID('H', '小文'), model: 'sonnet' }, '認人只送夥伴代號，不送名字')
  assert.ok(!('name' in buildOpRequest(F('H', '小文'), 'model', { model: 'sonnet' })))
})

test('改名完成：對話鍵是夥伴代號，改名不換鍵——最後聊天對象、進度都還在同一位；改名搬家的函式已刪', () => {
  const f = F('H', '小文')
  const req = buildOpRequest(f, 'rename', { newName: ' 小文二 ' })
  assert.deepEqual(req, { node: 'H', op: 'rename', partner_id: PID('H', '小文'), new_name: '小文二' }, '改名請求用代號認人，新名字去頭尾空白')
  // 後台改好名字之後的名單：同一位（同一個代號）換了名字，鍵不變
  const renamed = { ...f, agent: '小文二', nick: '小文二' }
  assert.equal(renamed.id, f.id)
  const st = chatPageState([renamed, F('W', '小武')], f.id)
  assert.equal(st.kind, 'friend'); assert.equal(st.friend.agent, '小文二', '最後聊天對象還指著這位，名字顯示新的')
  assert.equal(normalizeLastChat(f.id), f.id, '改名前記的最後聊天對象不用搬')
  const runs = setRun({}, f.id, { op: 'rename', view: { phase: 'done', done: true, text: '改好了' } })
  assert.equal(runFor(runs, renamed.id).op, 'rename', '進度記在代號鍵上，改名後同一格')
  assert.equal(mobileOps.renamedChatId, undefined, '改名後搬對話鍵的函式已刪')
})

test('狀態列：只有 phase／done／text／hideMs，沒有步驟、補充、動作、重試；沒有進度不顯示', () => {
  assert.equal(runBanner(null), null); assert.equal(runBanner({ op: 'close' }), null)
  const b = runBanner({ op: 'handover', view: { phase: 'working', done: false, text: '關閉前任視窗中…（第 2／3 步）' } })
  assert.deepEqual(b, { phase: 'working', done: false, text: '關閉前任視窗中…（第 2／3 步）', hideMs: 0 })
  const d = runBanner({ op: 'handover', view: { phase: 'done', done: true, text: '已換班，新視窗接手了', log: ['交接檔：x'] } })
  assert.deepEqual(d, { phase: 'done', done: true, text: '已換班，新視窗接手了', hideMs: 4000 }, 'log 不上畫面')
  // 就算 view 還帶著舊欄位，狀態列也不外露
  const old = runBanner({ op: 'x', view: { phase: 'failed', done: true, text: '沒有成功：x', steps: [{ key: 'a' }], extra: ['e'], action: { kind: 'launch-new' }, retry: true } })
  assert.deepEqual(Object.keys(old).sort(), ['done', 'hideMs', 'phase', 'text'])
})

// ---------- #928：進度綁在下指令的那位夥伴 ----------
const handoverRun = step => ({ op: 'handover', view: { phase: 'working', done: false, text: `${step}中…` } })
const modelRun = { op: 'model', view: { phase: 'working', done: false, text: '切換模型中…' } }

test('#928 進度只在下指令那位的對話：換班接手（重啟）切到別位看不到，回來還在、步驟照常前進', () => {
  let runs = setRun({}, 'w02/A', handoverRun('請前任寫交接'))
  assert.equal(runBanner(runFor(runs, 'w02/B')), null, '別位的對話看不到 A 的進度')
  assert.equal(runBanner(runFor(runs, 'w02/A')).text, '請前任寫交接中…')
  runs = setRun(runs, 'w02/A', { op: 'handover', view: { phase: 'working', done: false, text: '開新視窗中…' } })
  assert.equal(runBanner(runFor(runs, 'w02/A')).text, '開新視窗中…', '步驟前進只更新 A')
  runs = clearRun(runs, 'w02/A')
  assert.deepEqual(runs, {}, '自動消失（dismiss）只清 A，不殘留')
})

test('#928 切換模型與封存也各自綁在自己的夥伴；兩位同時在跑各自保留，互不覆蓋', () => {
  let runs = setRun({}, 'w02/A', handoverRun('請前任寫交接'))
  runs = setRun(runs, 'w02/B', modelRun)
  assert.equal(runFor(runs, 'w02/A').op, 'handover'); assert.equal(runFor(runs, 'w02/B').op, 'model')
  runs = setRun(runs, 'w02/C', { op: 'archive', view: { phase: 'done', done: true, text: '已封存' } })
  assert.equal(Object.keys(runs).length, 3)
  runs = clearRun(runs, 'w02/B')
  assert.deepEqual(Object.keys(runs).sort(), ['w02/A', 'w02/C'], '清 B 不動 A、C')
})

test('#928 key 是完整位址（節點/夥伴代號）：兩台電腦的同名夥伴不互蓋', () => {
  let runs = setRun({}, fid('w02', 'asn40'), handoverRun('請前任寫交接'))
  runs = setRun(runs, fid('n678feaac', 'asn40'), modelRun)
  assert.equal(runFor(runs, fid('w02', 'asn40')).op, 'handover'); assert.equal(runFor(runs, fid('n678feaac', 'asn40')).op, 'model')
  assert.equal(runFor(runs, 'asn40'), null, '只有名字查不到')
  assert.equal(runFor(runs, PID('w02', 'asn40')), null, '只有代號、沒有節點也查不到')
})

test('#928 改名完成：進度搬到新位址，舊位址清掉；沒有進度或位址相同不動；原物件不被改', () => {
  const before = setRun(setRun({}, 'w02/old', { op: 'rename', view: { phase: 'done', done: true, text: '改好了' } }), 'w02/B', modelRun)
  const after = moveRun(before, 'w02/old', 'w02/new')
  assert.equal(runFor(after, 'w02/old'), null); assert.equal(runFor(after, 'w02/new').op, 'rename'); assert.equal(runFor(after, 'w02/B').op, 'model')
  assert.ok(runFor(before, 'w02/old'), '不改原本的物件')
  assert.equal(moveRun(after, 'w02/none', 'w02/x'), after); assert.equal(moveRun(after, 'w02/new', 'w02/new'), after)
  assert.deepEqual(setRun({}, '', modelRun), {}, '沒有位址不存'); assert.equal(runFor({}, undefined), null)
})

test('#928 接線：m.js 不再有全域的單一進度；頂端進度只取目前對話那位，送出、封存、知道了都帶夥伴位址', () => {
  assert.match(jsSource('ui/lib/chat/chatpane.mjs'), /@pointerenter="opHold" @pointerleave="opRelease" @pointerdown="opPressHold" @pointerup="opPressRelease" @pointercancel="opPressRelease"/)
})

test('接線：對話分頁直接就是最後那一則（#1438，回到 0.2.17）、沒有最後一則時顯示提示；「⋯」只在有選單項目時出現；選單在分頁外層、觸控目標 ≥ 44px', () => {
  const frame = read('ui', 'parts/phone-frame.mjs')
  const back = frame.match(/<button class="m-icon-btn m-back"[^>]*>/)?.[0] ?? ''
  assert.match(back, /:aria-label="BACK_ARIA" :title="BACK_ARIA"/)
  assert.match(frame, /BACK_ARIA: '回夥伴'/)
  assert.match(back, /@click="\$emit\('back'\)"/)
  assert.doesNotMatch(back, /history\.back|@click="back"/)
  assert.ok(frame.indexOf('m-icon-btn m-back') < frame.indexOf('class="m-plate"'), '返回在名牌前面（頂端左邊）')
})
