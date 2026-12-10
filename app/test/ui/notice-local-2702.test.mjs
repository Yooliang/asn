// #2702／#2710／#2704：名單旁的提示收進「通知」分頁、每一條都有能做的事。
// 舊內建通道夥伴（等級 A，有按鈕）與還沒更新的電腦上的夥伴（等級 C，能關掉）是通知分頁最上面的本機通知列；
// 夥伴操作失敗改走位置 D 的結果提示。這支測純邏輯（真資料、真的 Vue 掛載）與接線守門；真瀏覽器的畫面見 PR 截圖。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import {
  DISMISSED_KEY, AsnNoticeList, buildLocalNotices, confirmOf, createLocalNoticeStore, pruneDismissed, readDismissed, runLocalConfirm, unnumberedBatchKey, writeDismissed
} from '../../ui/lib/notice/notice-local.mjs'
import { plainChineseError } from '../../ui/lib/notice/plain-errors.mjs'
import { FILL_NOT_LISTED, FILL_NOT_LISTED_HEAD, FILL_WAIT_MS, createKeylessWatch, listedHere } from '../../ui/lib/partner/keyless-watch.mjs'
import { createOpRunner, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { UNKNOWN_PARTNER_PLAIN, isUnknownPartner, opErrorText, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { NOTICE_ID, noticeFriend } from '../../ui/lib/notice/notice.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 給人看的字不能出現這些：檔名、內部名詞
const INTERNAL = /agents\.json|登記|代號|worker_id|partner_id/
const memStore = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), m } }
const NAMES = { Q: '辦公室', R: '工作機' }
const U3 = [{ node: 'R', name: '報表' }, { node: 'Q', name: '審稿' }, { node: 'R', name: '客服' }]

// ---------- #2710：還沒更新的電腦上的夥伴 ----------
test('_2702_通知列_沒有編號的夥伴列出名字與電腦名_寫明影響與怎麼回來_用詞是使用者的話', () => {
  const [row, ...rest] = buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES })
  assert.equal(rest.length, 0)
  assert.equal(row.kind, 'unnumbered'); assert.equal(row.level, 'C'); assert.equal(row.dismissible, true)
  for (const need of ['審稿', '報表', '客服', '辦公室', '工作機']) assert.ok(row.text.includes(need), `要寫出 ${need}`)
  assert.ok(row.text.includes('在「工作機」：報表、客服'), '同一台電腦的夥伴寫在一起')
  assert.match(row.text, /不在名單上，也不能對話/, '影響')
  for (const need of ['一般電腦', '雲端代理', '管理者']) assert.ok(row.text.includes(need), `要寫出 ${need}`)
  assert.doesNotMatch(row.text, /更新後|回到名單|橋|Node|無頭/, '不保證更新後就會回來、不出現內部詞')
  assert.ok(row.text.includes('這幾位現在不在名單上，也不能對話。可能是它們所在電腦的 ASN 版本太舊：一般電腦請更新到最新版，雲端代理請告訴管理者換成新版。'), '逐字')
  assert.match(row.text, /可能/, '原因是推測，不寫成事實（拿掉「可能」會紅）')
  assert.doesNotMatch(row.text, /原因是|處理不了/)
  assert.equal(row.note, '關掉後，這幾位不會再提醒；之後有別的夥伴也不在名單上，或這幾位修好後又壞了，才會再提醒。')
  assert.doesNotMatch(row.note, /同一批/)
  assert.doesNotMatch(row.title + row.text + row.note + row.actions.map(a => a.label).join(''), INTERNAL)
  assert.match(row.title, /^有 3 位夥伴/)
})
test('_2702_通知列_電腦名查不到就寫另一台電腦_不外露節點代號', () => {
  const [row] = buildLocalNotices({ unnumberedList: [{ node: 'ZZ9', name: '甲' }], nodeNames: {} })
  assert.ok(row.text.includes('在另一台電腦：甲') && !row.text.includes('ZZ9'))
  assert.doesNotMatch(row.text, /「另一台電腦」|這台電腦：/)
})
test('_2702_通知列_兩台查不到名字的電腦合成一行_已知的照名字分行', () => {
  const [row] = buildLocalNotices({ unnumberedList: [{ node: 'Z1', name: '乙' }, { node: 'Z2', name: '甲' }, { node: 'R', name: '報表' }], nodeNames: NAMES })
  assert.deepEqual(row.lines.slice(0, 2), ['在「工作機」：報表', '在另一台電腦：乙、甲'])
  assert.equal(row.lines.filter(l => l.startsWith('在另一台電腦')).length, 1)
})
test('_2702_通知列_原因消失就消失_沒有清單與壞資料不出列', () => {
  assert.deepEqual(buildLocalNotices({ unnumberedList: [] }), [])
  assert.deepEqual(buildLocalNotices({}), [])
  assert.deepEqual(buildLocalNotices({ unnumberedList: [null, {}, { node: 'Q' }] }), [])
  assert.deepEqual(buildLocalNotices({ keyless: { removable: [], config: [] } }), [])
})
test('_2702_批次鑰匙_穩定_與順序無關_重複不影響_多一位就不同', () => {
  const a = unnumberedBatchKey(U3)
  assert.equal(a, unnumberedBatchKey([...U3].reverse()))
  assert.equal(a, unnumberedBatchKey([...U3, U3[0]]))
  assert.notEqual(a, unnumberedBatchKey([...U3, { node: 'Q', name: '新的一位' }]))
  assert.notEqual(a, unnumberedBatchKey(U3.slice(1)), '成員集合不同鑰匙就不同；但少一位不算「新的一位」，見下面的縮水測試')
  assert.notEqual(unnumberedBatchKey([{ node: 'A', name: 'BC' }]), unnumberedBatchKey([{ node: 'AB', name: 'C' }]), '節點與名字之間要有分隔，不能黏在一起')
  assert.equal(unnumberedBatchKey(null), '')
})
test('_2702_關掉_同一批不再出現_有新的一位才再提醒_順序不同仍是同一批', () => {
  const dismissed = { keyless: '', unnumbered: unnumberedBatchKey(U3) }
  assert.deepEqual(buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed }), [])
  assert.deepEqual(buildLocalNotices({ unnumberedList: [...U3].reverse(), nodeNames: NAMES, dismissed }), [])
  const more = buildLocalNotices({ unnumberedList: [...U3, { node: 'Q', name: '新的一位' }], nodeNames: NAMES, dismissed })
  assert.equal(more.length, 1); assert.ok(more[0].text.includes('新的一位'))
})
test('_2702_關掉_名單縮水不算新的一位_已關的不再出現_真的多一位才再出現', () => {
  const dismissed = { keyless: '', unnumbered: unnumberedBatchKey(U3) }
  assert.deepEqual(buildLocalNotices({ unnumberedList: U3.slice(1), nodeNames: NAMES, dismissed }), [], '3 位其中 1 位拿到編號：仍關著')
  assert.deepEqual(buildLocalNotices({ unnumberedList: [U3[0]], nodeNames: NAMES, dismissed }), [])
  assert.equal(buildLocalNotices({ unnumberedList: [...U3.slice(1), { node: 'Q', name: '新的一位' }], nodeNames: NAMES, dismissed }).length, 1, '縮水又多了新的一位：要再提醒')
  assert.equal(buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: { keyless: '', unnumbered: '' } }).length, 1, '沒關過就要出現')
})
test('_2702_關掉_舊內建通道也一樣_縮水不再出現_多一位才再出現', () => {
  const full = buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙', '丙'] } })[0]
  const dismissed = { keyless: full.batch }
  assert.deepEqual(buildLocalNotices({ keyless: { removable: [], config: ['乙', '丙'] }, dismissed }), [], '甲被移除了')
  assert.deepEqual(buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] }, dismissed }), [], '丙補好了')
  assert.equal(buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] , stuck: { names: ['丁'], text: '沒放回' } }, dismissed }).length, 1, '多了不在已關集合的一位')
  assert.match(buildLocalNotices({ keyless: { removable: ['甲'], config: [] } })[0].note, /關掉後，這一位不會再提醒.*修好後又壞了/, '關掉的後果有說（只有 1 位寫這一位）')
})
test('_2702_關掉_補好但還沒放回名單那則關得掉_prune之後仍關著', () => {
  const store = createLocalNoticeStore({ storage: memStore() })
  const keyless = { removable: [], config: [], stuck: { names: ['乙', '丙'], text: FILL_NOT_LISTED }, loaded: true }
  const [row] = buildLocalNotices({ keyless, dismissed: store.st })
  assert.ok(row, 'stuck 那則會出現')
  store.dismiss(row)
  store.prune({ keyless, unnumberedList: [] })   // 每次 sync() 都會跑一次
  assert.equal(store.st.keyless, row.batch, '還原驗證：prune 拿掉 !stuck 條件這裡會紅')
  assert.deepEqual(buildLocalNotices({ keyless, dismissed: store.st }), [])
  store.prune({ keyless: { ...keyless, stuck: null }, unnumberedList: [] })
  assert.equal(store.st.keyless, '', 'stuck 也消失了才清記錄')
})
test('_2702_關掉的記錄_存本機_讀寫包例外_壞資料當沒關過', () => {
  const st = memStore()
  writeDismissed({ keyless: 'k', unnumbered: 'u' }, st)
  assert.ok(st.m.has(DISMISSED_KEY) && DISMISSED_KEY === 'asnNoticeDismissedBatch')
  assert.deepEqual(readDismissed(st), { keyless: 'k', unnumbered: 'u' })
  for (const bad of ['{', '[]', 'null', '{"unnumbered":5}']) assert.deepEqual(readDismissed(memStore({ [DISMISSED_KEY]: bad })), { keyless: '', unnumbered: '' }, bad)
  const boom = { getItem() { throw new Error('被擋') }, setItem() { throw new Error('被擋') } }
  assert.deepEqual(readDismissed(boom), { keyless: '', unnumbered: '' })
  assert.doesNotThrow(() => writeDismissed({}, boom), '存不進去不丟錯')
  assert.deepEqual(readDismissed(null), { keyless: '', unnumbered: '' })
})
test('_2702_關掉的狀態_重開仍關著_原因消失才清記錄_還不知道時不洗掉', () => {
  const store = memStore()
  const s1 = createLocalNoticeStore({ storage: store })
  const [row] = buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: s1.st })
  s1.dismiss(row)
  const s2 = createLocalNoticeStore({ storage: store })   // 重開
  assert.deepEqual(buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: s2.st }), [])
  s2.prune({ unnumberedList: null })   // 名單還沒載入：不能一開機就把記錄洗掉
  assert.equal(readDismissed(store).unnumbered, unnumberedBatchKey(U3))
  s2.prune({ unnumberedList: U3 })
  assert.equal(readDismissed(store).unnumbered, unnumberedBatchKey(U3), '原因還在，記錄留著')
  s2.prune({ unnumberedList: [] })   // 它們都拿到編號了
  assert.equal(readDismissed(store).unnumbered, '', '原因消失，記錄清掉')
  assert.equal(buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: s2.st }).length, 1, '之後又出現同一批，是新的狀況，要再提醒')
  assert.deepEqual(pruneDismissed({ keyless: 'x', unnumbered: 'y' }, { keyless: { removable: [], config: [] } }), { keyless: '', unnumbered: 'y' })
})
test('_2702_關掉的狀態_存不進去也不壞_只是下次再出現', () => {
  const boom = { getItem() { return null }, setItem() { throw new Error('滿了') } }
  const s = createLocalNoticeStore({ storage: boom })
  const [row] = buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: s.st })
  s.dismiss(row)
  assert.deepEqual(buildLocalNotices({ unnumberedList: U3, nodeNames: NAMES, dismissed: s.st }), [], '這次開著期間仍然關著')
})

// ---------- #2702：舊內建通道夥伴 ----------
const KL = { removable: ['Gemini'], config: ['Gemini', 'Grok'] }
test('_2702_通知列_舊內建通道夥伴_白話_不出現檔名與內部名詞_有補編號與移除兩個按鈕', () => {
  const [row] = buildLocalNotices({ keyless: KL })
  assert.equal(row.kind, 'keyless'); assert.equal(row.level, 'A'); assert.equal(row.dismissible, true)
  assert.match(row.title, /^這台電腦上有 2 位內建通道夥伴現在不會出現在名單上$/, '去重後兩位')
  assert.match(row.text, /^這台電腦上，Gemini、Grok 這 2 位的設定不完整，所以沒有出現在名單上/); assert.match(row.text, /按「修好並重新載入」，ASN 會替它們補齊設定並重新載入，讓它們回到名單。/); assert.doesNotMatch(row.text, /補完就會回到名單/)
  assert.match(row.text, /這台電腦上還有 1 位舊的 Gemini 夥伴已經不能用了。按「移除舊夥伴」清掉它，再另外開新夥伴/)
  assert.doesNotMatch(row.title + row.text, INTERNAL)
  assert.doesNotMatch(row.title + row.text, /資料不完整|固定編號|略過|名冊|舊筆|設定檔|agents/, '舊的內部用語不再出現')
  assert.deepEqual(row.actions.map(a => [a.id, a.label, a.disabled]), [['fill', '修好並重新載入', false], ['remove', '移除舊夥伴', false]])
})
test('_2702_通知列_單數說法_只剩舊夥伴時第一行不以還有開頭', () => {
  const one = buildLocalNotices({ keyless: { removable: [], config: ['Gemini'] } })[0]
  assert.match(one.lines[0], /^這台電腦上，Gemini 的設定不完整/); assert.doesNotMatch(one.text, /這 1 位/)
  assert.match(one.text, /替它補齊設定並重新載入，讓它回到名單/)
  const old = buildLocalNotices({ keyless: { removable: ['甲'], config: [] } })[0]
  assert.match(old.lines[0], /^這台電腦上有 1 位舊的甲夥伴/); assert.doesNotMatch(old.lines[0], /^還有/)
})
test('_2702_通知列_只有名冊舊筆時沒有補編號鈕_只有設定檔舊筆時沒有移除鈕', () => {
  assert.deepEqual(buildLocalNotices({ keyless: { removable: ['甲'], config: [] } })[0].actions.map(a => a.id), ['remove'])
  assert.deepEqual(buildLocalNotices({ keyless: { removable: [], config: ['乙'] } })[0].actions.map(a => a.id), ['fill'])
})
test('_2702_通知列_進行中按鈕變灰寫進行中_上次沒成功說一聲', () => {
  const f = buildLocalNotices({ keyless: { ...KL, filling: true } })[0]
  assert.deepEqual(f.actions.map(a => [a.id, a.label, a.disabled]), [['fill', '修好中…', true], ['remove', '移除舊夥伴', true]])
  const r = buildLocalNotices({ keyless: { ...KL, removing: true } })[0]
  assert.deepEqual(r.actions.map(a => [a.label, a.disabled]), [['修好並重新載入', true], ['移除中…', true]])
  assert.match(buildLocalNotices({ keyless: { ...KL, failed: true } })[0].text, /上次移除沒成功，可以再按一次/)
})
test('_2702_通知列_舊內建通道夥伴可關_同一批不再出現_換一批再出現', () => {
  const batch = buildLocalNotices({ keyless: KL })[0].batch
  assert.deepEqual(buildLocalNotices({ keyless: KL, dismissed: { keyless: batch } }), [])
  assert.equal(buildLocalNotices({ keyless: { ...KL, config: [...KL.config, '丁'] }, dismissed: { keyless: batch } }).length, 1)
})
test('_2702_確認框_補編號寫明動到哪幾位_做什麼_可還原_移除是危險鈕', () => {
  const fill = confirmOf('fill', KL)
  assert.equal(fill.text, '要替這 2 位（Gemini、Grok）修好並重新載入嗎？ASN 會先備份目前的設定，再替它們補齊設定並重新載入，讓它們回到名單。')
  assert.doesNotMatch(fill.text, /還原|那份備份/, '使用者沒地方去找備份檔')
  assert.equal(fill.danger, false); assert.equal(fill.yes, '修好並重新載入')
  const rm = confirmOf('remove', KL)
  assert.match(rm.text, /移除 1 位舊的夥伴（Gemini）/); assert.equal(rm.danger, true); assert.equal(rm.yes, '移除舊夥伴')
  assert.doesNotMatch(fill.text + rm.text, INTERNAL)
  assert.doesNotMatch(fill.text + rm.text, /名冊|舊筆|設定檔/)
})

const lines = m => [...m.findAll('.ln-line')].map(x => x.textContent)
test('_2702_元件_按鈕送出事件_按了先出確認框_沒有確認不動', { timeout: 10000 }, async () => {
  const rows = buildLocalNotices({ keyless: KL })
  const m = mountComponent(AsnNoticeList, V => V.reactive({ rows, confirm: null }))
  try {
    assert.ok(m.find('.ln-title').textContent.includes('不會出現在名單上'))
    await m.trigger(m.findByText('修好並重新載入', 'button'), 'click')
    assert.deepEqual(m.emitted('action').map(a => [a[0].kind, a[1]]), [['keyless', 'fill']])
    assert.deepEqual(m.emitted('yes') ?? [], [], '按鈕只是要求確認，還沒有任何動作')
    await m.trigger(m.findByText('關掉', 'button'), 'click')
    assert.equal(m.emitted('dismiss').length, 1)
  } finally { m.unmount() }
})
test('_2702_元件_確認框取代那則通知的內容_確定與取消各發一個事件', { timeout: 10000 }, async () => {
  const rows = buildLocalNotices({ keyless: KL })
  const m = mountComponent(AsnNoticeList, V => V.reactive({ rows, confirm: { key: rows[0].key, ...confirmOf('fill', KL) } }))
  try {
    assert.equal(m.find('.asn-confirm-text').textContent, confirmOf('fill', KL).text)
    assertNoEl(m, '.ln-title', '確認時不重複標題')
    await m.trigger(m.findByText('取消', 'button'), 'click'); assert.equal(m.emitted('no').length, 1)
    await m.trigger(m.findByText('修好並重新載入', '.asn-confirm button'), 'click'); assert.equal(m.emitted('yes').length, 1)
  } finally { m.unmount() }
})
test('_2702_元件_畫在畫面上的字沒有內部名詞_兩種通知', { timeout: 10000 }, async () => {
  const rows = buildLocalNotices({ keyless: KL, unnumberedList: U3, nodeNames: NAMES })
  const m = mountComponent(AsnNoticeList, V => V.reactive({ rows, confirm: null }))
  try {
    assert.equal(m.findAll('.ln-row').length, 2)
    const all = m.find('.ln-list').textContent
    assert.doesNotMatch(all, INTERNAL)
    assert.match(all, /雲端代理/)
  } finally { m.unmount() }
})

// ---------- #2702：補編號的動作（keyless-watch） ----------
const bridge = (over = {}) => {
  const b = { removable: ['甲'], config: ['乙', '丙'], filled: 0, fillCalls: [], ...over }
  b.status = async () => ({ keyless: { removable: b.removable, config: b.config }, keyless_removing: false, keyless_remove_fail: false })
  b.fill = async (...args) => { b.fillCalls.push(args); if (b.failWith) throw b.failWith; b.config = []; return 2 }
  return b
}
test('_2702_補編號_成功_無參數呼叫_回補了幾位_補完通知自動消失', async () => {
  const b = bridge()
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, roster: () => ['乙', '丙'], delay: async () => {} })
  await w.refresh()
  assert.equal(buildLocalNotices({ keyless: w.st }).length, 1)
  const r = await w.fill()
  assert.deepEqual(b.fillCalls, [[]], '指令沒有參數')
  assert.deepEqual(r, { ok: true, count: 2 })
  assert.equal(w.st.filling, false); assert.deepEqual([...w.st.config], [])
  assert.deepEqual(buildLocalNotices({ keyless: { ...w.st, removable: [] } }), [], '補完、舊筆也清掉後通知消失')
})
test('_2702_補編號_回陣列也算_回幾位都收得下', async () => {
  const w = createKeylessWatch({ status: async () => null, remove: async () => ({}), fill: async () => ['乙', '丙'], roster: () => ['乙', '丙'], delay: async () => {} })
  w.st.config = ['乙', '丙']
  assert.deepEqual(await w.fill(), { ok: true, count: 2 })
})
// 三種結果的 (a)(b)(c)。還原驗證：把 doFill 裡「等名單上出現才算成功」拿掉（補完就回 ok），(b) 兩支會紅
const clockless = () => { const waits = []; return { waits, delay: async ms => { waits.push(ms) } } }
test('_2702_三種結果_a_補好的人真的出現在名單上才算成功_沒出現前會等', async () => {
  let polls = 0
  const { waits, delay } = clockless()
  const b = bridge()
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, delay, roster: () => (++polls > 3 ? ['乙', '丙'] : []) })
  await w.refresh()
  assert.deepEqual(await w.fill(), { ok: true, count: 2 })
  assert.ok(waits.length >= 2, '名單還沒出現時有等')
  assert.equal(w.st.stuck, null)
})
test('_2702_三種結果_b_補好但沒放回名單_後端說沒載入_通知不消失_白話原因_原文進log', async () => {
  const logs = []
  const b = bridge({ failWith: new Error(`${FILL_NOT_LISTED}；細節 xyz`) })
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: async () => { b.config = []; throw new Error(`${FILL_NOT_LISTED_HEAD}，請重新開啟 ASN。`) }, delay: async () => {}, log: (...a) => logs.push(a.join(' ')) })
  await w.refresh()
  const r = await w.fill()
  assert.deepEqual(r, { ok: false, partial: true, text: FILL_NOT_LISTED })
  assert.ok(logs.some(l => l.includes('補好編號但沒放回名單')), '原文進 log')
  const [row] = buildLocalNotices({ keyless: { ...w.st, removable: [] } })
  assert.ok(row, '通知不得消失'); assert.ok(row.text.includes('乙、丙') && row.text.includes(FILL_NOT_LISTED.replace(/。$/, '') + '。') && !row.text.includes('。。'))
  assert.equal(row.actions.length, 0, '設定已補好，不再有補好鈕')
  assert.doesNotMatch(r.text, INTERNAL)
})
test('_2702_三種結果_b_等了約三十五秒名單上還是沒出現_也走這一種_之後出現通知自己消失', async () => {
  const { waits, delay } = clockless()
  let listed = false
  const b = bridge()
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, delay, roster: () => (listed ? ['乙', '丙'] : []) })
  await w.refresh()
  const r = await w.fill()
  assert.equal(r.partial, true); assert.equal(r.text, FILL_NOT_LISTED)
  assert.equal(waits.reduce((a, x) => a + x, 0), FILL_WAIT_MS, '逾時就是 FILL_WAIT_MS')
  assert.equal(FILL_WAIT_MS, 35000)
  assert.equal(buildLocalNotices({ keyless: { ...w.st, removable: [] } }).length, 1)
  listed = true; await w.refresh()
  assert.deepEqual(buildLocalNotices({ keyless: { ...w.st, removable: [] } }), [], '後來真的回到名單，通知自己消失')
})
test('_2702_三種結果_c_補編號本身失敗_白話原因_設定維持原樣_沒有 stuck_通知與補好鈕還在', async () => {
  const b = bridge({ failWith: '補編號沒有成功，設定沒有被改動；詳情記在這台電腦的記錄裡' })
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, delay: async () => {}, log: () => {} })
  await w.refresh()
  const r = await w.fill()
  assert.deepEqual(r, { ok: false, text: '補編號沒有成功，設定沒有被改動；詳情記在這台電腦的記錄裡' })
  assert.equal(w.st.stuck, null); assert.deepEqual([...w.st.config], ['乙', '丙'], '設定沒變')
  assert.deepEqual(buildLocalNotices({ keyless: w.st })[0].actions.map(a => a.id), ['fill', 'remove'])
})
test('_2702_補編號_失敗_回白話原因_原文進log_按鈕恢復_通知還在', async () => {
  const logs = []
  const b = bridge({ failWith: '寫入時出了問題，原本的設定沒有被改動。' })
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, log: (...a) => logs.push(a.join(' ')) })
  await w.refresh()
  const r = await w.fill()
  assert.deepEqual(r, { ok: false, text: '寫入時出了問題，原本的設定沒有被改動。' }, '後端回的白話原樣顯示')
  assert.ok(logs.some(l => l.includes('寫入時出了問題')), '原文寫進 log')
  assert.equal(w.st.filling, false)
  assert.equal(buildLocalNotices({ keyless: w.st }).length, 1, '沒補成功，通知還在')
  const odd = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: async () => { throw new Error('command bridge_fill_keyless not found') }, log: () => {} })
  const r2 = await odd.fill()
  assert.equal(r2.ok, false); assert.doesNotMatch(r2.text, /bridge_fill_keyless|command/, '看不懂的英文換成固定句'); assert.match(r2.text, /沒有補成功/)
})
test('_2702_補編號與移除互相擋_進行中不再送第二次', async () => {
  const b = bridge()
  let release
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: () => new Promise(r => { release = () => r(2) }), delay: async () => {} })
  const first = w.fill()
  assert.equal(w.st.filling, true)
  assert.equal((await w.fill()).ok, false, '進行中再按不送第二次')
  assert.equal(await w.remove(), false, '補編號中不能同時移除')
  release(); await first
})
test('_2702_移除路徑_照舊走移除指令_做完清單收掉', async () => {
  let left = 1
  const w = createKeylessWatch({
    status: async () => ({ keyless: { removable: left ? ['甲'] : [], config: [] }, keyless_removing: false, keyless_remove_fail: false }),
    remove: async () => { left = 0; return { keyless: { removable: [], config: [] }, keyless_removing: false } },
    delay: async () => {},
  })
  await w.refresh(); assert.equal(buildLocalNotices({ keyless: w.st }).length, 1)
  await w.remove()
  assert.deepEqual(buildLocalNotices({ keyless: w.st }), [])
})
test('_2702_讀到過狀態才算數_讀不到不能拿空清單洗記錄', async () => {
  const w = createKeylessWatch({ status: async () => { throw new Error('沒有這個指令') }, remove: async () => ({}) })
  await w.refresh(); assert.equal(w.st.loaded, false)
  await createKeylessWatch({ status: async () => ({ keyless: { removable: [], config: [] } }), remove: async () => ({}) }).refresh()
  const ok = createKeylessWatch({ status: async () => ({ keyless: { removable: [], config: [] } }), remove: async () => ({}) }); await ok.refresh(); assert.equal(ok.st.loaded, true)
})

async function narrowRig({ column = 'list', tabKey = 'notice', fourth = false } = {}) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const { Vue } = probe
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  const { AsnNoticePage, useNarrowNotice } = await import('../../ui/parts/notice-page.mjs')
  const paneOnly = Vue.ref(column), tab = Vue.ref(tabKey), unread = Vue.ref(1)
  const calls = { read: 0, roster: 0 }
  const log = Vue.ref([{ k: 'them', id: 'n1', t: Date.now(), kind: 'notice:login', node: 'Q', text: 'Claude 登入失效\n請重新登入' }])
  const api = useNarrowNotice({
    paneOnly, tab, fourthViewing: Vue.ref(fourth), friends: Vue.ref([noticeFriend({ unread: 1 })]), log, devices: Vue.ref([]), roster: Vue.ref(null), unread,
    markAllRead: () => { calls.read++; unread.value = 0 }, refreshRoster: () => { calls.roster++ },
  })
  const done = () => { probe.unmount(); if (before) Object.defineProperty(globalThis, 'Vue', before) }
  return { api, tab, calls, nextTick: Vue.nextTick, AsnNoticePage, done }
}

test('_3183_窄版通知頁_看著就整個標已讀並補讀帳號列表_寬版_對話欄_內頁_別的分頁都不動', async () => {
  for (const over of [{ column: '' }, { column: 'chat' }, { fourth: true }, { tabKey: 'partners' }]) {
    const r = await narrowRig(over)
    await r.nextTick()
    assert.deepEqual(r.calls, { read: 0, roster: 0 }, JSON.stringify(over))
    r.done()
  }
  const r = await narrowRig({ tabKey: 'partners' })
  r.tab.value = 'notice'
  await r.nextTick()
  assert.deepEqual(r.calls, { read: 1, roster: 1 })
  assert.equal(r.api.chat.value.id, NOTICE_ID)
  assert.deepEqual(r.api.gos.value.map(g => [g.title, g.go.node]), [['Claude 登入失效', 'Q']], '去處列和手機同一套規則')
  assert.equal(r.api.pane.active, false)
  assert.equal(r.api.pane.enterSends, undefined)
  r.done()
})

test('_3183_通知頁元件_去處鈕與本機通知的事件原樣往外發_沒有通知時寫還沒有通知', async () => {
  const { AsnNoticePage } = await import('../../ui/parts/notice-page.mjs')
  const gos = [{ key: 'n1', title: '<b>登入失效</b>', go: { page: 'acct', label: '查看' } }]
  const m = mountComponent(AsnNoticePage, V => V.reactive({ gos }))
  assert.equal(m.find('.m-chathead .m-title').textContent, '通知')
  assert.equal(m.find('.empty-list').textContent, '還沒有通知。')
  assertNoEl(m, '.m-notice-go b')
  await m.trigger(m.find('.m-notice-go button'), 'click')
  assert.deepEqual(m.emitted('go').map(a => a[0]), [gos[0].go])
  m.unmount()
})

test('_3183_守門_電腦窄版掛和手機同一個通知頁元件_寬版與分開模式照舊是清單_手機樣式表在通知頁啟用', () => {
  const html = read('ui/pages/list/list.html'), js = read('ui/pages/list/list.js'), phone = read('ui/pages/m/m.html')
  const narrow = html.indexOf(`v-else-if="tab === 'notice' && paneOnly !== ''"`)
  assert.ok(narrow > 0 && narrow < html.indexOf(`<div class="list notice-list" v-else-if="tab === 'notice'">`))
  assert.equal(html.split('<asn-notice-page ').length - 1, 1)
  assert.equal(phone.split('<asn-notice-page ').length - 1, 1)
  assert.match(js, /tab\.value === 'settings' \|\| tab\.value === 'notice'\)/)
  assert.match(js, /const narrowNotice = reactive\(useNarrowNotice\(\{/)
  assert.match(js, /app\.component\('asn-notice-page', AsnNoticePage\)/)
})

// ---------- 接線守門（電腦與手機同一個元件、舊位置拿掉） ----------
test('_2702_守門_電腦_橫幅與名單底部那行拿掉_通知分頁掛本機通知', () => {
  const html = read('ui/pages/list/list.html'), js = read('ui/pages/list/list.js'), roster = read('ui/pages/list/core-roster.mjs')
  assert.doesNotMatch(html, /keyless-bar|unnumberedText|UNNUMBERED_TIP|還沒登記好/)
  assert.doesNotMatch(js + roster, /keyless-bar|unnumberedText|UNNUMBERED_TIP/)
  const tab = html.slice(html.indexOf("v-else-if=\"tab === 'notice'\""), html.indexOf("v-else-if=\"tab === 'guide'\""))
  assert.match(tab, /<asn-notice-list :rows="localNotices" :confirm="localConfirm" @action="askLocalNotice" @dismiss="dismissLocalNotice" @yes="confirmLocalNotice" @no="cancelLocalNotice">/)
  assert.match(js, /app\.component\('asn-notice-list', AsnNoticeList\)/)
  assert.match(roster, /fill: \(\) => bridgeApi\.fillKeyless\(\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /fillKeyless: \(\) => invoke\('bridge_fill_keyless'\),/, '指令沒有參數')
  assert.ok(!existsSync_('ui/lib/partner/keyless-bar.mjs'), '舊橫幅元件拿掉')
})
test('_2702_守門_手機_頂端狀態列那行拿掉_通知分頁掛本機通知_沒有舊內建通道這條路', () => {
  const html = read('ui/pages/m/m.html'), js = read('ui/pages/m/m.js'), boot = read('ui/pages/m/boot.mjs')
  assert.doesNotMatch(html + js + boot, /unnumberedText|UNNUMBERED_TIP|還沒登記好/)
  const sec = html.slice(html.indexOf('aria-label="通知"'), html.indexOf('<!-- 內頁（#461）'))
  assert.match(sec, /<asn-notice-page :rows="localNotices" [^>]*@dismiss="dismissLocalNotice"/)
  assert.match(js, /app\.component\('asn-notice-list', AsnNoticeList\)/)
  assert.match(js, /app\.component\('asn-notice-page', AsnNoticePage\)/)
  assert.doesNotMatch(html + js + boot, /keyless|bridge_remove_keyless|bridge_fill_keyless/i, '舊內建通道只在電腦版')
})
test('_2702_守門_成功提示要等補好的人回到名單才說_按下去當下不說', () => {
  const roster = read('ui/pages/list/core-roster.mjs'), local = read('ui/lib/notice/notice-local.mjs')
  assert.match(local, /已補好 \$\{r\.count\} 位，\$\{r\.count === 1 \? '它' : '它們'\}回到名單了/)
  assert.doesNotMatch(roster + local, /重新載入後它們會回到名單上|已補好，重新載入後/)
  assert.match(roster, /roster: \(\) => listedHere\(core\.snapshot\(\)\.friends, info\.node\)/, '用現有名單 snapshot、限這台、看編號')
  assert.match(roster, /runLocalConfirm\(c, \{ watch: keylessWatch/, '確認後的動作走同一個真函式')
})
// ---- 真執行：確認框按下去的整條路（傳錯 kind、忙時假成功都會紅） ----
const showLog = () => { const l = []; return { l, show: (k, t) => l.push([k, t]) } }
test('_2702_確認後_補好成功_才說已補好N位它們回到名單了_kind是ok', async () => {
  const s = showLog()
  await runLocalConfirm({ id: 'fill' }, { watch: { fill: async () => ({ ok: true, count: 2 }) }, keyless: {}, show: s.show })
  assert.deepEqual(s.l, [['ok', '已補好 2 位，它們回到名單了']])
  const z = showLog()
  await runLocalConfirm({ id: 'fill' }, { watch: { fill: async () => ({ ok: true, count: 0 }) }, keyless: {}, show: z.show })
  assert.deepEqual(z.l, [['ok', '已處理完，沒有需要補的']])
})
test('_2702_確認後_補好失敗或沒放回名單_kind是fail_講白話原因', async () => {
  for (const r of [{ ok: false, text: '補編號沒有成功' }, { ok: false, partial: true, text: FILL_NOT_LISTED }]) {
    const s = showLog()
    await runLocalConfirm({ id: 'fill' }, { watch: { fill: async () => r }, keyless: {}, show: s.show })
    assert.deepEqual(s.l, [['fail', r.text]])
  }
})
test('_2702_確認後_移除成功與失敗各說各的_忙著時不假成功', async () => {
  const ok = showLog()
  await runLocalConfirm({ id: 'remove' }, { watch: { remove: async () => true }, keyless: { failed: false }, show: ok.show })
  assert.deepEqual(ok.l, [['ok', '已移除舊夥伴，要用的話請另外開新夥伴。']])
  const bad = showLog()
  await runLocalConfirm({ id: 'remove' }, { watch: { remove: async () => true }, keyless: { failed: true }, show: bad.show })
  assert.deepEqual(bad.l, [['fail', '有些舊夥伴沒移除成功，可以再按一次「移除舊夥伴」。']])
  const busy = showLog()   // remove() 忙著回 false、failed 也是 false：以前會說已移除
  await runLocalConfirm({ id: 'remove' }, { watch: { remove: async () => false }, keyless: { failed: false }, show: busy.show })
  assert.equal(busy.l.length, 1); assert.equal(busy.l[0][0], 'fail'); assert.doesNotMatch(busy.l[0][1], /已移除/)
  await runLocalConfirm(null, { watch: {}, keyless: {}, show: () => assert.fail('沒有要確認的就什麼都不做') })
})
test('_2702_按關掉_點擊到記錄到下一輪sync_補好沒放回名單那則仍關著', { timeout: 10000 }, async () => {
  const store = createLocalNoticeStore({ storage: memStore() })
  const keyless = { removable: [], config: [], stuck: { names: ['乙'], text: FILL_NOT_LISTED }, loaded: true }
  const m = mountComponent(AsnNoticeList, V => V.reactive({ rows: buildLocalNotices({ keyless, dismissed: store.st }), confirm: null }))
  try {
    await m.trigger(m.findByText('關掉', 'button'), 'click')
    store.dismiss(m.emitted('dismiss')[0][0])   // dismissLocalNotice 做的事
    store.prune({ keyless: keyless.loaded ? keyless : null, unnumberedList: [] })   // 下一輪 sync() 做的事
    assert.deepEqual(buildLocalNotices({ keyless, dismissed: store.st }), [])
  } finally { m.unmount() }
})
test('_2702_補好成功判斷_只看這台有編號的夥伴_同名別台好友與沒編號的不算', () => {
  const friends = [{ node: 'OTHER', partnerId: 'p1', agent: '乙', nick: '乙' }, { node: 'ME', agent: '乙' }, { node: 'ME', partnerId: 'p2', agent: '丙', nick: '乙' }]
  assert.deepEqual(listedHere(friends, 'ME'), ['丙'], '只有這台、有編號的，且只比 agent 不比暱稱')
  assert.deepEqual(listedHere(null, 'ME'), [])
})
test('_2702_補好成功判斷_同名他人在名單上不會讓已回到名單提早成立_只好等到逾時走b', async () => {
  const { waits, delay } = clockless()
  const friends = [{ node: 'OTHER', partnerId: 'p1', agent: '乙' }, { node: 'OTHER', partnerId: 'p1', agent: '丙' }]
  const b = bridge()
  const w = createKeylessWatch({ status: b.status, remove: async () => ({}), fill: b.fill, delay, roster: () => listedHere(friends, 'ME'), log: () => {} })
  await w.refresh()
  const r = await w.fill()
  assert.equal(r.partial, true, '同名他人不算')
  assert.equal(waits.reduce((a, x) => a + x, 0), FILL_WAIT_MS)
})
test('_2702_改名與補好設定共用同一份白話判斷', () => {
  assert.equal(plainChineseError('名字太長了'), '名字太長了')
  assert.equal(plainChineseError(new Error('boom'), 'X'), 'X')
  assert.equal(plainChineseError('字'.repeat(150), 'X'), 'X'); assert.equal(plainChineseError('字'.repeat(150), 'X', 200), '字'.repeat(150))
  assert.doesNotMatch(read('ui/lib/partner/keyless-watch.mjs'), /\/\[一-鿿\]\//, '補好設定沒有自己再寫一份')
})
test('_2702_守門_兩邊都吃同一份名單清單_電腦名用節點名稱表', () => {
  assert.match(read('ui/pages/list/core-roster.mjs'), /unnumberedList\.value = core\.rosterLoaded === true \? \(s\.unnumberedList \?\? \[\]\) : null/)
  assert.match(read('ui/pages/m/boot.mjs'), /unnumberedList\.value = core\.rosterLoaded === true \? \(s\.unnumberedList \?\? \[\]\) : null/)
  assert.match(read('ui/pages/list/core-roster.mjs'), /nodeNames: nodeNames\.value/); assert.match(read('ui/pages/m/boot.mjs'), /nodeNames: nodeNames\.value/)
})
import { existsSync } from 'node:fs'
const existsSync_ = f => existsSync(new URL(`../../${f}`, import.meta.url))

// ---------- #2704：夥伴操作失敗走位置 D ----------
const F = (node, agent) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: '設備' })
const RUST_UNKNOWN = '這台電腦認不得這位夥伴（可能已經關了很久），請重新整理名單再試'   // 舊版電腦端的原句：還沒更新的電腦照樣接得住（新句見 ops-2702-fix.test.mjs）
const quiet = async fn => { const o = console.info; console.info = () => {}; try { await fn() } finally { console.info = o; dismissResult() } }
const clock = () => { let t = 1_000_000; return { now: () => t, sleep: async ms => { t += ms } } }
const runnerFor = (api, state) => { const c = clock(); return createOpRunner({ api, state, failAt: 'list', run: (a, f, op, input, o) => runPartnerOp(a, f, op, input, { ...o, ...c }), setTimer: () => 0, clearTimer: () => {} }) }

test('_2702_操作失敗_認不得這位夥伴_走結果提示_不提重新整理名單_不接再按一次', async () => {
  await quiet(async () => {
    const state = { runs: {} }
    const api = { partnerOp: async () => { throw new Error(RUST_UNKNOWN) } }   // 送出時就被這台電腦擋下
    await runnerFor(api, state).start(F('H', '小文'), 'info', {})
    const r = currentResult()
    assert.equal(r.kind, 'fail'); assert.equal(r.at, 'list')
    assert.ok(r.text.startsWith('小文：'), '前面寫是哪一位')
    assert.ok(r.text.includes(UNKNOWN_PARTNER_PLAIN))
    assert.doesNotMatch(r.text, /重新整理名單|再按一次就會重試|認不得/)
    assert.deepEqual(state.runs, {}, '狀態列沒有留下失敗那一行')
  })
})
test('_2702_操作失敗_後台回報認不得_任何動作都換白話且不接重試句', async () => {
  for (const op of ['close', 'restart', 'rename', 'handover', 'info']) {
    const v = opProgressView({ status: 'failed', detail: RUST_UNKNOWN }, { op })
    assert.equal(v.phase, 'failed'); assert.equal(v.noRetry, true, op)
    assert.ok(v.text.includes(UNKNOWN_PARTNER_PLAIN)); assert.doesNotMatch(v.text, /重新整理名單/)
    assert.doesNotMatch(runBanner({ view: v }).text, /再按一次就會重試/)
  }
  assert.equal(opErrorText(RUST_UNKNOWN), UNKNOWN_PARTNER_PLAIN)
  assert.ok(isUnknownPartner('這台電腦認不得這位夥伴（任何後綴）'), '只認句首，Rust 改了後半句也還接得住')
})
test('_2702_操作失敗_別的原因照舊接再按一次就會重試_走結果提示', async () => {
  await quiet(async () => {
    const state = { runs: {} }
    await runnerFor({ partnerOp: async () => { throw new Error('partner_op HTTP 500 boom') } }, state).start(F('H', '小文'), 'close', {})
    const r = currentResult()
    assert.equal(r.kind, 'fail'); assert.match(r.text, /^小文：.+，再按一次就會重試$/); assert.doesNotMatch(r.text, /HTTP|500|boom/)
  })
})
test('_2702_操作進行中仍在狀態列_只有失敗搬走', async () => {
  const state = { runs: {} }
  let during = null
  const f = F('H', '小文')
  const run = async (a, fr, op, input, o) => { o.onUpdate({ phase: 'working', done: false, text: '正在處理…' }); during = JSON.stringify(state.runs[f.id]?.view); return { phase: 'done', done: true, text: '已關閉。' } }
  await createOpRunner({ api: {}, state, run, setTimer: () => 0, clearTimer: () => {} }).start(f, 'close', {})
  assert.match(during, /正在處理/)
  assert.equal(currentResult().text, '', '成功不走失敗提示')
})
test('_2702_守門_兩個操作入口都帶結果提示的位置_手機不帶；對話開著時失敗改留在底部那一條（只有名單頁不帶 failInBar）', () => {
  assert.match(read('ui/pages/list/buddy-menu.mjs'), /createOpRunner\(\{ api: opsApi, state: opRun, failAt: 'list'/)
  assert.doesNotMatch(read('ui/pages/list/buddy-menu.mjs'), /failInBar/, '名單頁沒有那一條，失敗仍走結果提示')
  assert.match(read('ui/lib/chat/actionbar.mjs'), /createOpRunner\(\{ api: props\.api, state: opRun, failAt: 'chat', failInBar: \(\) => props\.opLine === true && props\.active !== false \}\)/)
  assert.doesNotMatch(read('ui/pages/m/use-ops-requests.mjs'), /failAt/)
  assert.match(read('ui/pages/m/use-ops-requests.mjs'), /failInBar: f => opFailInChatBar\(f\?\.id, \{ tab: nav\.tab, lastChat: lastChat\.value \}\)/, '手機：不只比夥伴代號，還要人正在「對話」分頁（行為見 op-fail-in-bar.test.mjs）')
  assert.doesNotMatch(read('ui/pages/m/use-ops-requests.mjs'), /failInBar: f => Boolean\(f\?\.id\) && f\.id === chatFriend/, '舊寫法（只比夥伴代號）不在了：人在夥伴分頁長按名單列操作會無聲失敗')
  assert.doesNotMatch(read('ui/lib/partner/partner-ops.mjs'), /UNKNOWN_PARTNER_PLAIN = '[^']*重新整理名單/, '白話句不叫人重新整理名單')
})
