import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  SKIPPED_PATHS, TOOL_GENERATED, UNSCANNED_EXT, baselineGrowth, changedSince, commentGrowth, commentLines, growthBase,
  compareComments, countCommentLines, explainWorse, isScannedFile, isToolGenerated, kindOfFile, renamedSince, scanComments, scannedFiles,
} from '../../../ci/comment-lines.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

test('#4157 棘輪：這張改到的檔，註釋行數不准比合併基底多，也不准有帶註釋的新檔案（改名沿用舊路徑）', t => {
  const { ref, skip } = growthBase(repoRoot)
  if (skip) { t.skip(skip); return }
  const { base, worse } = commentGrowth(repoRoot, ref)
  assert.deepEqual(worse, [], `程式裡不再寫註釋：理由寫在 PR 說明與議題，名字取清楚、邏輯拆小；要保留的限制寫成測試。\n${explainWorse(worse, repoRoot, base)}`)
})

test('#3246 副檔名不漏：版控裡每一種副檔名，不是有掃，就是明白列在「不掃清單」', () => {
  const unknown = new Map()
  const tracked = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean)
  for (const file of tracked) {
    if (isScannedFile(file) || kindOfFile(file) !== null) continue
    const ext = path.posix.extname(file)
    if (!ext || UNSCANNED_EXT.includes(ext) || /_linux_(?:x86_64|aarch64)$/.test(file)) continue
    if (SKIPPED_PATHS.test(file) || isToolGenerated(file)) continue
    unknown.set(ext, [...(unknown.get(ext) ?? []), file])
  }
  assert.deepEqual([...unknown.keys()], [], `新的副檔名要表態：能寫註釋的加進 ci/comment-lines.mjs 的 KIND_BY_EXT，不能寫的列進 UNSCANNED_EXT。\n${[...unknown].map(([e, f]) => `${e}：${f.slice(0, 3).join('、')}`).join('\n')}`)
})

const GEN = 'app/src-tauri/gen/android/'
const OUR_KOTLIN = ['AsnBridge', 'AsnMessagingService', 'AsnPush', 'CallVoice', 'ExportPath', 'ExportedItem', 'FingerprintScan', 'FingerprintScanActivity', 'MainActivity', 'ReadAloud', 'ViewerConfirm']

test('#3246 範圍：app/src-tauri/gen/ 只排除 Tauri 產生的檔（明確清單，只寫在 TOOL_GENERATED 一處）；我們自己寫的 Kotlin 與改過的檔照掃', () => {
  for (const f of ['gradle.properties', 'settings.gradle', 'app/proguard-rules.pro', 'gradle/wrapper/gradle-wrapper.properties', 'buildSrc/build.gradle.kts',
    'buildSrc/src/main/java/tw/yooliang/asn/kotlin/BuildTask.kt', 'buildSrc/src/main/java/tw/yooliang/asn/kotlin/RustPlugin.kt',
    'app/src/main/res/values/themes.xml', 'app/src/main/res/values-night/themes.xml']) {
    assert.equal(isToolGenerated(GEN + f), true, `${f}：Tauri 產生的檔不掃`)
    assert.equal(isScannedFile(GEN + f), false)
  }
  for (const name of OUR_KOTLIN) assert.equal(isScannedFile(`${GEN}app/src/main/java/tw/yooliang/asn/${name}.kt`), true, `${name}.kt 是我們自己寫的：照掃`)
  for (const name of ['ExportPathTest', 'ExportedItemTest']) assert.equal(isScannedFile(`${GEN}app/src/test/java/tw/yooliang/asn/${name}.kt`), true)
  for (const f of ['app/build.gradle.kts', 'build.gradle.kts', 'app/src/main/AndroidManifest.xml', 'app/src/main/res/drawable/ic_launcher_background.xml', 'app/src/main/res/xml/backup_rules.xml', 'app/src/main/res/xml/data_extraction_rules.xml']) {
    assert.equal(isScannedFile(GEN + f), true, `${f}：我們改過的檔照掃`)
  }
  assert.equal(isScannedFile('app/src-tauri/src/lib.rs'), true)
  assert.equal(isScannedFile('app/src-tauri/gen2/a.rs'), true, '名字開頭像 gen 的不受影響')
  assert.equal(isToolGenerated(`${GEN}buildSrc2/a.kt`), false, '資料夾比對要整段，不能只比開頭字')
  assert.equal(isToolGenerated(`${GEN}gradle.properties.bak`), false, '單檔要整個路徑相同')
})

const TEMPLATE_BLOBS = Object.freeze({
  [`${GEN}app/proguard-rules.pro`]: '481bb434814107eb79d7a30b676d344b0df2f8ce',
  [`${GEN}app/src/main/res/values-night/themes.xml`]: '6d1edf271b74a04fc8f1f63963d6f31f9a52deb3',
  [`${GEN}app/src/main/res/values/themes.xml`]: '6d1edf271b74a04fc8f1f63963d6f31f9a52deb3',
  [`${GEN}buildSrc/build.gradle.kts`]: 'cc18ea88c4637856f399ec804bfa8f5fa967b1af',
  [`${GEN}buildSrc/src/main/java/tw/yooliang/asn/kotlin/BuildTask.kt`]: '09a45d99be1f52529885804c290b0bc2f0a99856',
  [`${GEN}buildSrc/src/main/java/tw/yooliang/asn/kotlin/RustPlugin.kt`]: '3309f1cc4b4435998e33df8d0be8e223108fb6cc',
  [`${GEN}gradle.properties`]: '9e6e7b95e80eba8a6b5e1367cbea39b8f14c9aee',
  [`${GEN}gradle/wrapper/gradle-wrapper.jar`]: 'b1b8ef56b44f16b14dc800fa8103a6d89abb526f',
  [`${GEN}gradle/wrapper/gradle-wrapper.properties`]: '86286977680bee04e2a291b63de55c42fdc281ae',
  [`${GEN}settings.gradle`]: '39391166fb1cbf120ba1e604338702f148eb7966',
})

const blobsOf = (repoDir, files) => {
  const ids = execFileSync('git', ['hash-object', '--', ...files], { cwd: repoDir, encoding: 'utf8' }).trim().split('\n')
  return Object.fromEntries(files.map((f, i) => [f, ids[i]]))
}

test('#3264 範圍：被排除的產生檔和登記的範本逐字相同（改一個英文字、加檔、少檔都紅）', () => {
  const listed = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0').filter(f => f && isToolGenerated(f))
  const files = [...new Set(listed)].sort()
  assert.deepEqual(files, Object.keys(TEMPLATE_BLOBS).sort(), 'TOOL_GENERATED 底下的檔和登記的不一樣：多出來的檔要照掃（把清單改精確），少掉的要從清單與指紋表拿掉')
  assert.deepEqual(blobsOf(repoRoot, files), TEMPLATE_BLOBS, '被排除的產生檔內容變了：不是 Tauri 重新產生的就改回去；要自己改它，就從 TOOL_GENERATED 拿掉照掃。是 Tauri 升版重新產生的，才更新指紋表')
  for (const p of TOOL_GENERATED) assert.ok(files.some(f => (p.endsWith('/') ? f.startsWith(p) : f === p)), `${p}：版控裡已經沒有這個檔，請從 TOOL_GENERATED 拿掉`)
})

test('#3246 範圍：我們自己寫的 Kotlin 有掃，被排除的產生檔不掃', () => {
  const scanned = scannedFiles()
  assert.ok(scanned.includes(`${GEN}app/src/main/java/tw/yooliang/asn/AsnBridge.kt`), 'AsnBridge.kt 要在掃描範圍裡')
  assert.deepEqual(scanned.filter(isToolGenerated), [], '掃描範圍裡不留被排除的產生檔')
  const ours = scanned.filter(f => f.startsWith(`${GEN}app/src/`) && f.endsWith('.kt'))
  assert.ok(ours.length >= 10, `自己寫的 Kotlin 應該有十幾個在掃描範圍裡，現在 ${ours.length} 個`)
})

test('#3246 範圍：掃描的是版控裡的程式檔，vendor、node_modules、*.min.js、archive、docs、patches 不掃', () => {
  assert.equal(isScannedFile('app/ui/lib/a.mjs'), true)
  assert.equal(isScannedFile('supabase/migrations/1.sql'), true)
  assert.equal(isScannedFile('supabase/rollback/1.sql'), true)
  assert.equal(isScannedFile('app/ui/vendor/x.js'), false)
  assert.equal(isScannedFile('app/node_modules/x/y.js'), false)
  assert.equal(isScannedFile('app/ui/x.min.js'), false)
  assert.equal(isScannedFile('docs/a.mjs'), false)
  assert.equal(isScannedFile('patches/wezterm/a.patch'), false)
  assert.equal(isScannedFile('README.md'), false)
  assert.ok(scannedFiles().includes('ci/comment-lines.mjs'), '掃描器自己也在範圍內')
  assert.ok(scannedFiles().includes('supabase/functions/relay/index.ts'))
})

const n = (text, kind) => countCommentLines(text, kind)

test('#3246 自證 JS／TS：整行、行尾、區塊（每行各算）都算；字串、樣板、正規式裡的 // 不算', () => {
  assert.equal(n('const a = 1', 'js'), 0)
  assert.equal(n('// 說明\nconst a = 1', 'js'), 1)
  assert.equal(n('const a = 1 // 行尾', 'js'), 1)
  assert.equal(n('/* 一行 */ const a = 1', 'js'), 1)
  assert.equal(n('/**\n * 第一行\n * 第二行\n */\nconst a = 1', 'js'), 4)
  assert.equal(n("const u = 'http://x.test/a'", 'js'), 0)
  assert.equal(n('const u = `http://x.test/${a}`', 'js'), 0)
  assert.equal(n('const r = /a\\/\\/b/', 'js'), 0)
  assert.equal(n("const s = '/* 不是註釋 */'", 'js'), 0)
  assert.equal(n('const t = `\n// 樣板字串裡的\n`', 'js'), 0)
  assert.equal(n('a(); // 一\nb(); // 二\n// 三', 'js'), 3)
  assert.equal(n('// 說明\r\nconst a = 1\r\n', 'js'), 1, 'CRLF 的檔也一樣')
})

test('#3246 自證 Rust：// /// //! 與巢狀 /* */ 都算；字串、原始字串、字元裡的不算；屬性不算', () => {
  assert.equal(n('fn a() {}', 'rs'), 0)
  assert.equal(n('// 說明\nfn a() {}', 'rs'), 1)
  assert.equal(n('/// 文件\nfn a() {}', 'rs'), 1)
  assert.equal(n('//! 模組\nfn a() {}', 'rs'), 1)
  assert.equal(n('fn a() {} // 行尾', 'rs'), 1)
  assert.equal(n('/* 外 /* 內 */ 外 */\nfn a() {}', 'rs'), 1)
  assert.equal(n('let s = "// 字串";', 'rs'), 0)
  assert.equal(n('let s = r#"// 原始\n/* 字串 */"#;', 'rs'), 0)
  assert.equal(n("let c = '/';\nlet d = '\"'; // 行尾", 'rs'), 1)
  assert.equal(n('#![allow(dead_code)]\n#[allow(clippy::x)]\nfn a() {}', 'rs'), 0)
})

test('#3246 自證 SAFETY：unsafe 區塊上面的 // SAFETY: 也算註釋，不放行（擁有者要全面禁止）', () => {
  assert.equal(n('// SAFETY: 指標有效\nunsafe { f() }', 'rs'), 1)
  assert.equal(n('unsafe { f() } // SAFETY: 指標有效', 'rs'), 1)
  assert.deepEqual(commentLines('// SAFETY: 指標有效\nunsafe { f() }', 'rs'), [{ line: 1, text: 'SAFETY: 指標有效' }])
})

test('#3246 自證 SQL：-- 與 /* */ 算；單引號字串裡的不算；$$ 函式本體是程式，裡面的註釋照算', () => {
  assert.equal(n('select 1;', 'sql'), 0)
  assert.equal(n('-- 說明\nselect 1;', 'sql'), 1)
  assert.equal(n('select 1; -- 行尾', 'sql'), 1)
  assert.equal(n('/* 多行\n說明 */\nselect 1;', 'sql'), 2)
  assert.equal(n("select '--不是註釋', 'a/*b*/c';", 'sql'), 0)
  assert.equal(n('create function f() returns int as $$\nbegin\n  return 1; -- 函式本體裡的行尾註釋\nend;\n$$ language plpgsql;', 'sql'), 1)
  assert.equal(n("create function f() returns text as $body$ select '--不是註釋' $body$ language sql;", 'sql'), 0)
})

test('#3246 自證 CSS／HTML／XML：/* */、<!-- -->、<style>、<script> 裡的註釋都算；屬性與字串裡的不算', () => {
  assert.equal(n('a { color: red }', 'css'), 0)
  assert.equal(n('/* 說明 */\na { color: red }', 'css'), 1)
  assert.equal(n('a { background: url("data:image/svg+xml;utf8,/*x*/") }', 'css'), 0)
  assert.equal(n('<div>x</div>', 'html'), 0)
  assert.equal(n('<!-- 說明 -->\n<div>x</div>', 'html'), 1)
  assert.equal(n('<script>\nconst a = 1 // 行尾\n</script>', 'html'), 1)
  assert.equal(n('<style>\n/* 說明 */\na { color: red }\n</style>', 'html'), 1)
  assert.equal(n('<a href="http://x.test/">x</a>', 'html'), 0)
  assert.equal(n('<!-- 說明 -->\n<resources/>', 'xml'), 1)
})

test('#3246 自證 shell／YAML／TOML／Python／properties／unit：# 開頭或空白後的 # 算；字串、$#、變數展開裡的不算', () => {
  assert.equal(n('echo hi', 'sh'), 0)
  assert.equal(n('# 說明\necho hi', 'sh'), 1)
  assert.equal(n('echo hi # 行尾', 'sh'), 1)
  assert.equal(n('echo "a # b"; echo $# ${#a}', 'sh'), 0)
  assert.equal(n('echo a#b', 'sh'), 0)
  assert.equal(n('a: 1', 'yml'), 0)
  assert.equal(n('# 說明\na: 1\nb: 2 # 行尾\nc: "x # y"\nd: a#b', 'yml'), 2)
  assert.equal(n('a = 1\n# 說明\nb = "x # y"', 'toml'), 1)
  assert.equal(n('x = 1  # 行尾\ny = "#"', 'py'), 1)
  assert.equal(n('# 說明\n! 說明\na=b#c', 'props'), 2)
  assert.equal(n('[Unit]\n# 說明\n; 說明\nExecStart=/bin/a #b', 'unit'), 2)
})

test('#3246 自證 允許清單：只放行工具指令（@ts-*、eslint-*、deno-lint-ignore、SPDX、shebang、編碼宣告），其餘一律算', () => {
  assert.equal(n('// @ts-ignore\nconst a = 1', 'js'), 0)
  assert.equal(n('// @ts-expect-error\nconst a = 1', 'js'), 0)
  assert.equal(n('// eslint-disable-next-line no-control-regex\nconst a = 1', 'js'), 0)
  assert.equal(n('// deno-lint-ignore no-explicit-any\nconst a = 1', 'js'), 0)
  assert.equal(n('// SPDX-License-Identifier: MIT\nconst a = 1', 'js'), 0)
  assert.equal(n('/// <reference lib="deno.ns" />\nconst a = 1', 'js'), 0)
  assert.equal(n('#!/bin/sh\necho hi', 'sh'), 0)
  assert.equal(n('echo hi\n#!/bin/sh', 'sh'), 1, 'shebang 只認第一行')
  assert.equal(n('# -*- coding: utf-8 -*-\nx = 1', 'py'), 0)
  assert.equal(n('// 說明 @ts-ignore\nconst a = 1', 'js'), 1, '指令要在註釋開頭，夾在說明裡的不算指令')
  assert.equal(n('// TODO: 之後再做\nconst a = 1', 'js'), 1)
  assert.equal(n('// eslint 的設定在別處\nconst a = 1', 'js'), 1)
})

test('#3246 自證 允許清單：Tauri 改寫清單用的記號放行（拿真的 AndroidManifest 驗），後面夾說明照算', () => {
  const manifest = fs.readFileSync(new URL('../../src-tauri/gen/android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
  const lines = manifest.split(/\r?\n/)
  const markers = lines.flatMap((l, i) => l.includes('AUTO-GENERATED. DO NOT REMOVE.') ? [i + 1] : [])
  assert.equal(markers.length, 2, '真的清單裡有一組開頭與結尾記號')
  const counted = new Set(commentLines(manifest, 'xml').map(r => r.line))
  assert.deepEqual(markers.filter(line => counted.has(line)), [])
  assert.equal(n('<a>\n<!-- DEEP LINK PLUGIN. AUTO-GENERATED. DO NOT REMOVE. 深連結用 -->\n</a>', 'xml'), 1)
  assert.equal(n('<a>\n<!-- AUTO-GENERATED. DO NOT REMOVE. -->\n</a>', 'xml'), 1)
})

test('#3264 自證 允許清單：指令本身（含規則名、代號、屬性）放行；指令後面夾說明就算註釋', () => {
  for (const [text, kind] of [
    ['/* eslint-disable no-a, @scope/no-b */\nconst a = 1', 'js'],
    ['// eslint-disable-line\nconst a = 1', 'js'],
    ['/* eslint-env browser, node */\nconst a = 1', 'js'],
    ['// deno-lint-ignore-file no-explicit-any camelcase\nconst a = 1', 'js'],
    ['// SPDX-License-Identifier: (MIT OR Apache-2.0)\nconst a = 1', 'js'],
    ['/// <reference types="node" />\nconst a = 1', 'js'],
    ['#!/usr/bin/env bash\necho hi', 'sh'],
    ['#!/bin/bash -euo pipefail\necho hi', 'sh'],
    ['# coding: utf-8\nx = 1', 'py'],
  ]) assert.equal(n(text, kind), 0, text)
  for (const [text, kind] of [
    ['// @ts-ignore 之後再修\nconst a = 1', 'js'],
    ['// @ts-expect-error the type is wrong upstream\nconst a = 1', 'js'],
    ['// eslint-disable-next-line no-a -- legacy code\nconst a = 1', 'js'],
    ['// eslint-disable this whole thing is odd\nconst a = 1', 'js'],
    ['// deno-lint-ignore no-explicit-any because upstream\nconst a = 1', 'js'],
    ['// SPDX-License-Identifier: MIT but see the notes\nconst a = 1', 'js'],
    ['/// <reference lib="deno.ns" /> 給編輯器看的\nconst a = 1', 'js'],
    ['/* eslint-disable */ f() /* 說明 */', 'js'],
    ['#!/bin/sh run this every day\necho hi', 'sh'],
    ['# coding: utf-8 and some more words\nx = 1', 'py'],
    ['# about coding: utf-8\nx = 1', 'py'],
  ]) assert.equal(n(text, kind), 1, text)
})

test('#3264 自證 失敗訊息：列的是這次新增的行，不是檔案裡最前面的舊註釋', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-comment-3264-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' })
    const old = Array.from({ length: 8 }, (_, i) => `const o${i} = ${i} // 舊註釋${i}`).join('\n') + '\n'
    fs.writeFileSync(path.join(dir, 'a.mjs'), old)
    git('init', '-q')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    fs.appendFileSync(path.join(dir, 'a.mjs'), 'const x = 1\n// 這次加的\n')
    const added = explainWorse([{ file: 'a.mjs', now: 9, allowed: 8, isNew: false }], dir, 'HEAD')
    assert.match(added, /這次新增：\n\s+第 10 行：這次加的$/)
    assert.doesNotMatch(added, /舊註釋/)

    git('checkout', '-q', '--', 'a.mjs')
    git('mv', 'a.mjs', 'b.mjs')
    fs.appendFileSync(path.join(dir, 'b.mjs'), '// 搬過去加的\n')
    git('add', '.')
    const moved = explainWorse([{ file: 'b.mjs', now: 9, allowed: 0, isNew: true }], dir, 'HEAD')
    assert.match(moved, /這次新增：\n\s+第 9 行：搬過去加的$/)
    assert.doesNotMatch(moved, /舊註釋/)

    assert.match(explainWorse([{ file: 'b.mjs', now: 9, allowed: 0, isNew: false }], dir, null), /比不出新增的是哪幾行，列出全部/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#3246 自證 紅燈：新增一行註釋 → 紅（寫出檔案與行）；刪掉 → 綠；新檔案帶註釋 → 紅', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-comment-3246-'))
  try {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'ui', 'a.mjs'), 'const a = 1\n// 新增的說明\nconst b = 2\n')
    const worse = compareComments({}, { 'ui/a.mjs': 1 }).worse
    assert.deepEqual(worse, [{ file: 'ui/a.mjs', now: 1, allowed: 0, isNew: true }])
    const msg = explainWorse(worse, dir, null)
    assert.match(msg, /ui\/a\.mjs：現在 1 行有註釋，改之前 0 行（新檔案）/)
    assert.match(msg, /第 2 行：新增的說明/)
    assert.deepEqual(compareComments({ 'ui/a.mjs': 1 }, { 'ui/a.mjs': 1 }), { worse: [], better: [] })
    assert.deepEqual(compareComments({ 'ui/a.mjs': 1 }, { 'ui/a.mjs': 2 }).worse.map(w => w.now), [2])
    assert.deepEqual(compareComments({ 'ui/a.mjs': 2 }, { 'ui/a.mjs': 1 }).better, [{ file: 'ui/a.mjs', allowed: 2, now: 1 }])
    assert.deepEqual(compareComments({ 'ui/a.mjs': 1 }, {}), { worse: [], better: [{ file: 'ui/a.mjs', allowed: 1, now: 0 }] })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4157 自證 跟合併基底逐檔比：加註釋、新檔帶註釋、還沒進版控的新檔、改名又加註釋都紅；刪註釋、原樣改名、主線後來的改動都不算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-comment-4157-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
    const put = (file, text) => fs.writeFileSync(path.join(dir, file), text)
    const body = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n'
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
    put('ui/a.mjs', `${body}export const w = 1 // 舊的行尾\n`)
    put('ui/c.mjs', `${body}export const k = 2 // 主線之後會清掉\n`)
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    git('checkout', '-q', '-b', 'work')
    const grown = () => commentGrowth(dir, 'main').worse
    assert.deepEqual(grown(), [])

    put('ui/a.mjs', `${body}export const w = 1 // 舊的行尾\n// 這次加的\n`)
    assert.deepEqual(grown(), [{ file: 'ui/a.mjs', now: 2, allowed: 1, isNew: false }], '還沒提交的改動也算')
    git('commit', '-qam', 'add')
    assert.deepEqual(grown(), [{ file: 'ui/a.mjs', now: 2, allowed: 1, isNew: false }], '提交之後一樣紅')

    put('ui/a.mjs', body)
    assert.deepEqual(grown(), [], '刪掉註釋：綠')
    git('commit', '-qam', 'clean')

    put('ui/n.mjs', '// 新檔的說明\nexport const n = 1\n')
    assert.deepEqual(grown(), [{ file: 'ui/n.mjs', now: 1, allowed: 0, isNew: true }], '還沒進版控的新檔帶註釋：紅')
    git('add', 'ui/n.mjs')
    git('commit', '-qm', 'new')
    assert.deepEqual(grown(), [{ file: 'ui/n.mjs', now: 1, allowed: 0, isNew: true }], '提交的新檔帶註釋：紅')
    git('rm', '-q', 'ui/n.mjs')
    git('commit', '-qm', 'drop')

    git('mv', 'ui/c.mjs', 'ui/d.mjs')
    assert.deepEqual(changedSince(dir, 'main'), [{ file: 'ui/a.mjs', from: 'ui/a.mjs' }, { file: 'ui/d.mjs', from: 'ui/c.mjs' }])
    assert.deepEqual(grown(), [], '原樣改名：沿用舊路徑的數字，不紅')
    fs.appendFileSync(path.join(dir, 'ui', 'd.mjs'), '// 搬過去加的\n')
    assert.deepEqual(grown(), [{ file: 'ui/d.mjs', now: 2, allowed: 1, isNew: false }], '改名又加註釋：紅')
    git('reset', '-q', '--hard')

    git('mv', 'ui/c.mjs', 'ui/e.mjs')
    put('ui/e.mjs', '// 整個重寫\nexport const z = 0\n')
    assert.deepEqual(grown(), [{ file: 'ui/e.mjs', now: 1, allowed: 0, isNew: true }], '改名又改得面目全非：git 不當改名，就是帶註釋的新檔，紅')
    git('reset', '-q', '--hard')

    put('ui/copy.mjs', fs.readFileSync(path.join(dir, 'ui', 'c.mjs'), 'utf8'))
    git('add', 'ui/copy.mjs')
    assert.deepEqual(grown(), [{ file: 'ui/copy.mjs', now: 1, allowed: 0, isNew: true }], '複製不是改名：帶註釋的新檔，紅')
    git('reset', '-q', '--hard')

    git('checkout', '-q', 'main')
    put('ui/c.mjs', body)
    git('commit', '-qam', 'main cleans c')
    git('checkout', '-q', 'work')
    assert.deepEqual(grown(), [], '主線分叉之後清掉的註釋，不算這張加的：跟分叉點比，不跟主線現在的頭比')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4157 自證 推主線那一輪跟上一筆提交比：直接推上來的註釋會紅；只抓了一層歷史就略過並講原因；不是推主線照舊跟主線比', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-comment-4157-push-'))
  const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
    fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const a = 1\n')
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-q', '-m', 'first')
    assert.match(growthBase(dir, push).skip, /拿不到上一筆提交/)
    fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const a = 1 // 直接推上主線的\n')
    git('commit', '-qam', 'direct')
    git('update-ref', 'refs/remotes/origin/main', 'main')
    const { ref } = growthBase(dir, push)
    assert.equal(ref, 'HEAD^1')
    assert.deepEqual(commentGrowth(dir, ref).worse, [{ file: 'a.mjs', now: 1, allowed: 0, isNew: false }])
    assert.deepEqual(growthBase(dir, {}), { ref: 'origin/main' })
    assert.deepEqual(growthBase(dir, { ...push, ASN_HINT_BASE: git('rev-parse', 'HEAD^1').trim() }).ref, git('rev-parse', 'HEAD^1').trim())
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#3246 自證 基準檔只准減少：對 base 變多、或多出檔案 → 抓得到', () => {
  assert.deepEqual(baselineGrowth({ a: 2, b: 1 }, { a: 1, b: 1 }).grew, [])
  assert.deepEqual(baselineGrowth({ a: 2 }, { a: 3 }).grew, [{ file: 'a', was: 2, now: 3 }])
  assert.deepEqual(baselineGrowth({ a: 2 }, { a: 2, z: 1 }), { grew: [], added: ['z'], totalWas: 2, totalNow: 3 })
  assert.deepEqual(baselineGrowth({ a: 2, b: 3 }, { a: 1 }), { grew: [], added: [], totalWas: 5, totalNow: 1 })
})

test('#3246 自證 改名：git 認得出來的改名沿用舊路徑的數字，只准沿用、不准因改名變多', () => {
  const renames = new Map([['b', 'a']])
  assert.deepEqual(baselineGrowth({ a: 3 }, { b: 3 }, renames), { grew: [], added: [], totalWas: 3, totalNow: 3 }, '原樣搬過去：不紅')
  assert.deepEqual(baselineGrowth({ a: 3 }, { b: 1 }, renames).grew, [], '搬過去順手清掉一些：不紅')
  assert.deepEqual(baselineGrowth({ a: 3 }, { b: 4 }, renames).grew, [{ file: 'b', was: 3, now: 4, from: 'a' }], '搬過去又加註釋：紅')
  assert.deepEqual(baselineGrowth({ c: 1 }, { b: 2 }, renames).grew, [{ file: 'b', was: 0, now: 2, from: 'a' }], '舊路徑原本沒有註釋：搬過去也不准帶註釋')
  assert.deepEqual(baselineGrowth({ a: 3 }, { b: 3 }).added, ['b'], '沒有改名資料：就是新檔案，紅')
  assert.deepEqual(baselineGrowth({ a: 3 }, { z: 3 }, renames).added, ['z'], '改名資料裡沒有這個路徑：還是新檔案')
})

test('#3246 自證 改名：用真的 git 抓改名（搬過去不紅、搬過去又加註釋紅、改得面目全非不算改名、複製不算改名）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-comment-3246-mv-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' })
    const body = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n'
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'ui', 'a.mjs'), `${body}export const w = 1 // 舊的行尾\n`)
    const lines = prefix => Array.from({ length: 20 }, (_, i) => `export const ${prefix}${i} = ${i}`).join('\n') + '\n'
    fs.writeFileSync(path.join(dir, 'ui', 'c.mjs'), lines('c'))
    fs.writeFileSync(path.join(dir, 'ui', 'e.mjs'), lines('e'))
    git('init', '-q')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    const baseFiles = scanComments(dir, { trackedOnly: true })
    assert.deepEqual(baseFiles, { 'ui/a.mjs': 1 })

    git('mv', 'ui/a.mjs', 'ui/b.mjs')
    assert.deepEqual([...renamedSince(dir, 'HEAD')], [['ui/b.mjs', 'ui/a.mjs']])
    const moved = scanComments(dir, { trackedOnly: true })
    assert.deepEqual(baselineGrowth(baseFiles, moved, renamedSince(dir, 'HEAD')), { grew: [], added: [], totalWas: 1, totalNow: 1 })

    fs.appendFileSync(path.join(dir, 'ui', 'b.mjs'), '// 搬過去順手加的\n// 又一行\n')
    const grown = baselineGrowth(baseFiles, scanComments(dir, { trackedOnly: true }), renamedSince(dir, 'HEAD'))
    assert.deepEqual(grown.grew, [{ file: 'ui/b.mjs', was: 1, now: 3, from: 'ui/a.mjs' }])

    git('mv', 'ui/c.mjs', 'ui/d.mjs')
    fs.writeFileSync(path.join(dir, 'ui', 'd.mjs'), '// 整個重寫\nexport const z = 0\n')
    assert.equal(renamedSince(dir, 'HEAD').has('ui/d.mjs'), false, '內容幾乎都換了：git 不當改名，d.mjs 就是新檔案')

    fs.writeFileSync(path.join(dir, 'ui', 'copy.mjs'), `${lines('e')}export const w = 1 // 複製出來的\n`)
    git('add', 'ui/copy.mjs')
    assert.equal(renamedSince(dir, 'HEAD').has('ui/copy.mjs'), false, '複製不是改名：新檔案帶註釋，紅')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4860 舊的註釋基準檔已刪，不准被合併衝突解回來', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'app/test/golden/comment-lines-baseline.json')), false,
    '這個檔自 #4157 起沒有程式讀，#4860 已刪；它又出現多半是併主線解衝突時選錯邊，請刪掉')
})
