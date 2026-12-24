import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bannedNamesOf, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SELF = 'token-banned-names-shared-5657.test.mjs'

test('#5657 bannedNamesOf：讀出 BANNED_NAMES 陣列裡的真字串', () => {
  assert.deepEqual(bannedNamesOf("import x from 'y'\nconst BANNED_NAMES = ['scan', 'TOKENS']\nconst v = f(BANNED_NAMES)"), ['scan', 'TOKENS'])
  assert.deepEqual(bannedNamesOf("const BANNED_NAMES = Object.freeze(['scan']);"), ['scan'])
  assert.deepEqual(bannedNamesOf('const BANNED_NAMES = []'), [])
  assert.deepEqual(bannedNamesOf("const a = 1\r\nconst BANNED_NAMES = ['scan']\r\n"), ['scan'])
})

test('#5657 bannedNamesOf：同一行第二個宣告、巢狀陣列、尾註、註解與字串裡的同形行都不算釘住', () => {
  for (const source of [
    "const BANNED_NAMES = ['a'], scanPin = ['scan']",
    "const BANNED_NAMES = Object.freeze(['a']), scanPin = Object.freeze(['scan'])",
    "const BANNED_NAMES = ['a']; const scanPin = ['scan']",
    "const BANNED_NAMES = ['a', ['scan']]",
    "const BANNED_NAMES = ['a', ]",
    "const BANNED_NAMES = ['a','scan']",
    "const BANNED_NAMES = [...OTHER, 'scan']",
    "const BANNED_NAMES = ['a'] // 'scan'",
    "const BANNED_NAMES = ['a'] /* 'scan' */",
    'const BANNED_NAMES = ["scan"]',
    "// const BANNED_NAMES = ['scan']",
    "const s = \"const BANNED_NAMES = ['scan']\"",
    "const s = `\nconst BANNED_NAMES = ['scan']\n`",
    "const x = 1",
  ]) assert.equal(bannedNamesOf(source), null, JSON.stringify(source))
})

test('#5657 bannedNamesOf：重複宣告、內層遮蔽、直接對 BANNED_NAMES 取屬性或下標改動都不算', () => {
  for (const source of [
    "const BANNED_NAMES = ['a']\nconst BANNED_NAMES = ['scan']",
    "const BANNED_NAMES = ['scan']\nconst f = () => { const BANNED_NAMES = ['a'] }",
    "const BANNED_NAMES = ['scan']\nBANNED_NAMES.length = 0",
    "const BANNED_NAMES = ['scan']\nBANNED_NAMES.splice(0)",
    "const BANNED_NAMES = ['scan']\nBANNED_NAMES[0] = 'a'",
    "const BANNED_NAMES = ['scan']\nBANNED_NAMES?.pop()",
    "const BANNED_NAMES = ['scan']\n;(BANNED_NAMES).length = 0",
    "const BANNED_NAMES = ['scan']\n;( BANNED_NAMES ).splice(0)",
    "const BANNED_NAMES = ['scan']\n\\u0042ANNED_NAMES.length = 0",
    "const BANNED_NAMES = ['scan']\nBANNED_NAME\\u0053.splice(0)",
    "const BANNED_NAMES = ['scan']);",
    "const BANNED_NAMES = Object.freeze(['scan'];",
  ]) assert.equal(bannedNamesOf(source), null, JSON.stringify(source))
})

test('#5657 每一支守門的 BANNED_NAMES 都讀得出來（共用出口認得現行全部寫法）', () => {
  const guards = fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && /^const BANNED_NAMES =/m.test(fs.readFileSync(path.join(here, file), 'utf8')))
  assert.ok(guards.length > 0)
  for (const file of guards) {
    const names = bannedNamesOf(fs.readFileSync(path.join(here, file), 'utf8'))
    assert.ok(Array.isArray(names) && names.length > 0, file + ' 的 BANNED_NAMES 要讀得出至少一個名字')
  }
})

test('#5657 共用探針核對 BANNED_NAMES 釘名一律走 bannedNamesOf 或收窄的陣列宣告形狀，不再用整行 includes、切到最後一個 ] 或貪婪 .*', () => {
  const probes = fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && file !== SELF)
  const loose = [/bannedLine\s*(?:&&\s*bannedLine)?\.includes\(/, /lastIndexOf\(\s*']'\s*\)/, /lines\[\s*bannedIndex\s*\]\.includes\(/, /BANNED_NAMES = \(\?:Object\\\\?\.freeze\\\\?\(\)\?\\\[\.\*\\\]/]
  for (const file of probes) {
    const raw = fs.readFileSync(path.join(here, file), 'utf8')
    for (const re of loose) assert.ok(!re.test(raw), file + ' 用了會被同一行第二個宣告繞過的釘名檢查：' + re)
    if (/'const BANNED_NAMES ='/.test(lexJs(raw).masked) || /'const BANNED_NAMES ='/.test(raw)) {
      assert.ok(raw.includes('bannedNamesOf(') || raw.includes(String.raw`\[[^\]]*\]`), file + ' 核對 BANNED_NAMES 要走 bannedNamesOf 或收窄的陣列宣告形狀')
    }
  }
})
