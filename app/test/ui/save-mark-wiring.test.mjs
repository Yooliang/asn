// 標記為網路下載（#2746 之後）的接線守門：另存寫好之後在 attach::save_as 對最終路徑標記一次、標記的讀寫只走 download_mark 模組、手機不受影響。
// 標記內容、判讀、放行規則的行為測試在 Rust 端：src-tauri/src/media/download_mark/tests.rs、media/saved_loc/mark_tests.rs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { srcModule } from '../helpers/rs-module.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
// 只看正式的程式行：測試模組宣告都在檔尾、整行註解（含文件註解）不算
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')   // 整行註解不算
const prod = text => code(text.split('#[cfg(test)]')[0])   // 只適合測試模組宣告在檔尾的檔（download_mark.rs、saved_loc.rs）
const isTestFile = rel => /(^|\/)tests?\.rs$|_tests\.rs$/.test(rel)

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (e.name.endsWith('.rs')) out.push(path.relative(SRC, full).split(path.sep).join('/'))
  }
  return out
}

test('存檔補下載標記：attach::save_as 寫檔成功之後、回傳之前，對「最終路徑」標記為網路下載；補標記沒有回傳值可以往上傳', () => {
  const attach = code(read('media/attach.rs'))   // attach.rs 前面就有別的 cfg(test) 項目，不能用 prod 切
  const start = attach.indexOf('pub async fn save_as(')
  assert.ok(start > 0, '找得到 save_as')
  const body = attach.slice(start, attach.indexOf('pub fn data_url(', start))
  assert.ok(body.length > 300, '切得到 save_as 本體')
  const fin = body.indexOf('let path = final_path(&chosen, &d.mime)?;')
  const write = body.indexOf('crate::settings::atomic::write(&path, &d.bytes, SAVED).map_err(')
  const mark = body.indexOf('crate::download_mark::mark_after_save(&path, &|m| elog!("{m}"));')
  const ret = body.indexOf('Ok(Some(path))')
  assert.ok(fin > 0 && write > fin, '先算出最終路徑、再寫檔')
  assert.ok(mark > write, '標記要在寫檔成功之後（寫檔失敗用 ? 早就回 Err 了，不會補標記）')
  assert.ok(ret > mark, '標記要在回傳之前')
  assert.ok(!/mark_after_save\(&chosen/.test(body), '標記的是 final_path 算出來的最終路徑，不是對話框選的 chosen')
  assert.doesNotMatch(body, /mark_after_save\([^;]*\)\s*\?/, '補標記失敗不能讓存檔失敗：不用 ? 往上傳')
  assert.ok(!/download_mark/.test(body.slice(0, write)), '取消、下載失敗那幾條路都不碰標記')
  assert.doesNotMatch(prod(read('media/download_mark.rs')), /pub fn mark_after_save\([^\n]*\)\s*->/, 'mark_after_save 沒有回傳值（永遠不失敗）')
})

test('存檔補下載標記失敗的 log 不寫存好的檔的路徑（#2809）：download_mark.rs 的正式程式碼不把路徑放進字串，log 用的只有副檔名', () => {
  const src = prod(read('media/download_mark.rs'))
  assert.doesNotMatch(src, /\.display\(\)/, '路徑含使用者的家目錄名（本機 log 只遮 email），不能用 display() 放進 log 字串')
  assert.match(src, /ext_label\(file\)/, 'mark_after_save 的 log 只放副檔名')
  assert.doesNotMatch(src, /\{file[:?}]|file\.to_string_lossy|file\.to_str\(\)\.unwrap/, 'log 字串裡不帶存好的檔')
})

test('存檔補下載標記：標記只在 save_as 做一次，relay_attachment_save 只留記錄存檔位置', () => {
  const cmds = srcModule('lib/relay_ui_cmds.rs')
  const start = cmds.indexOf('fn relay_attachment_save(')
  assert.ok(start > 0, '找得到 relay_attachment_save')
  const body = cmds.slice(start, cmds.indexOf('fn remember_saved(', start))
  assert.ok(body.length > 200, '切得到命令本體')
  assert.ok(body.includes('remember_saved(&app.work_dir, &id, &p)'), '記錄存檔位置的呼叫還在')
  assert.ok(!/download_mark|mark_after_save/.test(body), '標記由 save_as 一處負責，別的呼叫者也不會漏；這裡不再補一次')
  const callers = walk(SRC).filter(rel => rel !== 'media/download_mark.rs' && !isTestFile(rel) && code(read(rel)).includes('mark_after_save('))
  assert.deepEqual(callers, ['media/attach.rs'], '補標記的呼叫點只有 attach.rs 的 save_as 一處')
})

test('存檔補下載標記：備用資料流（Zone.Identifier）的讀寫只在 download_mark 模組，別的正式碼不碰', () => {
  const allowed = new Set(['media/download_mark.rs', 'media/download_mark/tests.rs', 'media/saved_loc/mark_tests.rs'])
  const strays = walk(SRC).filter(rel => !allowed.has(rel) && read(rel).includes('Zone.Identifier'))
  assert.deepEqual(strays, [], '標記只走 download_mark 模組：別的檔不要自己組備用資料流的路徑')
  for (const rel of allowed) assert.ok(read(rel).includes('Zone.Identifier'), `${rel} 應該有 Zone.Identifier（清單過期了就拿掉）`)
})

test('存檔補下載標記：download_mark 是純標準庫（不碰 tauri、不開子程序、沒有 unsafe），行數在上限以內', () => {
  const text = prod(read('media/download_mark.rs'))
  assert.doesNotMatch(text, /\btauri\b/, '不 import tauri：要能在本機單獨編譯測試')
  assert.doesNotMatch(text, /Command::new|process::Command/, '不新增 Command::new')
  assert.doesNotMatch(text, /\bunsafe\b/, '不用 unsafe')
  assert.ok(text.split('\n').length <= 800)
})

test('存檔補下載標記：saved_loc 查標記只走 download_mark::has_mark，一處而已', () => {
  const text = prod(read('media/saved_loc.rs'))
  assert.equal(text.match(/download_mark::\w+/g).join(','), 'download_mark::has_mark', 'saved_loc 只用 has_mark（讀），不寫、不自己組備用資料流')
  assert.ok(text.includes('Arc::new(crate::download_mark::has_mark)'), '正式的標記檢查就是 has_mark')
})

test('存檔補下載標記：lib.rs 宣告了 download_mark 模組、手機端不直接碰它（手機另存也經過 save_as，但標記在非 Windows 什麼都不寫）', () => {
  assert.match(read('lib.rs'), /#\[path = "media\/download_mark\.rs"\] mod download_mark;/)
  assert.ok(!read('android/android.rs').includes('download_mark'), '手機端不自己補標記、也不查標記')
  const dm = prod(read('media/download_mark.rs'))
  const body = dm.slice(dm.indexOf('pub fn write_mark('), dm.indexOf('pub fn mark_after_save('))
  assert.match(body, /#\[cfg\(not\(windows\)\)\]\s*\{\s*let _ = file;\s*Ok\(\(\)\)\s*\}/, '非 Windows：write_mark 什麼都不做、回 Ok')
})
