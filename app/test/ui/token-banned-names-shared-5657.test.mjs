import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bannedLineOf, bannedNamesOf } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SELF = 'token-banned-names-shared-5657.test.mjs'

test('#5657 bannedNamesOf：讀出 BANNED_NAMES 陣列裡的真字串', () => {
  assert.deepEqual(bannedNamesOf("import x from 'y'\nconst BANNED_NAMES = ['scan', 'TOKENS']\nconst v = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)\nfor (const name of BANNED_NAMES) if (bound.has(name)) v.push(name)\nconst w = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)\nconst e = { EXACT_IMPORTS: 1, BANNED_NAMES: ['const BANNED_NAMES', 1] }"), ['scan', 'TOKENS'])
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

test('#5657 bannedNamesOf：重複宣告、遮蔽、改動、取別名或拿去別的用途都不算', () => {
  for (const tail of [
    "const BANNED_NAMES = ['a']",
    "const f = () => { const BANNED_NAMES = ['a'] }",
    "{ const BANNED_NAMES = ['a'] }",
    "let a, BANNED_NAMES = ['a']",
    "const f = (BANNED_NAMES) => BANNED_NAMES",
    "const f = BANNED_NAMES => BANNED_NAMES",
    "try { x() } catch (BANNED_NAMES) { y() }",
    "const { BANNED_NAMES } = other",
    "const [BANNED_NAMES] = other",
    "BANNED_NAMES.length = 0",
    "BANNED_NAMES.splice(0)",
    "BANNED_NAMES[0] = 'a'",
    "BANNED_NAMES?.pop()",
    "Object.assign(BANNED_NAMES, ['a'])",
    "Array.prototype.splice.call(BANNED_NAMES, 0)",
    "const al = BANNED_NAMES; al.length = 0",
    "for (const name of BANNED_NAMES.slice(1)) v.push(name)",
    "const v = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES.slice(1))",
    "const v = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS, BANNED_NAMES)",
    "x = `${BANNED_NAMES.pop()}`",
  ]) {
    const source = "const BANNED_NAMES = ['scan']\n" + tail
    assert.equal(bannedNamesOf(source), null, JSON.stringify(tail))
    assert.equal(bannedLineOf(source), -1, JSON.stringify(tail))
  }
})

test('#5657 bannedLineOf：回傳真宣告那一行的行號，認不出就回 -1', () => {
  assert.equal(bannedLineOf("import x from 'y'\r\nconst BANNED_NAMES = ['scan']\r\n"), 1)
  assert.equal(bannedLineOf("const a = 1\u2028const BANNED_NAMES = ['scan']"), 1)
  assert.equal(bannedLineOf("const BANNED_NAMES = ['a'], scanPin = ['scan']"), -1)
})

test('#5657 每一支守門的 BANNED_NAMES 都讀得出來（共用出口認得現行全部寫法）', () => {
  const guards = fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && /^const BANNED_NAMES =/m.test(fs.readFileSync(path.join(here, file), 'utf8')))
  assert.ok(guards.length > 0)
  for (const file of guards) {
    const names = bannedNamesOf(fs.readFileSync(path.join(here, file), 'utf8'))
    assert.ok(Array.isArray(names) && names.length > 0, file + ' 的 BANNED_NAMES 要讀得出至少一個名字')
  }
})

test('#5657 共用探針不自己找 BANNED_NAMES 那一行，一律走 bannedNamesOf／bannedLineOf', () => {
  const probes = fs.readdirSync(here).filter(file => file.endsWith('-shared-5657.test.mjs') && file !== SELF)
  assert.ok(probes.length > 0)
  const finders = [/\b(?:startsWith|indexOf|lastIndexOf|includes|search|match|matchAll|split)\(\s*(['"`])const BANNED_NAMES/, /\/\^?const BANNED_NAMES\b/, /\bBANNED_DECL\b/, /lastIndexOf\(\s*['"`]\]/]
  for (const file of probes) {
    const raw = fs.readFileSync(path.join(here, file), 'utf8')
    for (const re of finders) assert.ok(!re.test(raw), file + ' 自己找 BANNED_NAMES 那一行（' + re + '），要改走共用 bannedNamesOf／bannedLineOf')
  }
})
