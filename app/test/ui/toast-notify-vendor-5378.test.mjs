import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const SPEC = /(?:from|import)\s*(?:\/\*[\s\S]*?\*\/\s*)?\(?\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]([^'"]+)['"]/g

function reachable(entry) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(SPEC)) {
      if (!m[1].startsWith('.')) continue
      queue.push(path.resolve(path.dirname(file), m[1]))
    }
  }
  return [...seen]
}

test('#5378 通知出口不拖入頭像與 vendor：沒跑 prep 的彙總工作也要 import 得起來', () => {
  const entry = path.join(UI, 'lib/notice/toast-notify.mjs')
  const files = reachable(entry)
  assert.ok(files.length > 1, 'import 圖要真的走出去，掃不到東西不算過')
  for (const f of files) {
    assert.doesNotMatch(path.relative(UI, f), /avatar|dicebear|(^|\/)vendor\//, `${path.relative(UI, f)} 被通知出口拖入，沒跑 prep 的彙總工作會紅`)
  }
  const src = fs.readFileSync(entry, 'utf8')
  assert.doesNotMatch(src, /import\s*(?:\/\*[\s\S]*?\*\/\s*)?\(/, '通知出口不准動態 import，字串拼湊也一樣')
})
