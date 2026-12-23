import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUST_EVENTS, shellEventNames } from '../../ui/lib/core/rust-events.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const readRepo = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const DOC = 'docs/design/IOS-PORT.md'
const KT_DIR = 'app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn'
const MANIFEST = 'app/src-tauri/gen/android/app/src/main/AndroidManifest.xml'
const doc = readRepo(DOC)
const LAST = '## 之後要拆成實作單的項目'

const splitRow = line => line.trim().slice(1, -1).split('|').map(c => c.trim())
const tick = cell => cell.match(/^`([^`]+)`$/)?.[1] ?? null

function docTable(head) {
  const lines = doc.split('\n')
  const at = lines.indexOf(`| ${head.join(' | ')} |`)
  assert.ok(at >= 0, `${DOC} 找不到表頭「${head.join(' | ')}」的表`)
  const rows = []
  for (let i = at + 2; i < lines.length && lines[i].startsWith('|'); i++) rows.push(splitRow(lines[i]))
  assert.ok(rows.length > 0, `${DOC} 的「${head[0]}」表是空的`)
  for (const r of rows) {
    assert.equal(r.length, head.length, `這一列的欄數不對：${r[0]}`)
    assert.ok(r.every(Boolean), `這一列有空白欄：${r[0]}`)
  }
  return rows
}

const jsMethods = src => [...src.matchAll(/@JavascriptInterface\s+fun\s+(\w+)\s*\(/g)].map(m => m[1])

test('#6381 AsnBridge.kt 每個 @JavascriptInterface 方法在表裡都有一列，表上的每一列也真的有這個方法', () => {
  const src = readRepo(`${KT_DIR}/AsnBridge.kt`)
  const methods = jsMethods(src)
  assert.equal(methods.length, src.match(/^\s*@JavascriptInterface\b/gm).length, '每個標記都要認得出方法名')
  const rows = docTable(['方法', '安卓現在怎麼做', 'iPhone 對應的系統功能', '重做', '帳號', '實機']).map(r => tick(r[0]))
  assert.equal(new Set(rows).size, rows.length, '同一個方法寫了兩列')
  assert.deepEqual(methods.filter(m => !rows.includes(m)), [], '外殼有、文件沒列的方法')
  assert.deepEqual(rows.filter(m => !methods.includes(m)), [], '文件列了、外殼已經沒有的方法')
})

test('#6381 外殼事件表和 RUST_EVENTS 一致', () => {
  const rows = docTable(['事件', '網頁上的函式', '安卓誰送', 'iPhone 要送什麼']).map(r => `${tick(r[0])} ${tick(r[1])}`)
  assert.deepEqual(rows.sort(), shellEventNames().map(n => `${n} ${RUST_EVENTS[n].hook}`).sort())
})

test('#6381 能力表的鍵與安卓欄和 caps-android.mjs 一致，iPhone 欄只寫 true 或 false', () => {
  const rows = docTable(['能力', '安卓', 'iPhone 建議值', '為什麼'])
  assert.deepEqual(Object.fromEntries(rows.map(r => [tick(r[0]), r[1] === 'true'])), { ...capsAndroid })
  assert.deepEqual(rows.filter(r => !['true', 'false'].includes(r[1]) || !['true', 'false'].includes(r[2])).map(r => r[0]), [])
})

test('#6381 AndroidManifest.xml 的每個權限與每個連結網域、網址協定，文件都有寫到', () => {
  const xml = readRepo(MANIFEST)
  const names = [
    ...[...xml.matchAll(/<uses-permission android:name="android\.permission\.(\w+)"/g)].map(m => m[1]),
    ...[...xml.matchAll(/android:host="([^"]+)"/g)].map(m => m[1]),
    ...[...xml.matchAll(/android:scheme="([^"]+)"/g)].map(m => m[1]),
  ]
  assert.ok(names.length >= 10, '掃描規則要抓得到權限與連結')
  assert.deepEqual([...new Set(names)].filter(n => !doc.includes(n)), [])
})

test('文件寫的檔案真的存在', () => {
  const refs = [...new Set([...doc.matchAll(/`((?:app|supabase|site_official|docs|build|\.github)\/[^`\s]*\.\w+)`/g)].map(m => m[1]))]
  assert.ok(refs.length >= 20, `只認出 ${refs.length} 個檔`)
  assert.deepEqual(refs.filter(f => !fs.existsSync(path.join(REPO, f))), [])
  const kt = [...new Set([...doc.matchAll(/`(\w+\.kt)`/g)].map(m => m[1]))]
  assert.ok(kt.length >= 8, `只認出 ${kt.length} 個外殼檔`)
  assert.deepEqual(kt.filter(f => !fs.existsSync(path.join(REPO, KT_DIR, f))), [])
})

test('文件用到的連結代號都有定義，而且只指到官方網站', () => {
  const defs = new Map([...doc.matchAll(/^\[([\w-]+)\]: (\S+)$/gm)].map(m => [m[1], m[2]]))
  const used = [...new Set([...doc.matchAll(/\]\[([\w-]+)\]/g)].map(m => m[1]))]
  assert.ok(used.length >= 15, `只認出 ${used.length} 個連結`)
  assert.deepEqual(used.filter(k => !defs.has(k)), [], '用了沒定義的代號')
  assert.deepEqual([...defs.keys()].filter(k => !used.includes(k)), [], '定義了沒用到的代號')
  const official = ['developer.apple.com', 'firebase.google.com', 'v2.tauri.app', 'docs.deno.com', 'doc.rust-lang.org']
  assert.deepEqual([...defs.values()].filter(u => !official.includes(new URL(u).host)), [])
})

test('要拆成實作單的清單放在文件最後一節，而且不是空的', () => {
  const at = doc.indexOf(`\n${LAST}\n`)
  assert.ok(at > 0, `找不到「${LAST}」`)
  const tail = doc.slice(at + LAST.length + 2)
  assert.doesNotMatch(tail, /^## /m, '這一節後面還有別的節')
  assert.ok((tail.match(/^\d+\. \S/gm) ?? []).length >= 5)
})
