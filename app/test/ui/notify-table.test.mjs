import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES, PLACES, LEVELS, BACKGROUNDS, SLOT_TYPES, D_THRESHOLDS, PUSH_THRESHOLD, ADJUST_MUTE, ADJUST_MAX, DANGER_MIN_PRIORITY, SECONDS_AUTO } from '../../ui/lib/notice/message-table.mjs'
import { createNotify, enterD, fillText, effectivePriority, pushLevel, cleanAdjust } from '../../ui/lib/notice/notify.mjs'
import { createBannerHost, AsnBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { barSink, bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { BAR_TONES, createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { renderMessageTable, DOC_PATH } from '../../../ci/gen-message-table.mjs'
import { mountComponent } from '../helpers/render.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const backendCodes = () => new Set([...read('docs/通知種類.md').matchAll(/^\| `([a-z_]{1,30})` \|/gm)].map(m => m[1]))
const tokens = text => [...text.matchAll(/\{([a-zA-Z]+)\}/g)].map(m => m[1])

export function tableErrors(table, thresholds = D_THRESHOLDS, codes = backendCodes(), push = PUSH_THRESHOLD) {
  const errs = []
  const keys = new Set()
  const ths = LEVELS.map(l => thresholds[l])
  if (!ths.every(v => Number.isInteger(v) && v >= 0 && v <= 99)) errs.push('進通知分頁的四個門檻都要是 0～99 的整數')
  if (!ths.every((v, i) => i === 0 || ths[i - 1] <= v)) errs.push('門檻要危險 ≤ 警告 ≤ 資訊 ≤ 一般（越輕的門檻越高）')
  if (!Number.isInteger(push) || push < 0 || push > 99 || push < thresholds.info) errs.push('推送門檻要是 0～99 的整數，而且不低於資訊的門檻')
  for (const r of table) {
    const w = `鍵「${r.key}」`
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(r.key)) errs.push(`${w}：只用小寫英文、數字、底線`)
    if (keys.has(r.key)) errs.push(`${w}：重複`)
    keys.add(r.key)
    if (!Array.isArray(r.place) || !r.place.length || new Set(r.place).size !== r.place.length || !r.place.every(p => PLACES.includes(p))) errs.push(`${w}：位置要是 A～F 的備援序，不重複`)
    if (r.remote) {
      if (r.place?.join() !== 'D' || r.backend !== r.key || r.text !== '' || r.title !== undefined || r.background || r.entry) errs.push(`${w}：只由後台寄的列，位置填 D、後台代碼等於鍵、不放文字`)
    } else if (r.place?.includes('D')) errs.push(`${w}：D 是自動收進來的，不放在位置欄`)
    if (r.backend && table.some(o => o !== r && o.backend === r.backend)) errs.push(`${w}：後台代碼「${r.backend}」在表裡只准出現一次`)
    if (!Array.isArray(r.also) || !r.also.every(p => p === 'B')) errs.push(`${w}：同時只准 B`)
    if (r.entry && !(r.entry === 'A' && r.place.includes('E'))) errs.push(`${w}：入口只准選項框（位置有 E）那一列填 A`)
    if (r.background && !BACKGROUNDS.includes(r.background)) errs.push(`${w}：背景只准 ${BACKGROUNDS.join('、')} 或空`)
    if (r.backend && !codes.has(r.backend)) errs.push(`${w}：後台已寄的代碼「${r.backend}」在 docs/通知種類.md 找不到`)
    if (!LEVELS.includes(r.level)) errs.push(`${w}：等級只准 ${LEVELS.join('、')}`)
    if (!Number.isInteger(r.priority) || r.priority < 0 || r.priority > 99) errs.push(`${w}：優先序要是 0～99 的整數`)
    if (r.level === 'danger' && r.priority < DANGER_MIN_PRIORITY) errs.push(`${w}：危險的優先序要 ${DANGER_MIN_PRIORITY} 以上`)
    if (!(r.seconds === SECONDS_AUTO || (typeof r.seconds === 'number' && r.seconds >= 0))) errs.push(`${w}：秒數要是 0（不自己消失）、正數或 auto`)
    if (r.tone !== undefined && !Object.hasOwn(BAR_TONES, r.tone)) errs.push(`${w}：樣式只准 ${Object.keys(BAR_TONES).join('、')}`)
    if (r.group !== undefined && !/^[a-z][a-z0-9_]*$/.test(r.group)) errs.push(`${w}：底部條的分組要是小寫英文、數字、底線`)
    if (r.record !== undefined && typeof r.record !== 'boolean') errs.push(`${w}：留記錄只准 true、false 或不寫`)
    if (r.place?.length === 1 && r.place[0] === 'C' && !r.tone) errs.push(`${w}：放底部條的列要寫樣式`)
    if (typeof r.adjustable !== 'boolean') errs.push(`${w}：可調要填是或否`)
    if (r.adjustable && r.level === 'danger') errs.push(`${w}：危險的不給使用者調；要你動手的種類（權限詢問、重新登入、卡在確認框）在表裡手填可調＝否`)
    if (r.adjustable && !r.backend) errs.push(`${w}：第一版只有後台寄的通知種類可調`)
    if (r.place?.includes('E') && r.seconds !== 0) errs.push(`${w}：選項框要回答或處理才消失，秒數要是 0`)
    if (!r.when || typeof r.when !== 'string') errs.push(`${w}：要寫「何時出現」`)
    const slotNames = Object.keys(r.slots ?? {})
    if (!slotNames.every(k => SLOT_TYPES.includes(r.slots[k]))) errs.push(`${w}：填空型別只准 ${SLOT_TYPES.join('、')}（不放原始錯誤字串，原文只進 log）`)
    if ([...new Set(tokens(`${r.title ?? ''}${r.text}`))].sort().join() !== [...slotNames].sort().join()) errs.push(`${w}：文字裡的 {填空} 要和填空宣告一一對上`)
    const closes = r.place?.includes('A') || r.backend || enterD(r, thresholds)
    if (r.place?.length > 1 && !closes) errs.push(`${w}：有備援序的列，要有永遠看得到的收尾（位置有 A，或這則會進通知分頁）`)
    if (r.place?.includes('A') && (r.level === 'warn' || r.level === 'danger') && !r.action) errs.push(`${w}：頂端橫幅的警告與危險要附動作`)
  }
  return errs
}

test('#4361 訊息表：現在的表合規', () => {
  assert.deepEqual(tableErrors(MESSAGES), [])
})

test('#4361 訊息表守門：每一條規則拿掉都抓得到', () => {
  const base = MESSAGES.find(r => r.key === 'ask_pending')
  const bad = patch => tableErrors([{ ...base, ...patch }]).length
  assert.equal(bad({}), 0)
  assert.ok(bad({ priority: 100 }) > 0, '優先序超出')
  assert.ok(bad({ priority: 1.5 }) > 0, '優先序不是整數')
  assert.ok(bad({ level: 'danger', priority: 79 }) > 0, '危險低於 80')
  assert.ok(bad({ also: ['C'] }) > 0, '同時只准 B')
  assert.ok(bad({ place: ['E', 'E'] }) > 0, '位置重複')
  assert.ok(bad({ place: ['D'] }) > 0, 'D 不放位置欄')
  assert.ok(bad({ place: ['C'], entry: 'A' }) > 0, '入口只給選項框列')
  assert.ok(bad({ entry: 'C' }) > 0, '入口只准 A')
  assert.ok(bad({ background: '簡訊' }) > 0, '背景不認得')
  assert.ok(bad({ backend: 'no_such_kind' }) > 0, '後台代碼不存在')
  assert.ok(bad({ seconds: 4 }) > 0, '選項框秒數要 0')
  assert.ok(bad({ slots: { peer: '原始錯誤字串' } }) > 0, '填空型別不認得')
  assert.ok(bad({ text: '{peer} {other}' }) > 0, '文字與填空對不上')
  assert.ok(bad({ when: '' }) > 0, '沒寫何時出現')
  assert.ok(bad({ level: 'plain', priority: 20, place: ['C', 'F'], entry: '', background: '', backend: '', seconds: 5, slots: { peer: '夥伴名' } }) > 0, '備援序兩邊都可能看不到：一般 20 不進通知分頁、位置也沒有 A')
  assert.ok(bad({ place: ['A'], entry: '', backend: '', level: 'warn', action: '', slots: { peer: '夥伴名' }, seconds: 0 }) > 0, '橫幅警告沒有動作')
  assert.ok(tableErrors(MESSAGES, { danger: 0, warn: 60, info: 30, plain: 90 }).length > 0, '門檻不遞增')
  assert.ok(tableErrors(MESSAGES, { danger: 0, warn: 30, info: 60, plain: 120 }).length > 0, '門檻超出 0～99')
  assert.ok(tableErrors([base, base]).length > 0, '鍵重複')
  assert.equal(bad({ adjustable: true }), 0, '警告不整級鎖死，要你動手的列靠手填可調＝否')
  assert.ok(bad({ adjustable: true, level: 'danger', priority: 90 }) > 0, '危險的列可調必須為否')
  assert.ok(bad({ adjustable: true, level: 'info', priority: 50, backend: '', place: ['C', 'A'], entry: '', background: '', seconds: 5, slots: { peer: '夥伴名' } }) > 0, '畫面提示（沒有後台已寄）不可調')
  assert.ok(bad({ adjustable: 'yes' }) > 0, '可調要是布林')
  assert.ok(bad({ tone: 'purple' }) > 0, '樣式不認得')
  assert.ok(bad({ group: 'Bad Key' }) > 0, '分組寫法不對')
  assert.ok(bad({ record: 'no' }) > 0, '留記錄不是布林')
  assert.ok(tableErrors([{ ...base, place: ['C'], entry: '', background: '', backend: '', level: 'warn', priority: 60, seconds: 4, action: '', adjustable: false, slots: { peer: '夥伴名' } }]).some(e => e.includes('樣式')), '底部條的列沒寫樣式')
  assert.equal(bad({ adjustable: true, level: 'info', priority: 50, place: ['C', 'A'], entry: '', background: '', backend: 'waiting', seconds: 5, slots: { peer: '夥伴名' } }), 0, '資訊類的後台列可調')
  assert.ok(tableErrors(MESSAGES, D_THRESHOLDS, backendCodes(), 100).length > 0, '推送門檻超出')
  assert.ok(tableErrors(MESSAGES, D_THRESHOLDS, backendCodes(), 59).length > 0, '推送門檻低於資訊門檻')
  assert.ok(tableErrors(MESSAGES, D_THRESHOLDS, backendCodes(), 1.5).length > 0, '推送門檻不是整數')
})

test('#4361 總表由表產生：docs/通知總表.md 和產生結果一致', () => {
  assert.equal(read(DOC_PATH), renderMessageTable(MESSAGES, D_THRESHOLDS), '表改了要重新跑 node ci/gen-message-table.mjs')
  assert.ok(renderMessageTable(MESSAGES, { ...D_THRESHOLDS, plain: 10 }) !== renderMessageTable(MESSAGES, D_THRESHOLDS), '門檻會影響「進通知分頁」那一欄')
})

const fakeSink = (opts = {}) => {
  const calls = []
  return { calls, visible: opts.visible ?? (() => true), show: (m, c) => calls.push(['show', m, c]), withdraw: (k, c) => calls.push(['withdraw', k, c]), write: e => calls.push(['write', e]), end: k => calls.push(['end', k]) }
}
const row = (over = {}) => ({ key: 'k', place: ['C'], also: [], entry: '', background: '', backend: '', level: 'info', priority: 60, seconds: 4, text: '{peer} 好了', slots: { peer: '夥伴名' }, when: '測試', ...over })
const rig = (rows, sinks, opts = {}) => createNotify({ table: rows, sinks, foreground: () => true, now: () => 1000, log: () => {}, ...opts })

test('#4361 notify：只傳鍵與填空，位置、等級、優先序、秒數都來自表', () => {
  const C = fakeSink(), D = fakeSink()
  const r = rig([row()], { C, D })
  const res = r.notify('k', { peer: '小文' }, { friendId: 'M1/p1' })
  assert.deepEqual(res, { ok: true, shown: ['C'], wroteD: true })
  const [, msg] = C.calls[0]
  assert.deepEqual([msg.text, msg.level, msg.priority, msg.seconds, msg.friendId], ['小文 好了', 'info', 60, 4, 'M1/p1'])
})

test('#4361 notify：不認得的鍵與填空不對都不靜默，也不顯示', () => {
  const logs = [], C = fakeSink()
  const r = rig([row()], { C }, { log: (...a) => logs.push(a.join(' ')) })
  assert.equal(r.notify('nope').ok, false)
  assert.equal(r.notify('k', {}).ok, false)
  assert.equal(r.notify('k', { peer: 'a', extra: 'b' }).ok, false)
  assert.equal(C.calls.length, 0)
  assert.equal(logs.length, 3)
  assert.equal(fillText(row(), { peer: 5 }).text, '5 好了')
})

test('#4361 notify：備援序取第一個看得到的；都看不到就用收尾 A', () => {
  const C = fakeSink({ visible: () => false }), A = fakeSink()
  const r = rig([row({ place: ['C', 'A'], level: 'warn', action: '重試' })], { C, A })
  assert.deepEqual(r.notify('k', { peer: 'x' }).shown, ['A'])
  assert.equal(C.calls.length, 0)
  C.visible = () => true
  assert.deepEqual(r.notify('k', { peer: 'x' }).shown, ['C'])
})

test('#4361 notify：進通知分頁看每一級的門檻；一般 20 不進、警告 60 進、危險 0 一定進', () => {
  const C = fakeSink(), D = fakeSink()
  const rows = [row({ key: 'a', level: 'plain', priority: 20 }), row({ key: 'b', level: 'warn', priority: 60 }), row({ key: 'c', level: 'danger', priority: 80, place: ['C'] }), row({ key: 'd', level: 'plain', priority: 99 })]
  const r = rig(rows, { C, D })
  const wrote = k => r.notify(k, { peer: 'x' }).wroteD
  assert.deepEqual(['a', 'b', 'c', 'd'].map(wrote), [false, true, true, true])
  const r2 = rig(rows, { C, D }, { thresholds: { danger: 0, warn: 70, info: 80, plain: 99 } })
  assert.deepEqual(['a', 'b', 'c', 'd'].map(k => r2.notify(k, { peer: 'x' }).wroteD), [false, false, true, true])
})

test('#4361 notify：只在訊息串留記錄（位置 B）的訊息不進通知分頁', () => {
  const B = fakeSink(), D = fakeSink()
  const r = rig([row({ place: ['B'], level: 'danger', priority: 90 })], { B, D })
  assert.equal(r.notify('k', { peer: 'x' }, { friendId: 'M1/p1' }).wroteD, false)
  assert.equal(D.calls.length, 0)
})

test('#4361 notify：後台已寄的列，本機不寫通知分頁（不重複）', () => {
  const E = fakeSink(), D = fakeSink()
  const r = rig([row({ place: ['E'], level: 'warn', priority: 80, seconds: 0, backend: 'waiting' })], { E, D })
  const res = r.notify('k', { peer: 'x' })
  assert.deepEqual([res.shown, res.wroteD], [['E'], false])
  r.notify('k', { peer: 'x' })
  assert.equal(D.calls.length, 0, '後台通知晚到、或再叫一次，本機都不寫；合併由通知分頁用同一個鍵做')
})

test('#4361 notify：連續兩次同鍵同字，通知分頁只一則、次數 2；字不同算另一則', () => {
  const C = fakeSink(), D = fakeSink()
  const r = rig([row()], { C, D })
  r.notify('k', { peer: '小文' }); r.notify('k', { peer: '小文' }); r.notify('k', { peer: '小武' })
  const w = D.calls.filter(c => c[0] === 'write').map(c => [c[1].dkey, c[1].count])
  assert.equal(w[0][0], w[1][0], '同鍵同字同一個去重鍵')
  assert.deepEqual([w[0][1], w[1][1], w[2][1]], [1, 2, 1])
  assert.notEqual(w[2][0], w[0][0])
  assert.equal(C.calls.filter(c => c[0] === 'show').length, 3, '位置上的畫面每次照常出現')
})

test('#4361 notify：選項框看不到時，頂端入口出現；ASN 不在前面改走背景通道', () => {
  const E = fakeSink({ visible: () => false }), A = fakeSink(), 系統通知 = fakeSink()
  const rows = [row({ place: ['E'], entry: 'A', background: '系統通知', level: 'warn', priority: 80, seconds: 0, backend: 'waiting', action: '前往' })]
  let front = true
  const r = rig(rows, { E, A, 系統通知 }, { foreground: () => front })
  assert.deepEqual(r.notify('k', { peer: 'x' }).shown, ['A'])
  assert.equal(A.calls[0][1].entry, true)
  front = false
  assert.deepEqual(r.notify('k', { peer: 'x' }).shown, ['系統通知', 'A'])
  assert.equal(A.calls.length, 2, '秒數 0 的列背景是額外加的，回到 ASN 時入口已經在')
})

test('#4361 notify：ASN 不在前面時，會自己消失的列改走背景通道，秒數 0 的列（選項框）背景通道是額外加的，選項框照常出現', () => {
  const E = fakeSink(), 系統通知 = fakeSink(), C = fakeSink(), 推播 = fakeSink()
  let front = false
  const r = rig([row({ key: 'e', place: ['E'], entry: 'A', background: '系統通知', level: 'warn', priority: 80, seconds: 0, backend: 'waiting', action: '前往' }), row({ key: 'c', place: ['C'], background: '推播', seconds: 4 })], { E, 系統通知, C, 推播 }, { foreground: () => front })
  assert.deepEqual(r.notify('e', { peer: 'x' }).shown, ['系統通知', 'E'])
  assert.equal(E.calls.filter(c => c[0] === 'show').length, 1)
  assert.deepEqual(r.notify('c', { peer: 'x' }).shown, ['推播'])
  assert.equal(C.calls.length, 0, '會自己消失的列：背景取代位置')
  front = true
  assert.deepEqual(r.notify('e', { peer: 'x' }).shown, ['E'])
})

test('#4361 notify：同時 B 另外留記錄；撤回清掉各位置並標記通知分頁那則已結束', () => {
  const C = fakeSink(), B = fakeSink(), D = fakeSink()
  const r = rig([row({ also: ['B'], level: 'warn', priority: 70 })], { C, B, D })
  assert.deepEqual(r.notify('k', { peer: 'x' }, { friendId: 'M1/p1' }).shown, ['C', 'B'])
  r.withdraw('k', { friendId: 'M1/p1' })
  assert.ok(C.calls.some(c => c[0] === 'withdraw'))
  assert.ok(D.calls.some(c => c[0] === 'end'))
})

test('#4361 接現有畫法：底部條同鍵取代、不疊兩條；字與優先序來自表', () => {
  const bar = createBarStatus({ log: () => {}, setTimer: () => 1, clearTimer: () => {} })
  const r = createNotify({ table: [row({ key: 'wait', text: '等', slots: {}, level: 'plain', priority: 20, seconds: 3 })], sinks: { C: barSink(bar) }, log: () => {} })
  r.notify('wait'); r.notify('wait')
  assert.equal(bar.list().length, 1)
  assert.deepEqual([bar.current().text, bar.current().priority], ['等', 20])
  r.withdraw('wait')
  assert.equal(bar.current(), null)
})

test('#4361 頂端橫幅宿主：一次一條、優先序大的先、同優先序最新的先、撤回後下一條接上', () => {
  const h = createBannerHost({ log: () => {} })
  h.show({ key: 'a', text: '甲', level: 'info', priority: 40 })
  h.show({ key: 'b', text: '乙', level: 'warn', priority: 60, action: '重試', onAction: () => {} })
  h.show({ key: 'c', text: '丙', level: 'info', priority: 40 })
  assert.equal(h.current().key, 'b')
  assert.equal(h.current().queued, 2)
  h.withdraw('b')
  assert.equal(h.current().key, 'c')
  h.withdraw('c')
  assert.equal(h.current().key, 'a')
})

test('#4361 頂端橫幅宿主：警告沒有動作不顯示；× 關掉；入口不可關；到期自己撤；動作會執行', () => {
  const timers = new Map(); let n = 0
  const h = createBannerHost({ log: () => {}, setTimer: (f, ms) => { timers.set(++n, [f, ms]); return n }, clearTimer: id => timers.delete(id) })
  assert.equal(h.show({ key: 'x', text: '要重試', level: 'warn', priority: 50 }), false)
  assert.equal(h.show({ key: 'x', text: '要重試', level: 'warn', priority: 50, action: '重試' }), false, '給了動作文字卻沒給動作：不顯示')
  assert.equal(h.current(), null)
  let ran = 0
  assert.equal(h.show({ key: 'x', text: '要重試', level: 'warn', priority: 50, action: '重試', onAction: () => ran++ }), true)
  h.act('x'); assert.equal(ran, 1)
  assert.equal(h.dismiss('x'), true); assert.equal(h.current(), null)
  h.show({ key: 'e', text: '等待選擇', level: 'warn', priority: 80, action: '前往', onAction: () => {}, closable: false })
  assert.equal(h.dismiss('e'), false); assert.equal(h.current().key, 'e')
  h.withdraw('e')
  h.show({ key: 't', text: '三秒', level: 'info', priority: 10, seconds: 3 })
  const [f, ms] = [...timers.values()][0]
  assert.equal(ms, 3000)
  f(); assert.equal(h.current(), null)
})

test('#4361 頂端橫幅宿主：真的掛載，文字、動作鈕、關閉鈕都在，按動作鈕跑動作', async () => {
  const h = createBannerHost({ log: () => {} })
  const bs = bannerSink(h)
  let ran = 0
  const m = mountComponent(AsnBannerHost, { host: h })
  try {
    bs.show({ key: 'w', text: '名單傳不上去', level: 'warn', priority: 60, action: '重試', onAction: () => ran++ })
    await m.nextTick()
    assert.match(m.container.textContent, /名單傳不上去/)
    const btns = m.findAll('button')
    assert.deepEqual(btns.map(b => b.textContent.trim()), ['重試', '關閉'])
    await m.trigger(btns[0], 'click')
    assert.equal(ran, 1)
    await m.trigger(m.findAll('button')[1], 'click')
    await m.nextTick()
    assert.equal(m.findAll('button').length, 0)
  } finally { m.unmount() }
})

const adj = (over = {}) => row({ level: 'info', priority: 50, adjustable: true, backend: '', ...over })

test('#4361 分數：實際分數＝基礎加使用者調整，關＝-100 一定低於 0，不可調的列不受影響', () => {
  assert.equal(ADJUST_MUTE, -100)
  for (const r of [adj({ priority: 30 }), adj({ priority: 99 }), adj({ priority: 0 })]) assert.ok(effectivePriority(r, () => ADJUST_MUTE) < 0, '關掉任何基礎分都低於 0')
  assert.equal(effectivePriority(adj(), () => 10), 60)
  assert.equal(effectivePriority(adj({ adjustable: false }), () => ADJUST_MUTE), 50, '不可調的列忽略調整值')
  assert.deepEqual([cleanAdjust(5), cleanAdjust(1.5), cleanAdjust('5'), cleanAdjust(-101), cleanAdjust(ADJUST_MAX + 1), cleanAdjust(ADJUST_MUTE)], [5, 0, 0, 0, 0, -100])
  assert.deepEqual([pushLevel(-1), pushLevel(0), pushLevel(PUSH_THRESHOLD - 1), pushLevel(PUSH_THRESHOLD)], ['off', 'page', 'page', 'push'])
})

test('#4361 notify：使用者關掉（-100）就完全不顯示、不寫通知分頁、有 log；調高會跨過門檻', () => {
  const C = fakeSink(), D = fakeSink(), logs = []
  let v = ADJUST_MUTE
  const r = rig([adj({ place: ['C'], level: 'plain', priority: 50 })], { C, D }, { adjust: () => v, log: (...a) => logs.push(a.join(' ')) })
  const res = r.notify('k', { peer: 'x' })
  assert.deepEqual([res.ok, res.muted, res.shown, res.wroteD], [true, true, [], false])
  assert.equal(C.calls.length + D.calls.length, 0)
  assert.equal(logs.length, 1)
  v = 0
  assert.equal(r.notify('k', { peer: 'x' }).wroteD, false, '一般 50 沒到 90')
  v = 49
  assert.equal(r.notify('k', { peer: 'x' }).wroteD, true, '50+49=99 跨過一般的門檻 99')
  assert.equal(D.calls.at(-1)[1].priority, 99)
})
