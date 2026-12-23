// 檔案長度守門（#2479 清債，領隊 12-02 定；擁有者 12-02 夜定：程式碼 800 行、測試檔 500 行）：
//   1. 新檔不准超過上限：程式碼 800 行、測試檔 500 行（測試檔＝test/ 底下、Rust 的 tests／*_tests／*_it 等；見 isTestFile）；
//   2. 已經超過的老檔只能縮、不能再長（上限記在 test/file-size-baseline.json）；
//   3. 老檔縮到上限以內就要從清單拿掉（清單只會變短，不會留著空位讓它長回來）。
//   舊的測試檔不切、不整理，只在轉紅時才處理；之後新增或補測試一律寫成 500 行以內的小檔。
// 更新清單：`ASN_GOLDEN_UPDATE=1 node --test test/rust/file-size-guard.test.mjs`——只會把行數往下改、把縮到上限以內的拿掉，
// 不會加新檔、也不會把行數往上改（要加新檔或加行數，代表違規，請改程式把檔切小）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG_FILE } from '../../../ci/gen-i18n-catalog.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = path.join(ROOT, 'test', 'file-size-baseline.json')
const LIMIT = 800
const TEST_LIMIT = 500
const DIRS = ['src-tauri/src', 'src-tauri/tests', 'ui', 'scripts', 'test', '../build', '../ci', '../plugins', '../release']   // 4b：原本 scripts/ 的腳本搬到 test/smoke 與倉庫根的 build／ci／plugins／release（舊的 scripts 保留，資料夾沒了就略過）
const EXTS = new Set(['.rs', '.mjs', '.js', '.css'])
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'gen', '.git'])
const GENERATED = new Set([path.posix.relative('app', CATALOG_FILE)])

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(full, out)
    } else if (EXTS.has(path.extname(e.name))) out.push(full)
  }
  return out
}

const lineCount = text => (text.match(/\n/g) || []).length + (text === '' || text.endsWith('\n') ? 0 : 1)

// 測試檔：test/ 底下全部、src-tauri/tests/、Rust 的 tests.rs／tests_xxx.rs／xxx_tests.rs／xxx_selftest.rs／xxx_it.rs、tests/ 資料夾底下
const isTestFile = rel =>
  rel.startsWith('test/') || rel.startsWith('src-tauri/tests/') ||
  /(^|\/)tests?(_[^/]*)?\.rs$/.test(rel) || /_(self)?tests?\.rs$/.test(rel) || /_it\.rs$/.test(rel) || /\/tests\//.test(rel)
const limitOf = rel => (isTestFile(rel) ? TEST_LIMIT : LIMIT)

function currentBigFiles(root = ROOT) {
  const big = {}
  for (const d of DIRS) {
    const dir = path.join(root, d)
    if (!fs.existsSync(dir)) continue
    for (const f of walk(dir, [])) {
      const rel = path.relative(root, f).split(path.sep).join('/')
      if (GENERATED.has(rel)) continue
      const n = lineCount(fs.readFileSync(f, 'utf8'))
      if (n > limitOf(rel)) big[rel] = n
    }
  }
  return big
}

const baseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8'))

const sorted = obj => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1)))

test('檔案長度：新檔不超過上限（程式碼 800、測試檔 500 行），老檔只縮不長', () => {
  const now = currentBigFiles()
  const base = baseline()
  assert.equal(base.limit, LIMIT, '清單裡的上限要和守門一致')
  assert.equal(base.testLimit, TEST_LIMIT, '清單裡的測試檔上限要和守門一致')

  const grew = []
  const shrunk = []
  const fresh = []
  for (const [f, n] of Object.entries(now)) {
    if (!(f in base.files)) fresh.push(`${f}（${n} 行）`)
    else if (n > base.files[f]) grew.push(`${f}：${base.files[f]} → ${n} 行`)
    else if (n < base.files[f]) shrunk.push(f)
  }
  const gone = Object.keys(base.files).filter(f => !(f in now))

  if (process.env.ASN_GOLDEN_UPDATE === '1') {
    const next = {}
    for (const [f, n] of Object.entries(now)) if (f in base.files && n <= base.files[f]) next[f] = n
    fs.writeFileSync(BASELINE, JSON.stringify({ limit: LIMIT, testLimit: TEST_LIMIT, files: sorted(next) }, null, 2) + '\n')
  } else {
    assert.deepEqual(
      { 新的超長檔: fresh, 變長的老檔: grew },
      { 新的超長檔: [], 變長的老檔: [] },
      `檔案太長（程式碼上限 ${LIMIT} 行、測試檔上限 ${TEST_LIMIT} 行）。新檔請切小，老檔不要再加；要加功能請先把檔切成幾個職責清楚的小檔；補測試請另開 ${TEST_LIMIT} 行以內的新測試檔。`,
    )
    assert.deepEqual(
      { 縮短了要更新清單: shrunk, 已降到上限以內要從清單拿掉: gone },
      { 縮短了要更新清單: [], 已降到上限以內要從清單拿掉: [] },
      '做得好，檔案縮短了。跑 `ASN_GOLDEN_UPDATE=1 node --test test/rust/file-size-guard.test.mjs` 把清單同步（只會往下改）。',
    )
  }
})

test('檔案長度清單：每一筆都真的超過上限（不留空位）', () => {
  const { files } = baseline()
  for (const [f, n] of Object.entries(files)) assert.ok(n > limitOf(f), `${f} 只有 ${n} 行（上限 ${limitOf(f)}），不該在清單裡`)
})

test('#6762 檔案長度：字串表產出檔不受 800 行限制，同資料夾其他檔照擋', () => {
  const root = tmpDir('asn-i18n-6762-')
  const catalog = path.join(root, ...GENERATED.values().next().value.split('/'))
  fs.mkdirSync(path.dirname(catalog), { recursive: true })
  fs.writeFileSync(catalog, 'x\n'.repeat(LIMIT + 100))
  fs.writeFileSync(path.join(path.dirname(catalog), 'other.mjs'), 'x\n'.repeat(LIMIT + 1))
  assert.deepEqual(currentBigFiles(root), { 'ui/lib/i18n/other.mjs': LIMIT + 1 })
})
