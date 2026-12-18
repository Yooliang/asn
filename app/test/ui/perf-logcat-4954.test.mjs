import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PERF_LINES_PER_MIN, createPerfTrace } from '../../ui/lib/perf/perf-trace.mjs'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'

const KT = fs.readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt', import.meta.url), 'utf8')

function rig(perfLog) {
  const clock = { t: 1000 }
  const infos = [], warns = []
  const trace = createPerfTrace({ now: () => clock.t, info: l => infos.push(l), warn: l => warns.push(l), raf: null, micro: f => f(), observer: null, minuteMs: 60_000 })
  trace.install({}, { perfLog })
  return { clock, infos, warns, trace }
}

test('#4954 外殼橋有 perfLog 才交出去，舊外殼沒有就是沒有', () => {
  const sent = []
  const withIt = androidBridge({ AsnAndroid: { vibrate() {}, perfLog: l => sent.push(l) } }, { log: () => {} })
  withIt.perfLog('[ASN] 效能 甲')
  assert.deepEqual(sent, ['[ASN] 效能 甲'])
  assert.equal(androidBridge({ AsnAndroid: { vibrate() {} } }, { log: () => {} }).perfLog, undefined)
})

test('#4954 量測行除了畫面記錄，也原樣送進手機系統記錄', () => {
  const sent = []
  const { clock, infos, trace } = rig(l => sent.push(l))
  trace.step('甲', () => { clock.t += 80 })
  assert.deepEqual(sent, infos)
  assert.ok(sent.some(l => l.includes('甲 80 毫秒')))
})

test('#4954 送進系統記錄也守每類每分鐘 20 行', () => {
  const sent = []
  const { clock, trace } = rig(l => sent.push(l))
  sent.length = 0
  for (let i = 0; i < PERF_LINES_PER_MIN + 15; i++) trace.step('甲', () => { clock.t += 80 })
  assert.equal(sent.filter(l => l.includes('甲 80 毫秒')).length, PERF_LINES_PER_MIN)
})

test('#4954 外殼寫入丟例外：白話警告只一次、畫面記錄照舊、不丟出來', () => {
  const { clock, infos, warns, trace } = rig(() => { throw new Error('Java exception was raised') })
  for (let i = 0; i < 5; i++) trace.step('甲', () => { clock.t += 80 })
  assert.equal(warns.length, 1)
  assert.match(warns[0], /寫進手機系統記錄失敗.*Java exception was raised/)
  assert.equal(infos.filter(l => l.includes('甲 80 毫秒')).length, 5)
})

test('#4954 沒有外殼出口（電腦、網頁）：照舊只寫畫面記錄，不出錯', () => {
  const { clock, infos, warns, trace } = rig(undefined)
  trace.step('甲', () => { clock.t += 80 })
  assert.ok(infos.some(l => l.includes('甲 80 毫秒')))
  assert.deepEqual(warns, [])
})

test('#4954 Kotlin 外殼（未編譯，只比對原文）：perfLog 對網頁開放、tag 是 AsnPerf、限 500 字', () => {
  assert.match(KT, /@JavascriptInterface\s+fun perfLog\(line: String\)\s*\{\s*Log\.i\("AsnPerf", line\.take\(500\)\)\s*\}/)
})
