import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { docVisible } from '../../ui/lib/core/report-bus.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

// ---- 守門 ----
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const rel = f => path.relative(UI, f).split(path.sep).join('/')

test('守門：ui/ 底下除 tauri.mjs（與事件名唯一來源 rust-events.mjs）外沒有 report_send／report_get／relay-report 字串', () => {
  const bad = walk(UI).filter(f => /\.(m?js|html)$/.test(f) && !['lib/core/tauri.mjs', 'lib/core/rust-events.mjs'].includes(rel(f)))   // #2038：事件表登記所有 Rust 事件名
    .filter(f => /report_send|report_get|relay-report/.test(fs.readFileSync(f, 'utf8'))).map(rel)
  assert.deepEqual(bad, [])
  const ex = fs.readFileSync(path.join(UI, 'lib/core/tauri.mjs'), 'utf8')
  for (const c of ["'report_send'", "'report_get'", "'relay-report-bell'"]) assert.ok(ex.includes(c), c)
})

test('#2161 沒人用的回報匯流排訂閱已刪除：report-bus.mjs 只匯出 docVisible', async () => {
  assert.deepEqual(Object.keys(await import('../../ui/lib/core/report-bus.mjs')), ['docVisible'])
})

test('守門：reportSend 只透過 tauri.mjs 的 reportApi.send', async () => {
  const s = fs.readFileSync(path.join(UI, 'lib/core/report-send.mjs'), 'utf8')
  assert.deepEqual([...s.matchAll(/^import .* from '(.+)'/gm)].map(m => m[1]), ['./tauri.mjs'])
})

test('reportApi／onReport：指令名與參數形狀、門鈴取消', async () => {
  const calls = []; let handler = null, unlistened = 0
  const saved = globalThis.__TAURI__
  globalThis.__TAURI__ = {
    core: { invoke: async (c, a) => { calls.push([c, a]); return { ok: true, reports: [] } } },
    event: { listen: async (evt, fn) => { assert.equal(evt, 'relay-report-bell'); handler = fn; return () => { unlistened++ } }, emit: async () => {} },
  }
  try {
    const m = await import(`../../ui/lib/core/tauri.mjs?t=report-${Date.now()}`)
    await m.reportApi.send('k', { a: 1 }); await m.reportApi.get('k', ['n1'])
    assert.deepEqual(calls, [['report_send', { kind: 'k', data: { a: 1 } }], ['report_get', { kind: 'k', nodes: ['n1'] }]])
    const got = []; const off = m.onReport(p => got.push(p)); await flush()
    handler({ payload: { kind: 'k', node: 'n1' } }); assert.deepEqual(got, [{ kind: 'k', node: 'n1' }])
    off(); assert.equal(unlistened, 1)
    const early = m.onReport(() => {}); early(); await flush(); assert.equal(unlistened, 2, '還沒 listen 完就取消也會收掉')
  } finally { globalThis.__TAURI__ = saved }
})

test('invoke 出口：[report:代號] 拆成 err.code、message 只留白話句；log 留原文；沒有代號的不加 code', async () => {
  const saved = globalThis.__TAURI__
  let msg = ''
  globalThis.__TAURI__ = { core: { invoke: async () => { throw msg } }, event: { listen: async () => () => {}, emit: async () => {} } }
  const logs = []; const w = console.warn; console.warn = (...a) => logs.push(a.join(' '))
  try {
    const m = await import(`../../ui/lib/core/tauri.mjs?t=code-${Date.now()}`)
    for (const c of ['unknown_kind', 'bad_request', 'rate', 'network', 'server', 'not_ready']) {
      msg = `[report:${c}] 白話句 ${c}`; const e = await m.reportApi.get('k', ['n']).catch(x => x)
      assert.equal(e.code, `report:${c}`); assert.equal(e.message, `白話句 ${c}`)
    }
    msg = '[settings:x_y] 設定句'; const s2 = await m.reportApi.send('k', {}).catch(x => x)
    assert.equal(s2.code, 'settings:x_y'); assert.equal(s2.message, '設定句')
    msg = '沒有代號的句子'; const e3 = await m.reportApi.get('k', ['n']).catch(x => x)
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
