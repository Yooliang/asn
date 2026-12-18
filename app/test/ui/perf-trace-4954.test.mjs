import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERF_LINES_PER_MIN, PERF_RING_MAX, PERF_SLOW_MS, createPerfTrace } from '../../ui/lib/perf/perf-trace.mjs'

function rig(extra = {}) {
  const clock = { t: 1000 }
  const lines = []
  const frames = []
  const env = {
    now: () => clock.t,
    info: l => lines.push(l),
    raf: f => frames.push(f),
    micro: f => f(),
    observer: null,
    minuteMs: 60_000,
    ...extra,
  }
  const trace = createPerfTrace(env)
  const runFrames = () => { while (frames.length) frames.shift()() }
  return { clock, lines, frames, trace, runFrames }
}

test('#4954 還沒啟用時只照原樣執行，不記任何東西', () => {
  const { trace, lines } = rig()
  assert.equal(trace.step('甲', () => 7), 7)
  assert.equal(trace.switchSpan('滑動換頁', () => 'x'), 'x')
  assert.deepEqual(trace.entries(), [])
  assert.deepEqual(lines, [])
})

test('#4954 step 回傳原本的值、原樣丟出錯誤，並記下耗時', () => {
  const { trace, clock } = rig()
  trace.install()
  assert.equal(trace.step('乙', () => { clock.t += 12; return { v: 1 } }).v, 1)
  const boom = new Error('原本的錯')
  assert.throws(() => trace.step('丙', () => { clock.t += 3; throw boom }), e => e === boom)
  assert.deepEqual(trace.entries().map(e => [e.name, e.ms]), [['乙', 12], ['丙', 3]])
})

test('#4954 timed 保留參數與回傳值', () => {
  const { trace } = rig()
  trace.install()
  assert.equal(trace.timed('加', (a, b) => a + b)(2, 3), 5)
})

test('#4954 環形緩衝最多留 200 筆，留最新的', () => {
  const { trace } = rig()
  trace.install()
  for (let i = 0; i < PERF_RING_MAX * 2 + 5; i++) trace.step(`第${i}`, () => i)
  const got = trace.entries()
  assert.equal(got.length, PERF_RING_MAX)
  assert.equal(got.at(-1).name, `第${PERF_RING_MAX * 2 + 4}`)
})

test('#4954 只有達到 50 毫秒的才寫成一行，且只有步驟名與毫秒', () => {
  const { trace, clock, lines } = rig()
  trace.install()
  lines.length = 0
  trace.step('快', () => { clock.t += PERF_SLOW_MS - 1 })
  assert.deepEqual(lines, [])
  trace.step('慢', () => { clock.t += PERF_SLOW_MS })
  assert.deepEqual(lines, ['[ASN] 效能 慢 50 毫秒'])
})

test('#4954 一分鐘最多寫 20 行，過了一分鐘補一行略過幾行', () => {
  const t = rig()
  t.trace.install()
  t.lines.length = 0
  for (let i = 0; i < 50; i++) t.trace.step('慢', () => { t.clock.t += 60 })
  assert.equal(t.lines.length, PERF_LINES_PER_MIN)
  t.clock.t += 61_000
  t.trace.step('慢', () => { t.clock.t += 60 })
  assert.match(t.lines.at(-2), /上一分鐘有 30 行因為太多沒寫出來/)
  assert.match(t.lines.at(-1), /慢 60 毫秒/)
})

test('#4954 滑動換頁：記同步、資料更新、兩個影格，並列出其間最花時間的步驟', () => {
  const { trace, clock, lines, runFrames } = rig()
  trace.install()
  lines.length = 0
  let key = 'partners'
  trace.switchSpan('滑動換頁', () => {
    trace.step('標已讀', () => { clock.t += 4 })
    trace.step('換整份夥伴名單', () => { clock.t += 30 })
    key = 'chats'
    clock.t += 6
  }, () => key)
  clock.t += 100
  assert.deepEqual(lines, [])
  runFrames()
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^\[ASN\] 效能 滑動換頁 夥伴→對話 共 140 毫秒（同步 40、資料更新 0、第一影格 100、畫上去 0）；其間 換整份夥伴名單 30、標已讀 4$/)
})

test('#4954 換頁裡面再換頁只算最外層一次；沒有影格功能時馬上結算', () => {
  const { trace, lines } = rig({ raf: null })
  trace.install()
  lines.length = 0
  trace.switchSpan('滑動換頁', () => trace.switchSpan('點選換頁', () => 1, () => 'settings'), () => 'settings')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^\[ASN\] 效能 滑動換頁 設定→設定 共 0 毫秒/)
})

test('#4954 換頁函式丟錯時照樣丟出去，也照樣結算', () => {
  const { trace, lines, runFrames } = rig()
  trace.install()
  lines.length = 0
  assert.throws(() => trace.switchSpan('點選換頁', () => { throw new Error('壞') }, () => 'notice'), /壞/)
  runFrames()
  assert.equal(lines.length, 1)
})

test('#4954 記錄自己出錯只寫一行、不影響原本的結果', () => {
  let calls = 0
  const { trace, clock, lines } = rig({ info: l => { calls++; if (calls === 2) throw new Error('寫不出去'); lines.push(l) } })
  trace.install()
  assert.equal(trace.step('慢', () => { clock.t += 80; return 'ok' }), 'ok')
  assert.equal(trace.step('慢', () => { clock.t += 80; return 'ok2' }), 'ok2')
  assert.equal(lines.filter(l => l.includes('記錄功能自己出錯')).length, 1)
  assert.equal(trace.entries().length, 2)
})

test('#4954 沒有 PerformanceObserver 時不丟錯，只寫一行說明', () => {
  const { trace, lines } = rig({ observer: null })
  assert.doesNotThrow(() => trace.install())
  assert.equal(lines.filter(l => l.includes('沒有長任務記錄功能')).length, 1)
})

test('#4954 瀏覽器不支援的事件種類略過，支援的才監看', () => {
  const seen = []
  class Fake {
    static supportedEntryTypes = ['longtask']
    constructor(cb) { this.cb = cb; Fake.last = this }
    observe(o) { seen.push(o.type) }
  }
  const { trace, lines } = rig({ observer: Fake })
  trace.install()
  assert.deepEqual(seen, ['longtask'])
  assert.ok(lines.some(l => l.includes('不支援長影格記錄')))
})

test('#4954 長任務與長影格進緩衝，寫成一行，腳本只留檔名、不帶路徑與網址參數', () => {
  const made = {}
  class Fake {
    static supportedEntryTypes = ['longtask', 'long-animation-frame']
    constructor(cb) { this.cb = cb }
    observe(o) { made[o.type] = this }
  }
  const { trace, lines, clock } = rig({ observer: Fake })
  trace.install()
  lines.length = 0
  clock.t = 5000
  made.longtask.cb({ getEntries: () => [{ startTime: 5000, duration: 410, attribution: [{ containerType: 'window' }] }] })
  made['long-animation-frame'].cb({ getEntries: () => [{ startTime: 5000, duration: 430, scripts: [{ invoker: 'DIV.ontouchend', sourceFunctionName: 'end', sourceURL: 'https://x.invalid/home/人名/lib/roster/narrow-swipe.mjs?token=abc#h' }] }] })
  assert.equal(lines.length, 2)
  assert.equal(lines[0], '[ASN] 效能 長任務 410 毫秒')
  assert.equal(lines[1], '[ASN] 效能 長影格 430 毫秒（腳本 DIV.ontouchend end narrow-swipe.mjs）')
  assert.deepEqual(trace.entries().map(e => e.name), ['長任務', '長影格'])
})

test('#4954 長影格的觸發來源帶圖片網址（data 網址）時，記錄不含圖片內容與網址參數', () => {
  const made = {}
  class Fake {
    static supportedEntryTypes = ['long-animation-frame']
    constructor(cb) { this.cb = cb }
    observe(o) { made[o.type] = this }
  }
  const { trace, lines, clock } = rig({ observer: Fake })
  trace.install()
  lines.length = 0
  clock.t = 5000
  const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT'
  made['long-animation-frame'].cb({ getEntries: () => [{ startTime: 5000, duration: 430, scripts: [{ invoker: `IMG[src="${photo}"].onload`, sourceFunctionName: 'show', sourceURL: 'https://x.invalid/lib/chat/viewer.mjs' }, { invoker: 'https://x.invalid/a/b.js?token=abc#h', sourceFunctionName: '', sourceURL: '' }] }] })
  assert.equal(lines.length, 1)
  assert.equal(lines[0], '[ASN] 效能 長影格 430 毫秒（腳本 IMG.onload show viewer.mjs；b.js）')
  assert.equal(lines[0].includes('base64'), false)
  assert.equal(lines[0].includes('token'), false)
})

test('#4954 長任務落在放手後幾秒內時，行尾註明放手後多久', () => {
  let cb
  class Fake { static supportedEntryTypes = ['longtask']; constructor(c) { cb = c } observe() {} }
  const { trace, lines, clock, runFrames } = rig({ observer: Fake })
  trace.install()
  trace.switchSpan('滑動換頁', () => { clock.t += 1 }, () => 'partners')
  runFrames()
  lines.length = 0
  cb({ getEntries: () => [{ startTime: 1100, duration: 300 }] })
  assert.equal(lines[0], '[ASN] 效能 長任務 300 毫秒（放手後 100 毫秒起）')
})

test('#4954 真的計時：預設環境量得到忙等的時間，沒有影格功能也不壞', () => {
  const trace = createPerfTrace({ info: () => {} })
  trace.install()
  const t0 = performance.now()
  assert.equal(trace.step('忙等', () => { while (performance.now() - t0 < 60); return 'done' }), 'done')
  const e = trace.entries().at(-1)
  assert.equal(e.name, '忙等')
  assert.ok(e.ms >= 59 && e.ms < 500, `量到 ${e.ms}`)
})

test('#4954 install 把核心的方法換成量時間的版本：回傳值、this、參數都不變，沒 install 的原封不動', () => {
  class Core {
    #n = 5
    markRead(id, extra) { return `${id}-${extra}-${this.#n}` }
    trimOlder() { throw new Error('原本的錯') }
    snapshot() { return { n: this.#n } }
  }
  const quiet = new Core()
  const before = quiet.markRead
  const { trace } = rig()
  assert.equal(quiet.markRead, before)
  const core = new Core()
  const orig = core.markRead
  const { trace: on, clock } = rig()
  on.install({ core })
  assert.notEqual(core.markRead, orig)
  assert.equal(core.markRead('a', 'b'), 'a-b-5')
  assert.deepEqual(core.snapshot(), { n: 5 })
  assert.throws(() => core.trimOlder(), /原本的錯/)
  assert.deepEqual(on.entries().map(e => e.name), ['標已讀', '整理名單快照', '裁掉舊訊息'])
  assert.equal(trace.isOn(), false)
  assert.ok(clock)
})

test('#4954 要量的方法不存在或凍結了，只寫一行說明，不丟錯', () => {
  const { trace, lines } = rig()
  trace.install({ core: Object.freeze({ markRead() {} }) })
  assert.ok(lines.some(l => l.includes('找不到要量的步驟：core.trimOlder')))
  assert.ok(lines.some(l => l.includes('步驟「標已讀」掛不上')))
})
