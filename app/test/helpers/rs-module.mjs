// 一支 Rust 檔拆成「本檔＋同名資料夾裡的子模組檔」之後，掃原始碼找字的測試改讀這個：
// 回本檔與子模組檔（不含 `#[cfg(test)] mod x;` 宣告的測試檔）接起來的原文，子檔照路徑排在前、本檔在最後（舊測試常切到第一個測試模組為止，本檔的測試宣告在尾巴）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd } from './rust-source-scan.mjs'

const clean = text => text.replace(/\r\n/g, '\n')

// 切檔腳本替沒寫 pub 的項目加了 pub(super)（跨子模組要用）；掃原始碼找字的測試看的是「切之前的寫法」，讀子模組檔時把它拿掉
const unSplit = text => text.replace(/\bpub\(super\)\s+(?=(?:async\s+|unsafe\s+)*(?:fn|struct|enum|const|static|type|trait)\b)/g, '')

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

function movedOutMods(text, file) {
  const home = path.dirname(file)
  const out = []
  let attrs = ''
  for (const line of text.split('\n')) {
    const mod = line.match(/(?:^|\s)(?:pub(?:\([^)]*\))?\s+)?mod\s+([a-z_0-9]+);/)
    if (mod) {
      const all = attrs + line
      const target = all.match(/#\[path\s*=\s*"([^"]+)"\]/)?.[1]
      if (target && !/#\[cfg\(test\)\]/.test(all)) {
        const full = path.resolve(home, target)
        if (!full.startsWith(home + path.sep)) out.push({ name: mod[1], full })
      }
      attrs = ''
    } else if (/^\s*#\[/.test(line)) {
      attrs += line + '\n'
    } else if (line.trim()) {
      attrs = ''
    }
  }
  return out
}

/** file＝foo.rs 的絕對路徑；prod＝true 時每個檔都先去掉 `#[cfg(test)]` 的項目（只看正式碼） */
export function readModule(file, { prod = false } = {}, seen = new Set()) {
  const load = f => (prod ? rustProd(clean(fs.readFileSync(f, 'utf8'))) : clean(fs.readFileSync(f, 'utf8')))
  const text = load(file)
  seen.add(path.resolve(file))
  const dir = file.slice(0, -3)
  const skip = testNames(text)
  const kids = []
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk(dir, skip, kids)
  const parts = kids.filter(k => !skip.has(path.basename(k, '.rs'))).map(k => unSplit(load(k)))
  const moved = movedOutMods(text, file).filter(m => !skip.has(m.name) && !seen.has(m.full) && !kids.includes(m.full) && fs.existsSync(m.full))
  for (const m of moved) parts.push(unSplit(readModule(m.full, { prod }, seen)))
  // lib.rs 的 generate_handler! 清單裡，命令名前面的「子模組::」是切檔加的；看原文的測試要的是切之前的清單，讀進來時拿掉
  const names = [...kids.map(k => path.basename(k, '.rs')), ...moved.map(m => m.name)].filter(n => !skip.has(n))
  // 本檔裡切檔腳本加的重新匯出（use self::子模組::{…};）也拿掉，免得名字在文字裡多出現一次
  const reexports = names.length ? new RegExp(`^(?:#\\[allow\\(unused_imports\\)\\]\\n)?(?:#\\[cfg[^\\n]*\\n)*(?:pub(?:\\([^)]*\\))? )?use self::(?:${names.join('|')})::\\{[^}]*\\};\\n`, 'gm') : null
  const bare = reexports ? text.replace(reexports, '') : text
  const main = path.basename(file) === 'lib.rs' && names.length ? bare.replace(new RegExp(`(?<![\\w:])(?:${names.join('|')})::(?=\\w)`, 'g'), '') : bare
  // 子檔在前、本檔在最後：舊測試常切到第一個 `#[cfg(test)]` 為止，本檔的測試宣告在尾巴，這樣子檔不會被切掉
  return [...parts, main].join('\n')
}

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src-tauri', 'src')

/** rel＝相對 src-tauri/src 的路徑，例如 'bridge/partner_ops.rs' */
export const srcModule = rel => readModule(path.join(SRC, rel))

/** 同 srcModule，但每個檔都先去掉測試項目（舊測試常拿 `split('#[cfg(test)]')[0]` 取正式碼，切成多檔之後要改用這個） */
export const srcProdModule = rel => readModule(path.join(SRC, rel), { prod: true })
