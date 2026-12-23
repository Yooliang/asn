import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { stripJsComments } from '../helpers/js-import-guard-2105.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const COMPOSED_PREFIXES = ['err.']
const known = key => key in CATALOG || `${key}_one` in CATALOG || `${key}_other` in CATALOG
const lineOf = (source, at) => source.slice(0, at).split('\n').length

function checkKey(file, source, at, key, composed) {
  if (composed) return COMPOSED_PREFIXES.some(prefix => key.startsWith(prefix)) ? [] : [`${file}:${lineOf(source, at)} 組出來的鍵開頭「${key}」沒有登記，只准用 ${COMPOSED_PREFIXES.join('、')}`]
  return known(key) ? [] : [`${file}:${lineOf(source, at)} 字串表裡沒有鍵「${key}」（單複數鍵不寫 _one／_other）`]
}

function readQuoted(source, at) {
  const quote = source[at]
  let i = at + 1
  while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1
  return { text: source.slice(at + 1, i), end: i + 1 }
}

function jsViolations(source, file) {
  const clean = stripJsComments(source)
  const names = []
  for (const m of clean.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    if (!/(^|\/)i18n\/t\.mjs$/.test(m[2]) && !(m[2] === './t.mjs' && file.includes('lib/i18n/'))) continue
    for (const part of m[1].split(',')) {
      const binding = part.trim().match(/^t(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (binding) names.push(binding[1] ?? 't')
    }
  }
  const violations = []
  for (const name of names) {
    for (const m of clean.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(\\s*`, 'g'))) {
      const at = m.index + m[0].length
      const first = clean[at]
      if (first === "'" || first === '"') {
        const { text, end } = readQuoted(clean, at)
        violations.push(...checkKey(file, clean, m.index, text, /^\s*\+/.test(clean.slice(end))))
      } else if (first === '`') {
        const rest = clean.slice(at + 1)
        const stop = rest.search(/`|\$\{/)
        const text = stop < 0 ? rest : rest.slice(0, stop)
        const composed = stop >= 0 && rest.startsWith('${', stop) || /^\s*\+/.test(rest.slice(stop + 1))
        violations.push(...checkKey(file, clean, m.index, text, composed))
      } else {
        violations.push(`${file}:${lineOf(clean, m.index)} 鍵不是字面值，組出來的鍵只准用登記過的固定開頭 ${COMPOSED_PREFIXES.join('、')}`)
      }
    }
  }
  return violations
}

function rustViolations(source, file) {
  if (file.endsWith('util/i18n.rs')) return []
  const calls = [...source.matchAll(/\bi18n::text\s*\(/g)]
  if (/use\s+[^;]*\bi18n::text\s*;/.test(source)) calls.push(...source.matchAll(/(?<![\w:])text\s*\(/g))
  const violations = []
  for (const m of calls) {
    let at = m.index + m[0].length
    const skip = () => { while (/\s/.test(source[at] ?? '')) at++ }
    skip()
    if (source[at] === '"') at = readQuoted(source, at).end
    else while (at < source.length && source[at] !== ',') at++
    skip()
    if (source[at] !== ',') continue
    at++
    skip()
    if (source[at] === '&') { at++; skip() }
    if (source[at] === '"') {
      violations.push(...checkKey(file, source, m.index, readQuoted(source, at).text, false))
    } else if (source.startsWith('format!', at)) {
      const open = source.indexOf('"', at)
      const { text } = readQuoted(source, open)
      violations.push(...checkKey(file, source, m.index, text.split('{')[0], true))
    } else {
      violations.push(`${file}:${lineOf(source, m.index)} 鍵不是字面值，組出來的鍵只准用登記過的固定開頭 ${COMPOSED_PREFIXES.join('、')}`)
    }
  }
  return violations
}

function walk(dir, exts, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full, exts, out) }
    else if (exts.has(path.extname(e.name))) out.push(full)
  }
  return out
}

test('#6762 打錯鍵就紅：畫面呼叫 t 的字面鍵要在字串表裡，組出來的鍵只准登記過的開頭', () => {
  const head = "import { t } from '../lib/i18n/t.mjs'\n"
  assert.deepEqual(jsViolations(head + "t('common.cancel')\nt('accounts.count', { count: 1 })\nt(`err.${code}`)\nt('err.' + code)\n", 'x.mjs'), [])
  assert.equal(jsViolations(head + "t('common.cancle')\n", 'x.mjs').length, 1)
  assert.equal(jsViolations(head + 't(`common.${name}`)\n', 'x.mjs').length, 1)
  assert.equal(jsViolations(head + "t('common.' + name)\n", 'x.mjs').length, 1)
  assert.equal(jsViolations(head + 't(key)\n', 'x.mjs').length, 1)
  assert.deepEqual(jsViolations("t('common.cancle')\n", 'x.mjs'), [], '沒匯入 t 的檔不掃')
  const alias = "import { t as tr } from './lib/i18n/t.mjs'\n"
  assert.equal(jsViolations(alias + "tr('common.cancle')\n", 'x.mjs').length, 1)
})

test('#6762 打錯鍵就紅：Rust 呼叫 text 的字面鍵要在字串表裡，組出來的鍵只准登記過的開頭', () => {
  assert.deepEqual(rustViolations('i18n::text(lang, "common.cancel", &[])\ni18n::text("en", "accounts.count", &[("count", "1")])\ni18n::text(lang, &format!("err.{code}"), &[])\n', 'x.rs'), [])
  assert.equal(rustViolations('i18n::text(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::text(lang, &format!("common.{name}"), &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::text(lang, key, &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('use crate::i18n::text;\ntext(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
})

test('#6762 現行畫面與 Rust 程式呼叫 t／text 的鍵都對得上字串表', () => {
  const violations = []
  for (const f of walk(path.join(ROOT, 'app/ui'), new Set(['.mjs', '.js', '.html']))) {
    violations.push(...jsViolations(fs.readFileSync(f, 'utf8'), path.relative(ROOT, f)))
  }
  for (const f of walk(path.join(ROOT, 'app/src-tauri/src'), new Set(['.rs']))) {
    violations.push(...rustViolations(fs.readFileSync(f, 'utf8'), path.relative(ROOT, f)))
  }
  assert.deepEqual(violations, [])
})

test('#6762 畫面與 Rust 讀同一份共用案例', ctx => {
  ctx.mock.method(console, 'warn', () => {})
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared/test-vectors/i18n-text.json'), 'utf8'))
  assert.ok(cases.length >= 10)
  for (const c of cases) {
    setLang(c.lang)
    assert.equal(t(c.key, c.params), c.expect, JSON.stringify(c))
  }
  setLang('zh-Hant')
})

test('#6762 t(鍵, null) 不丟錯，參數給 null 當作沒給', () => {
  setLang('zh-Hant')
  assert.equal(t('common.cancel', null), '取消')
  assert.equal(t('chat.no_such_message', null), '群組裡還沒有第 {n} 則。')
})
