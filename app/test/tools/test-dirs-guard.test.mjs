// #2782 ②：ci/run-tests.mjs（還有 fixed-sleeps、test-audit）掃 test/ 時會跳過 fixtures／helpers／golden／name-key-baseline／text-rules 這幾個資料夾（放共用小函式、樣本、基準檔、規則表，不是測試）。
// 放進這些資料夾的 *.test.mjs 因此永遠不會被跑到，看起來有測試其實沒人守——這裡擋住：任何一層叫這些名字的資料夾裡不准有 *.test.mjs；
// 另外三份名單（run-tests、fixed-sleeps、test-audit）要和這裡讀到的一致，避免有人改了一份、另外兩份漏改。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8')
const LIST_FILES = ['ci/run-tests.mjs', 'ci/fixed-sleeps.mjs', 'ci/test-audit.mjs']

/** 從一份 ci 腳本讀出它自己的 NON_TEST_DIRS 名單（讀不到就丟錯，不當成空名單） */
const dirsOf = rel => {
  const m = /const NON_TEST_DIRS = new Set\(\[([^\]]*)\]\)/.exec(read(rel))
  if (!m) throw new Error(`${rel} 找不到 NON_TEST_DIRS 名單，守門無法判斷`)
  return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])
}

/** 掃 testRoot：任何一層名字在 dirs 內的資料夾，裡面（含更深的子資料夾）不准有 *.test.mjs；回 { stray: 相對路徑[], seen: 掃到的非測試資料夾內的檔數 } */
export const scanStrayTests = (testRoot, dirs) => {
  const names = new Set(dirs)
  const stray = []
  let seen = 0
  const walk = (dir, rel, inside) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = path.posix.join(rel, e.name)
      if (e.isDirectory()) walk(path.join(dir, e.name), r, inside || names.has(e.name))
      else if (inside) { seen++; if (e.name.endsWith('.test.mjs')) stray.push(r) }
    }
  }
  walk(testRoot, '', false)
  return { stray, seen }
}

const TEST_ROOT = new URL('app/test/', root)
const realDirs = dirsOf('ci/run-tests.mjs')

test('三份 ci 腳本的 NON_TEST_DIRS 名單一致，且包含 helpers（至少 5 個名字）', () => {
  assert.ok(realDirs.length >= 5, `只讀到 ${realDirs.length} 個名字：${realDirs.join(',')}`)
  assert.ok(realDirs.includes('helpers'))
  for (const f of LIST_FILES) assert.deepEqual([...dirsOf(f)].sort(), [...realDirs].sort(), `${f} 的名單和 run-tests.mjs 不一致`)
})

test('真的 app/test/：非測試資料夾（helpers／fixtures／golden…）裡沒有任何 *.test.mjs（並確認真的掃到檔案，不是掃空了）', () => {
  const { stray, seen } = scanStrayTests(fileURLToPath(TEST_ROOT), realDirs)
  assert.ok(seen >= 20, `非測試資料夾內只掃到 ${seen} 個檔，掃描可能失效`)
  assert.deepEqual(stray, [], `這些測試檔放在 run-tests 會略過的資料夾，永遠不會被跑：${stray.join('、')}`)
})

test('壞例子：helpers／fixtures／深一層的 helpers 底下放 *.test.mjs 會被抓到；放在會被跑的資料夾（tools）、或叫 *.mjs 但不是 .test.mjs 不會誤抓', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-test-dirs-guard-'))
  try {
    const put = (rel, body = '') => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body) }
    put('tools/ok.test.mjs')
    put('helpers/shared.mjs')
    put('helpers/fake.test.mjs')
    put('helpers/sub/deeper.test.mjs')
    put('fixtures/sample.test.mjs')
    put('ui/helpers/nested.test.mjs')
    put('golden/data.json')
    const { stray, seen } = scanStrayTests(tmp, realDirs)
    assert.deepEqual([...stray].sort(), ['fixtures/sample.test.mjs', 'helpers/fake.test.mjs', 'helpers/sub/deeper.test.mjs', 'ui/helpers/nested.test.mjs'])
    assert.equal(seen, 6)
    // 乾淨的樹：沒有任何違規
    fs.rmSync(path.join(tmp, 'helpers/fake.test.mjs'))
    fs.rmSync(path.join(tmp, 'helpers/sub'), { recursive: true })
    fs.rmSync(path.join(tmp, 'fixtures/sample.test.mjs'))
    fs.rmSync(path.join(tmp, 'ui/helpers'), { recursive: true })
    assert.deepEqual(scanStrayTests(tmp, realDirs).stray, [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('壞例子：名單讀不到時丟錯，不當成空名單（否則守門變成永遠通過）', () => {
  assert.throws(() => dirsOf('ci/不存在.mjs'))
})
