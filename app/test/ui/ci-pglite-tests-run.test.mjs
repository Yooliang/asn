import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pickFiles } from '../../../ci/run-root-tests.mjs'

const root = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(`supabase/test/${f}`, root), 'utf8')
const helpers = src => [...src.matchAll(/from\s+'\.\/(_[\w.-]+\.mjs)'/g)].map(m => m[1])

const needsPglite = (file, seen = new Set()) => {
  if (seen.has(file)) return false
  seen.add(file)
  const src = read(file)
  if (/(?:await import\(\s*|^import [^\n]* from )['"]@electric-sql\/pglite/m.test(src)) return true
  return helpers(src).some(h => needsPglite(h, seen))
}

const sqlJobFilters = () => {
  const yml = fs.readFileSync(new URL('.github/workflows/asn-linux-build.yml', root), 'utf8')
  const call = /ci\/run-root-tests\.mjs ([^\n]*--require-pglite[^\n]*)/.exec(yml)
  return call[1].split(/\s+/).filter(a => a && !a.startsWith('--') && !a.startsWith('$') && !a.includes('}}'))
}

test('要 pglite 才跑得起來的後端測試，都被有裝 pglite 的那一步選到', () => {
  const names = fs.readdirSync(new URL('supabase/test/', root)).filter(f => f.endsWith('.test.mjs'))
  const need = names.filter(f => needsPglite(f))
  assert.ok(need.length >= 50, `只找到 ${need.length} 支要 pglite 的測試，判斷方式可能失效`)
  const picked = new Set(pickFiles(names, sqlJobFilters(), []))
  assert.deepEqual(need.filter(f => !picked.has(f)), [], '這幾支在沒裝 pglite 的那一步會整支跳過，等於沒有 CI 跑：檔名要含 _sql')
})
