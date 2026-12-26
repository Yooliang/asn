import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUST_EVENTS, shellEventNames } from '../../ui/lib/core/rust-events.mjs'
import { PROVIDERS } from '../../ui/lib/account/login.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const readRepo = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const DOC = 'docs/design/IOS-PORT.md'
const KT_DIR = 'app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn'
const MANIFEST = 'app/src-tauri/gen/android/app/src/main/AndroidManifest.xml'
const doc = readRepo(DOC)
const CRATE = 'app/src-tauri'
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

test('#6381 畫面上寫死安卓設定路徑的檔，1.5 節每一個都有列', () => {
  const at = doc.indexOf('\n### 1.5 ')
  const part = doc.slice(at, doc.indexOf('\n## ', at + 1))
  const ui = path.join(REPO, 'app/ui')
  const files = fs.readdirSync(ui, { recursive: true }).map(f => String(f).split(path.sep).join('/'))
    .filter(f => /\.(mjs|js|html)$/.test(f) && !/(^|\/)(vendor|node_modules)\//.test(f))
    .filter(f => /應用程式」? ?→/.test(fs.readFileSync(path.join(ui, f), 'utf8')))
  assert.ok(files.length >= 4, `只找到 ${files.length} 個檔，掃描規則可能壞了`)
  assert.deepEqual(files.map(f => `app/ui/${f}`).filter(f => !part.includes(`\`${f}\``)), [])
})

function rustSources() {
  const base = path.join(REPO, CRATE)
  return fs.readdirSync(path.join(base, 'src'), { recursive: true })
    .map(f => `src/${String(f).split(path.sep).join('/')}`)
    .filter(f => f.endsWith('.rs'))
    .map(f => ({ file: f, text: fs.readFileSync(path.join(base, f), 'utf8') }))
}

const hits = (sources, re) => Object.fromEntries(sources.map(s => [s.file, (s.text.match(re) ?? []).length]).filter(([, n]) => n > 0))
const sum = o => Object.values(o).reduce((a, b) => a + b, 0)
const ANDROID = /target_os = "android"/g
const PHONE_SIDE = /^.*not\(desktop\).*$/gm
const DESKTOP_SIDE = /^(?!.*not\(desktop\)).*cfg(?:_attr)?!?\(.*\bdesktop\b.*$/gm

test('#6383 寫到安卓的地方逐檔處數和程式一致，每列分類加起來等於處數', () => {
  const src = rustSources()
  const found = hits(src, ANDROID)
  assert.ok(sum(found) > 0, '掃描規則要抓得到')
  const rows = docTable(['檔案', '處數', '安卓才有', '手機都要', '已排除 iPhone', '只關警告', '手機不編', '測試', '註釋', '是什麼'])
  const files = rows.filter(r => r[0] !== '合計')
  assert.deepEqual(Object.fromEntries(files.map(r => [tick(r[0]), Number(r[1])])), found)
  for (const r of rows) assert.equal(r.slice(2, 9).reduce((a, c) => a + Number(c), 0), Number(r[1]), `分類加起來不等於處數：${r[0]}`)
  const total = rows.find(r => r[0] === '合計')
  for (let i = 1; i < 9; i++) assert.equal(files.reduce((a, r) => a + Number(r[i]), 0), Number(total[i]), `合計第 ${i} 欄不對`)
  assert.deepEqual(files.filter(r => Number(r[4]) > 0).map(r => tick(r[0])).sort(), Object.keys(hits(src, /target_os = "ios"/g)).sort(), '已排除 iPhone 的檔')
})

test('#6383 文件寫的總數和程式一致', () => {
  const src = rustSources()
  const android = hits(src, ANDROID)
  const nums = docTable(['查什麼', '指令', '數字']).map(r => Number(r[2]))
  assert.deepEqual(nums, [
    sum(android), Object.keys(android).length, sum(hits(src, /target_os = "ios"/g)),
    sum(hits(src, PHONE_SIDE)), sum(hits(src, /^.*cfg(?:_attr)?!?\(mobile.*$/gm)),
  ])
})

test('#6383 寫 not(desktop) 的檔與行數和程式一致，電腦才有的檔一個不漏', () => {
  const src = rustSources()
  const rows = docTable(['檔案', '行數', '是什麼'])
  assert.deepEqual(Object.fromEntries(rows.map(r => [tick(r[0]), Number(r[1])])), hits(src, PHONE_SIDE))
  const listed = docTable(['資料夾', '檔案與行數']).flatMap(r => [...r[1].matchAll(/`([^`]+)` \d+/g)].map(m => m[1]))
  assert.deepEqual(listed.sort(), Object.keys(hits(src, DESKTOP_SIDE)).sort())
})

test('#6383 Cargo.toml 依平台分的段落都列在表裡', () => {
  const cargo = readRepo(`${CRATE}/Cargo.toml`)
  const rows = docTable(['段落', 'iPhone 會不會吃到', '要做什麼']).map(r => tick(r[0]))
  assert.deepEqual(rows.sort(), (cargo.match(/^\[target\..*\]$/gm) ?? []).sort())
})

function section(head) {
  const at = doc.indexOf(`\n## ${head}`)
  assert.ok(at > 0, `${DOC} 找不到「${head}」這一節`)
  const body = doc.slice(at + 1)
  const end = body.slice(3).search(/^(## |\[wk-reply\]: )/m)
  return end < 0 ? body : body.slice(0, end + 3)
}

test('#6385 推播兩條路的要改的檔與需要擁有者提供的東西都有寫，附查詢日期', () => {
  const rows = docTable(['路線', '要改的檔：後台', '要改的檔：原生與畫面', '需要擁有者提供的東西'])
  assert.deepEqual(rows.map(r => r[0]), ['路線一：Firebase 轉送', '路線二：直接接 APNs'])
  for (const r of rows) assert.match(r[3], /\]\[apns-key\]/, `${r[0]} 要附金鑰的官方連結`)
  assert.match(section('三、推播接 Apple 通道'), /查詢日期：\d{4}-\d{2}-\d{2}/)
})

test('#6385 文件寫的推播現況和後台一致：註冊與挑選只認 android、固定文字、合併標記', () => {
  const text = section('三、推播接 Apple 通道')
  const dir = path.join(REPO, 'supabase/migrations')
  const latest = name => fs.readdirSync(dir).sort().filter(f => readRepo(`supabase/migrations/${f}`).includes(`function public.${name}(`)).at(-1)
  const targets = latest('asn_relay_push_targets')
  assert.ok(text.includes(targets), `挑選函式的最新一版是 ${targets}，文件要跟著改`)
  const body = readRepo(`supabase/migrations/${targets}`)
  assert.equal(body.match(/n\.platform = 'android'/g)?.length, 2, '挑選函式的平台條件變了，3.2 要改')
  assert.match(readRepo(`supabase/migrations/${latest('asn_relay_push_register')}`), /status = 'active' and platform = 'android'/, '註冊函式的平台條件變了，3.2 要改')
  const fcm = readRepo('supabase/functions/_shared/push_fcm.ts')
  for (const k of ['PUSH_BODY', 'CONFIRM_TITLE', 'PUSH_TAG', 'CONFIRM_TAG']) {
    const value = fcm.match(new RegExp(`export const ${k} = "([^"]+)"`))?.[1]
    assert.ok(value && text.includes(value), `${k} 的值和文件對不上`)
  }
})

const REVIEW_TOPICS = ['遠端控制電腦', '帳號刪除', '第三方登入與 Apple 登入', 'App 內賣數位訂閱', '主要內容是網頁畫面', 'App 隱私標示', '使用者之間的內容']

test('#6392 上架審查每個題目各有一段，每段有條文連結、查詢日期、現況、判斷與要補什麼', () => {
  const text = section('四、上架審查')
  assert.deepEqual(docTable(['題目', '條文', '現況']).map(r => r[0]), REVIEW_TOPICS)
  REVIEW_TOPICS.forEach((topic, i) => {
    const part = text.split(/^### /m).find(p => p.startsWith(`4.${i + 1} ${topic}\n`))
    assert.ok(part, `沒有「${topic}」這一段`)
    assert.match(part, /^- \*\*官方條文：\*\* .*\]\[review\]/m, `${topic} 沒有官方條文連結`)
    assert.match(part, /^- \*\*查詢日期：\*\* \d{4}-\d{2}-\d{2}$/m, `${topic} 沒有查詢日期`)
    for (const label of ['ASN 現況', '符不符合', '要補什麼']) assert.match(part, new RegExp(`^- \\*\\*${label}：\\*\\* \\S`, 'm'), `${topic} 沒有寫「${label}」`)
  })
})

test('#6392 隱私標示草稿有列使用資料，提到隱私權政策的說法不管 #6465 那張合了沒都成立', () => {
  const part = section('四、上架審查').split(/^### /m).find(p => p.startsWith('4.6 '))
  const rows = docTable(['Apple 的分類', '蒐集', '連到身分', '用來追蹤', 'ASN 的什麼資料'])
  const usage = rows.find(r => r[0].startsWith('Usage Data'))
  assert.ok(usage, '少了使用資料那一列')
  assert.equal(usage[1], '是')
  for (const s of ['已讀位置', '線上狀態', 'App 是不是開在前面', '釘選的對話']) assert.ok(usage[4].includes(s), `使用資料少了「${s}」`)
  assert.doesNotMatch(part, /政策沒寫/)
  assert.match(part, /手機的語音辨識[^\n]*由 #6465 補寫/)
})

test('#6392 文件寫的登入現況和 PROVIDERS 一致：多了一種登入就要重看 4.8', () => {
  assert.deepEqual(PROVIDERS.map(p => p.name), ['Google', 'GitHub'])
  assert.match(section('四、上架審查'), /登入只有 Google 與 GitHub/)
})

test('文件寫的檔案真的存在', () => {
  const refs = [...new Set([...doc.matchAll(/`((?:app|supabase|site_official|docs|build|\.github)\/[^`\s]*\.\w+)`/g)].map(m => m[1]))]
  assert.ok(refs.length >= 20, `只認出 ${refs.length} 個檔`)
  assert.deepEqual(refs.filter(f => !fs.existsSync(path.join(REPO, f))), [])
  const crate = [...new Set([...doc.matchAll(/`(src\/[^`\s]*\.rs)`/g)].map(m => m[1]))]
  assert.deepEqual(crate.filter(f => !fs.existsSync(path.join(REPO, CRATE, f))), [])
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
