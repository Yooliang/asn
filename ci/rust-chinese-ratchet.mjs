import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot, root } from '../build/lib/root.mjs'
import { renamedSince } from './comment-lines.mjs'
import { CHINESE, baselineText, explainBetter, explainWorse, movedLinesSince, nextBaseline, readBaseline } from './ui-chinese-ratchet.mjs'
import { isRustTestFile, rustNoComments, rustProductionLines } from '../app/test/helpers/rust-source-scan.mjs'
import { existsAt, resolveBaseRef } from '../app/test/helpers/pr-base.mjs'

export const RUST_BASELINE = path.join(root, 'test', 'golden', 'rust-chinese-baseline.json')
export const RUST_BASELINE_GIT = 'app/test/golden/rust-chinese-baseline.json'
export const RUST_NOTE = '電腦版 Rust（app/src-tauri/src）每個非測試檔「不是註解、不是記錄、含中文的程式行」數，只准減少：#[cfg(test)] 區塊、elog!／olog!／.line( 那一行與註解不算。把句子搬進字串表之後，用 node ../ci/rust-chinese-ratchet.mjs --update 把基準降下來；新的寫死中文不准加進基準，請改走字串表的 i18n::text；改名沿用舊路徑的基準；拆檔搬到新檔的每一行中文，都要是這張 PR 從原檔刪掉的舊行（逐行對照，對不到的照樣紅），不能拿別處少掉的行數換新的寫死中文。規則見 #6546'
export const RUST_UPDATE_CMD = 'node ../ci/rust-chinese-ratchet.mjs --update'
const LOG_LINE = /\b(?:elog|olog)!\s*\(|\.line\s*\(/

export const isCountedRustFile = file => file.startsWith('app/src-tauri/src/') && file.endsWith('.rs')
  && !isRustTestFile(path.posix.basename(file)) && !file.includes('/tests/') && path.posix.basename(file) !== 'testsupport.rs'

export function rustChineseLines(text) {
  const prod = rustProductionLines(String(text).replace(/\r\n/g, '\n')).join('\n')
  return rustNoComments(prod).split('\n').map(line => line.trim())
    .filter(line => CHINESE.test(line) && !LOG_LINE.test(line))
}

export const countRustChineseLines = text => rustChineseLines(text).length

export const RUST_SCOPE = {
  dir: 'app/src-tauri/src',
  counted: isCountedRustFile,
  linesOf: text => rustChineseLines(text),
}

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(dir, entry.name), out)
    else if (entry.name.endsWith('.rs')) out.push(path.join(dir, entry.name))
  }
  return out
}

export function scanRustChinese(dir = path.join(repoRoot, 'app', 'src-tauri', 'src')) {
  const files = {}
  let scanned = 0
  for (const abs of walk(dir).sort()) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
    if (!isCountedRustFile(rel)) continue
    scanned++
    const n = countRustChineseLines(fs.readFileSync(abs, 'utf8'))
    if (n > 0) files[rel] = n
  }
  return { files, scanned }
}

export const explainRustWorse = worse => explainWorse(worse, '新句子請搬進字串表、用 i18n::text 查，不要加進基準')
export const explainRustBetter = better => explainBetter(better, RUST_UPDATE_CMD)

function main(args) {
  const { files, scanned } = scanRustChinese()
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
