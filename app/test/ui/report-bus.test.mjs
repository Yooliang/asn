import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { docVisible } from '../../ui/lib/core/report-bus.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))

// ---- 守門 ----
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const rel = f => path.relative(UI, f).split(path.sep).join('/')

test('#2161 第 12 項守門：ui/ 底下沒有 report_send／report_get／relay-report 字串，也沒有 reportApi／onReport／report-send', () => {
  const bad = walk(UI).filter(f => /\.(m?js|html)$/.test(f)).filter(f => /(?<![a-z_])report_send|(?<![a-z_])report_get|relay-report|reportApi|onReport|reportSend|report-send/.test(fs.readFileSync(f, 'utf8'))).map(rel)
  assert.deepEqual(bad, [])
  assert.ok(!fs.existsSync(path.join(UI, 'lib/core/report-send.mjs')))
})

test('#2161 沒人用的回報匯流排訂閱已刪除：report-bus.mjs 只匯出 docVisible', async () => {
  assert.deepEqual(Object.keys(await import('../../ui/lib/core/report-bus.mjs')), ['docVisible'])
})

test('invoke 出口：任何領域的 [領域:名稱] 都拆成 err.code、message 只留白話句；log 留原文；沒有代號的不加 code', async () => {
  const saved = globalThis.__TAURI__
  let msg = ''
  globalThis.__TAURI__ = { core: { invoke: async () => { throw msg } }, event: { listen: async () => () => {}, emit: async () => {} } }
  const logs = []; const w = console.warn; console.warn = (...a) => logs.push(a.join(' '))
  try {
    const m = await import(`../../ui/lib/core/tauri.mjs?t=code-${Date.now()}`)
    for (const c of ['report:unknown_kind', 'launch:name_taken', 'cloud_room:full', 'bridge2:offline', 'quota:rate', 'a:b']) {
      msg = `[${c}] 白話句 ${c}`; const e = await m.transport.list().catch(x => x)
      assert.equal(e.code, c); assert.equal(e.message, `白話句 ${c}`)
    }
    msg = '[settings:x_y] 設定句'; const s2 = await m.transport.list().catch(x => x)
    assert.equal(s2.code, 'settings:x_y'); assert.equal(s2.message, '設定句')
    msg = '沒有代號的句子'; const e3 = await m.transport.list().catch(x => x)
    assert.equal(e3.code, undefined); assert.equal(e3.message, '沒有代號的句子')
    assert.ok(logs.some(l => l.includes('[report:unknown_kind]')), 'log 保留原文')
  } finally { console.warn = w; globalThis.__TAURI__ = saved }
})

// 前景判斷的預設值（#2785：report-bus 與 report-reload 共用這一份）。測試用 globalThis.document 暫時替身，測完原樣還原
test('docVisible：沒有 document 當在前景；有 document 時看 visibilityState，visible 才是前景', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const setDoc = d => Object.defineProperty(globalThis, 'document', { value: d, configurable: true, writable: true })
  try {
    delete globalThis.document
    assert.equal(docVisible(), true, '沒有 document（node、測試）一直當在前景')
    setDoc({ visibilityState: 'visible' })
    assert.equal(docVisible(), true, 'visible＝前景')
    setDoc({ visibilityState: 'hidden' })
    assert.equal(docVisible(), false, 'hidden＝背景，不排程重讀')
    setDoc({ visibilityState: 'prerender' })
    assert.equal(docVisible(), false, '只有 visible 才算前景')
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', had); else delete globalThis.document
  }
})
