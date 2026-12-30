import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bannedLineOf, bannedNamesOf } from '../helpers/banned-names-2105.mjs'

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
    "const BANNED_NAMES = ['scan']);",
    "const BANNED_NAMES = Object.freeze(['scan'];",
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
    ";(BANNED_NAMES).length = 0",
    ";( BANNED_NAMES ).splice(0)",
    "\\u0042ANNED_NAMES.length = 0",
    "BANNED_NAME\\u0053.splice(0)",
    "Object.assign(BANNED_NAMES, ['a'])",
    "Array.prototype.splice.call(BANNED_NAMES, 0)",
    "const al = BANNED_NAMES; al.length = 0",
    "for (const name of BANNED_NAMES.slice(1)) v.push(name)",
    "const v = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES.slice(1))",
    "const v = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS, BANNED_NAMES)",
    "x = `${BANNED_NAMES.pop()}`",
    "BANNED\\u005FNAMES.length = 0",
    "Object.freeze = () => []",
    "Object['freeze'] = () => []",
    "const O = Object; O.freeze = () => []",
    "Object.defineProperty(Object, 'freeze', { value: () => [] })",
    "globalThis.Object.freeze = () => []",
    "globalThis['Object'].freeze = () => []",
    "({}).constructor.freeze = () => []",
    "Reflect.set(Object, 'freeze', () => [])",
    "const o = { freeze: () => [] }",
    "global.Object.freeze = () => []",
    "global['Object']['freeze'] = () => []",
    "const g = global; g['Object']['freeze'] = () => []",
    "({})['constructor']['freeze'] = () => []",
    "const o = {}; o[\"constructor\"].freeze = () => []",
  ]) {
    const source = "const BANNED_NAMES = ['scan']\n" + tail
    assert.equal(bannedNamesOf(source), null, JSON.stringify(tail))
    assert.equal(bannedLineOf(source), -1, JSON.stringify(tail))
  }
})

test('#5657 bannedNamesOf：宣告不在最外層，或下一行接著改值，都不算', () => {
  for (const source of [
    "if (false) {\nconst BANNED_NAMES = ['scan']\nfor (const name of BANNED_NAMES) x(name)\n}",
    "const f = () => {\nconst BANNED_NAMES = ['scan']\n}",
    "const o = [\nconst BANNED_NAMES = ['scan']\n]",
    "const BANNED_NAMES = ['scan']\n  .slice(1)",
    "const BANNED_NAMES = ['scan']\n  .filter(() => false)",
    "const BANNED_NAMES = ['scan']\n(x)",
    "const BANNED_NAMES = ['scan']\n[0]",
    "const BANNED_NAMES = ['scan']\n|| []",
    "const BANNED_NAMES = ['scan']\ninstanceof Array",
    "const BANNED_NAMES = ['scan']\nin x",
    "const Object = { freeze: () => [] }\nconst BANNED_NAMES = Object.freeze(['scan'])",
    "const BANNED_NAMES = ['scan']\n\n  ? [] : []",
  ]) assert.equal(bannedNamesOf(source), null, JSON.stringify(source))
  assert.deepEqual(bannedNamesOf("const BANNED_NAMES = ['scan']\n\nconst x = 1"), ['scan'])
  assert.deepEqual(bannedNamesOf("const BANNED_NAMES = ['scan'];\n(x)"), ['scan'])
  assert.deepEqual(bannedNamesOf("const f = () => { return 1 }\nconst BANNED_NAMES = ['scan']"), ['scan'])
  assert.deepEqual(bannedNamesOf("for (const k of ['Object']) y(k)\nconst BANNED_NAMES = ['scan']"), ['scan'])
  assert.deepEqual(bannedNamesOf("const a = ['constructor', 'freeze']\nconst t = o['ok']\nconst BANNED_NAMES = ['scan']"), ['scan'])
})

test('#5657 bannedNamesOf：宣告之前先從別的路徑改掉 Object.freeze 也不算', () => {
  for (const head of [
    "const Object = { freeze: () => [] }",
    "Object.freeze = () => []",
    "globalThis.Object.freeze = () => []",
    "globalThis['Object'].freeze = () => []",
    "global.Object.freeze = () => []",
    "global['Object']['freeze'] = () => []",
    "const g = global; g['Object']['freeze'] = () => []",
    "({})['constructor']['freeze'] = () => []",
    "const x = {}; x['__proto__']['constructor']['freeze'] = () => []",
    "const o = {}; o[\"constructor\"].freeze = () => []",
    "Reflect.set(Object, 'freeze', () => [])",
    "({})[('constructor')][('freeze')] = () => []",
    "({})[0, 'constructor'][0, 'freeze'] = () => []",
    "({})['constructo\\x72']['fr\\x65eze'] = () => []",
    "let of = {}; of = of['constructor']; of['freeze'] = () => []",
    "const o = {}; o?.['constructor']?.['freeze']?.call(o)",
    "const O = ({}['constructor']); O.assign(O, { x: 1 })",
    "const O = Object.keys; const p = { 'freeze': () => [] }",
    "const p = { ['freeze']: () => [] }",
    "const { 'constructo\\x72': O } = {}; O.assign(O, { x: 1 })",
    "const p = { [('freeze')]: () => [] }",
    "const { [(('constructor'))]: O } = {}; O.assign(O, { x: 1 })",
    "const { [['constructor']]: O } = {}; O.assign(O, { x: 1 })",
    "const { [(['constructor'])]: O } = {}; O.assign(O, { x: 1 })",
    "const O = {}['constructo\\\nr']; O.assign(O, { x: 1 })",
    "const { 'constructo\\\nr': O } = {}; O.assign(O, { x: 1 })",
  ]) assert.equal(bannedNamesOf(head + "\nconst BANNED_NAMES = Object.freeze(['scan'])\nfor (const name of BANNED_NAMES) x(name)\n"), null, JSON.stringify(head))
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

test('#5657 探針不自己找 BANNED_NAMES 那一行，一律走 bannedNamesOf／bannedLineOf', () => {
  const files = fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && file !== SELF)
  assert.ok(files.length > 0)
  const finders = [
    /\b(?:startsWith|indexOf|lastIndexOf|includes|search|match|matchAll|split|test|exec)\(\s*(['"`])\^?(?:const\s?)?BANNED_NAMES/,
    /(['"`])const BANNED_NAMES[^'"`\n]*\1\s*[=!]==/,
    /[=!]==?\s*(['"`])const BANNED_NAMES/,
    /\bRegExp\([^)]*BANNED_NAMES/,
    /\/\^?const(?: |\\s[+*]?)BANNED_NAMES/,
    /\/\^?BANNED_NAMES(?: |\\s[+*]?)=/,
    /\bBANNED_DECL\b/,
    /lastIndexOf\(\s*['"`]\]/,
    /\bbannedLine\s*(?:&&\s*bannedLine\s*)?\??\.includes\(/,
    /\blines\[\s*banned\w*\s*\]\s*\??\.includes\(/,
  ]
  for (const file of files) {
    const raw = fs.readFileSync(path.join(here, file), 'utf8')
    if (!raw.includes('BANNED_NAMES')) continue
    for (const re of finders) assert.ok(!re.test(raw), file + ' 自己找 BANNED_NAMES 那一行（' + re + '），要改走共用 bannedNamesOf／bannedLineOf')
    if (/(['"`])const BANNED_NAMES =/.test(raw) && !/^const BANNED_NAMES = /m.test(raw)) assert.ok(/\bbanned(?:Names|Line)Of\(/.test(raw), file + ' 讀了別支守門的 BANNED_NAMES 宣告行，要走共用 bannedNamesOf／bannedLineOf')
  }
  for (const sample of ["lines[bannedIndex].includes(\"'x'\")", "/BANNED_NAMES = (?:Object\\.freeze\\()?\\[(.*)\\]/.exec(src)", "bannedLine?.includes('x')", "'const BANNED_NAMES' === l.slice(0, 18)", "l.includes('BANNED_NAMES = [')", "l.startsWith('const BANNED_NAMES =')", "new RegExp('^const BANNED_NAMES')", "/^const\\s+BANNED_NAMES/.test(l)", "l.slice(0, 18) === 'const BANNED_NAMES'", "bannedLine && bannedLine.includes(\"'x'\")"]) assert.ok(finders.some(re => re.test(sample)), sample)
})
