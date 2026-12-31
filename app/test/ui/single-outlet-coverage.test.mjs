import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHARED_AT, addedSinceBase, declaredKeys, drift, flatten, group, notListed, readSources, sharedExports, synced, unregistered } from '../helpers/outlet-coverage.mjs'
import { DOC, FOLDER, HEADER, joinShards, parseMap, readOutlets } from '../helpers/outlet-map.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const OUTLET = HEADER.indexOf('唯一出口')
const GOLDEN = 'app/test/golden/unregistered-shared.json'
const NOTE = '共用但沒登記唯一出口的匯出（#2618，棘輪）。unregistered 是舊帳：只准減少，而且要是 PR base 那份的子集（函式搬檔可以跟著改路徑）。真的不是共用出口的（純型別、格式化小工具）寫進 notShared："檔案#名字": "理由"。測試：node --test test/ui/single-outlet-coverage.test.mjs'

const goldenPath = path.join(ROOT, GOLDEN)
const readGolden = () => JSON.parse(fs.readFileSync(goldenPath, 'utf8'))
const { md } = readOutlets(ROOT)
const sources = readSources(ROOT)
const shared = sharedExports(sources)
const now = notListed(shared, md)
const list = keys => keys.map(k => `  ${k}`).join('\n')

test('#2618 共用卻沒登記唯一出口的匯出只准變少', () => {
  if (process.env.ASN_GOLDEN_UPDATE === '1') {
    const next = fs.existsSync(goldenPath) ? synced(now, readGolden(), declaredKeys(sources)) : { note: NOTE, unregistered: group(now), notShared: {} }
    fs.writeFileSync(goldenPath, `${JSON.stringify(next, null, 2)}\n`)
    return
  }
  const { fresh, stale, deadExcuse, noReason, twice } = drift(now, readGolden())
  assert.equal(fresh.length, 0, `這些匯出被 ${SHARED_AT} 個以上的檔 import，但 ${DOC} 查不到。\n是大家該走的出口：在 ${FOLDER}/ 開一個檔登記（出口檔路徑或函式名用反引號寫出來）。\n不是（純型別、小工具）：寫進 ${GOLDEN} 的 notShared 並附理由。\n${list(fresh)}`)
  assert.equal(stale.length + deadExcuse.length, 0, `做得好，這些已經登記了或不再共用，從 ${GOLDEN} 拿掉：跑 ASN_GOLDEN_UPDATE=1 node --test test/ui/single-outlet-coverage.test.mjs（只會往下改）。\n${list([...stale, ...deadExcuse])}`)
  assert.equal(noReason.length, 0, `notShared 每一筆都要寫理由：\n${list(noReason)}`)
  assert.equal(twice.length, 0, `同一筆不要同時在 unregistered 和 notShared：\n${list(twice)}`)
})

test('#2618 基準的 unregistered 是 PR base 那份的子集（不能把新的塞進舊帳）', t => {
  const base = resolveBaseRef(ROOT)
  if (base.skip) return t.skip(base.skip)
  if (!existsAt(ROOT, base.ref, GOLDEN)) return t.skip('base 還沒有這份基準（第一次加入）')
  const added = addedSinceBase(readGolden(), JSON.parse(showAt(ROOT, base.ref, GOLDEN)), declaredKeys(sources))
  assert.equal(added.length, 0, `unregistered 只准減少。新的共用匯出要登記進 ${FOLDER}/，或寫進 notShared 附理由：\n${list(added)}`)
})

test('#2618 掃描器沒瞎：掃得到夠多檔與共用匯出', () => {
  assert.ok(Object.keys(sources).length > 200, `只掃到 ${Object.keys(sources).length} 個檔`)
  assert.ok(shared.length > 100, `只找到 ${shared.length} 個共用匯出`)
  assert.ok(shared.includes('app/ui/lib/core/tauri.mjs#invoke'), 'invoke 是最常用的出口，一定要掃得到')
})

const table = (...outlets) => [`| ${HEADER.join(' | ')} |`, '|---|---|---|---|---|', ...outlets.map((o, i) => `| 事 ${i} | ${o} | 用它 | 無（靠人） | 無 |`)].join('\n')
const fake = {
  'app/ui/lib/a.mjs': 'export function foo() {}\nexport const bar = 1\n',
  'app/ui/lib/barrel.mjs': "export { foo as baz } from './a.mjs'\n",
  'app/ui/p1.mjs': "import {\n  foo as mine,\n  bar,\n} from './lib/a.mjs'\n",
  'app/ui/p2.mjs': "import { baz } from './lib/barrel.mjs'\n",
  'app/ui/p3.mjs': "import * as a from './lib/a.mjs'\na.foo()\n",
}

test('#2618 還原驗證（假資料）：三個檔在用又沒登記就列出來，登記了就不列', () => {
  assert.deepEqual(unregistered(fake, table('`app/ui/lib/別的.mjs`')), ['app/ui/lib/a.mjs#foo'])
  assert.deepEqual(unregistered(fake, table('`app/ui/lib/a.mjs`')), [], '登記檔案')
  assert.deepEqual(unregistered(fake, table('`foo()`')), [], '登記函式名')
  const { 'app/ui/p3.mjs': gone, ...two } = fake
  assert.deepEqual(unregistered(two, table('`app/ui/lib/別的.mjs`')), [], '只有兩個檔在用還不算共用')
})

test('#7116 登記在 docs/唯一出口/ 自己的檔也算登記了', () => {
  const own = joinShards(table('`app/ui/lib/別的.mjs`'), [{ file: 'docs/唯一出口/甲.md', text: '# 甲\n\n## 唯一出口\n`foo()`\n\n## 怎麼用\n用它\n\n## 守門測試\n無（靠人）\n\n## 還沒收斂的副本\n無\n' }])
  assert.deepEqual(unregistered(fake, own.md), [])
  assert.ok(parseMap(md).rows.some(r => r.cells[OUTLET].includes('`readOutlets`')), '真的那份也要連資料夾一起讀')
})

test('#2618 掃描規則：轉手匯出算到原本的檔；ui/lib 與 shared 以外宣告的不管', () => {
  const users = from => Object.fromEntries([1, 2, 3].map(i => [`app/ui/u${i}.mjs`, `import { x } from '${from}'\n`]))
  const decl = 'export const x = 1\n'
  assert.deepEqual(sharedExports({ 'shared/s.mjs': decl, ...users('../../shared/s.mjs') }), ['shared/s.mjs#x'])
  assert.deepEqual(sharedExports({ 'app/ui/lib/o.mjs': decl, 'app/ui/lib/all.mjs': "export * from './o.mjs'\n", ...users('./lib/all.mjs') }), ['app/ui/lib/o.mjs#x'])
  assert.deepEqual(sharedExports({ 'app/ui/lib/o.mjs': decl, 'app/ui/lib/hand.mjs': "import { x } from './o.mjs'\nexport { x }\n", ...users('./lib/hand.mjs') }), ['app/ui/lib/o.mjs#x'])
  assert.deepEqual(sharedExports({ 'app/ui/pages/p.mjs': decl, ...users('./pages/p.mjs') }), [])
})

test('#2618 還原驗證（真資料）：把表上某一列拿掉，那一列的共用函式就變成沒登記', () => {
  const golden = readGolden()
  const lines = md.split('\n')
  const caught = parseMap(md).rows.filter(row => drift(notListed(shared, lines.filter((_, i) => i !== row.line - 1).join('\n')), golden).fresh.length > 0)
  assert.ok(caught.length >= 10, `拿掉一列會紅的只有 ${caught.length} 列`)
})

test('#2618 基準只往下改：新的不放行、搬檔跟著走、沒理由的例外不收', () => {
  const golden = (byFile, notShared = {}) => ({ unregistered: byFile, notShared })
  const old = golden({ 'app/ui/lib/a.mjs': ['f', 'g'] })
  assert.deepEqual(drift(['app/ui/lib/a.mjs#f', 'app/ui/lib/a.mjs#g', 'app/ui/lib/n.mjs#h'], old).fresh, ['app/ui/lib/n.mjs#h'])
  assert.deepEqual(drift(['app/ui/lib/a.mjs#f'], old).stale, ['app/ui/lib/a.mjs#g'])
  const excused = golden({}, { 'app/ui/lib/n.mjs#h': ' ', 'app/ui/lib/n.mjs#gone': '小工具' })
  assert.deepEqual(drift(['app/ui/lib/n.mjs#h'], excused), { fresh: [], stale: [], deadExcuse: ['app/ui/lib/n.mjs#gone'], noReason: ['app/ui/lib/n.mjs#h'], twice: [] })

  const declared = new Set(['app/ui/lib/a.mjs#f', 'app/ui/lib/b.mjs#g', 'app/ui/lib/c.mjs#g', 'app/ui/lib/n.mjs#h'])
  const moved = golden({ 'app/ui/lib/a.mjs': ['f'], 'app/ui/lib/b.mjs': ['g'] })
  assert.deepEqual(addedSinceBase(moved, old, declared), [])
  assert.deepEqual(addedSinceBase(golden({ 'app/ui/lib/b.mjs': ['g'], 'app/ui/lib/c.mjs': ['g'] }), old, declared), ['app/ui/lib/c.mjs#g'], '一個舊的只能抵一個新的')
  assert.deepEqual(addedSinceBase(golden({ 'app/ui/lib/n.mjs': ['h'] }), old, declared), ['app/ui/lib/n.mjs#h'])

  const after = synced(['app/ui/lib/a.mjs#f', 'app/ui/lib/b.mjs#g', 'app/ui/lib/n.mjs#h'], old, declared)
  assert.deepEqual(flatten(after.unregistered), ['app/ui/lib/a.mjs#f', 'app/ui/lib/b.mjs#g'])
})
