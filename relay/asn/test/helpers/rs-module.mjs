// 一支 Rust 檔拆成「本檔＋同名資料夾裡的子模組檔」之後，掃原始碼找字的測試改讀這個：
// 回本檔與子模組檔（不含 `#[cfg(test)] mod x;` 宣告的測試檔）接起來的原文，本檔在前、子檔照路徑排。
import fs from 'node:fs'
import path from 'node:path'

const clean = text => text.replace(/\r\n/g, '\n')

function testNames(text) {
  const names = new Set()
  for (const m of text.matchAll(/#\[cfg\(test\)\]\s*\n\s*(?:pub(?:\([a-z]+\))? )?mod ([a-z_0-9]+);/g)) names.add(m[1])
  return names
}

function walk(dir, skipDirs, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!skipDirs.has(e.name)) walk(full, skipDirs, out)
    } else if (e.name.endsWith('.rs')) out.push(full)
  }
}

/** file＝foo.rs 的絕對路徑 */
export function readModule(file) {
  const text = clean(fs.readFileSync(file, 'utf8'))
  const dir = file.slice(0, -3)
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return text
  const skip = testNames(text)
  const kids = []
  walk(dir, skip, kids)
  const parts = kids.filter(k => !skip.has(path.basename(k, '.rs'))).map(k => clean(fs.readFileSync(k, 'utf8')))
  return [text, ...parts].join('\n')
}
