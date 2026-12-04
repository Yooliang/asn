import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'

// 發版、建置、CI 的腳本放在倉庫根的 release/、build/、ci/；第三方套件只裝在 app/node_modules，
// 從這三個資料夾往上找不到。直接 import 第三方套件，本機（vendor 早就產生過）看不出來，到乾淨的 CI 才炸
// （2026-12-04 發版演練抓到 release/prep.mjs 的 esbuild）。要用套件就像 prep.mjs 那樣
// createRequire(app/package.json) 明指從 app 找；交給 esbuild 打包的入口檔列在 BUNDLED（打包時用 nodePaths 指向 app）。
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const DIRS = ['release', 'build', 'ci']
const BUNDLED = new Set(['build/dicebear-entry.mjs'])

const FROM = /^\s*(?:import|export)\s[^'";]*?\bfrom\s*['"]([^'"]+)['"]/gm
const SIDE = /^\s*import\s*['"]([^'"]+)['"]/gm

function bareSpecs(src) {
  const out = []
  for (const re of [FROM, SIDE]) for (const m of src.matchAll(re)) out.push(m[1])
  return out.filter((s) => !s.startsWith('.') && !s.startsWith('/') && !s.startsWith('node:') && !builtinModules.includes(s))
}

function listScripts(dir) {
  const abs = path.join(repo, dir)
  return fs.readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.mjs') && !e.parentPath.includes('node_modules'))
    .map((e) => path.relative(repo, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
}

test('找得到的腳本不為 0（避免掃描範圍靜默縮水）', () => {
  for (const d of DIRS) assert.ok(listScripts(d).length >= 3, `${d}/ 底下找不到腳本`)
})

test('發版／建置／CI 腳本不直接 import 第三方套件（會在乾淨環境找不到）', () => {
  const bad = []
  for (const d of DIRS) {
    for (const f of listScripts(d)) {
      if (BUNDLED.has(f)) continue
      const hit = bareSpecs(fs.readFileSync(path.join(repo, f), 'utf8'))
      if (hit.length) bad.push(`${f}：${hit.join('、')}`)
    }
  }
  assert.deepEqual(bad, [], '改成 createRequire(app/package.json) 明指從 app 找，見 release/prep.mjs')
})

test('還原驗證：認得出第三方套件，不誤抓內建模組與相對路徑（含多行 import）', () => {
  assert.deepEqual(bareSpecs("import { buildSync } from 'esbuild'\n"), ['esbuild'])
  assert.deepEqual(bareSpecs("export { a } from '@dicebear/core'\nimport 'left-pad'\n"), ['@dicebear/core', 'left-pad'])
  assert.deepEqual(bareSpecs("import {\n  a,\n  b,\n} from 'ws'\n"), ['ws'])
  assert.deepEqual(bareSpecs("import fs from 'node:fs'\nimport p from 'path'\nimport z from 'fs/promises'\nimport x from '../build/lib/root.mjs'\n"), [])
  assert.deepEqual(bareSpecs("const m = await import('esbuild')\nconst t = 'import x from \"y\"'\n"), [])
})
