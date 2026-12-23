import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERF_LINES_PER_MIN, PERF_SEVERE_MS, createPerfTrace } from '../../ui/lib/perf/perf-trace.mjs'

function rig() {
  const clock = { t: 1000 }
  const lines = []
  let cb
  class Fake {
    static supportedEntryTypes = ['longtask']
    constructor(c) { cb = c }
    observe() {}
  }
  const trace = createPerfTrace({ now: () => clock.t, info: l => lines.push(l), raf: null, micro: f => f(), observer: Fake, minuteMs: 60_000 })
  return { clock, lines, trace, longTask: (duration, startTime = clock.t) => cb({ getEntries: () => [{ startTime, duration }] }) }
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
