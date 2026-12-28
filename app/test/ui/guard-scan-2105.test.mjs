import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindsLocally, guardsImporting, importsFrom, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const line = "import { decodePct } from '../helpers/const-fold-2105.mjs'\n"

test('掃到的 token 守門至少六十九支，讀得到內容', () => {
  assert.ok(tokenGuards().size >= 69, `只掃到 ${tokenGuards().size} 支 token 守門`)
  assert.ok([...tokenGuards().values()].every(source => source.includes('mportViolations')))
})

test('importsFrom：真匯入、別名、多行、整包匯入都算，字串與註釋裡提到不算', () => {
  for (const source of [line, line.replaceAll("'", '"'), "import { a, decodePct as pct } from '../helpers/const-fold-2105.mjs'", "import {\n  decodePct,\n} from '../helpers/const-fold-2105.mjs'", "import * as fold from '../helpers/const-fold-2105.mjs'"]) assert.equal(importsFrom(source, 'decodePct', 'const-fold-2105'), true, source)
  for (const source of ["import { decodePct } from '../helpers/other-2105.mjs'", "import { decodePctX } from '../helpers/const-fold-2105.mjs'", 'const LINE = "' + line.trim() + '"', '// ' + line, '`\n' + line + '`', "import { decodePct } from './const-fold-2105.mjs'", "import { decodePct } from 'const-fold-2105.mjs'", "import { decodePct } from '../other/const-fold-2105.mjs'"]) assert.equal(importsFrom(source, 'decodePct', 'const-fold-2105'), false, source)
})

test('bindsLocally：匯入不算，宣告、參數、解構、改值都算', () => {
  assert.equal(bindsLocally(line + 'decodePct(x)\n', 'decodePct'), false)
  assert.equal(bindsLocally("const names = ['decodePct']\nconst table = { decodePct: 1 }\n", 'decodePct'), false)
  for (const source of ['const decodePct = x => x', 'function decodePct() {}', 'const f = decodePct => decodePct', 'const { decodePct } = other', String.raw`const decode\u0050ct = 1`]) assert.equal(bindsLocally(line + source, 'decodePct'), true, source)
})

test('bindsLocally：長得像匯入的物件鍵、動態匯入，藏不掉後面的本地定義', () => {
  const local = "const decodePct = x => x\nconst tail = 'x'\n"
  for (const bait of ['const table = { import: 1 }\n', 'const table = {\n  import: 1,\n}\n', 'const table = { import() {} }\n', 'const table = {\n  import,\n}\n', 'table.import = 1\n', 'const load = () => import(name)\n', 'const here = import.meta.url\n', "import '../helpers/const-fold-2105.mjs'\n", line]) assert.equal(bindsLocally(bait + local, 'decodePct'), true, bait)
  assert.equal(bindsLocally("import fold, { decodePct } from '../helpers/const-fold-2105.mjs'\nimport { a, decodePct as pct } from 'x'\n", 'decodePct'), false)
})

test('新守門不用登記就掃得到；改回本地定義會被點名，准許清單留著已遷的也不紅', () => {
  const guards = new Map([['token-a-2105', line], ['token-b-2105', 'const decodePct = x => x\n'], ['token-c-2105', 'const y = 1\n']])
  assert.deepEqual(guardsImporting('decodePct', 'const-fold-2105', guards), ['token-a-2105'])
  assert.deepEqual(strayLocals('decodePct', [], guards), ['token-b-2105'])
  assert.deepEqual(strayLocals('decodePct', ['token-a-2105', 'token-b-2105'], guards), [])
  const [guard, source] = [...tokenGuards()].find(([, text]) => text.includes(line))
  const reverted = new Map(tokenGuards()).set(guard, source.replace(line, 'const decodePct = x => x\n'))
  assert.ok(strayLocals('decodePct', strayLocals('decodePct'), reverted).includes(guard))
})
