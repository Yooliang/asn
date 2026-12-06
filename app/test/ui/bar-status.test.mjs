// 對話底部那一條的固定函式 createBarStatus（lib/status/bar-status.mjs，開發紀律四之二）。
// 規矩：呼叫端只傳「訊息、秒數、優先級 0～99」＋識別鍵、屬於哪位夥伴、樣式、選項；誰先誰後、顯示多久、什麼時候撤掉、要不要留記錄都由函式決定。
// 這支用假時鐘、假計時器，不真的等；文字用真實的夥伴名與真實的句子。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BAR_LONG_CHARS, BAR_PRIORITY, BAR_PRIORITY_MAX, BAR_PRIORITY_MIN, BAR_SECONDS_DEFAULT, BAR_TONES,
  barRecordEntry, barTextParts, barView, createBarStatus, isLongText, normalizePriority, normalizeSeconds, wantsRecord,
} from '../../ui/lib/status/bar-status.mjs'

// 假時鐘：advance(ms) 依到期時間順序執行計時器
function fakeClock() {
  let t = 1_000_000, id = 0
  const timers = new Map()
  return {
    now: () => t,
    setTimer: (f, ms) => { const h = ++id; timers.set(h, { at: t + ms, f }); return h },
    clearTimer: h => { timers.delete(h) },
    advance(ms) {
      const end = t + ms
      for (;;) {
        const next = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        t = next[1].at; timers.delete(next[0]); next[1].f()
      }
      t = end
    },
    pending: () => timers.size,
  }
}
const make = (o = {}) => {
  const clock = fakeClock(), logs = [], records = []
  const bar = createBarStatus({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, log: (...a) => logs.push(a.join(' ')), record: e => records.push(e), ...o })
  return { bar, clock, logs, records }
}
const texts = bar => bar.list().map(x => x.text)
const NAME = 'asn西川'

// ---------- 優先級的數字 ----------
test('優先級：集中在 BAR_PRIORITY，全部是 0～99 的整數，先後關係保留 #2177（遠端打字送不出去的紅字 > 語音 > 遠端提示 > 存檔＝失敗 > 進度 > 其他）', () => {
  for (const [k, v] of Object.entries(BAR_PRIORITY)) assert.ok(Number.isInteger(v) && v >= BAR_PRIORITY_MIN && v <= BAR_PRIORITY_MAX, `${k}=${v} 要是 0～99 的整數`)
  assert.equal(BAR_PRIORITY_MIN, 0); assert.equal(BAR_PRIORITY_MAX, 99)
  const P = BAR_PRIORITY
  assert.ok(P.remoteTyping > P.voice && P.voice > P.remoteHint && P.remoteHint > P.save && P.save > P.progress && P.progress > P.remoteInfo && P.remoteInfo > P.other)
  assert.equal(P.save, P.failure)
  assert.deepEqual([P.remoteTyping, P.voice, P.remoteHint, P.save, P.progress, P.other], [90, 70, 60, 50, 40, 20])
  assert.ok(Object.isFrozen(BAR_PRIORITY))
})

test('優先級：超出範圍夾回並寫進 console、小數取整、不是數字退回「其他」並寫進 console、沒給不吵', () => {
  const { bar, logs } = make()
  const prio = p => { bar.show({ key: 'k', text: '測試', priority: p }); return bar.list()[0].priority }
  assert.equal(prio(100), 99); assert.ok(logs.some(l => l.includes('0～99')), '超過上限要進 console')
  logs.length = 0
  assert.equal(prio(-3), 0); assert.ok(logs.some(l => l.includes('0～99')))
  logs.length = 0
  assert.equal(prio(41.6), 42); assert.ok(logs.some(l => l.includes('0～99')), '不是整數也要說')
  logs.length = 0
  assert.equal(prio(Number.NaN), BAR_PRIORITY.other); assert.equal(prio('九十'), BAR_PRIORITY.other)
  assert.ok(logs.length >= 2)
  logs.length = 0
  assert.equal(prio(70), 70); assert.equal(logs.filter(l => l.includes('0～99')).length, 0, '合法的值不吵')
  assert.deepEqual(normalizePriority(undefined), { value: 20, fixed: false })
  assert.deepEqual(normalizePriority(99), { value: 99, fixed: false })
})

// ---------- 先後 ----------
test('同優先級：最新的先顯示；高的不被低的蓋；撤回後被蓋住的那一則回來', () => {
  const { bar } = make()
  bar.show({ key: 'a', text: '找不到原訊息，可能在更早的紀錄。', priority: BAR_PRIORITY.other, seconds: 0 })
  assert.equal(bar.current().text, '找不到原訊息，可能在更早的紀錄。')
  bar.show({ key: 'b', text: '✎ 已送出，等對方回信…', priority: BAR_PRIORITY.other, seconds: 0 })
  assert.equal(bar.current().key, 'b', '同一級最新的先顯示')
  bar.show({ key: 'c', text: '麥克風沒有授權。', priority: BAR_PRIORITY.voice, seconds: 0 })
  assert.equal(bar.current().key, 'c', '高的蓋住低的')
  bar.show({ key: 'd', text: '已存到：十二月電費單.pdf', priority: BAR_PRIORITY.save, seconds: 0 })
  assert.equal(bar.current().key, 'c', '低的不蓋高的，就算它比較新')
  assert.deepEqual(bar.list().map(x => x.key), ['c', 'd', 'b', 'a'])
  bar.withdraw('c')
  assert.equal(bar.current().key, 'd', '上面那則撤回，接著顯示下一個')
  bar.withdraw('d'); assert.equal(bar.current().key, 'b')
  bar.withdraw('b'); assert.equal(bar.current().key, 'a')
  bar.withdraw('a'); assert.equal(bar.current(), null, '沒有訊息就回空，畫面畫額度列')
  assert.equal(bar.withdraw('a'), false, '撤回不存在的不出事')
})

test('同一個識別鍵再顯示：取代上一則並算最新；文字空白＝撤回', () => {
  const { bar } = make()
  bar.show({ key: 'photo', text: '傳送中 1／3…', priority: 50, seconds: 0 })
  bar.show({ key: 'other', text: '別的', priority: 50, seconds: 0 })
  assert.equal(bar.current().key, 'other')
  bar.show({ key: 'photo', text: '傳送中 2／3…', priority: 50, seconds: 0 })
  assert.equal(bar.current().text, '傳送中 2／3…', '同一級、更新過的那則最新')
  assert.equal(bar.list().length, 2, '沒有多出一則')
  bar.show({ key: 'photo', text: '   ', priority: 50 })
  assert.deepEqual(texts(bar), ['別的'], '空白文字＝撤回')
})

test('訊息一律壓成一行；完整文字另放 title；console 只記識別鍵、樣式、優先級、字數，不記整句（#2811）', () => {
  const { bar, logs } = make()
  bar.show({ key: 'a', text: '這張照片超過 5 MB，\n沒有送出。  請縮小後再傳。', seconds: 0 })
  const cur = bar.current()
  assert.equal(cur.text, '這張照片超過 5 MB， 沒有送出。 請縮小後再傳。')
  assert.equal(cur.title, cur.text, '完整文字放 title（電腦）')
  assert.ok(logs.some(l => l.includes('識別鍵=a') && l.includes(`字數=${[...cur.text].length}`)), `console 要記是哪一則、多長：${JSON.stringify(logs)}`)
  assert.ok(!logs.some(l => l.includes('這張照片') || l.includes('5 MB')), `整句不能進 console：${JSON.stringify(logs)}`)
})

// ---------- 秒數 ----------
test('沒傳秒數＝5 秒：到期就切回額度列（回空）', () => {
  assert.equal(BAR_SECONDS_DEFAULT, 5)
  const { bar, clock } = make()
  bar.show({ key: 'jump', text: '找不到原訊息，可能在更早的紀錄。', priority: BAR_PRIORITY.other })
  clock.advance(4999); assert.ok(bar.current(), '5 秒前還在')
  clock.advance(1); assert.equal(bar.current(), null, '5 秒到了就消失')
  assert.equal(clock.pending(), 0, '不留計時器')
})

test('傳 0＝不自己消失，由來源用識別鍵撤回；負數與不是數字退回預設並說一聲', () => {
  const { bar, clock, logs } = make()
  bar.show({ key: 'waiting', text: '✎ 已送出，等對方回信…', seconds: 0 })
  clock.advance(10 * 60_000); assert.equal(bar.current().key, 'waiting')
  bar.withdraw('waiting'); assert.equal(bar.current(), null)
  bar.show({ key: 'x', text: '壞秒數', seconds: -2 })
  assert.ok(logs.some(l => l.includes('秒數')), '寫進 console')
  clock.advance(5000); assert.equal(bar.current(), null, '退回預設 5 秒')
  assert.deepEqual(normalizeSeconds(0), { ms: null, fixed: false })
  assert.deepEqual(normalizeSeconds(undefined), { ms: 5000, fixed: false })
  assert.deepEqual(normalizeSeconds(12), { ms: 12000, fixed: false })
  assert.equal(normalizeSeconds(Number.POSITIVE_INFINITY).fixed, true)
  assert.equal(normalizeSeconds('5').fixed, true)
})

test('只有「現在顯示的那一則」在倒數：被蓋住的先停著，露出來再接著倒，不會在看不到時倒完', () => {
  const { bar, clock } = make()
  bar.show({ key: 'save', text: '已存到：十二月電費單.pdf', priority: BAR_PRIORITY.save, seconds: 5 })
  clock.advance(3000)
  bar.show({ key: 'voice', text: '對方還沒回信，你可以繼續說。', priority: BAR_PRIORITY.voice, seconds: 0 })
  clock.advance(60_000)
  assert.equal(bar.current().key, 'voice')
  assert.deepEqual(bar.list().map(x => x.key), ['voice', 'save'], '被蓋住的那一則還在，沒有在背後倒完')
  bar.withdraw('voice')
  assert.equal(bar.current().key, 'save', '露出來')
  clock.advance(1999); assert.equal(bar.current().key, 'save', '只剩被蓋住前剩下的 2 秒')
  clock.advance(1); assert.equal(bar.current(), null)
})

test('新訊息蓋掉舊的：舊的不再倒數、新的從頭算；到期後露出下面的', () => {
  const { bar, clock } = make()
  bar.show({ key: 'a', text: '第一則', priority: 20, seconds: 5 })
  clock.advance(2000)
  bar.show({ key: 'b', text: '第二則', priority: 20, seconds: 5 })
  clock.advance(4999); assert.equal(bar.current().key, 'b')
  clock.advance(1)
  assert.equal(bar.current().key, 'a', '第二則到期，第一則露出來')
  clock.advance(2999); assert.equal(bar.current().key, 'a')
  clock.advance(1); assert.equal(bar.current(), null)
})

test('滑鼠停住／手指按著暫停倒數，放開從剩下的時間接著倒（不重新計時）', () => {
  const { bar, clock } = make()
  bar.show({ key: 'op', text: `${NAME}：已關閉`, priority: BAR_PRIORITY.progress, tone: 'ok' })
  clock.advance(3000)
  bar.hold(); bar.hold()
  clock.advance(60_000); assert.ok(bar.current(), '停住時不消失')
  assert.equal(clock.pending(), 0)
  bar.release(); bar.release()
  clock.advance(1999); assert.ok(bar.current(), '只剩 2 秒')
  clock.advance(1); assert.equal(bar.current(), null)
  // 停住的時候來了新訊息：也不倒數，放開才開始
  bar.hold()
  bar.show({ key: 'n', text: '新的', seconds: 5 }); clock.advance(30_000); assert.ok(bar.current())
  bar.release(); clock.advance(5000); assert.equal(bar.current(), null)
})

// ---------- 屬於哪位夥伴 ----------
test('屬於某位夥伴的訊息只在那位夥伴的對話顯示；換對話就清；沒有歸屬的不動', () => {
  const { bar } = make()
  bar.setFriend('M1/p_aaa')
  bar.show({ key: 'a', text: '已存到：十二月電費單.pdf', friendId: 'M1/p_aaa', seconds: 0 })
  bar.show({ key: 'b', text: '別人的', friendId: 'M1/p_bbb', seconds: 0 })
  bar.show({ key: 'g', text: '大家都看得到', seconds: 0, priority: 10 })
  assert.deepEqual(bar.list().map(x => x.key), ['a', 'g'], '別位夥伴的不在這裡顯示')
  bar.setFriend('M1/p_bbb')
  assert.deepEqual(bar.list().map(x => x.key), ['g'], '離開那位夥伴的對話：他的訊息清掉，且不會在別位夥伴那邊冒出來')
  bar.setFriend('M1/p_aaa')
  assert.deepEqual(bar.list().map(x => x.key), ['g'], '回來也不復活（要顯示由來源重新呼叫）')
  bar.setFriend('M1/p_aaa'); bar.setFriend('')
  assert.ok(bar.list().length <= 1)
})

// ---------- 手機關掉用量列 ----------
test('關掉用量列時：成功類 5 秒仍消失；失敗與其他訊息不自己消失，留到蓋掉、撤回或離開這位夥伴的對話', () => {
  let usageOn = false
  const { bar, clock } = make({ usageOn: () => usageOn })
  bar.setFriend('M1/p_aaa')
  bar.show({ key: 'ok', text: `${NAME}：已關閉`, tone: 'ok', friendId: 'M1/p_aaa' })
  clock.advance(5000); assert.equal(bar.current(), null, '成功類照樣 5 秒消失，條收起')
  bar.show({ key: 'fail', text: '沒有成功：那台電腦上找不到這個視窗。', tone: 'fail', friendId: 'M1/p_aaa' })
  clock.advance(10 * 60_000); assert.equal(bar.current().key, 'fail', '失敗不自己消失')
  bar.show({ key: 'info', text: '對方不在你的夥伴名單裡，沒辦法直接開對話。', tone: 'plain', friendId: 'M1/p_aaa' })
  clock.advance(10 * 60_000); assert.equal(bar.current().key, 'info', '其他訊息也不自己消失')
  bar.show({ key: 'ok2', text: '已存到：十二月電費單.pdf', tone: 'ok', friendId: 'M1/p_aaa', priority: 99 })
  clock.advance(5000); assert.equal(bar.current().key, 'info', '成功類消失後露出下面那則，下一則蓋掉它之前一直在')
  bar.setFriend('M1/p_bbb')
  assert.equal(bar.current(), null, '離開這位夥伴的對話才清')
  assert.equal(clock.pending(), 0)
  // 開關改成有額度列可以回：不消失的訊息補上倒數
  bar.setFriend('M1/p_aaa')
  bar.show({ key: 'w', text: '連線不穩', tone: 'warn', friendId: 'M1/p_aaa' })
  clock.advance(60_000); assert.ok(bar.current())
  usageOn = true; bar.refresh()
  clock.advance(5000); assert.equal(bar.current(), null, '有額度列可回了，照 5 秒回去')
})

// ---------- 留記錄 ----------
test('留記錄：失敗與一行放不下的長訊息留；短暫的成功、進行中、等待不留；record:false 一律不留', () => {
  assert.equal(BAR_LONG_CHARS, 30)
  const long = '麥克風沒有授權。請到 Windows「設定」開啟麥克風權限，再按一次麥克風。'
  assert.ok(isLongText(long)); assert.equal(isLongText('一二三四五六七八九十'.repeat(3)), false, '剛好 30 字放得下'); assert.equal(isLongText('一二三四五六七八九十'.repeat(3) + '一'), true, '31 字就會被截')
  assert.equal(wantsRecord({ tone: 'fail', text: '沒傳出去' }), true, '失敗')
  assert.equal(wantsRecord({ tone: 'plain', text: long }), true, '長訊息')
  assert.equal(wantsRecord({ tone: 'ok', text: '已關閉' }), false, '短暫的成功不留')
  assert.equal(wantsRecord({ tone: 'working', text: '正在關閉視窗…' }), false)
  assert.equal(wantsRecord({ tone: 'plain', text: '✎ 已送出，等對方回信…' }), false)
  assert.equal(wantsRecord({ tone: 'fail', text: long, record: false }), false, '呼叫端說不留就不留')
  assert.equal(wantsRecord({ tone: 'ok', text: '交接完成', record: true }), true, '呼叫端說要留（交接成功）')
  assert.equal(wantsRecord({ tone: 'plain', text: long, record: false }), false, '長訊息也可以明說不留（跳轉類、遠端打字）')
  const { bar, records } = make()
  bar.setFriend('M1/p_aaa')
  bar.show({ key: 'photo', text: '這張照片超過 5 MB，沒有送出。', tone: 'fail', friendId: 'M1/p_aaa', priority: BAR_PRIORITY.failure })
  bar.show({ key: 'jump', text: '找不到原訊息。', friendId: 'M1/p_aaa' })
  bar.show({ key: 'voice', text: long, tone: 'warn', friendId: 'M1/p_aaa', priority: BAR_PRIORITY.voice, seconds: 0 })
  bar.show({ key: 'typing', text: `${NAME}：這次打字的字數到上限了，這段沒有送出，請結束後再開一次`, tone: 'danger', record: false, seconds: 0, priority: BAR_PRIORITY.remoteTyping })   // 打字送不出去的紅字（Rust 端的白話，view_input.rs 的 TOO_MUCH）前面加夥伴名，超過 30 字，呼叫端說不留
  assert.deepEqual(records.map(r => r.text), ['這張照片超過 5 MB，沒有送出。', long])
  assert.deepEqual(records[0], { friendId: 'M1/p_aaa', text: '這張照片超過 5 MB，沒有送出。', tone: 'fail', key: 'photo' })
})

test('跳轉類長提示不留記錄：長按編號的「開啟 GitHub 倉庫#編號」超過 30 字，呼叫端說 record:false 就不寫進對話；不說才會留', () => {
  const tip = '開啟 GitHub GsEnergy/GsStack#1234'   // repo 名一長就超過一行的字數門檻（31 字）
  assert.equal([...tip].length, 31); assert.equal(isLongText(tip), true)
  const { bar, records } = make()
  bar.show({ key: 'jump', text: tip, friendId: 'M1/p_aaa', record: false })
  assert.deepEqual(records, [], '跳轉類一律不留記錄')
  bar.show({ key: 'jump', text: tip, friendId: 'M1/p_aaa' })
  assert.equal(records.length, 1, '沒說不留的長提示照規則會留（所以跳轉的呼叫端要帶 record:false）')
})

// ---------- 固定頭尾（一行放不下時只截中間） ----------
test('固定頭尾：barTextParts 把整句拆成頭、中間、尾；頭尾對不上整句就整句當中間（不憑空出字）', () => {
  // 固定尾取自別台連線的真句子（「名字 」＋「正在遠端操控」）；固定頭目前沒有來源在用（遠端打字那一句 #2762 拿掉了），函式仍支援，這裡用假想的「前綴・」測
  const head = '前綴・', tail = '正在遠端操控'
  const text = `${head}30家用 ${tail}`
  assert.deepEqual(barTextParts(text, head, tail), { head, mid: '30家用 ', tail })
  assert.deepEqual(barTextParts('等那台電腦回應……・1 分鐘後結束', '', '・1 分鐘後結束'), { head: '', mid: '等那台電腦回應……', tail: '・1 分鐘後結束' }, '只有尾巴也行（等待中快到期）')
  assert.deepEqual(barTextParts('一般訊息', undefined, undefined), { head: '', mid: '一般訊息', tail: '' }, '沒給頭尾＝整句是中間')
  assert.deepEqual(barTextParts(text, '別的開頭', tail), { head: '', mid: text, tail: '' }, '頭對不上')
  assert.deepEqual(barTextParts(text, head, '別的結尾'), { head: '', mid: text, tail: '' }, '尾對不上')
  assert.deepEqual(barTextParts('短', head, tail), { head: '', mid: '短', tail: '' }, '頭尾加起來比整句長')
  assert.deepEqual(barTextParts(head + tail, head, tail), { head, mid: '', tail }, '中間是空的也行')
})

test('固定頭尾：show 帶 head、tail 時 current() 回三段，title 與 text 仍是整句；記錄用整句、console 不記整句（#2811）；沒給時 head、tail 是空字串', () => {
  const { bar, logs, records } = make()
  const head = '前綴・', tail = '正在遠端操控', who = '辦公室三樓會議室旁邊那台很久沒重開的舊電腦 '   // 尾巴與名字取自別台連線；頭是假想的
  const text = `${head}${who}${tail}`
  bar.show({ key: 'viewed', text, head, tail, tone: 'danger', priority: BAR_PRIORITY.beingViewed, seconds: 0, record: false })
  const c = bar.current()
  assert.equal(c.head, head); assert.equal(c.tail, tail); assert.equal(c.mid, who)
  assert.equal(c.text, text); assert.equal(c.title, text, '完整字電腦放 tooltip')
  assert.equal(c.head + c.mid + c.tail, text, '三段接起來就是整句')
  assert.ok(!logs.some(l => l.includes(who.trim())), `別台電腦的名字不能進 console：${JSON.stringify(logs)}`)
  assert.deepEqual(records, [])
  bar.show({ key: 'jump', text: '找不到原訊息，可能在更早的紀錄。' })
  const p = bar.current()
  assert.equal(p.key, 'viewed', '別台連線的紅字優先，不被一般訊息蓋掉')
  bar.withdraw('viewed')
  const plain = bar.current()
  assert.deepEqual([plain.head, plain.mid, plain.tail], ['', '找不到原訊息，可能在更早的紀錄。', ''])
})

test('固定頭尾對不上整句：整句照畫、不拆，並寫進 console 提醒呼叫端', () => {
  const { bar, logs } = make()
  bar.show({ key: 'x', text: '30家用 正在遠端操控', head: '別的開頭', tail: '別的結尾', seconds: 0 })
  const c = bar.current()
  assert.deepEqual([c.head, c.mid, c.tail], ['', '30家用 正在遠端操控', ''])
  assert.ok(logs.some(l => l.includes('固定頭尾')))
})

test('沒有識別鍵的訊息不上條（寫進 console 提醒呼叫端），但失敗照樣留記錄', () => {
  const { bar, logs, records } = make()
  assert.equal(bar.show({ text: '沒有 key 的失敗', tone: 'fail' }), true)
  assert.equal(bar.current(), null)
  assert.ok(logs.some(l => l.includes('識別鍵')))
  assert.equal(records.length, 1)
})

test('barRecordEntry：k:sys 的列，欄位照給的放；undefined 不放；震動的欄位與畫面完全不變', () => {
  assert.deepEqual(barRecordEntry({ text: '沒有傳出去：網路不通', t: 5 }), { k: 'sys', text: '沒有傳出去：網路不通', t: 5 })
  assert.deepEqual(barRecordEntry({ text: '你已傳送震動。', t: 9, nudge: true, mine: true, rid: 'r1' }), { k: 'sys', nudge: true, mine: true, rid: 'r1', text: '你已傳送震動。', t: 9 })
  assert.deepEqual(barRecordEntry({ text: `${NAME} 傳送了一個震動。`, t: 9, nudge: true, rid: undefined }), { k: 'sys', nudge: true, text: `${NAME} 傳送了一個震動。`, t: 9 })
  assert.equal(Object.hasOwn(barRecordEntry({ text: 'x', t: 1, rid: undefined }), 'rid'), false)
  assert.equal(barRecordEntry({ text: 'x', t: 1 }).nudge, undefined, '一般記錄不是震動，不會被 read-sync 當成未讀')
})

// ---------- 畫什麼 ----------
test('這一條只有兩種內容：有訊息畫訊息，沒有就畫額度列；額度列也沒有時手機整條不佔位', () => {
  const { bar } = make()
  assert.deepEqual(barView({ message: bar.current(), usageShown: true, usageOn: true }), { kind: 'usage', classes: ['usage-strip'] })
  bar.show({ key: 'a', text: `${NAME}：已關閉`, tone: 'ok' })
  assert.deepEqual(barView({ message: bar.current(), usageShown: true }), { kind: 'message', classes: ['typing-op', 'is-done'] })
  assert.deepEqual(barView({ message: null, usageShown: false, usageOn: false }), { kind: 'off', classes: ['usage-strip-off'] })
  assert.deepEqual(barView({ message: null, usageShown: false, usageOn: true }), { kind: 'empty', classes: [] }, '群組與通知對話沒有額度列，留一條空的')
  assert.deepEqual(barView(), { kind: 'empty', classes: [] })
})

test('樣式只用現有的 class（不新增顏色與元件）；不認得的樣式當一般訊息並說一聲', () => {
  const css = new Set(Object.values(BAR_TONES).flat())
  assert.deepEqual([...css].sort(), ['is-done', 'is-failed', 'is-working', 'typing-ask', 'typing-danger', 'typing-info', 'typing-op', 'typing-remote', 'typing-warn'])
  const { bar, logs } = make()
  bar.show({ key: 'a', text: '怪樣式', tone: 'neon', seconds: 0 })
  assert.equal(bar.current().tone, 'plain'); assert.deepEqual(bar.current().classes, [])
  assert.ok(logs.some(l => l.includes('樣式')))
  assert.throws(() => { BAR_TONES.fail.push('x') }, TypeError, '樣式表是凍結的')
})

// ---------- 訂閱與預設計時器 ----------
test('訂閱：每次變動通知一次；退訂後不再通知；訂閱者出錯不影響別人；dispose 清乾淨', () => {
  const { bar, clock } = make()
  let n = 0
  const off = bar.subscribe(() => { n++ })
  bar.subscribe(() => { throw new Error('壞掉的訂閱者') })
  bar.show({ key: 'a', text: '第一則', seconds: 1 }); assert.equal(n, 1)
  bar.withdraw('a'); assert.equal(n, 2)
  bar.show({ key: 'b', text: '第二則', seconds: 1 }); clock.advance(1000); assert.equal(n, 4, '到期也通知畫面')
  off(); bar.show({ key: 'c', text: '第三則' }); assert.equal(n, 4)
  bar.dispose(); assert.equal(bar.current(), null); assert.equal(clock.pending(), 0)
})

test('沒傳秒數：成功與一般訊息 5 秒；失敗用結果提示的算法（toastDuration：6 秒起，依字數最多 12 秒）；呼叫端傳了就照呼叫端的', () => {
  const { bar, clock } = make()
  bar.show({ key: 'ok', text: '已存到：十二月電費單.pdf', tone: 'ok' })
  clock.advance(BAR_SECONDS_DEFAULT * 1000 - 1); assert.ok(bar.current()); clock.advance(1); assert.equal(bar.current(), null, '成功 5 秒')
  bar.show({ key: 'f', text: '這張照片超過 5 MB，沒有送出。', tone: 'fail' })
  clock.advance(5999); assert.ok(bar.current(), '失敗不到 6 秒還在'); clock.advance(1); assert.equal(bar.current(), null, '字短的失敗 6 秒')
  bar.show({ key: 'long', text: '沒有成功：' + '這是一段很長的原因說明，'.repeat(8), tone: 'fail' })
  clock.advance(11_999); assert.ok(bar.current(), '很長的失敗最多 12 秒'); clock.advance(1); assert.equal(bar.current(), null)
  bar.show({ key: 'f2', text: '沒有成功', tone: 'fail', seconds: 2 })
  clock.advance(2000); assert.equal(bar.current(), null, '呼叫端指定的秒數優先')
  bar.show({ key: 'f3', text: '沒有成功', tone: 'fail', seconds: 0 })
  clock.advance(10 * 60_000); assert.ok(bar.current(), '傳 0＝不自己消失')
})

test('預設的時鐘與計時器可以直接用（不能把 setTimeout 原樣放進預設值，WebView2 會丟 Illegal invocation）', async () => {
  const bar = createBarStatus({ log: () => {} })
  bar.show({ key: 'a', text: '真計時器', seconds: 0.02 })
  assert.ok(bar.current())
  await new Promise(r => { bar.subscribe(r) })   // 到期時函式會通知訂閱者，不用睡固定毫秒數等
  assert.equal(bar.current(), null)
  bar.dispose()
})
