import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(root, p), 'utf8')
const doc = read('docs/release/PLAY-DATA-SAFETY.md')
const ANDROID = 'app/src-tauri/gen/android/app'
const manifest = read(`${ANDROID}/src/main/AndroidManifest.xml`)
const gradle = read(`${ANDROID}/build.gradle.kts`)

const section = title => {
  const at = doc.indexOf(title)
  assert.ok(at >= 0, `文件少了「${title}」`)
  const next = doc.slice(at + title.length).search(/\n#{2,3} /)
  return next < 0 ? doc.slice(at) : doc.slice(at, at + title.length + next)
}
const rows = title => section(title).split('\n').filter(l => l.startsWith('| ')).slice(1).map(l => l.split('|').slice(1, -1).map(c => c.trim()))
const names = title => rows(title).map(r => /^`([^`]+)`$/.exec(r[0])?.[1])

test('#6484 文件寫到的檔案都還在主線', () => {
  const paths = [...doc.matchAll(/`((?:app|supabase|docs|cloudflare|site_official)\/[^`\s]+)`/g)].map(m => m[1])
  assert.ok(paths.length >= 15, `只找到 ${paths.length} 個檔案路徑，抓法可能壞了`)
  assert.deepEqual([...new Set(paths)].filter(p => !existsSync(path.join(root, p))), [])
})

test('#6484 官方 38 種資料類型每一種都有答案與依據，填收集的都有第四節的使用方式', () => {
  const types = rows('## 三、資料類型')
  assert.deepEqual(types.map(r => r[0]), Array.from({ length: 38 }, (_, i) => String(i + 1)))
  for (const r of types) {
    assert.match(r[3], /^(是|否)(（判斷[甲乙丙丁戊]）)?$/, `第 ${r[0]} 項沒有明確答案`)
    assert.ok(r[4].length > 0, `第 ${r[0]} 項沒有依據`)
  }
  const zh = s => s.split('（')[0]
  const collected = types.filter(r => r[3].startsWith('是')).map(r => zh(r[2])).sort()
  const used = rows('## 四、資料使用與處理')
  assert.deepEqual(used.map(r => r[0]).sort(), collected)
  for (const r of used) assert.ok(r.length === 6 && r.every(Boolean), `${r[0]} 有空白的答案`)
})

test('#6484 權限表和 AndroidManifest.xml 宣告的一樣', () => {
  const declared = [...manifest.matchAll(/<uses-permission android:name="android\.permission\.([A-Z_]+)"/g)].map(m => m[1])
  assert.ok(declared.length > 0)
  assert.deepEqual(names('### 權限').sort(), declared.sort())
})

test('#6484 元件表和帶進正式版的一樣：build.gradle.kts 直接寫的，加上照 Cargo.toml 編進安卓版的 Tauri 與外掛', () => {
  const used = [...gradle.matchAll(/^\s*implementation\((?:platform\()?"([^":]+:[^":]+)/gm)].map(m => m[1])
  assert.ok(used.length > 0)
  assert.match(gradle, /^apply\(from = file\("tauri\.build\.gradle\.kts"\)\)$/m)
  const cargo = read('app/src-tauri/Cargo.toml')
  const deps = head => {
    const at = cargo.indexOf(`\n${head}\n`)
    assert.ok(at >= 0, `Cargo.toml 找不到 ${head}`)
    const body = cargo.slice(at + head.length + 2)
    const end = body.search(/^\[/m)
    return [...body.slice(0, end < 0 ? undefined : end).matchAll(/^(tauri(?:-plugin-[a-z-]+)?) = /gm)].map(m => m[1])
  }
  const tauri = [...deps('[dependencies]'), ...deps(`[target.'cfg(target_os = "android")'.dependencies]`)].map(n => (n === 'tauri' ? 'tauri-android' : n))
  assert.ok(tauri.includes('tauri-android') && tauri.length > 1)
  assert.deepEqual(names('### 元件').sort(), [...used, ...tauri].sort())
})

test('#6484 幾個否與加密的答案靠的程式事實還成立', () => {
  assert.match(gradle, /defaultConfig \{\s*manifestPlaceholders\["usesCleartextTraffic"\] = "false"/)
  assert.match(read('app/src-tauri/src/device/identity.rs'), /pub const DEFAULT_URL: &str = "https:\/\//)
  assert.match(read('app/src-tauri/src/logging/log_report.rs'), /pub const RECIPIENT_ROOM: &str = "";/)
  assert.match(read('app/src-tauri/src/accounts/auth/pkce_loopback.rs'), /PROVIDERS[^=]*= [&\[]*"google", "github"\]/)
  const types = /export const FILE_TYPES = \{([\s\S]*?)\n\}/.exec(read('app/ui/lib/photo/photo.mjs'))[1]
  assert.doesNotMatch(types, /'(?:audio|video)\//)
})

test('#6484 對照的政策版本就是官網現在這一版', () => {
  const date = /生效日期：([^<]+)</.exec(read('site_official/public/privacy.html'))[1]
  assert.ok(doc.includes(`生效日期 ${date}那一版`), `政策現在是 ${date}，表單答案要重新對過再改這裡`)
})
