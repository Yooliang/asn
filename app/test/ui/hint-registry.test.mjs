// #2425 提示守門擴大：提示種類清單（docs/提示清單.md）與程式對得上，而且只准往下降。
// 補 test/ui/hint-classes.test.mjs 的盲區：那支只掃名字帶 note／hint／err／warn… 的 class，擋不到 .sys、.typing、.unread、.dlg、
// m-banner、獨立 toast 視窗、Rust 端的原生對話框與系統匣提示、Kotlin 端的系統通知與生物辨識。
// 這支做四件事：
//  a. 清單每一列的錨點（元件欄反引號裡的 class、共用元件名、檔名）程式裡都找得到；程式裡掃到的每一類（含上面那些不帶關鍵字的）
//     都對得到清單某一列。缺哪一邊就紅，訊息講明要去清單登記哪一列。
//  b. 清單種類數、舊 class 總數（hint-classes 基準）記在 test/golden/hint-registry.json，往上加就紅；變少也紅，要把基準改小。
//  c. 不帶關鍵字的類型各記基準：class 的名單與用處數、原生呼叫點在哪些檔各幾處。新增 class 或呼叫點就紅（先登記清單、再改基準）。
//  d. Rust 檔只掃正式碼：從檔內第一個測試模組本體（#[cfg(test)] 接 mod 名字 {）切掉後面；註解不算。
//     不照「第一個 #[cfg(test)]」字面切：lib.rs 第 27 行是單行掛檔的 #[cfg(test)] mod test_guard;，照字面切會丟掉 lib.rs 整個正式碼。
// 規範：docs/畫面規範.md〈四之一〉4A-4；清單：docs/提示清單.md。掃描器重用 test/helpers/hint-classes-scan.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanUi, scanSources, withScanned } from '../helpers/hint-classes-scan.mjs'
import { resolveBaseRef, existsAt, showAt, gitAt } from '../helpers/pr-base.mjs'
import {
  EXTRA_CLASS_KEYS, EXTRA_RE, NATIVE_KINDS, scanExtraClasses, scanNative, readUiTexts, parseRegistry, checkRegistryFormat,
  tokenKind, rustProd, countMatches, stripKotlin, REGISTRY_HEADER, extractBase,
} from '../helpers/hint-registry-scan.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = path.join(root, '..')
const DOC = path.join(REPO, 'docs', '提示清單.md')
const GOLDEN = path.join(root, 'test', 'golden', 'hint-registry.json')
const DOC_GIT = 'docs/提示清單.md'
const GOLDEN_GIT ='app/test/golden/hint-registry.json'
const HOW = '清單在 docs/提示清單.md，基準在 app/test/golden/hint-registry.json（只准往下降）'

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'))
const golden = readJson(GOLDEN)
const classGolden = readJson(path.join(root, 'test', 'golden', 'hint-classes.json'))
const doc = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n') : ''
const registry = parseRegistry(doc)
const extras = scanExtraClasses(root)
const native = scanNative(root)
const hintScan = scanUi(root)
const uiTexts = readUiTexts(root)

// ── 純函式：比對基準與實際 ──
// 把「class 名單與用處數」「原生呼叫點」攤平成 鍵 → 數字，方便比：多了＝grew，少了＝shrank
export const flattenSites = ({ classKinds = {}, native: nat = {}, kinds, oldClasses }) => {
  const m = new Map()
  if (kinds !== undefined) m.set('清單種類數', kinds)
  if (oldClasses !== undefined) m.set('舊 class 總數', oldClasses)
  for (const [k, v] of Object.entries(classKinds)) {
    m.set(`.${k} 的用處數`, v.uses)
    for (const c of v.classes) m.set(`.${k} 的 class「${c}」`, 1)
  }
  for (const [kind, files] of Object.entries(nat)) for (const [f, n] of Object.entries(files)) m.set(`${kind} 在 ${f}`, n)
  return m
}
export const diffFlat = (baseline, actual) => {
  const grew = []; const shrank = []
  for (const [k, n] of actual) { const b = baseline.get(k) ?? 0; if (n > b) grew.push(`${k}（基準 ${b}，現在 ${n}）`) }
  for (const [k, b] of baseline) { const n = actual.get(k) ?? 0; if (n < b) shrank.push(`${k}（基準 ${b}，現在 ${n}）`) }
  return { grew: grew.sort(), shrank: shrank.sort() }
}
// 清單的錨點在程式裡找不到的，回傳 [{ row, token, why }]
export const missingAnchors = (rows, { extraClasses, nativeSites, classNames, uiFiles, uiTextOf, fileExists }) => {
  const out = []
  for (const r of rows) for (const t of r.tokens) {
    const kind = tokenKind(t)
    let ok = false
    if (kind === 'class') {
      const name = t.slice(1)
      ok = (extraClasses[name]?.classes.length > 0) || Object.values(extraClasses).some(e => e.classes.includes(name)) || classNames.has(name) || uiFiles.some(f => /\.css$/.test(f.rel) && new RegExp(`\\.${name.replace(/[-]/g, '\\-')}(?![\\w-])`).test(f.text))
    } else if (kind === 'component') ok = uiTextOf(t)
    else if (/\.(rs|kt)$/.test(t)) ok = Object.values(nativeSites).some(files => (files[t] ?? 0) > 0)
    else ok = fileExists(t)
    if (!ok) out.push({ row: r.kind, token: t, why: kind === 'file' && /\.(rs|kt)$/.test(t) ? '程式裡沒有這個檔的原生呼叫點' : '程式裡找不到' })
  }
  return out
}
// 程式裡掃到、清單卻沒有任何一列寫它的：不帶關鍵字的 class 種類、原生呼叫點所在的檔
export const unlistedSites = (rows, { extraClasses, nativeSites }) => {
  const tokens = new Set(rows.flatMap(r => r.tokens))
  const out = []
  for (const [k, v] of Object.entries(extraClasses)) if (v.classes.length > 0 && !tokens.has(`.${k}`)) out.push(`.${k}（class：${v.classes.join('、')}）`)
  for (const [kind, files] of Object.entries(nativeSites)) for (const f of Object.keys(files)) if (!tokens.has(f)) out.push(`${f}（${kind}）`)
  return out.sort()
}

// 清單比 PR base 多出來的列，錨點在 base 的程式裡本來就找得到的＝補登記既有種類（程式沒有新增種類），不算「種類變多」。
// 錨點在 base 找不到＝程式真的新增了這一種，照樣算。baseCtx 是用 base 的程式建的 ctx（見 buildCtx）
export const backfilledRows = (baseRows, rows, baseCtx) => {
  const had = new Set(baseRows.map(r => r.kind))
  return rows.filter(r => !had.has(r.kind) && r.tokens.length > 0 && missingAnchors([r], baseCtx).length === 0)
}
// 原生呼叫點的檔鍵照改名對照（舊相對 src 路徑 → 新路徑）換掉，同一個新路徑的處數相加；沒在對照裡的檔原樣。回傳新物件，不改傳進來的
export const renameNativeFiles = (nat, renames = {}) => Object.fromEntries(Object.entries(nat).map(([kind, files]) => {
  const out = {}
  for (const [file, n] of Object.entries(files)) {
    const key = Object.hasOwn(renames, file) ? renames[file] : file
    out[key] = (out[key] ?? 0) + n
  }
  return [kind, out]
}))
// `git diff --name-status -z -M <base> HEAD` 的輸出 → { 舊相對 src 路徑: 新相對 src 路徑 }。只收新舊都在 src-tauri/src 底下的 .rs 改名（R 開頭）。
// 搬檔（#2479）後 base 的基準檔記的是舊路徑、這張 PR 的基準檔記新路徑，沒有這份對照就會把搬檔誤判成「新增呼叫點」
const SRC_PREFIX = 'app/src-tauri/src/'
export const renamesFromNameStatus = text => {
  const f = text.split('\0')
  const out = {}
  for (let i = 0; i < f.length;) {
    const status = f[i]
    if (!status) { i++; continue }
    const paired = status[0] === 'R' || status[0] === 'C'   // 改名與複製後面接兩個路徑，其餘接一個
    const [from, to] = [f[i + 1], paired ? f[i + 2] : undefined]
    i += paired ? 3 : 2
    if (status[0] === 'R' && from?.startsWith(SRC_PREFIX) && to?.startsWith(SRC_PREFIX) && from.endsWith('.rs') && to.endsWith('.rs')) out[from.slice(SRC_PREFIX.length)] = to.slice(SRC_PREFIX.length)
  }
  return out
}
// 和 base 的基準比：種類數先扣掉補登記的列；基準裡 base 還沒記的原生類（新加的掃描樣式），用 base 的程式照現在的樣式掃出來的數字當基準
// renames（選用）：base 的檔搬到哪（舊相對 src 路徑 → 新路徑），比之前先把 base 的檔鍵換成新路徑；沒給＝照舊
export const compareToBase = ({ mainGolden, golden, backfilled, baseNativeSites, renames = {}, revealed = 0 }) => {
  const mainNative = renameNativeFiles({ ...Object.fromEntries(Object.keys(golden.native ?? {}).filter(k => !(k in (mainGolden.native ?? {}))).map(k => [k, baseNativeSites[k] ?? {}])), ...(mainGolden.native ?? {}) }, renames)
  // 大檔切成「本檔＋同名資料夾的子模組」（#2479 清債）：子模組檔的處數算回 base 裡的本檔，總數照樣只准降
  const fold = (nat, baseNat) => Object.fromEntries(Object.entries(nat ?? {}).map(([kind, files]) => {
    const out = {}
    for (const [file, n] of Object.entries(files)) {
      const parent = file.replace(/\/[^/]+\.rs$/, '.rs')
      const key = parent !== file && (baseNat?.[kind]?.[parent] ?? 0) > 0 ? parent : file
      out[key] = (out[key] ?? 0) + n
    }
    return [kind, out]
  }))
  return diffFlat(flattenSites({ ...mainGolden, oldClasses: mainGolden.oldClasses + revealed, native: mainNative }),flattenSites({ ...golden, native: fold(golden.native, mainNative), kinds: golden.kinds - backfilled }))
}
export const buildCtx = rootDir => {
  const texts = readUiTexts(rootDir)
  return {
    extraClasses: scanExtraClasses(rootDir), nativeSites: scanNative(rootDir).sites, classNames: new Set(scanUi(rootDir).classes.keys()), uiFiles: texts,
    uiTextOf: t => texts.some(f => f.text.includes(t)), fileExists: t => fs.existsSync(path.join(rootDir, t)),
  }
}

const ctx = {
  extraClasses: extras, nativeSites: native.sites, classNames: new Set(hintScan.classes.keys()), uiFiles: uiTexts,
  uiTextOf: t => uiTexts.some(f => f.text.includes(t)), fileExists: t => fs.existsSync(path.join(root, t)),
}
const actual = { classKinds: extras, native: native.sites, kinds: registry.rows.length, oldClasses: Object.keys(classGolden.classes).length }

test('#2425 提示清單：前提（清單讀得到、格式對、掃得到東西，否則守門是空的）', () => {
  assert.ok(doc, '找不到 docs/提示清單.md')
  assert.equal(registry.tables, 1, '表頭要是「種類｜平台｜位置｜元件｜狀態」，而且只能有一張')
  assert.ok(registry.rows.length >= 20, `清單只有 ${registry.rows.length} 列（被截掉了？）`)
  assert.deepEqual(checkRegistryFormat(registry), [])
  assert.ok(uiTexts.length > 50 && native.rustFiles > 50 && native.ktFiles >= 5, `掃到 ui ${uiTexts.length} 檔、Rust ${native.rustFiles} 檔、Kotlin ${native.ktFiles} 檔`)
  for (const k of Object.keys(EXTRA_CLASS_KEYS)) assert.ok(extras[k].classes.length > 0, `掃不到 .${k}（掃描壞了？）`)
  for (const kind of ['rust-dialog', 'rust-tray-tooltip', 'rust-toast-window', 'kotlin-notification', 'kotlin-biometric', 'kotlin-permission', 'kotlin-qr-scan', 'rust-askpass-window']) assert.ok(Object.keys(native.sites[kind]).length > 0, `掃不到 ${kind} 的呼叫點（掃描壞了？）`)
})

test('#2425 提示清單檔頭寫明唯一來源、守門檔與跑法', () => {
  assert.match(doc, /唯一來源/)
  assert.match(doc, /hint-registry\.test\.mjs/)
  assert.match(doc, /hint-classes\.test\.mjs/)
  assert.match(doc, /node --test test\/ui\/hint-registry\.test\.mjs/)
})

test('#2425 清單→程式：清單每一列的錨點（class、元件名、原生檔）在程式裡都找得到', () => {
  const miss = missingAnchors(registry.rows, ctx).map(m => `「${m.row}」的錨點 \`${m.token}\`：${m.why}`)
  assert.deepEqual(miss, [], `這些清單列對不上程式。程式裡已經沒有這一種就刪掉那一列（並把基準的種類數改小）；改名了就改元件欄。${HOW}`)
})

test('#2425 程式→清單：程式裡掃到的每一類（.sys、.typing、.unread、.dlg、m-banner、獨立 toast 視窗、原生對話框、系統匣、Kotlin 通知與生物辨識…）都對得到清單某一列', () => {
  const un = unlistedSites(registry.rows, ctx)
  assert.deepEqual(un, [], `程式裡有這些提示來源，docs/提示清單.md 沒有哪一列的「元件」欄用反引號寫它。新增一種提示要先在清單登記一列（種類、平台、位置、元件、狀態），再改基準。${HOW}`)
})

test('#2425 只准往下降：清單種類數、舊 class 總數不能比基準多；變少了要把基準改小', () => {
  const d = diffFlat(flattenSites({ kinds: golden.kinds, oldClasses: golden.oldClasses }), flattenSites({ kinds: actual.kinds, oldClasses: actual.oldClasses }))
  assert.deepEqual(d.grew, [], `不准往上加：新的提示樣式要用 AsnStatus／AsnNote（見畫面規範〈四之一〉）。${HOW}`)
  assert.deepEqual(d.shrank, [], '變少是好事：請把 test/golden/hint-registry.json 的數字改成現在的數字（棘輪）')
})

test('#2425 不帶關鍵字的 class（.sys、.typing、.unread、.dlg、m-banner）：不准有新 class、用處不准增加；少了要改基準', () => {
  const d = diffFlat(flattenSites({ classKinds: golden.classKinds }), flattenSites({ classKinds: actual.classKinds }))
  assert.deepEqual(d.grew, [], `出現新的 class 或用處變多。先在 docs/提示清單.md 登記（或改用 AsnStatus／AsnNote／AsnToast），再改基準。${HOW}`)
  assert.deepEqual(d.shrank, [], '這些已經少了，請把 test/golden/hint-registry.json 的 classKinds 改成現在的數字')
})

test('#2425 原生提示（Rust 對話框、系統通知、系統匣、獨立 toast 視窗、Kotlin 通知與生物辨識、震動）：不准有新呼叫點；少了要改基準', () => {
  const d = diffFlat(flattenSites({ native: golden.native }), flattenSites({ native: actual.native }))
  assert.deepEqual(d.grew, [], `出現新的原生呼叫點。先在 docs/提示清單.md 登記一列（元件欄寫檔名），再改基準。${HOW}`)
  assert.deepEqual(d.shrank, [], '這些呼叫點已經少了，請把 test/golden/hint-registry.json 的 native 改成現在的數字')
  assert.deepEqual(Object.keys(golden.native).sort(), Object.keys(NATIVE_KINDS).sort(), '基準要列出每一類原生提示（沒有呼叫點就是空物件）')
})

// ── 和 PR 的 base 比：基準檔只准往下降（手改基準偷加會紅）。base 上還沒有這個檔時略過 ──
test('#2425 基準檔只准往下降：每個數字都不能比 PR base（或本機 origin/main）上的基準大（該處還沒有基準檔時略過）', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有 hint-registry 基準檔（第一次加入）`); return }
  const main = JSON.parse(showAt(root, ref, GOLDEN_GIT))
  // 補登記不算變多：清單新增的列、錨點在 base 的程式裡本來就找得到的，種類數扣掉；程式新增的種類（base 找不到錨點）照算
  let baseDoc = ''
  try { baseDoc = showAt(root, ref, DOC_GIT).replace(/\r\n/g, '\n') } catch { /* base 沒有清單：全部新列都要靠錨點證明 */ }
  const baseClasses = JSON.parse(showAt(root, ref, 'app/test/golden/hint-classes.json'))
  const b = extractBase(REPO, ref)
  let backfilled; let baseNativeSites; let revealed
  try {
    const baseCtx = buildCtx(b.root)
    backfilled = backfilledRows(parseRegistry(baseDoc).rows, registry.rows, baseCtx).length
    baseNativeSites = baseCtx.nativeSites
    revealed = Object.keys(withScanned(baseClasses, scanUi(b.root)).classes).length - Object.keys(baseClasses.classes).length
  } finally { b.cleanup() }
  // 這張 PR 搬了哪些 Rust 檔（base → HEAD 的改名）：base 的基準檔記舊路徑，比之前先換成新路徑。CI 的 HEAD 是 PR 的合併提交，兩者之間就是這張 PR 的變動
  const renames = renamesFromNameStatus(gitAt(REPO, ['diff', '--name-status', '-z', '-M', ref, 'HEAD']))
  const d = compareToBase({ mainGolden: main, golden, backfilled, baseNativeSites, renames, revealed })
  assert.deepEqual(d.grew, [], `基準檔只准減少：這些數字比 base 大。清單補登記 base 程式裡本來就有的種類可以過（錨點在 base 找得到），程式新增的種類不行。${HOW}`)
})

// ── 偵測與比對邏輯是真的（假資料；還原驗證的自動版）──
test('#2425 偵測是真的：新的 .sys／.typing2／.unread／.dlg／m-banner class 抓得到，role 上的一般 class、一般字眼不誤抓', () => {
  const run = (text, rel = 'ui/x.html') => scanSources([{ rel, text }], { re: EXTRA_RE, roleAny: false })
  const names = (text, rel) => [...run(text, rel).classes.keys()].sort()
  assert.deepEqual(names('<div class="xx-sys-new">a</div>'), ['xx-sys-new'])
  assert.deepEqual(names('<i class="typing2 plain">'), ['typing2'])
  assert.deepEqual(names('<span :class="{ unread: n > 0 }">'), ['unread'])
  assert.deepEqual(names('.dlg-back{} .dlg .t{} .m-banner-act{} .systems{} .typist{}', 'ui/x.css'), ['dlg', 'dlg-back', 'm-banner-act'])
  assert.deepEqual(names('<p role="status" class="plain big">'), [], 'role 上的一般 class 不歸這一關')
  assert.deepEqual(names(`el.className = 'sys nudge'; log('typing')`, 'ui/x.js'), ['sys'])
  assert.equal(run('<i class="sys">a</i><i class="sys">b</i>').uses.get('sys'), 2)
})

test('#2425 偵測是真的：Rust 原生呼叫點只掃正式碼（測試模組之前），註解不算；Kotlin 去掉註解與 import', () => {
  const dlg = NATIVE_KINDS['rust-dialog'].re
  assert.equal(countMatches(rustProd('fn a(){ app.dialog().message("x"); }\n// app.dialog()\n'), dlg), 1)
  assert.equal(countMatches(rustProd('fn a(){}\n#[cfg(test)]\nmod t { fn b(){ app.dialog(); } }\n'), dlg), 0, '測試區塊不算')
  assert.equal(countMatches(rustProd('#[cfg(test)]\nmod test_guard;\nfn real(){ app.dialog(); }\n#[cfg(test)]\n#[allow(dead_code)]\nmod tests {\n fn b(){ app.dialog(); }\n}\n'), dlg), 1, '單行掛測試檔的 #[cfg(test)] 不能把後面的正式碼切掉（lib.rs 第 27 行就是）')
  assert.equal(countMatches(rustProd('fn a(){ let s = tray.set_tooltip(Some("x")); let t = b.tooltip("y"); }'), NATIVE_KINDS['rust-tray-tooltip'].re), 2)
  assert.equal(countMatches(rustProd('let u = "toast.html?cid=1";'), NATIVE_KINDS['rust-toast-window'].re), 1)
  assert.equal(countMatches(rustProd('use tauri_plugin_notification::NotificationExt; app.notification().builder();'), NATIVE_KINDS['rust-notification'].re), 3)
  const kt = stripKotlin('import androidx.core.app.NotificationCompat\n// NotificationCompat.Builder(ctx)\nval n = NotificationCompat.Builder(ctx, ID)\nNotificationManagerCompat.from(ctx).notify(TAG, 1, n)\n')
  assert.equal(countMatches(kt, NATIVE_KINDS['kotlin-notification'].re), 2)
  assert.equal(countMatches(stripKotlin('val p = BiometricPrompt(a, e, cb)\nval i = km.createConfirmDeviceCredentialIntent(t, d)\nprivate var q: BiometricPrompt? = null'), NATIVE_KINDS['kotlin-biometric'].re), 2)
})

test('#2425 偵測是真的：測試模組後面的正式碼要算（account.rs、fail_notice.rs、term.rs 的形狀），模組裡的不算', () => {
  const dlg = NATIVE_KINDS['rust-dialog'].re
  const src = 'fn a(){ app.dialog(); }\n#[cfg(test)]\nmod tests {\n  fn t(){ app.dialog(); }\n}\nfn after(){ app.dialog(); }\n'
  assert.equal(countMatches(rustProd(src), dlg), 2, '前面一處加後面一處；模組裡那處不算')
})

test('#2425 偵測是真的：檔裡有兩個測試模組時兩個都不算，夾在中間與後面的正式碼都算', () => {
  const dlg = NATIVE_KINDS['rust-dialog'].re
  const src = '#[cfg(test)]\nmod t1 { fn x(){ app.dialog(); } }\nfn mid(){ app.dialog(); }\n#[cfg(test)]\n#[allow(dead_code)]\nmod t2 { fn y(){ app.dialog(); } }\nfn tail(){ app.dialog(); }\n'
  assert.equal(countMatches(rustProd(src), dlg), 2, '中間一處與最後一處')
  assert.equal(rustProd(src).split('\n').length, src.split('\n').length, '行數不變')
})

test('#2425 偵測是真的：測試模組裡的字串、註解、字元字面含 { } 時大括號配對不會錯', () => {
  const dlg = NATIVE_KINDS['rust-dialog'].re
  const body = 'let a = "}}"; let b = \'}\'; let c = \'{\'; let d = r#"} " {"#; // }\n /* { */ fn f<\'a>(x: &\'a str){ app.dialog(); }'
  const src = 'fn first(){ app.dialog(); }\n#[cfg(test)]\nmod tests {\n  fn t(){ ' + body + ' }\n}\nfn after(){ app.dialog(); }\n'
  assert.equal(countMatches(rustProd(src), dlg), 2, '模組裡的 } { 不能讓模組提早結束，也不能讓它吃掉後面的正式碼')
})

test('#2425 比對邏輯：基準多、少各抓得到；清單多一列、少一列各抓得到', () => {
  const b = flattenSites({ kinds: 27, oldClasses: 142, classKinds: { sys: { classes: ['sys'], uses: 3 } }, native: { 'rust-dialog': { 'device/presence.rs': 1 } } })
  const same = flattenSites({ kinds: 27, oldClasses: 142, classKinds: { sys: { classes: ['sys'], uses: 3 } }, native: { 'rust-dialog': { 'device/presence.rs': 1 } } })
  assert.deepEqual(diffFlat(b, same), { grew: [], shrank: [] })
  const more = flattenSites({ kinds: 27, oldClasses: 142, classKinds: { sys: { classes: ['sys', 'xx-sys-new'], uses: 4 } }, native: { 'rust-dialog': { 'device/presence.rs': 1, 'new.rs': 1 } } })
  assert.equal(diffFlat(b, more).grew.length, 3, '新 class、用處變多、新檔')
  assert.equal(diffFlat(b, flattenSites({ kinds: 27, oldClasses: 141 })).shrank.length > 0, true, '舊 class 少了要改基準')
  assert.equal(diffFlat(flattenSites({ oldClasses: 141 }), flattenSites({ oldClasses: 142 })).grew.length, 1, '基準改成 141，實際 142：紅')
  const rows = [{ kind: '甲', tokens: ['.sys', 'device/presence.rs'] }, { kind: '乙', tokens: ['.ghost-kind'] }]
  const ex = { sys: { classes: ['sys'], uses: 1 }, typing: { classes: [], uses: 0 } }
  const nat = { 'rust-dialog': { 'device/presence.rs': 1, 'lib.rs': 2 } }
  const c = { extraClasses: ex, nativeSites: nat, classNames: new Set(), uiFiles: [], uiTextOf: () => false, fileExists: () => false }
  assert.deepEqual(missingAnchors(rows, c).map(m => m.token), ['.ghost-kind'], '清單有、程式沒有：紅')
  assert.deepEqual(unlistedSites(rows, c), ['lib.rs（rust-dialog）'], '程式有、清單沒有：紅')
})

test('#2425 清單格式的檢查：缺欄、重複、不認得的平台／位置／狀態、沒有錨點都抓得到', () => {
  const head = `| ${REGISTRY_HEADER.join(' | ')} |\n|---|---|---|---|---|\n`
  const ok = '| 甲 | 電腦 | D | `AsnToast` | 已搬 |\n'
  assert.deepEqual(checkRegistryFormat(parseRegistry(head + ok)), [])
  const bad = text => checkRegistryFormat(parseRegistry(head + text)).length
  assert.equal(bad(ok + ok), 1, '種類重複')
  assert.equal(bad('| 甲 | 平板 | D | `AsnToast` | 已搬 |\n'), 1)
  assert.equal(bad('| 甲 | 電腦 | H | `AsnToast` | 已搬 |\n'), 1)
  assert.equal(bad('| 甲 | 電腦 | D | `AsnToast` | 做完了 |\n'), 1)
  assert.equal(bad('| 甲 | 電腦 | D | AsnToast | 已搬 |\n'), 1, '元件欄沒有反引號錨點')
  assert.equal(bad('| 甲 | 電腦 | D | `AsnToast` |\n'), 1, '少一欄')
  assert.equal(bad('| 甲 | 電腦、手機 | B／A | `AsnNote` | 部分 |\n'), 0, '多位置用／連接')
  assert.equal(checkRegistryFormat(parseRegistry('# 沒有表\n')).length, 1)
})

// ── 補登記放行、真新增照擋（#2651 要把清單從 27 列補到 40 列；補的都是程式裡早就有的）──
const fakeCtx = (over = {}) => ({ extraClasses: {}, nativeSites: {}, classNames: new Set(), uiFiles: [], uiTextOf: () => false, fileExists: () => false, ...over })
const row = (kind, ...tokens) => ({ kind, tokens })
const baseGolden = { kinds: 2, oldClasses: 10, classKinds: {}, native: { 'rust-dialog': { 'device/presence.rs': 1 } } }

test('#2425 補登記：清單多一列、錨點在 base 的程式裡本來就找得到 → 不算種類變多（綠）', () => {
  const baseCtx = fakeCtx({ classNames: new Set(['old-note']) })
  const baseRows = [row('甲', '.old-note'), row('乙', '.old-note')]
  const rows = [...baseRows, row('丙（補登記）', '.old-note')]
  const bf = backfilledRows(baseRows, rows, baseCtx)
  assert.deepEqual(bf.map(r => r.kind), ['丙（補登記）'])
  const d = compareToBase({ mainGolden: baseGolden, golden: { ...baseGolden, kinds: 3 }, backfilled: bf.length, baseNativeSites: {} })
  assert.deepEqual(d, { grew: [], shrank: [] })
})

test('#2425 程式真的新增種類：清單多一列、錨點在 base 找不到 → 種類變多（紅）', () => {
  const baseCtx = fakeCtx({ classNames: new Set(['old-note']) })
  const baseRows = [row('甲', '.old-note'), row('乙', '.old-note')]
  const rows = [...baseRows, row('丙（新增）', '.brand-new-note')]
  const bf = backfilledRows(baseRows, rows, baseCtx)
  assert.deepEqual(bf, [], 'base 沒有這個 class，不能當補登記')
  const d = compareToBase({ mainGolden: baseGolden, golden: { ...baseGolden, kinds: 3 }, backfilled: bf.length, baseNativeSites: {} })
  assert.equal(d.grew.length, 1)
  assert.match(d.grew[0], /清單種類數/)
  // 補登記一列、又真新增一列：只放行補登記那一列
  const both = backfilledRows(baseRows, [...rows, row('丁（補登記）', '.old-note')], baseCtx)
  assert.equal(both.length, 1)
  assert.equal(compareToBase({ mainGolden: baseGolden, golden: { ...baseGolden, kinds: 4 }, backfilled: both.length, baseNativeSites: {} }).grew.length, 1)
})

test('#2425 補登記：原生檔與元件名也看 base；base 已有的列同名不算新列；沒有錨點的列不能混過去', () => {
  const baseCtx = fakeCtx({ nativeSites: { 'kotlin-permission': { 'CallVoice.kt': 1 } }, uiTextOf: t => t === 'AsnToast' })
  const baseRows = [row('甲', '.x')]
  assert.equal(backfilledRows(baseRows, [row('乙', 'CallVoice.kt')], baseCtx).length, 1)
  assert.equal(backfilledRows(baseRows, [row('乙', 'NewThing.kt')], baseCtx).length, 0, 'base 沒有這個原生檔的呼叫點')
  assert.equal(backfilledRows(baseRows, [row('乙', 'AsnToast')], baseCtx).length, 1)
  assert.equal(backfilledRows(baseRows, [row('乙', 'AsnNewComp')], baseCtx).length, 0)
  assert.equal(backfilledRows(baseRows, [row('甲', 'CallVoice.kt')], baseCtx).length, 0, '同名的列 base 已經有，不是新列')
  assert.equal(backfilledRows(baseRows, [row('乙')], baseCtx).length, 0, '沒有錨點的列不放行')
  assert.equal(backfilledRows(baseRows, [row('乙', 'CallVoice.kt', 'NewThing.kt')], baseCtx).length, 0, '一列有一個錨點在 base 找不到就不放行')
})

test('#2425 base 的基準檔還沒記的原生類（新加的掃描樣式）：用 base 的程式掃出來的數字當基準；程式多了照樣紅', () => {
  const golden = { ...baseGolden, native: { 'rust-dialog': { 'device/presence.rs': 1 }, 'kotlin-permission': { 'CallVoice.kt': 1 } } }
  assert.deepEqual(compareToBase({ mainGolden: baseGolden, golden, backfilled: 0, baseNativeSites: { 'kotlin-permission': { 'CallVoice.kt': 1 } } }), { grew: [], shrank: [] })
  const more = compareToBase({ mainGolden: baseGolden, golden, backfilled: 0, baseNativeSites: {} })
  assert.equal(more.grew.length, 1, 'base 的程式裡沒有這個呼叫點，是這張 PR 新增的')
  const grown = { ...golden, native: { ...golden.native, 'kotlin-permission': { 'CallVoice.kt': 2 } } }
  assert.equal(compareToBase({ mainGolden: baseGolden, golden: grown, backfilled: 0, baseNativeSites: { 'kotlin-permission': { 'CallVoice.kt': 1 } } }).grew.length, 1)
  // 舊的原生類照舊用 base 的基準檔：加一處就紅
  assert.equal(compareToBase({ mainGolden: baseGolden, golden: { ...baseGolden, native: { 'rust-dialog': { 'device/presence.rs': 2 } } }, backfilled: 0, baseNativeSites: {} }).grew.length, 1)
})

test('#2810 掃描器看得更多時：舊 class 總數的比較對象加上 base 程式裡本來就有的，再多照樣紅', () => {
  const at = oldClasses => compareToBase({ mainGolden: baseGolden, golden: { ...baseGolden, oldClasses }, backfilled: 0, baseNativeSites: {}, revealed: 3 })
  assert.deepEqual(at(13), { grew: [], shrank: [] })
  assert.equal(at(14).grew.length, 1)
})

test('#2425 偵測是真的：手機權限詢問、掃 QR 畫面、未知來源安裝設定頁、askpass 視窗的呼叫樣式抓得到，註解與一般字眼不誤抓', () => {
  const perm = NATIVE_KINDS['kotlin-permission'].re
  const kt = stripKotlin('import androidx.core.app.ActivityCompat\n// ActivityCompat.requestPermissions(a, p, 1)\nActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)\nval l = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }\noverride fun onRequestPermissionsResult(a: Int) {}\n')
  assert.equal(countMatches(kt, perm), 2, '兩種詢問方式各一處；onRequestPermissionsResult（收結果）不算')
  const qr = NATIVE_KINDS['kotlin-qr-scan'].re
  assert.equal(countMatches(stripKotlin('class FingerprintScanActivity : AppCompatActivity() {}\nIntent(activity, FingerprintScanActivity::class.java)\n'), qr), 1, '只算宣告，開它的那行不另算')
  const unk = NATIVE_KINDS['kotlin-unknown-source'].re
  assert.equal(countMatches(stripKotlin('val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, uri)\n// ACTION_MANAGE_UNKNOWN_APP_SOURCES\n'), unk), 1)
  const ask = NATIVE_KINDS['rust-askpass-window'].re
  assert.equal(countMatches(rustProd('let b = WebviewWindowBuilder::new(&a, label(id), WebviewUrl::App(format!("pages/askpass/askpass.html?id={id}").into()));\n// WebviewUrl::App("pages/askpass/askpass.html")\nlet c = WebviewUrl::App("other.html".into());\n'), ask), 1)
})

test('#2425 真的程式：三個原生溝通點在清單和基準裡都有，且掃得到', () => {
  const at = (kind, file) => native.sites[kind][file]
  assert.equal(at('kotlin-permission', 'CallVoice.kt'), 1)
  assert.equal(at('kotlin-permission', 'FingerprintScanActivity.kt'), 1)
  assert.equal(at('kotlin-qr-scan', 'FingerprintScanActivity.kt'), 1)
  assert.equal(at('rust-askpass-window', 'askpass/dialog.rs'), 1)
  const tokens = new Set(registry.rows.flatMap(r => r.tokens))
  for (const f of ['CallVoice.kt', 'FingerprintScanActivity.kt', 'askpass/dialog.rs']) assert.ok(tokens.has(f), `清單沒有登記 ${f}`)
})

const HINT_CATEGORIES = ['告知', '問題', '選項', '確認', '輸入']
const categoryOf = kind => /^【([^】]*)】/.exec(kind)?.[1] ?? ''
function checkCategories(rows) {
  const errs = []
  for (const r of rows) {
    const where = `第 ${r.line} 行「${r.kind}」`
    const c = categoryOf(r.kind)
    if (!c) errs.push(`${where}的種類沒有以「【類別】」開頭，類別只能是：${HINT_CATEGORIES.join('、')}`)
    else if (!HINT_CATEGORIES.includes(c)) errs.push(`${where}的類別「${c}」不是五類之一，只能是：${HINT_CATEGORIES.join('、')}`)
  }
  return errs
}
const countCategories = rows => Object.fromEntries(HINT_CATEGORIES.map(c => [c, rows.filter(r => categoryOf(r.kind) === c).length]))

test('#4274 清單每一列的種類都以五類之一開頭（【告知】【問題】【選項】【確認】【輸入】）', () => {
  assert.deepEqual(checkCategories(registry.rows), [], `類別打錯、改名、漏標或多出第六類都要改回五類之一；真的要加一類，先改清單檔頭的五類定義，再改這支守門與基準。${HOW}`)
})

test('#4274 各類列數跟基準一樣，五類加總等於種類數', () => {
  assert.deepEqual(Object.keys(golden.categories ?? {}), HINT_CATEGORIES, '基準檔的 categories 要正好是五類，順序照清單檔頭')
  assert.deepEqual(countCategories(registry.rows), golden.categories, `清單的各類列數跟基準不同：列改了類別、加了或刪了列，就把 categories 改成現在的數字，並在 PR 說明寫為什麼。${HOW}`)
  assert.equal(Object.values(golden.categories).reduce((a, b) => a + b, 0), golden.kinds, '基準檔 categories 加總要等於 kinds')
})

test('#4274 偵測是真的：改名一類、拿掉類別、多出第六類、類別間搬列都抓得到', () => {
  const head = `| ${REGISTRY_HEADER.join(' | ')} |\n|---|---|---|---|---|\n`
  const rowOf = kind => `| ${kind} | 電腦 | D | \`AsnToast\` | 已搬 |\n`
  const rows = text => parseRegistry(head + text).rows
  const five = HINT_CATEGORIES.map(c => rowOf(`【${c}】甲${c}`)).join('')
  assert.deepEqual(checkCategories(rows(five)), [])
  assert.deepEqual(countCategories(rows(five)), { 告知: 1, 問題: 1, 選項: 1, 確認: 1, 輸入: 1 })
  assert.equal(checkCategories(rows(five.replace('【輸入】', '【填寫】'))).length, 1, '改名一類')
  assert.equal(checkCategories(rows(five.replace('【告知】', ''))).length, 1, '拿掉一列的類別')
  assert.equal(checkCategories(rows(five + rowOf('【通知】乙'))).length, 1, '多出第六類')
  assert.equal(checkCategories(rows(rowOf(' 【告知】前面有空白') + rowOf('告知】少左括號'))).length, 1, '少左括號；前後空白由表格解析去掉')
  assert.notDeepEqual(countCategories(rows(five.replace('【選項】', '【問題】'))), countCategories(rows(five)), '列從一類搬到另一類，列數跟著變')
})
