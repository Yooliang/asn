// 檔案長度守門（#2479 清債，領隊 12-02 定）：
//   1. 新檔不准超過 800 行；
//   2. 已經超過的老檔只能縮、不能再長（上限記在 test/file-size-baseline.json）；
//   3. 老檔縮到 800 行以內就要從清單拿掉（清單只會變短，不會留著空位讓它長回來）。
// 更新清單：`ASN_GOLDEN_UPDATE=1 node --test test/file-size-guard.test.mjs`——只會把行數往下改、把縮到 800 以內的拿掉，
// 不會加新檔、也不會把行數往上改（要加新檔或加行數，代表違規，請改程式把檔切小）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'test', 'file-size-baseline.json')
const LIMIT = 800
const DIRS = ['src-tauri/src', 'ui', 'scripts', 'test']
const EXTS = new Set(['.rs', '.mjs', '.js', '.css'])
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'gen', '.git'])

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

/** 回「相對 relay/asn、用斜線」→ 行數，只收超過上限的 */
function currentBigFiles() {
  const big = {}
  for (const d of DIRS) {
    const dir = path.join(ROOT, d)
    if (!fs.existsSync(dir)) continue
    for (const f of walk(dir, [])) {
      const n = lineCount(fs.readFileSync(f, 'utf8'))
      if (n > LIMIT) big[path.relative(ROOT, f).split(path.sep).join('/')] = n
    }
  }
  return big
}

const baseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8'))

const sorted = obj => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1)))

test('檔案長度：新檔不超過 800 行，老檔只縮不長', () => {
  const now = currentBigFiles()
  const base = baseline()
  assert.equal(base.limit, LIMIT, '清單裡的上限要和守門一致')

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
    fs.writeFileSync(BASELINE, JSON.stringify({ limit: LIMIT, files: sorted(next) }, null, 2) + '\n')
  } else {
    assert.deepEqual(
      { 新的超長檔: fresh, 變長的老檔: grew },
      { 新的超長檔: [], 變長的老檔: [] },
      `檔案太長（上限 ${LIMIT} 行）。新檔請切小，老檔不要再加；要加功能請先把檔切成幾個職責清楚的小檔。`,
    )
    assert.deepEqual(
      { 縮短了要更新清單: shrunk, 已降到上限以內要從清單拿掉: gone },
      { 縮短了要更新清單: [], 已降到上限以內要從清單拿掉: [] },
      '做得好，檔案縮短了。跑 `ASN_GOLDEN_UPDATE=1 node --test test/file-size-guard.test.mjs` 把清單同步（只會往下改）。',
    )
  }
})

test('檔案長度清單：每一筆都真的超過上限（不留空位）', () => {
  const { files } = baseline()
  for (const [f, n] of Object.entries(files)) assert.ok(n > LIMIT, `${f} 只有 ${n} 行，不該在清單裡`)
})
