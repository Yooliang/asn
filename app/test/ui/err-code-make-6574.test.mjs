import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { splitCode } from '../../ui/lib/notice/plain-errors.mjs'
import { codedCalls, codedProblems } from '../helpers/coded-calls.mjs'
import { isRustTestFile } from '../helpers/rust-source-scan.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const json = f => JSON.parse(readFileSync(join(ROOT, f), 'utf8'))
const V = json('shared/test-vectors/err-code.json')
const RULES = { zh: json('shared/i18n/zh-Hant.json'), en: json('shared/i18n/en.json'), code: V.code, max: V.max }
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'tests' ? [] : walk(join(d, x.name))) : x.name.endsWith('.rs') && !isRustTestFile(x.name) ? [join(d, x.name)] : []))

test('#6574 電腦版產生的錯誤，畫面拆回一模一樣的代碼、參數與句子', () => {
  assert.ok(V.made.some(c => c.params) && V.made.some(c => !c.params))
  for (const c of V.made) {
    const got = splitCode(c.output)
    assert.equal(got.code, `${c.domain}:${c.word}`, c.name)
    assert.deepEqual(got.params ?? null, c.params, c.name)
    assert.equal(got.text, c.sentence, c.name)
  }
})

test('#6574 每一處 coded(…)：兩份字串表都有句子、參數對得上、不把錯誤原文放進參數', () => {
  const bad = walk(join(ROOT, 'app/src-tauri/src')).flatMap(f => codedProblems(readFileSync(f, 'utf8'), relative(ROOT, f).replaceAll('\\', '/'), RULES))
  assert.deepEqual(bad, [])
})

test('#6574 守門認得每一種寫錯的方式', () => {
  const rules = { ...RULES, zh: { 'err.launch.name_taken': '「{name}」已經有人用', 'err.launch.failed': '開不起來', 'err.launch.many_other': '{count} 個' }, en: { 'err.launch.name_taken': '{name} is taken', 'err.launch.failed': "Couldn't start", 'err.launch.many_one': '{count} thing', 'err.launch.many_other': '{count} things' } }
  const check = src => codedProblems(src, 'x.rs', rules)
  assert.deepEqual(check('err_code::coded("launch", "name_taken", &[("name", &row.title())]);\ncoded("launch", "failed", &[]);\ncoded(\n    "launch",\n    "many",\n    &[("count", &n.to_string())],\n);'), [])
  const one = (src, re) => { const got = check(src); assert.equal(got.length, 1, `${src} → ${got}`); assert.match(got[0], re) }
  assert.deepEqual(check('coded("launch", "gone", &[])'), ['x.rs:1 shared/i18n/zh-Hant.json 沒有 err.launch.gone', 'x.rs:1 shared/i18n/en.json 沒有 err.launch.gone'])
  one('coded("Launch", "failed", &[])', /代碼寫法不對/)
  one('coded(domain, "failed", &[])', /要直接寫在/)
  one('coded("launch", "failed", params)', /要直接寫在/)
  one('coded("launch", "failed", &[p])', /要直接寫在/)
  one('coded("launch", "name_taken", &[])', /要的參數是 name，給的是 （沒有）/)
  one('coded("launch", "name_taken", &[("nmae", &x)])', /要的參數是 name，給的是 nmae/)
  one('coded("launch", "failed", &[("name", &x)])', /要的參數是 （沒有），給的是 name/)
  one('coded("launch", "name_taken", &[("name", &e.to_string())])', /看起來是錯誤原文/)
  one('coded("launch", "name_taken", &[("name", why)])', /看起來是錯誤原文/)
  assert.deepEqual(check('fn coded(domain: &str) {}\ncoded_from(a, b);\n// coded("x")\n#[cfg(test)]\nmod t {\n    fn f() { coded(1) }\n}\n'), [], '定義、註解、測試不算')
  assert.deepEqual(codedCalls('coded("a", "b", &[("n", &list[0]), ("m", f(1, 2))])')[0].params, [{ slot: 'n', value: '&list[0]' }, { slot: 'm', value: 'f(1, 2)' }])
})
