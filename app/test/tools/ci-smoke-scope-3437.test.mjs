import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { importSpecs } from '../helpers/import-specs.mjs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8').replace(/\r\n/g, '\n')
const isFile = f => fs.statSync(new URL(f, repo), { throwIfNoEntry: false })?.isFile() ?? false
const join = (base, rel) => path.posix.normalize(path.posix.join(base, rel))

const ENTRIES = ['app/test/smoke/smoke-ui.mjs', 'app/test/smoke/smoke-shard-gate.mjs', 'release/prep.mjs']

const reads = () => {
  const imported = new Set([...ENTRIES, ...fs.readdirSync(new URL('app/test/smoke/probes/', repo)).filter(f => f.endsWith('.mjs')).map(f => `app/test/smoke/probes/${f}`)])
  const found = new Set(imported)
  for (const f of imported) {
    const src = read(f)
    for (const spec of importSpecs(src).filter(s => s.startsWith('.'))) {
      const target = join(path.posix.dirname(f), spec)
      if (isFile(target)) { imported.add(target); found.add(target) }
    }
    if (f.startsWith('app/ui/')) continue
    for (const [, lit] of src.matchAll(/['"`]([^'"`\s$:%]{1,80})['"`]/g)) {
      for (const base of [path.posix.dirname(f), 'app', '']) {
        const target = join(base, lit)
        if (!target.startsWith('..') && target.includes('/') && isFile(target)) found.add(target)
      }
    }
  }
  return found
}

test('#3437 冒煙會匯入或讀取的檔，改了都要跑冒煙（新增一支沒進範圍，這條會紅）', () => {
  const workflow = read('.github/workflows/asn-linux-build.yml')
  const pattern = new RegExp(/grep -Eq '([^']+)'; then smk=true/.exec(workflow)[1])
  const found = reads()
  assert.ok(found.size > 150, `推導失效：只找到 ${found.size} 個檔`)
  for (const want of ['app/ui/lib/core/tauri.mjs', 'app/test/fake-relay.mjs', 'app/test/helpers/tmp-dir.mjs', 'app/test/fixtures/pi-list-models-30home.txt', 'app/src-tauri/src/lib.rs', 'app/src-tauri/tests/fixtures/agy-models/sample.txt', 'app/src-tauri/tests/fixtures/codex-models/debug-models.json']) assert.ok(found.has(want), `推導失效：沒找到 ${want}`)
  assert.deepEqual([...found].filter(f => !pattern.test(f)), [], '這些檔冒煙會用到，要加進 asn-linux-build.yml 的 smk 判斷')
})
