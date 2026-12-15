// 提示種類清單守門（#2425 擴大）的掃描：給 test/ui/hint-registry.test.mjs 用。
// 現有守門（hint-classes）只看名字帶 note／hint／err…的 class，擋不到 .sys、.typing、.unread、.dlg、獨立 toast 視窗、
// Rust 的原生對話框與系統匣提示、Kotlin 的系統通知與生物辨識。這裡把這些「不帶關鍵字」的類型掃出來，
// 每一類記呼叫點／class 數，跟 docs/提示清單.md 與 test/golden/hint-registry.json 對。
// 掃 class 的部分重用 hint-classes-scan.mjs 的掃描器（只換名稱規則），不另寫一份。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { scanUi } from './hint-classes-scan.mjs'

// ── 不帶關鍵字的 class ──
// 名稱以 - 分隔的片段等於這幾個字（可帶數字結尾，例如 typing2），或是 m-banner 開頭的一族
export const EXTRA_CLASS_KEYS = Object.freeze({
  sys: /(?:^|-)sys\d*(?:$|-)/,
  typing: /(?:^|-)typing\d*(?:$|-)/,
  unread: /(?:^|-)unread\d*(?:$|-)/,
  dlg: /(?:^|-)dlg\d*(?:$|-)/,
  'm-banner': /(?:^|-)m-banner\d*(?:$|-)/,
})
export const EXTRA_RE = { test: n => Object.values(EXTRA_CLASS_KEYS).some(r => r.test(n)) }
export const keyOfClass = n => Object.keys(EXTRA_CLASS_KEYS).find(k => EXTRA_CLASS_KEYS[k].test(n))

/** 掃 ui：{ 種類代號: { classes: [排序後的 class], uses: 總用處數 } }；只看名稱，不管 role */
export function scanExtraClasses(asnRoot) {
  const scan = scanUi(asnRoot, { re: EXTRA_RE, roleAny: false })
  const out = Object.fromEntries(Object.keys(EXTRA_CLASS_KEYS).map(k => [k, { classes: [], uses: 0 }]))
  for (const n of scan.classes.keys()) {
    const e = out[keyOfClass(n)]
    e.classes.push(n)
    e.uses += scan.uses.get(n)
  }
  for (const e of Object.values(out)) e.classes.sort()
  return out
}

/** ui 底下所有 html／js／mjs／css 的內文（找共用元件名、樣式檔用；略過 vendor） */
export function readUiTexts(asnRoot) {
  const files = walkFiles(path.join(asnRoot, 'ui'), n => /\.(html|js|mjs|css)$/.test(n), ['vendor', 'node_modules'])
  return files.map(f => ({ rel: 'ui/' + slash(path.relative(path.join(asnRoot, 'ui'), f)), text: fs.readFileSync(f, 'utf8') }))
}

// ── 原生呼叫點（Rust、Kotlin）──
// 每一類：在哪些檔、各幾處。比對前先去掉註解；Rust 只看第一個 #[cfg(test)] 之前的正式碼
export const NATIVE_KINDS = Object.freeze({
  'rust-dialog': { lang: 'rust', re: /\.dialog\(\)|\brfd::|\bMessageDialog::new/g },
  'rust-notification': { lang: 'rust', re: /\bNotificationExt\b|\btauri_plugin_notification\b|\bnotify_rust\b|\bNotification::new\b|\.notification\(\)/g },
  'rust-tray-tooltip': { lang: 'rust', re: /\.tooltip\(|\bset_tooltip\(/g },
  'rust-toast-window': { lang: 'rust', re: /toast\.html/g },
  'rust-shake': { lang: 'rust', re: /\bfn shake\b/g },
  'kotlin-notification': { lang: 'kotlin', re: /\bNotificationCompat\.Builder\s*\(|\.notify\s*\(/g },
  'kotlin-biometric': { lang: 'kotlin', re: /\bBiometricPrompt\s*\(|\bcreateConfirmDeviceCredentialIntent\b/g },
  'kotlin-vibrate': { lang: 'kotlin', re: /\.vibrate\s*\(/g },
  // 手機的權限詢問（麥克風 CallVoice.kt、相機 FingerprintScanActivity.kt、通知 AsnPush.kt）：requestPermissions 或 RequestPermission 契約
  'kotlin-permission': { lang: 'kotlin', re: /\brequestPermissions\s*\(|\bActivityResultContracts\.RequestPermission\b/g },
  // 手機掃 QR 的畫面：宣告一個 *ScanActivity（FingerprintScanActivity.kt）
  'kotlin-qr-scan': { lang: 'kotlin', re: /\bclass\s+\w*ScanActivity\b/g },
  // 手機「允許安裝未知來源」設定頁跳轉（目前沒有呼叫點）
  'kotlin-unknown-source': { lang: 'kotlin', re: /\bACTION_MANAGE_UNKNOWN_APP_SOURCES\b|\bACTION_REQUEST_INSTALL_PACKAGES\b/g },
  // 電腦的 askpass 密碼／確認視窗（askpass/dialog.rs 開 askpass.html）
  'rust-askpass-window': { lang: 'rust', re: /WebviewUrl::App\([^"]*"pages\/askpass\/askpass\.html/g },
})

function walkFiles(dir, keep, skipDirs = ['tests', 'build']) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return skipDirs.includes(e.name) ? [] : walkFiles(p, keep, skipDirs)
    return keep(e.name) ? [p] : []
  })
}
// 測試檔不算（同 通知種類.md 表二的慣例）
export const isRustTestFile = name => name === 'tests.rs' || name.endsWith('_tests.rs') || name.startsWith('tests_')
const slash = p => p.split(path.sep).join('/')
const KT_DIRS = ['main']

/** 去掉 Kotlin 的註解與 import 行 */
export const stripKotlin = text => text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '').replace(/^\s*import\s.*$/gm, '')

// 測試區塊的起點：#[cfg(test)] 後面（中間可夾別的屬性）接著 `mod 名字 {`，也就是檔內的測試模組本體。
// 只用第一個 #[cfg(test)] 切會出事：lib.rs 第 27 行是 `#[cfg(test)] mod test_guard;`（只是掛一個測試用的檔），
// 照字面切會把 lib.rs 整個正式碼丟掉，裡面的原生對話框就掃不到。所以跳過「單行掛檔」與單一項目，從測試模組本體切
const TEST_MOD = /#\[cfg\(test\)\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g
const blank = s => s.replace(/[^\n]/g, ' ')

// 掃一遍 Rust 原始碼，回傳等長的字串：註解（// 與可巢狀的 /* */）換成空白；strings=true 時字串內容（一般字串、
// r"…"／r#"…"# 原始字串）與字元字面（'{'、'\n'、'\u{41}'）的內容也換成空白，用來配對大括號。換行一律保留。
// 生命週期標記 'a 不是字元字面（後面沒有收尾的 '），照原樣保留
export function maskRust(text, strings) {
  const raw = /b?r(#*)"/y
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') {
      const j = text.indexOf('\n', i)
      const end = j < 0 ? text.length : j
      out += blank(text.slice(i, end)); i = end
    } else if (c === '/' && n === '*') {
      let depth = 0
      let j = i
      do {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2 }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2 }
        else j++
      } while (depth > 0 && j < text.length)
      out += blank(text.slice(i, j)); i = j
    } else if (c === '"' || ((c === 'r' || c === 'b') && !/\w/.test(text[i - 1] ?? ' ') && (raw.lastIndex = i, raw.test(text)) )) {
      // 字串：原始字串用 r#*" 開頭、"#* 收尾；一般字串遇 \ 跳兩格
      let open, close, j
      if (c === '"') {
        open = '"'; close = null; j = i + 1
        while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
        j = Math.min(j + 1, text.length)
      } else {
        open = text.slice(i, raw.lastIndex); close = '"' + open.slice(open.indexOf('r') + 1, -1)
        const at = text.indexOf(close, raw.lastIndex)
        j = at < 0 ? text.length : at + close.length
      }
      const piece = text.slice(i, j)
      if (!strings) out += piece
      else {
        const head = open.length
        const tail = close ? (piece.endsWith(close) ? close.length : 0) : (piece.length > 1 && piece.endsWith('"') ? 1 : 0)
        out += piece.slice(0, head) + blank(piece.slice(head, piece.length - tail)) + piece.slice(piece.length - tail)
      }
      i = j
    } else if (c === "'") {
      // 字元字面：'x'、'\n'、'\u{41}'；找不到收尾的 ' 就是生命週期
      let len = 0
      if (n === '\\') {
        const j = text.indexOf("'", i + 3)
        if (j > 0 && j - i <= 12) len = j - i + 1
      } else if (n !== undefined && n !== '\n' && text[i + 2] === "'") len = 3
      if (len > 0) { out += strings ? "'" + ' '.repeat(len - 2) + "'" : text.slice(i, i + len); i += len }
      else { out += c; i++ }
    } else { out += c; i++ }
  }
  return out
}

// 給別支守門（name-key）用：只去註解的版本、連字串內容也清掉的版本；兩者都和原文等長、行號不變
export const rustNoComments = text => maskRust(text, false)
export const rustShape = text => maskRust(text, true)

/**
 * 一段 Rust 原始碼的正式碼：去註解，並只挖掉每一個 #[cfg(test)] mod 名字 { … } 的本體（用大括號配對找結尾），
 * 測試模組前後的正式碼都留著。挖掉的部分換成空白、保留換行，行號不變方便除錯。
 * 找模組與配對都在「字串與註解已清空」的對照版上做，字串、註解、字元字面裡的 { } 不會影響配對
 */
export const rustProd = text => {
  const clean = maskRust(text, false)
  const shape = maskRust(text, true)
  let out = ''
  let pos = 0
  TEST_MOD.lastIndex = 0
  for (let m = TEST_MOD.exec(shape); m; m = TEST_MOD.exec(shape)) {
    let depth = 0
    let end = shape.length
    for (let k = m.index + m[0].length - 1; k < shape.length; k++) {
      if (shape[k] === '{') depth++
      else if (shape[k] === '}' && --depth === 0) { end = k + 1; break }
    }
    out += clean.slice(pos, m.index) + blank(clean.slice(m.index, end))
    pos = end
    TEST_MOD.lastIndex = end
  }
  return out + clean.slice(pos)
}

/** 計一段文字裡 re 出現幾次 */
export const countMatches = (text, re) => [...text.matchAll(re)].length

/**
 * 掃 app/src-tauri：{ 種類: { 檔: 處數 } }。Rust 的檔名是相對 src-tauri/src 的路徑（例如 wins.rs、askpass/dialog.rs），
 * Kotlin 的檔名只留檔名（例如 AsnPush.kt）。處數是 0 的檔不記。
 */
export function scanNative(asnRoot) {
  const rs = path.join(asnRoot, 'src-tauri', 'src')
  const ktRoot = path.join(asnRoot, 'src-tauri', 'gen', 'android', 'app', 'src')
  const rustFiles = walkFiles(rs, n => n.endsWith('.rs') && !isRustTestFile(n)).map(f => ({ name: slash(path.relative(rs, f)), text: rustProd(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')) }))
  const ktFiles = KT_DIRS.flatMap(d => walkFiles(path.join(ktRoot, d), n => n.endsWith('.kt'))).map(f => ({ name: path.basename(f), text: stripKotlin(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')) }))
  const out = {}
  for (const [kind, { lang, re }] of Object.entries(NATIVE_KINDS)) {
    out[kind] = {}
    for (const f of lang === 'rust' ? rustFiles : ktFiles) {
      const c = countMatches(f.text, re)
      if (c > 0) out[kind][f.name] = (out[kind][f.name] ?? 0) + c
    }
  }
  return { sites: out, rustFiles: rustFiles.length, ktFiles: ktFiles.length }
}

/**
 * 把 PR base 上掃描會看的那幾個資料夾（ui、Rust 與 Kotlin 原始碼）用 git archive 解到暫存資料夾，回傳 { root, cleanup }。
 * root 的形狀跟 app 一樣，所以現成的 scanUi／scanExtraClasses／scanNative 直接拿來掃 base，不另寫一份。
 */
export function extractBase(repoDir, ref) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hint-base-'))
  const paths = ['app/ui', 'app/src-tauri/src', 'app/src-tauri/gen/android/app/src']
  const tar = execFileSync('git', ['archive', '--format=tar', ref, '--', ...paths], { cwd: repoDir, maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'ignore'] })
  execFileSync('tar', ['-xf', '-', '-C', tmp], { input: tar, stdio: ['pipe', 'ignore', 'ignore'] })
  return { root: path.join(tmp, 'app'), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

export const REGISTRY_HEADER = ['種類', '平台', '位置', '元件', '狀態']
export const PLATFORMS = ['電腦', '手機', '電腦、手機']
export const KINDS = ['告知', '問題', '選項', '確認', '輸入']
export const kindOf = kind => KINDS.find(k => String(kind).startsWith(`【${k}】`)) ?? ''
export const kindCounts = parsed => Object.fromEntries(KINDS.map(k => [k, parsed.rows.filter(r => kindOf(r.kind) === k).length]))
export const STATES = ['已搬', '部分', '未搬', '原生']
export const POSITIONS = ['A', 'B', 'C', 'D', 'E', 'F', '按鈕狀態', '元件內', '待搬', '規範外']

const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())

/** 解析清單：{ tables, rows: [{ line, kind, platform, position, component, state, tokens }] }。tokens＝元件欄裡反引號包的字 */
export function parseRegistry(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n')
  const heads = lines.map((l, i) => (l.trim().startsWith('|') && cells(l).join('\u0000') === REGISTRY_HEADER.join('\u0000') ? i : -1)).filter(i => i >= 0)
  if (heads.length !== 1) return { tables: heads.length, rows: [] }
  const rows = []
  for (let i = heads[0] + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) {
    const c = cells(lines[i])
    rows.push({ line: i + 1, kind: c[0] ?? '', platform: c[1] ?? '', position: c[2] ?? '', component: c[3] ?? '', state: c[4] ?? '', n: c.length, tokens: [...(c[3] ?? '').matchAll(/`([^`]+)`/g)].map(m => m[1]) })
  }
  return { tables: 1, rows }
}

/**
 * 清單格式與位置的檢查，回傳問題字串陣列（空＝過）。
 * 位置可以寫 A～F、按鈕狀態、元件內、待搬的一個或幾個（用「／」連接），或「規範外」
 */
export function checkRegistryFormat(parsed) {
  const errs = []
  if (parsed.tables !== 1) return [`找不到表頭是「${REGISTRY_HEADER.join('｜')}」的表，或不只一張（找到 ${parsed.tables} 張）`]
  const seen = new Map()
  for (const r of parsed.rows) {
    const where = `第 ${r.line} 行「${r.kind}」`
    if (r.n !== REGISTRY_HEADER.length) { errs.push(`${where}有 ${r.n} 欄，要正好 ${REGISTRY_HEADER.length} 欄`); continue }
    if (!r.kind) errs.push(`${where}的種類是空的`)
    else if (!kindOf(r.kind)) errs.push(`${where}的種類要以${KINDS.map(k => `【${k}】`).join('')}其中之一開頭`)
    if (seen.has(r.kind)) errs.push(`${where}和第 ${seen.get(r.kind)} 行種類重複`)
    else seen.set(r.kind, r.line)
    if (!PLATFORMS.includes(r.platform)) errs.push(`${where}的平台「${r.platform}」只能是：${PLATFORMS.join('、')}`)
    if (!(r.position === '規範外' || r.position.split('／').every(p => POSITIONS.includes(p) && p !== '規範外'))) errs.push(`${where}的位置「${r.position}」只能是 A～F、按鈕狀態、元件內、待搬（可用／連接）或「規範外」`)
    if (!STATES.includes(r.state)) errs.push(`${where}的狀態「${r.state}」只能是：${STATES.join('、')}`)
    if (r.tokens.length === 0) errs.push(`${where}的元件欄沒有用反引號寫出程式裡的錨點（class、元件名或檔名）`)
  }
  return errs
}

/**
 * 錨點分三種：
 *  .xxx          class：是下面三個來源之一就算找得到——不帶關鍵字的分類（.sys 等，含 EXTRA 的種類代號或實際 class）、
 *                提示類 class 基準檔、ui 的樣式檔
 *  AsnXxx        共用元件：ui 底下某個檔的內文出現這個名字
 *  其他（檔名）   ui/ 開頭是 app 底下的檔；*.rs 是 src-tauri/src 底下；*.kt 是 Android 的 java 底下。
 *                Rust／Kotlin 的檔名若是某個原生類的呼叫點，用呼叫點判斷；否則看檔存在
 */
export const tokenKind = t => (t.startsWith('.') ? 'class' : /^Asn[A-Z]\w*$/.test(t) ? 'component' : 'file')
