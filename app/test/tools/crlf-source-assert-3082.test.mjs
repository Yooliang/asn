import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const repo = new URL('../../../', import.meta.url)
const root = new URL('app/src-tauri/src/', repo)

function rustFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return rustFiles(p)
    return e.name.endsWith('.rs') ? [p] : []
  })
}

function unsafeArg(arg) {
  return [...arg.matchAll(/\\n/g)].some(m => m.index > 0)
}

export function crlfUnsafeSlices(src) {
  const problems = []
  for (const chunk of src.split(/(?=#\[(?:tokio::)?test\])/)) {
    if (!chunk.startsWith('#[')) continue
    const raw = new Set()
    for (const m of chunk.matchAll(/let (?:mut )?(\w+)(?::[^=\n]+)? = ([^;]*);/g)) {
      const [, name, expr] = m
      const readsSource = /(?:include_str!|read_to_string)\(/.test(expr) && expr.includes('.rs')
      const normalized = /replace\(|prod_source|module_source/.test(expr)
      if (!normalized && (readsSource || [...raw].some(v => new RegExp(`\\b${v}\\b`).test(expr)))) raw.add(name)
      if (normalized) raw.delete(name)
    }
    for (const m of chunk.matchAll(/(\w+)(?:\[[^\]]*\])?\.(?:split|split_once|find|contains)\("((?:[^"\\]|\\.)*)"\)/g)) {
      if (raw.has(m[1]) && unsafeArg(m[2])) problems.push(`${m[1]} 用含換行的片段「${m[2]}」切未正規化的原始碼`)
    }
  }
  return problems
}

test('#3082 讀原始碼的斷言不拿未正規化的原文切含換行的片段', () => {
  const problems = []
  for (const file of rustFiles(root.pathname)) {
    const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    for (const p of crlfUnsafeSlices(src)) problems.push(`${path.relative(repo.pathname, file)}：${p}`)
  }
  assert.deepEqual(problems, [])
})

test('#3082 守門自我測試：沒正規化會抓到，走出口或先換行不抓', () => {
  const bad = '#[test]\nfn t() { let src = include_str!("x.rs"); let b = src.split("\\n}\\n").next().unwrap(); }'
  assert.equal(crlfUnsafeSlices(bad).length, 1)
  const good = '#[test]\nfn t() { let src = crate::settings::src_scan::prod_source(include_str!("x.rs")); let b = src.split("\\n}\\n").next().unwrap(); }'
  assert.deepEqual(crlfUnsafeSlices(good), [])
  const safe = '#[test]\nfn t() { let src = include_str!("x.rs"); let b = src.split("\\n}").next().unwrap(); }'
  assert.deepEqual(crlfUnsafeSlices(safe), [])
})
