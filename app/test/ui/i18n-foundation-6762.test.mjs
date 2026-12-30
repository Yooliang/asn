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
const COMPOSED_PREFIXES = ['err.', 'view_end.']
const known = key => Object.hasOwn(CATALOG, key) || Object.hasOwn(CATALOG, `${key}_one`) || Object.hasOwn(CATALOG, `${key}_other`)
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
  const calls = []
  for (const m of clean.matchAll(/import\s+([^'";]+?)\s+from\s*['"]([^'"]+)['"]/g)) {
    if (!/(^|\/)i18n\/t\.mjs$/.test(m[2]) && !(m[2] === './t.mjs' && file.includes('lib/i18n/'))) continue
    const namespace = m[1].match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
    if (namespace) calls.push(`${namespace[1].replace(/\$/g, '\\$')}\\.t`)
    const named = m[1].match(/\{([^}]*)\}/)
    if (named) for (const part of named[1].split(',')) {
      const binding = part.trim().match(/^t(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (binding) calls.push((binding[1] ?? 't').replace(/\$/g, '\\$'))
    }
  }
  const violations = []
  for (const name of calls) {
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
  const calls = [...source.matchAll(/\bi18n::(?:text|fixed)\s*\(/g)]
  const names = new Set()
  for (const m of source.matchAll(/\buse\s+[^;]*?\bi18n::(text|fixed)(?:\s+as\s+([A-Za-z_]\w*))?\s*;/g)) names.add(m[2] ?? m[1])
  for (const m of source.matchAll(/\buse\s+[^;]*?\bi18n::\{([^}]*)\}[\s}]*;/g)) {
    for (const part of m[1].split(',')) {
      const binding = part.trim().match(/^(text|fixed)(?:\s+as\s+([A-Za-z_]\w*))?$/)
      if (binding) names.add(binding[2] ?? binding[1])
    }
  }
  for (const m of source.matchAll(/\buse\s+[^;]*?\bi18n\s+as\s+([A-Za-z_]\w*)\s*;/g)) {
    calls.push(...source.matchAll(new RegExp(`(?<![\\w:])${m[1]}::(?:text|fixed)\\s*\\(`, 'g')))
  }
  for (const name of names) calls.push(...source.matchAll(new RegExp(`(?<![\\w:])${name}\\s*\\(`, 'g')))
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
      const key = readQuoted(source, at).text
      violations.push(...checkKey(file, source, m.index, key, false))
      if (/\bfixed\s*\($/.test(m[0]) && /\{\w+\}/.test(CATALOG[key]?.['zh-Hant'] ?? '')) violations.push(`${file}：${key} 有要填的字，fixed 不會填，改用 text`)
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
  const namespace = "import * as i18n from '../lib/i18n/t.mjs'\n"
  assert.deepEqual(jsViolations(namespace + "i18n.t('common.cancel')\n", 'x.mjs'), [])
  assert.equal(jsViolations(namespace + "i18n.t('common.cancle')\n", 'x.mjs').length, 1)
  assert.equal(jsViolations(head + "t('toString')\n", 'x.mjs').length, 1)
  assert.equal(jsViolations(head + "t('constructor')\n", 'x.mjs').length, 1)
})

test('#6762 打錯鍵就紅：Rust 呼叫 text 的字面鍵要在字串表裡，組出來的鍵只准登記過的開頭', () => {
  assert.deepEqual(rustViolations('i18n::text(lang, "common.cancel", &[])\ni18n::text("en", "accounts.count", &[("count", "1")])\ni18n::text(lang, &format!("err.{code}"), &[])\n', 'x.rs'), [])
  assert.equal(rustViolations('i18n::text(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::text(lang, &format!("common.{name}"), &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::text(lang, key, &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('use crate::i18n::text;\ntext(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.deepEqual(rustViolations('use crate::util::i18n::{text, Lang};\ntext(lang, "common.cancel", &[])\n', 'x.rs'), [])
  assert.equal(rustViolations('use crate::util::i18n::{text, Lang};\ntext(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('use crate::util::i18n::{text as tr, Lang};\ntr(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('use crate::util::i18n::text as tr;\ntr(lang, "common.cancle", &[])\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::text(lang, "toString", &[])\n', 'x.rs').length, 1)
  assert.deepEqual(rustViolations('i18n::fixed(lang, "common.cancel")\n', 'x.rs'), [])
  assert.equal(rustViolations('i18n::fixed(lang, "common.cancle")\n', 'x.rs').length, 1)
  assert.equal(rustViolations('use crate::util::i18n::fixed;\nfixed(lang, "common.cancle")\n', 'x.rs').length, 1)
  assert.equal(rustViolations('i18n::fixed(lang, "handoff.no_folder")\n', 'x.rs').length, 1)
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
