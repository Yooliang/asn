import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const root = path.join(repo, 'app/src-tauri/src')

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
    const events = []
    for (const m of chunk.matchAll(/let (?:mut )?(\w+)(?::[^=\n]+)? = ([^;]*);/g)) events.push({ at: m.index, let: m })
    for (const m of chunk.matchAll(/\.(?:split|split_once|rsplit|rsplit_once|find|rfind|contains)\("((?:[^"\\]|\\.)*)"\)/g)) events.push({ at: m.index, call: m })
    events.sort((a, b) => a.at - b.at)
    for (const e of events) {
      if (e.let) {
        const [, name, expr] = e.let
        const readsSource = /(?:include_str!|read_to_string)\(/.test(expr) && expr.includes('.rs')
        const normalized = /replace\(|prod_source|module_source/.test(expr)
        if (!normalized && (readsSource || [...raw].some(v => new RegExp(`\\b${v}\\b`).test(expr)))) raw.add(name)
        if (normalized) raw.delete(name)
        continue
      }
      if (!unsafeArg(e.call[1])) continue
      const stmt = chunk.slice(Math.max(chunk.lastIndexOf(';', e.at), chunk.lastIndexOf('{', e.at)) + 1, e.at)
      if (/replace\(|prod_source|module_source/.test(stmt)) continue
      const from = [...raw].find(v => new RegExp(`\\b${v}\\b`).test(stmt))
      const direct = /(?:include_str!|read_to_string)\([^)]*\.rs/.test(stmt)
      if (from || direct) problems.push(`${from ?? '直接讀的原始碼'} 用含換行的片段「${e.call[1]}」切未正規化的原始碼`)
    }
  }
  return problems
}

test('#3082 讀原始碼的斷言不拿未正規化的原文切含換行的片段', () => {
  const problems = []
  for (const file of rustFiles(root)) {
    const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    for (const p of crlfUnsafeSlices(src)) problems.push(`${path.relative(repo, file)}：${p}`)
  }
  assert.deepEqual(problems, [])
})

test('#3082 守門自我測試：沒正規化會抓到，走出口或先換行不抓', () => {
  const bad = '#[test]\nfn t() { let src = include_str!("x.rs"); let b = src.split("\\n}\\n").next().unwrap(); }'
  assert.equal(crlfUnsafeSlices(bad).length, 1)
  const chained = '#[test]\nfn t() { let src_text = include_str!("../taskmgr.rs"); let c = src_text.split("pub(crate) fn collect(").nth(1).unwrap().split("\\n}\\n").next().unwrap(); }'
  assert.equal(crlfUnsafeSlices(chained).length, 1)
  const indexed = '#[test]\nfn t() { let src = include_str!("../../../headless.rs"); let after = &src[src.find("running.stop();").unwrap()..]; assert!(after[..after.find("\\n        code\\n").unwrap()].contains("orphans::wait_stopping(")); }'
  assert.equal(crlfUnsafeSlices(indexed).length, 1)
  const shadowed = '#[test]\nfn t() { let me = include_str!("perm_remote.rs"); let me = me.split("#[cfg(test)]\\nmod tests").next().unwrap(); }'
  assert.equal(crlfUnsafeSlices(shadowed).length, 1)
  const good = '#[test]\nfn t() { let src = crate::settings::src_scan::prod_source(include_str!("x.rs")); let b = src.split("\\n}\\n").next().unwrap(); }'
  assert.deepEqual(crlfUnsafeSlices(good), [])
  const replaced = '#[test]\nfn t() { let src = include_str!("x.rs").replace("\\r\\n", "\\n"); let b = src.split("\\n}\\n").next().unwrap(); }'
  assert.deepEqual(crlfUnsafeSlices(replaced), [])
  const safe = '#[test]\nfn t() { let src = include_str!("x.rs"); let b = src.split("\\n}").next().unwrap(); }'
  assert.deepEqual(crlfUnsafeSlices(safe), [])
  const rfindBad = '#[test]\nfn t() { let src = include_str!("x.rs"); let at = src.find("struct A ").unwrap(); let start = src[..at].rfind("\\n\\n").map(|i| i + 2).unwrap_or(0); }'
  assert.equal(crlfUnsafeSlices(rfindBad).length, 1)
  const rsplitBad = '#[test]\nfn t() { let src = include_str!("x.rs"); let tail = src.rsplit("\\n\\n").next().unwrap(); }'
  assert.equal(crlfUnsafeSlices(rsplitBad).length, 1)
  const rfindGood = '#[test]\nfn t() { let src = include_str!("x.rs").replace("\\r\\n", "\\n"); let at = src.find("struct A ").unwrap(); let start = src[..at].rfind("\\n\\n").map(|i| i + 2).unwrap_or(0); }'
  assert.deepEqual(crlfUnsafeSlices(rfindGood), [])
})
