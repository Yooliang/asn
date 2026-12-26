import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeRefs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const migrated = guardsImporting('decodeRefs', 'token-radius-scan-2105')
const LOCAL_OK = ['token-radius-about-panel-2105', 'token-radius-launch-stage-2105', 'token-radius-modern-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-radius-voice-screen-2105', 'token-spacing-about-panel-2105', 'token-spacing-ask-box-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
const importsRadiusDecodeRefs = source => {
  const { masked } = lexJs(source)
  const namespaces = []
  const usesNamespace = ns => new RegExp('\\b' + ns + '\\s*(?:\\?\\.|\\.)\\s*decodeRefs\\b').test(masked) || new RegExp('\\{[^}]*\\bdecodeRefs\\b[^}]*\\}\\s*=\\s*' + ns + '\\b').test(masked) || [...source.matchAll(new RegExp('\\b' + ns + "\\s*(?:\\?\\.)?\\s*\\[\\s*(['\"\x60])decodeRefs\\1\\s*\\]", 'g'))].some(b => masked[b.index] !== ' ')
  for (const m of masked.matchAll(/\b(import|export)\b([^;]*?)(['"\x60])([^'"\x60]*)\3/g)) {
    if (!source.slice(m.index + m[0].length - m[4].length - 1, m.index + m[0].length - 1).endsWith('helpers/token-radius-scan-2105.mjs')) continue
    const clause = m[2]
    if (!/^\s*(?:\{[^}]*\}|\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*))?)\s+from\s*$/.test(clause) && !/^\s*$/.test(clause)) continue
    if (m[1] === 'export' && /^\s*\*/.test(clause)) return true
    if (/\bdecodeRefs\b/.test(clause)) return true
    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause)?.[1]
    if (ns) namespaces.push(ns)
  }
  for (const m of masked.matchAll(/\bimport\s*\(/g)) {
    let depth = 1, end = m.index + m[0].length
    while (end < masked.length && depth > 0) { if (masked[end] === '(') depth++; else if (masked[end] === ')') depth--; end++ }
    const spec = [...source.slice(m.index, end).matchAll(/(['"\x60])([^'"\x60]*)\1/g)].map(x => x[2]).join('')
    if (!spec.replace(/\?.*$/, '').endsWith('helpers/token-radius-scan-2105.mjs')) continue
    if (/^\s*\)?\s*(?:\?\.|\.)\s*decodeRefs\b/.test(masked.slice(end))) return true
    const thenParam = /^\s*\)?\s*\.then\s*\(\s*(?:async\s*)?(?:function\s*(?:[A-Za-z_$][\w$]*)?\s*)?\(?\s*(\{[^}]*\}|[A-Za-z_$][\w$]*)/.exec(masked.slice(end))?.[1]
    if (thenParam?.startsWith('{') && /\bdecodeRefs\b/.test(thenParam)) return true
    if (thenParam && !thenParam.startsWith('{') && (new RegExp('\\b' + thenParam + '\\s*(?:\\?\\.|\\.)\\s*decodeRefs\\b').test(masked.slice(end, end + 600)) || new RegExp('\\{[^}]*\\bdecodeRefs\\b[^}]*\\}\\s*=\\s*' + thenParam + '\\b').test(masked.slice(end, end + 600)) || [...source.slice(end, end + 600).matchAll(new RegExp('\\b' + thenParam + "\\s*(?:\\?\\.)?\\s*\\[\\s*(['\"\x60])decodeRefs\\1\\s*\\]", 'g'))].some(b => masked[end + b.index] !== ' ') || new RegExp('(?:function\\s+' + thenParam + '\\s*\\(|\\b' + thenParam + '\\s*=\\s*(?:async\\s*)?(?:function\\s*)?\\(?\\s*)\\s*\\{[^}]*\\bdecodeRefs\\b').test(masked))) return true
    if (thenParam && !thenParam.startsWith('{')) for (const def of masked.matchAll(new RegExp('(?:function\\s+' + thenParam + '\\s*\\(|\\b' + thenParam + '\\s*=\\s*(?:async\\s*)?(?:function\\s*(?:[A-Za-z_$][\\w$]*)?\\s*)?\\(?\\s*)(\\{[^}]*\\}|[A-Za-z_$][\\w$]*)\\s*(?:\\)\\s*(?:=>)?|=>)', 'g'))) {
      const param = def[1]
      if (param.startsWith('{') && /\bdecodeRefs\b/.test(param)) return true
      if (!param.startsWith('{') && (new RegExp('\\b' + param + '\\s*(?:\\?\\.|\\.)\\s*decodeRefs\\b').test(masked.slice(def.index, def.index + 600)) || new RegExp('\\{[^}]*\\bdecodeRefs\\b[^}]*\\}\\s*=\\s*' + param + '\\b').test(masked.slice(def.index, def.index + 600)))) return true
    }
    const before = masked.slice(masked.lastIndexOf(';', m.index) + 1, m.index)
    if (/\{[^}]*\bdecodeRefs\b[^}]*\}\s*=/.test(before)) return true
    const ns = /(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*(?:await\s*)?$/.exec(before.trimEnd())?.[1]
    if (ns) namespaces.push(ns)
  }
  return namespaces.some(usesNamespace)
}

test('#5657 radius decodeRefs 共用出口：與三支守門原本地定義逐字等價的解碼行為', () => {
  assert.equal(decodeRefs("atob('a2l0LmNzcw==')"), 'kit.css')
  assert.equal(decodeRefs('String.fromCharCode(107,105,116)'), 'kit')
  assert.equal(decodeRefs('&#107;&#x69;t&percnt;2e'), 'kit.')
  assert.equal(decodeRefs('%252e%252e'), '..')
  assert.equal(decodeRefs("ki' + 't.css"), 'kit.css')
  assert.equal(decodeRefs('\\u006b\\x69t'), 'kit')
  assert.equal(decodeRefs('&hyphen;'), '-')
  assert.equal(decodeRefs('kit.css'), 'kit.css')
  assert.equal(decodeRefs('100%'), '100%')
  assert.equal(decodeRefs('&quot;kit.css&quot;'), '&quot;kit.css&quot;')
  assert.equal(decodeRefs('&apos;kit.css&apos;'), '&apos;kit.css&apos;')
})

test('#5657 掃到的已遷 radius 守門走共用 decodeRefs、本地定義不再存在', () => {
  assert.ok(migrated.length >= 3, '從 token-radius-scan 匯入 decodeRefs 的守門只掃到 ' + migrated.length + ' 支')
  assert.deepEqual(strayLocals('decodeRefs', LOCAL_OK), [])
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const maskedLines = splitLines(lexJs(source).masked)
    const importIdx = maskedLines.findIndex((line, idx) => /^import \{[^}]*\} from ' +'$/.test(line) && line.slice(line.indexOf('{') + 1, line.indexOf('}')).split(',').map(part => part.trim()).includes('decodeRefs') && lines[idx].includes("'../helpers/token-radius-scan-2105.mjs'"))
    assert.ok(importIdx >= 0, name + ' 要有一行真匯入以裸名從 token-radius-scan 匯入 decodeRefs')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeRefs'), name + ' 的 BANNED_NAMES 陣列裡要釘住 decodeRefs')
    const rest = lines.filter((_, idx) => idx !== importIdx).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodeRefs'), name + ' 不得在匯入行之外綁定 decodeRefs')
  }
})

test('#5657 全樹守門目錄掃描：token-.*-2105 裡從 token-radius-scan 匯入 decodeRefs 的，與共用出口掃到的已遷名單一致', () => {
  const found = fs.readdirSync(here, { recursive: true }).map(name => String(name).split(path.sep).join('/')).filter(name => /(?:^|\/)token-[^/]*-2105\.test\.mjs$/.test(name) && !name.endsWith('token-radius-decode-refs-shared-5657.test.mjs')).filter(name => importsRadiusDecodeRefs(fs.readFileSync(path.join(here, name), 'utf8'))).map(name => path.basename(name).replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(found, [...migrated].sort())
})
