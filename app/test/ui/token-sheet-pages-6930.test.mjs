import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeImportViolations } from '../helpers/js-import-guard-2105.mjs'
import { SHEET_PAGES, pagesOf, pathsOf } from '../helpers/sheet-pages-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const ui = path.join(here, '../../ui')
const GUARD_IMPORT = "import { makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"
const PAGES_IMPORT = "import { SHEET_PAGES, pagesOf, pathsOf } from '../helpers/sheet-pages-2105.mjs'"
const EXACT_IMPORTS = [GUARD_IMPORT, PAGES_IMPORT]
const BANNED_NAMES = ['SHEET_PAGES', 'makeImportViolations', 'pagesOf', 'pathsOf']
const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)
const GUARD = /^token-.+-2105\.test\.mjs$/
const HARDCODED = /\b(?:loading|referencing),\s*\[\s*(['"`])[^'"`]*\.html\1/
const LOOKUP = /\b(pagesOf|pathsOf)\('([^']+)'\)/g
const NOT_YET = new Set([
  'account-card', 'ask-box', 'chat-media', 'choice-card', 'group', 'kit', 'launch-stage', 'line', 'mobile-css', 'modern',
  'relogin-drawer', 'skin-common', 'style-base', 'style-settings', 'style-shell', 'update-panel', 'voice-screen',
].flatMap(sheet => ['font', 'radius', 'spacing'].map(kind => `token-${kind}-${sheet}-2105.test.mjs`))
  .concat(['token-font-about-panel-2105.test.mjs', 'token-radius-shared-look-2105.test.mjs']))

const guards = fs.readdirSync(here).filter(f => GUARD.test(f)).map(file => ({ file, text: fs.readFileSync(path.join(here, file), 'utf8') }))
const lookups = text => [...text.matchAll(LOOKUP)].map(m => ({ fn: m[1], sheet: m[2] }))
const migrated = guards.filter(g => lookups(g.text).length)
const hardcoded = list => list.filter(g => HARDCODED.test(g.text) && !NOT_YET.has(g.file)).map(g => g.file)

function pinned(text) {
  const consts = Object.fromEntries([...text.matchAll(/\bconst (\w+_IMPORT) = "([^"\n]+)"/g)].map(m => [m[1], m[2].replaceAll("\\'", "'")]))
  const names = /\bconst EXACT_IMPORTS = [^[]*\[([^\]]*)\]/.exec(text)[1].split(',').map(s => s.trim())
  const banned = [.../\bconst BANNED_NAMES = [^[]*\[([^\]]*)\]/.exec(text)[1].matchAll(/'([^']+)'/g)].map(m => m[1])
  return { exact: names.map(n => consts[n]), banned }
}
const violations = (text, extra = '') => {
  const { exact, banned } = pinned(text)
  return makeImportViolations(exact, banned)(exact.join('\n') + extra)
}
const replaced = (text, fn) => violations(text, `\nconst ${fn} = () => []`).length > 0

test('#6930 對照表：每張樣式檔、每個頁面都真的存在，頁面照字母排、不重複；沒登記的樣式直接丟錯，不回空名單', () => {
  assert.ok(Object.keys(SHEET_PAGES).length >= 22)
  for (const [sheet, names] of Object.entries(SHEET_PAGES)) {
    assert.ok(fs.existsSync(path.join(ui, sheet)), `${sheet} 不存在，搬走或刪掉要一起改對照表`)
    assert.ok(names.length > 0, sheet)
    assert.deepEqual(names, [...new Set(names)].sort(), sheet)
    for (const p of pathsOf(sheet)) assert.ok(fs.existsSync(path.join(ui, p)), `${sheet} 登記的 ${p} 不存在`)
  }
  assert.deepEqual(pagesOf('parts/about-panel.css'), ['list/list.html', 'panel/panel.html'])
  assert.deepEqual(pathsOf('parts/about-panel.css'), ['pages/list/list.html', 'pages/panel/panel.html'])
  for (const bad of ['parts/no-such.css', 'about-panel.css', 'toString', '', undefined]) {
    assert.throws(() => pagesOf(bad), /對照表沒有/, String(bad))
    assert.throws(() => pathsOf(bad), /對照表沒有/, String(bad))
  }
})

test('#6930 守門要查對照表：頁面名單不准再寫死在 token-*-2105 裡，新的守門也一樣', () => {
  assert.ok(guards.length >= 69 && migrated.length >= 13, `${guards.length}／${migrated.length}`)
  assert.deepEqual(hardcoded(guards), [])
  assert.ok(NOT_YET.size <= 53, `還沒換的清單只准減少，現在 ${NOT_YET.size}`)
  for (const file of NOT_YET) assert.ok(guards.some(g => g.file === file), `${file} 不在了，從還沒換的清單拿掉`)
  const back = g => ({ ...g, text: g.text.replace(/\b(loading|referencing), (?:\[\.\.\.)?pa(?:ges|ths)Of\('[^']+'\)\]?/, (m, what) => `${what}, ['list/list.html']`) })
  const sample = migrated.filter(g => /\b(?:loading|referencing), (?:\[\.\.\.)?pa/.test(g.text))
  assert.equal(sample.length, migrated.length)
  assert.deepEqual(hardcoded(sample.map(back)), sample.map(g => g.file), '換回寫死的名單要抓到')
  assert.deepEqual(hardcoded([{ file: 'token-font-brand-new-2105.test.mjs', text: `assert.deepEqual(loading, ["list/list.html"], '新守門')` }]), ['token-font-brand-new-2105.test.mjs'])
  assert.deepEqual(hardcoded([{ file: 'token-font-x-2105.test.mjs', text: `assert.deepEqual(loading, [], '先載入不啟用')` }]), [], '本來就該是空的那種不算')
})

test('#6930 查表用的函式在每支守門裡都釘住：匯入行完整列進去、名字不准在檔案裡換掉', () => {
  for (const { file, text } of migrated) {
    const { exact, banned } = pinned(text)
    const line = exact.find(l => l?.includes('sheet-pages-2105.mjs'))
    assert.ok(line && text.split('\n').includes(line), `${file} 沒有釘住對照表的匯入行`)
    assert.deepEqual(violations(text), [], file)
    for (const { fn, sheet } of lookups(text)) {
      assert.ok(Object.keys(SHEET_PAGES).includes(sheet), `${file} 查了沒登記的 ${sheet}`)
      assert.ok(new RegExp(`\\b${fn}\\b`).test(line), `${file} 沒有匯入 ${fn}`)
      assert.ok(banned.includes(fn), `${file} 的禁用名單少了 ${fn}`)
      assert.ok(replaced(text, fn), `${file} 偷換 ${fn} 沒被抓到`)
      assert.equal(replaced(text.replace(`, '${fn}'`, ''), fn), false, `${file}：從禁用名單拿掉就會漏，證明上一條有在看`)
    }
  }
})

test('#6930 這支探針自己的匯入也釘住：換掉對照表或工廠函式就紅', () => {
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  assert.deepEqual(importViolations(self), [])
  for (const name of BANNED_NAMES) assert.deepEqual(importViolations(`${self}\nconst swap = ${name} => ${name}\n`), [`local redefinition: ${name}`])
})

test('#6930 對照表沒有多餘的列：每張樣式都有守門在查，或還在等著換', () => {
  const used = new Set(migrated.flatMap(g => lookups(g.text).map(l => l.sheet)))
  const waiting = guards.filter(g => NOT_YET.has(g.file)).map(g => g.text)
  for (const sheet of Object.keys(SHEET_PAGES)) assert.ok(used.has(sheet) || waiting.some(t => t.includes(`'ui/${sheet}'`)), `${sheet} 沒有守門在用`)
})
