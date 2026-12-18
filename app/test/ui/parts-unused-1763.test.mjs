import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { walk, exportedNames } from '../helpers/dup-exports-scan.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SETTING_PARTS = 'ui/parts/setting-parts.mjs'
const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^'

function strip(text, keepStrings) {
  const out = []
  let prev = ''
  let i = 0
  const blank = (from, to) => { for (let k = from; k < to; k++) out.push(text[k] === '\n' ? '\n' : ' ') }
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1] ?? ''
    if (c === '/' && next === '/') {
      let j = i
      while (j < text.length && text[j] !== '\n') j++
      blank(i, j); i = j
    } else if (c === '/' && next === '*') {
      let j = text.indexOf('*/', i + 2)
      j = j < 0 ? text.length : j + 2
      blank(i, j); i = j
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      if (text[j] === c) j++
      if (keepStrings) out.push(text.slice(i, j))
      else blank(i, j)
      i = j; prev = 'x'
    } else if (c === '`') {
      let j = i + 1
      out.push(' ')
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\\') { blank(j, j + 2); j += 2 } else if (text[j] === '$' && text[j + 1] === '{') {
          out.push('  ')
          let depth = 1
          j += 2
          const start = j
          while (j < text.length && depth > 0) {
            if (text[j] === '{') depth++
            else if (text[j] === '}') depth--
            if (depth > 0) j++
          }
          out.push(strip(text.slice(start, j), keepStrings))
          out.push(' ')
          j++
        } else { out.push(text[j] === '\n' ? '\n' : ' '); j++ }
      }
      out.push(' ')
      i = j + 1; prev = 'x'
    } else if (c === '/' && REGEX_AFTER.includes(prev)) {
      let j = i + 1
      let inClass = false
      while (j < text.length && text[j] !== '\n') {
        if (text[j] === '\\') j++
        else if (text[j] === '[') inClass = true
        else if (text[j] === ']') inClass = false
        else if (text[j] === '/' && !inClass) { j++; break }
        j++
      }
      while (j < text.length && /[a-z]/.test(text[j])) j++
      blank(i, j); i = j; prev = 'x'
    } else {
      out.push(c)
      if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'x' : c
      i++
    }
  }
  return out.join('')
}

const wordCount = (code, name) => (code.match(new RegExp(`\\b${name}\\b`, 'g')) || []).length

function componentExports(text) {
  const code = strip(text, false)
  const names = []
  for (const name of exportedNames(text)) {
    const m = code.match(new RegExp(`(?:^|\\n)(?:export\\s+)?const\\s+${name}\\s*=\\s*\\{`))
    if (!m) continue
    let depth = 0
    let j = m.index + m[0].length - 1
    const start = j
    for (; j < code.length; j++) {
      if (code[j] === '{') depth++
      else if (code[j] === '}' && --depth === 0) break
    }
    if (/\btemplate\s*:/.test(code.slice(start, j))) names.push(name)
  }
  return names
}

function resolveSpec(importer, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec))
  return /\.(mjs|js)$/.test(joined) ? joined : `${joined}.mjs`
}

function unusedPartsExports(files) {
  const used = new Map()
  const mark = (file, name) => {
    if (!used.has(file)) used.set(file, new Set())
    used.get(file).add(name)
  }
  for (const [importer, text] of files) {
    const code = strip(text, false)
    const withStrings = strip(text, true)
    for (const m of withStrings.matchAll(/(?:^|\n)\s*import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const target = resolveSpec(importer, m[2])
      if (!target || target === importer) continue
      const clause = m[1]
      const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
      if (ns) {
        for (const member of code.matchAll(new RegExp(`\\b${ns[1]}\\.([A-Za-z_$][\\w$]*)`, 'g'))) mark(target, member[1])
      }
      const named = clause.match(/\{([^}]*)\}/)
      if (named) {
        for (const part of named[1].split(',')) {
          const bits = part.trim().split(/\s+as\s+/)
          if (!bits[0]) continue
          const local = bits[1] ?? bits[0]
          if (wordCount(code, local) >= 2) mark(target, bits[0])
        }
      }
    }
  }
  const unused = []
  for (const [file, text] of files) {
    if (!/^ui\/parts\/[^/]+\.mjs$/.test(file)) continue
    const guarded = file === SETTING_PARTS ? [...exportedNames(text)] : componentExports(text)
    const ownCode = strip(text, false).replace(/^export\s*\{[^}]*\}(\s*from\s*)?;?/gm, '')
    for (const name of guarded) {
      if (used.get(file)?.has(name)) continue
      if (file !== SETTING_PARTS && wordCount(ownCode, name) >= 2) continue
      unused.push(`${file}: ${name}`)
    }
  }
  return unused.sort()
}

function realFiles() {
  const files = new Map()
  for (const file of walk(path.join(APP, 'ui'), [])) {
    files.set(path.relative(APP, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8'))
  }
  return files
}

test('#1763 R1 守門：ui/parts 的元件匯出與 setting-parts 的全部匯出，都有畫面真的引用', () => {
  const files = realFiles()
  const parts = [...files.keys()].filter(f => /^ui\/parts\/[^/]+\.mjs$/.test(f))
  assert.ok(parts.length >= 40, `前提：要掃得到 parts 檔（只掃到 ${parts.length} 個）`)
  const guarded = parts.flatMap(f => f === SETTING_PARTS ? [...exportedNames(files.get(f))] : componentExports(files.get(f)))
  assert.ok(guarded.length >= 50, `前提：要讀得到元件匯出（只讀到 ${guarded.length} 個）`)
  assert.ok(guarded.includes('AsnToggle') && guarded.includes('AsnAskBody'), '前提：已知元件要在守門範圍內')
  assert.deepEqual(unusedPartsExports(files), [], '沒人用的匯出請刪掉，不要留著等下一個人猜')
})

const part = body => new Map([['ui/parts/x.mjs', body]])
const withScreen = (body, screen) => new Map([['ui/parts/x.mjs', body], ['ui/pages/list/list.js', screen]])
const dead = "export const AsnDead = { name: 'AsnDead', template: '<i></i>' }\n"

test('#1763 R1 守門的偵測是真的：沒人用的元件匯出會被抓到，真的被畫面用就不會', () => {
  assert.deepEqual(unusedPartsExports(part(dead)), ['ui/parts/x.mjs: AsnDead'])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead } from '../../parts/x.mjs'\nconst c = { AsnDead }\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead as Renamed } from '../../parts/x.mjs'\nconst c = { Renamed }\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import * as parts from '../../parts/x.mjs'\nconst c = { AsnDead: parts.AsnDead }\n")), [])
  const internal = `${dead}export const AsnHost = { name: 'AsnHost', components: { AsnDead }, template: '<asn-dead></asn-dead>' }\n`
  assert.deepEqual(unusedPartsExports(withScreen(internal, "import { AsnHost } from '../../parts/x.mjs'\nconst c = { AsnHost }\n")), [])
})

test('#1763 R1 守門不被假引用騙過：註釋、字串、相似名字、只匯入沒用、轉手匯出都不算', () => {
  const cases = [
    "import { AsnDead } from '../../parts/x.mjs'\n",
    "import { AsnDead as Renamed } from '../../parts/x.mjs'\nconst s = 'Renamed'\n",
    "import * as parts from '../../parts/x.mjs'\nconst c = {}\n",
    "// import { AsnDead } from '../../parts/x.mjs'\nconst c = { AsnDead: 1 }\n",
    "const s = \"import { AsnDead } from '../../parts/x.mjs'\"\nconst c = { AsnDead: 1 }\n",
    "import { AsnDeadExtra } from '../../parts/x.mjs'\nconst c = { AsnDeadExtra }\n",
    "export { AsnDead } from '../../parts/x.mjs'\n",
  ]
  for (const screen of cases) assert.deepEqual(unusedPartsExports(withScreen(dead, screen)), ['ui/parts/x.mjs: AsnDead'], screen)
})

test('#1763 R1 守門：setting-parts 的匯出只在自己檔裡用、或只給測試用，都算沒人用', () => {
  const files = new Map([
    [SETTING_PARTS, "export function helper() { return 1 }\nexport const AsnUsed = { name: 'AsnUsed', template: `<i>${helper()}</i>` }\n"],
    ['ui/pages/list/list.js', "import { AsnUsed } from '../../parts/setting-parts.mjs'\nconst c = { AsnUsed }\n"],
  ])
  assert.deepEqual(unusedPartsExports(files), [`${SETTING_PARTS}: helper`])
})
