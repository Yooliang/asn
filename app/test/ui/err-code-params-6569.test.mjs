import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codedCalls } from '../helpers/coded-calls.mjs'
import { splitCode, stripCode } from '../../ui/lib/notice/err-head.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { onboardErrorText, plainMessage } from '../../ui/lib/notice/plain-errors.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const V = JSON.parse(readFileSync(join(ROOT, 'shared/test-vectors/err-code.json'), 'utf8'))
const FALLBACK = '改說這句'

const invokeWith = async run => {
  const saved = globalThis.__TAURI__
  const warn = console.warn
  const logs = []
  let msg = ''
  globalThis.__TAURI__ = { core: { invoke: async () => { throw msg } }, event: { listen: async () => () => {}, emit: async () => {} } }
  console.warn = (...a) => logs.push(a.join(' '))
  try {
    const m = await import(`../../ui/lib/core/tauri.mjs?t=6569-${Date.now()}`)
    await run(async input => { msg = input; return m.transport.list().then(() => null, e => e) }, logs)
  } finally { console.warn = warn; globalThis.__TAURI__ = saved }
}

test('#6569 共用案例：名稱不重複，三種情況都有，預期的代碼合乎案例檔自己寫的規則', () => {
  assert.equal(new Set(V.cases.map(c => c.name)).size, V.cases.length)
  assert.ok(V.cases.some(c => c.code && c.params) && V.cases.some(c => c.code && !c.params) && V.cases.some(c => !c.code))
  for (const c of V.cases) {
    if (c.code) assert.ok(c.code.length <= V.max && new RegExp(V.code).test(c.code), c.name)
    else assert.deepEqual([c.params, c.text], [null, c.input], c.name)
  }
  const lengths = V.cases.map(c => /^\[([^\]]*)\]/.exec(c.input)?.[1].length)
  assert.ok(lengths.includes(V.max) && lengths.includes(V.max + 1), '上限的兩側都要有案例')
})

test('#6569 invoke 出口照共用案例拆出 code、params 與白話句，log 留原文', async () => {
  await invokeWith(async (fail, logs) => {
    for (const c of V.cases) {
      const e = await fail(c.input)
      assert.ok(e instanceof Error, c.name)
      assert.equal(e.code, c.code ?? undefined, c.name)
      assert.deepEqual(e.params, c.params ?? undefined, c.name)
      assert.equal(e.message, c.text, c.name)
    }
    assert.ok(logs.some(l => l.includes('[launch:name_taken]{"name":"小明"}')), 'log 保留原文')
  })
})

test('#6569 沒經過出口的字串：stripCode、plainMessage、onboardErrorText 照同一份案例，不露出代碼與參數', () => {
  for (const c of V.cases) {
    const { code, params, text } = splitCode(c.input)
    assert.deepEqual([code ?? null, params ?? null, text], [c.code, c.params, c.text], c.name)
    assert.equal(stripCode(c.input), c.text, c.name)
    const known = c.code ? CATALOG[`err.${c.code.replace(':', '.')}`]?.['zh-Hant'] : ''
    assert.equal(plainMessage(c.input, FALLBACK), known || c.text.trim() || FALLBACK, c.name)
    assert.equal(plainMessage(new Error(c.input), FALLBACK), known || c.text.trim() || FALLBACK, c.name)
    assert.equal(onboardErrorText(new Error(c.input)), known || c.text, c.name)
  }
})

const PARSED_BY_OLD_UI = ['settings', 'report', 'rename', 'auth', 'stt', 'web']
const SENT = /["'`]\[([a-z][a-z0-9_]*):[a-z][a-z0-9_]*\](\{)?/g
const sentIn = text => [...text.matchAll(SENT)].map(m => ({ domain: m[1], params: !!m[2] }))
const madeIn = text => codedCalls(text).map(c => ({ domain: c.domain ?? '（讀不出來）', params: !c.literal || c.params.length > 0 }))
const notYet = s => s.params || !PARSED_BY_OLD_UI.includes(s.domain)
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (['vendor', 'node_modules', 'tests'].includes(x.name) ? [] : walk(join(d, x.name))) : [join(d, x.name)]))

test('#6569 含新解析的版本還沒發出去：程式只准送舊版拆得開的領域，也不准帶參數', () => {
  const sent = ['app/src-tauri/src', 'app/ui', 'supabase/functions'].flatMap(d => walk(join(ROOT, d)))
    .filter(f => /\.(rs|m?js|ts)$/.test(f) && !/tests?\.(rs|ts)$/.test(f))
    .flatMap(f => sentIn(readFileSync(f, 'utf8').replaceAll('\r\n', '\n').split('#[cfg(test)]\nmod ')[0]).concat(f.endsWith('.rs') ? madeIn(readFileSync(f, 'utf8')) : []).map(s => ({ ...s, file: relative(ROOT, f).replaceAll('\\', '/') })))
  for (const d of ['settings', 'rename', 'auth', 'stt']) assert.ok(sent.some(s => s.domain === d), `掃不到現有的 ${d}，掃描壞了`)
  assert.deepEqual(sent.filter(notYet), [], '舊版畫面會原樣露出方括號；先後順序見 docs/唯一出口.md「拆錯誤開頭的代碼與參數」那一列')
})

test('#6569 掃描認得兩種還不能送的寫法，現有的寫法放行', () => {
  assert.deepEqual(sentIn('format!("[launch:name_taken] x"); "[auth:signed_out]{}"').map(notYet), [true, true])
  assert.deepEqual(sentIn('"[auth:signed_out] x"; "[ASN 通知] x"').map(notYet), [false])
  assert.deepEqual(madeIn('coded("launch", "failed", &[]); coded("auth", "gone", &[("name", &n)]); coded(domain, name, &[]); coded("auth", "gone", &[])').map(notYet), [true, true, true, false], '經過共用出口 coded 產生的也算')
})
