import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { FOLDER, MAIN, joinRedefine, readRedefine, redefineAt, shardName } from '../helpers/name-key-redefine-files.mjs'
import { applyAllowances } from '../helpers/name-key-redefine.mjs'

const row = (file, fn = 'public.asn_relay_x') => ({ file, fn, count: 1, reason: '重定義測試', task: 'E2' })
const M = n => `supabase/migrations/2026122410000${n}_x.sql`
const DIR = 'app/test/name-key-baseline'

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-7116-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const write = (name, value) => {
    const f = path.join(root, DIR, name)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify(value, null, 1) + '\n')
  }
  const save = () => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x') }
  git('init', '-q', '-b', 'main')
  write(MAIN, { note: 'n', entries: [row(M(1))] })
  save()
  return { root, git, write, save, dir: path.join(root, DIR) }
}
const add = (r, n) => r.write(`${FOLDER}/${shardName(M(n))}`, [row(M(n))])
const files = r => r.entries.map(e => e.file)

test('#7116 兩個分支各加一條，直接併得起來，兩條都在；和基底比時也讀得到', t => {
  const r = repo(t)
  for (const [branch, n] of [['a', 2], ['b', 3]]) {
    r.git('checkout', '-q', '-b', branch, 'main')
    add(r, n)
    r.save()
  }
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', 'a')
  assert.deepEqual(readRedefine(r.dir), { entries: [row(M(1)), row(M(2)), row(M(3))], errors: [] })
  assert.deepEqual(files(redefineAt(r.root, 'HEAD', DIR)), [M(1), M(2), M(3)])
  assert.deepEqual(files(redefineAt(r.root, 'a', DIR)), [M(1), M(2)])
  assert.deepEqual(files(redefineAt(r.root, 'main', DIR)), [M(1)], '還沒有那個資料夾的基底照舊讀得到')
})

test('#7116 檔名對不上、不是陣列、空的都要紅，並寫出該叫什麼', () => {
  const bad = (name, entries) => joinRedefine([], [{ name, entries }]).errors
  assert.deepEqual(bad(shardName(M(2)), [row(M(2)), row(M(2), 'public.asn_relay_y')]), [])
  assert.match(bad('其他.json', [row(M(2))])[0], /檔名要是 migrations\.20261224100002_x\.sql\.json/)
  assert.match(bad(shardName(M(2)), [row(M(2)), row(M(3))])[0], /檔名要是 migrations\.20261224100003_x\.sql\.json/)
  for (const v of [[], {}, null, { entries: [row(M(2))] }]) assert.match(bad(shardName(M(2)), v)[0], /要是一個陣列/)
})

test('#7116 檔名照路徑取，不同資料夾的同名檔不會撞', () => {
  assert.equal(shardName('supabase/functions/a/index.ts'), 'functions.a.index.ts.json')
  assert.notEqual(shardName('supabase/functions/a/index.ts'), shardName('supabase/functions/b/index.ts'))
})

test('#7116 同一條在舊檔與新檔各登記一次：照舊的規則紅，不會放行兩份', () => {
  const { entries } = joinRedefine([row(M(2))], [{ name: shardName(M(2)), entries: [row(M(2))] }])
  const { errors } = applyAllowances(entries, [], { migrations: [], sources: [], cutoff: '20261101000000', baseline: {} })
  assert.ok(errors.some(e => e.includes('同一支函式只能有一條')), errors.join('\n'))
})
