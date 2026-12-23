import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERF_LINES_PER_MIN, PERF_SEVERE_MS, createPerfTrace } from '../../ui/lib/perf/perf-trace.mjs'

function rig(opts = {}) {
  const clock = { t: 1000 }
  const lines = []
  const frames = []
  let cb
  class Fake {
    static supportedEntryTypes = ['longtask']
    constructor(c) { cb = c }
    observe() {}
  }
  const trace = createPerfTrace({ now: () => clock.t, info: l => lines.push(l), raf: 'raf' in opts ? opts.raf : f => frames.push(f), micro: f => f(), warn: l => lines.push(l), observer: Fake, minuteMs: 60_000 })
  const paint = ms => { clock.t += ms; while (frames.length) frames.shift()() }
  const frame = () => frames.shift()?.()
  return { clock, lines, trace, paint, frame, frames, longTask: (duration, startTime = clock.t) => cb({ getEntries: () => [{ startTime, duration }] }) }
}

test('#6291 嚴重卡頓不被每分鐘上限丟掉，並帶當時頁面', () => {
  const t = rig()
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  for (let i = 0; i < PERF_LINES_PER_MIN + 5; i++) t.trace.step('慢', () => { t.clock.t += 60 })
  assert.equal(t.lines.length, PERF_LINES_PER_MIN)
  t.longTask(25_000)
  assert.equal(t.lines.at(-1), '[ASN] 效能 長任務 25000 毫秒（嚴重卡頓，當時：對話頁）')
})

test('#6291 剛好兩秒算嚴重卡頓，未滿兩秒照舊受上限', () => {
  const t = rig()
  t.trace.install({}, { context: () => '名單頁（對話分頁）' })
  t.lines.length = 0
  t.longTask(PERF_SEVERE_MS - 1)
  assert.equal(t.lines.at(-1), `[ASN] 效能 長任務 ${PERF_SEVERE_MS - 1} 毫秒`)
  t.longTask(PERF_SEVERE_MS)
  assert.equal(t.lines.at(-1), `[ASN] 效能 長任務 ${PERF_SEVERE_MS} 毫秒（嚴重卡頓，當時：名單頁（對話分頁））`)
})

test('#6291 頁面讀不到或丟錯時，嚴重卡頓照樣寫一行且不丟錯', () => {
  const t = rig()
  t.trace.install({}, { context: () => { throw new Error('讀不到頁面') } })
  t.lines.length = 0
  assert.doesNotThrow(() => t.longTask(3000))
  assert.ok(t.lines.some(l => l === '[ASN] 效能 長任務 3000 毫秒（嚴重卡頓）'))
})

test('#6291 頁面文字壓成一行並截短，不把整段內容寫進記錄', () => {
  const t = rig()
  t.trace.install({}, { context: () => `對話頁\n${'甲'.repeat(80)}` })
  t.lines.length = 0
  t.longTask(3000)
  assert.equal(t.lines.at(-1).includes('\n'), false)
  assert.ok(t.lines.at(-1).length < 80)
})

test('#6291 回前景白屏滿兩秒：不被每分鐘上限丟掉，帶當時頁面與其間慢步驟', () => {
  const t = rig()
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  for (let i = 0; i < PERF_LINES_PER_MIN + 5; i++) t.trace.step('慢', () => { t.clock.t += 60 })
  assert.equal(t.lines.length, PERF_LINES_PER_MIN)
  assert.equal(t.trace.foreground(), true)
  t.trace.step('補歷史（同步段）', () => { t.clock.t += 300 })
  t.paint(2200)
  assert.equal(t.lines.at(-1), '[ASN] 效能 回前景畫出 2500 毫秒；其間 補歷史（同步段） 300（嚴重卡頓，當時：對話頁）')
})

test('#6291 回前景很快畫出不寫行，滿 50 毫秒未滿兩秒照舊受上限', () => {
  const t = rig()
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  t.trace.foreground()
  t.paint(49)
  assert.deepEqual(t.lines, [])
  t.trace.foreground()
  t.paint(50)
  assert.deepEqual(t.lines, ['[ASN] 效能 回前景畫出 50 毫秒'])
  for (let i = 0; i < PERF_LINES_PER_MIN; i++) t.trace.step('慢', () => { t.clock.t += 60 })
  const before = t.lines.length
  t.trace.foreground()
  t.paint(500)
  assert.equal(t.lines.length, before, '未滿兩秒的回前景行受每分鐘上限')
})

test('#6291 回前景量測中又切走再回來：重新量，不記假的嚴重卡頓；未啟用不做事', () => {
  const t = rig()
  assert.equal(t.trace.foreground(), false)
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  assert.equal(t.trace.foreground(), true)
  t.clock.t += 300_000
  assert.equal(t.trace.foreground(), true)
  t.paint(100)
  assert.deepEqual(t.lines, ['[ASN] 效能 回前景畫出 100 毫秒'])
})

test('#6291 回前景要等兩個影格都跑完才寫行（量到畫出，不是畫出之前）', () => {
  const t = rig()
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  t.trace.foreground()
  t.clock.t += 2500
  t.frame()
  assert.deepEqual(t.lines, [])
  t.frame()
  assert.equal(t.lines.at(-1), '[ASN] 效能 回前景畫出 2500 毫秒（嚴重卡頓，當時：對話頁）')
})

test('#6291 影格功能丟錯或不存在時不丟錯，之後回前景還能量', () => {
  let calls = 0
  const frames = []
  const t = rig({ raf: f => { calls++; if (calls === 2) throw new Error('影格壞了'); frames.push(f) } })
  t.trace.install({}, { context: () => '對話頁' })
  t.lines.length = 0
  assert.doesNotThrow(() => { t.trace.foreground(); frames.shift()() })
  assert.equal(t.trace.foreground(), true)
  t.clock.t += 3000
  while (frames.length) frames.shift()()
  assert.ok(t.lines.some(l => l.includes('回前景畫出 3000 毫秒')))
  const bare = rig({ raf: null })
  bare.trace.install({}, { context: () => '對話頁' })
  assert.doesNotThrow(() => bare.trace.foreground())
})
