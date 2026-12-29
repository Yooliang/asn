import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot, root } from '../build/lib/root.mjs'
import { renamedSince } from './comment-lines.mjs'
import { CHINESE, baselineText, explainBetter, explainWorse, movedLinesSince, nextBaseline, readBaseline } from './ui-chinese-ratchet.mjs'
import { isRustTestFile, rustNoComments, rustProductionLines, rustShape } from '../app/test/helpers/rust-source-scan.mjs'
import { existsAt, resolveBaseRef } from '../app/test/helpers/pr-base.mjs'
import { applyAllowlist, excludeAllowlisted, readAllowlist } from './chinese-allowlist.mjs'

export const RUST_BASELINE = path.join(root, 'test', 'golden', 'rust-chinese-baseline.json')
export const RUST_BASELINE_GIT = 'app/test/golden/rust-chinese-baseline.json'
export const RUST_NOTE = '電腦版 Rust（app/src-tauri/src）每個非測試檔「不是註解、不是記錄、含中文的程式行」數，只准減少：#[cfg(test)] 區塊與它宣告的外部測試模組檔整檔、elog!／olog!／.line( 那一行、環境變數登記表（flags/table.rs）一列一個變數的說明，與註解不算。把句子搬進字串表之後，用 node ../ci/rust-chinese-ratchet.mjs --update 把基準降下來；新的寫死中文不准加進基準，請改走字串表的 i18n::text；改名沿用舊路徑的基準；拆檔搬到新檔的每一行中文，都要是這張 PR 從原檔刪掉的舊行（逐行對照，對不到的照樣紅），不能拿別處少掉的行數換新的寫死中文。規則見 #6546'
export const RUST_UPDATE_CMD = 'node ../ci/rust-chinese-ratchet.mjs --update'
const LOG_LINE = /\b(?:elog|olog)!\s*\(|\.line\s*\(/
export const FLAG_ROW = /^(?:prod|internal|test)\("ASN_\w+",/

export const isCountedRustFile = file => file.startsWith('app/src-tauri/src/') && file.endsWith('.rs')
  && !isRustTestFile(path.posix.basename(file)) && !file.includes('/tests/') && path.posix.basename(file) !== 'testsupport.rs'

export function rustChineseLines(text) {
  const prod = rustProductionLines(String(text).replace(/\r\n/g, '\n')).join('\n')
  return rustNoComments(prod).split('\n').map(line => line.trim())
    .filter(line => CHINESE.test(line) && !LOG_LINE.test(line) && !FLAG_ROW.test(line))
}

export const countRustChineseLines = text => rustChineseLines(text).length

const cfgIsTestOnly = attrs => {
  for (const m of attrs.matchAll(/#\[cfg\((.*)\)\]/gs)) {
    const inner = m[1].trim()
    if (inner === 'test') return true
    const all = /^all\((.*)\)$/s.exec(inner)
    if (all && all[1].split(',').map(x => x.trim()).includes('test')) return true
  }
  return false
}

const moduleDirOf = (file, inline) => {
  const dir = path.posix.dirname(file)
  const base = path.posix.basename(file, '.rs')
  const own = ['mod', 'lib', 'main'].includes(base) ? dir : `${dir}/${base}`
  return inline.length ? `${own}/${inline.join('/')}` : own
}

function moduleDecls(file, text) {
  const shape = rustShape(String(text).replace(/\r\n/g, '\n'))
  const decls = []
  const stack = []
  let depth = 0
  const token = /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*(;|\{)|[{}]/g
  for (let m = token.exec(shape); m; m = token.exec(shape)) {
    if (m[0] === '{') { depth++; continue }
    if (m[0] === '}') {
      depth--
      while (stack.length && stack[stack.length - 1].depth > depth) stack.pop()
      continue
    }
    const attrs = text.slice(m.index, m.index + m[0].length)
    const pathAttr = /#\[path\s*=\s*"([^"]+)"/.exec(attrs)?.[1]
    const testOnly = cfgIsTestOnly(attrs) || stack.some(x => x.testOnly)
    if (m[3] === '{') {
      depth++
      stack.push({ name: m[2], testOnly, depth })
      continue
    }
    const inline = stack.map(x => x.name)
    const targets = pathAttr
      ? [path.posix.normalize(path.posix.join(path.posix.dirname(file), ...inline, pathAttr))]
      : [`${moduleDirOf(file, inline)}/${m[2]}.rs`, `${moduleDirOf(file, inline)}/${m[2]}/mod.rs`]
    decls.push({ targets, testOnly })
  }
  return decls
}

export function cfgTestModuleFiles(texts) {
  const entries = Object.entries(texts)
  const declsByFile = new Map(entries.map(([file, text]) => [file, moduleDecls(file, text)]))
  let testOnly = new Set()
  for (let round = 0; round < entries.length + 1; round++) {
    const next = new Set()
    const production = new Set()
    for (const [file, decls] of declsByFile) {
      for (const decl of decls) {
        const bucket = decl.testOnly || testOnly.has(file) ? next : production
        for (const target of decl.targets) bucket.add(target)
      }
    }
    for (const file of production) next.delete(file)
    if (next.size === testOnly.size && [...next].every(f => testOnly.has(f))) return next
    testOnly = next
  }
  return testOnly
}

let cachedTestOnly = null
function currentTestOnlyFiles() {
  if (cachedTestOnly) return cachedTestOnly
  const texts = {}
  for (const abs of walk(path.join(repoRoot, 'app', 'src-tauri', 'src')).sort()) {
    texts[path.relative(repoRoot, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8')
  }
  cachedTestOnly = cfgTestModuleFiles(texts)
  return cachedTestOnly
}

export const RUST_SCOPE = {
  dir: 'app/src-tauri/src',
  counted: file => isCountedRustFile(file) && !currentTestOnlyFiles().has(file),
  linesOf: (text, file) => excludeAllowlisted(file, rustChineseLines(text), readAllowlist()).lines,
}

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(dir, entry.name), out)
    else if (entry.name.endsWith('.rs')) out.push(path.join(dir, entry.name))
  }
  return out
}

export function scanRustChinese(dir = path.join(repoRoot, 'app', 'src-tauri', 'src'), entries = readAllowlist()) {
  const texts = {}
  for (const abs of walk(dir).sort()) {
    texts[path.relative(repoRoot, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8')
  }
  const testOnly = cfgTestModuleFiles(texts)
  const linesByFile = {}
  let scanned = 0
  for (const [rel, text] of Object.entries(texts)) {
    if (!isCountedRustFile(rel) || testOnly.has(rel)) continue
    scanned++
    const lines = rustChineseLines(text)
    if (lines.length > 0) linesByFile[rel] = lines
  }
  const { files, errors } = applyAllowlist(entries, linesByFile, file => isCountedRustFile(file))
  return { files, scanned, allowlistErrors: errors }
}

export const explainRustWorse = worse => explainWorse(worse, '新句子請搬進字串表、用 i18n::text 查，不要加進基準')
export const explainRustBetter = better => explainBetter(better, RUST_UPDATE_CMD)

function main(args) {
  const { files, scanned, allowlistErrors } = scanRustChinese()
  if (allowlistErrors.length) { console.error(allowlistErrors.join('\n')); process.exit(1) }
  const total = Object.values(files).reduce((a, b) => a + b, 0)
  if (args.includes('--init')) {
    if (fs.existsSync(RUST_BASELINE)) { console.error('基準檔已經存在，不重建；之後只准用 --update 往下降'); process.exit(2) }
    writeFileDeep(RUST_BASELINE, baselineText(files, RUST_NOTE))
    console.log(`基準已建立：${Object.keys(files).length} 個檔、共 ${total} 行`)
    return
  }
  if (args.includes('--update')) {
    const { ref } = resolveBaseRef(repoRoot)
    const renames = ref ? renamedSince(repoRoot, ref) : new Map()
    const introducing = !!ref && !existsAt(repoRoot, ref, RUST_BASELINE_GIT)
    const baseline = readBaseline(RUST_BASELINE)
    const moved = ref && !introducing ? movedLinesSince(repoRoot, ref, baseline, files, renames, RUST_SCOPE) : {}
    const shrunk = nextBaseline(baseline, files, renames, introducing, moved)
    writeFileDeep(RUST_BASELINE, baselineText(shrunk, RUST_NOTE))
    console.log(`基準已降：${Object.keys(shrunk).length} 個檔、共 ${Object.values(shrunk).reduce((a, b) => a + b, 0)} 行`)
    return
  }
  if (args.length) { console.error(`不認得的參數：${args.join(' ')}（可用 --update、--init）`); process.exit(2) }
  for (const [file, n] of Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(n).padStart(6), file)
  console.log(`掃了 ${scanned} 個檔，${Object.keys(files).length} 個檔有寫死的中文，共 ${total} 行`)
}

if (isMainScript(import.meta.url)) main(process.argv.slice(2))
