import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { importSpecs } from '../helpers/import-specs.mjs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8')
const exists = f => fs.existsSync(new URL(f, repo))
const wf = read('.github/workflows/asn-node-tests.yml').replace(/\r\n/g, '\n')

const patternOf = name => {
  const line = wf.split('\n').find(l => l.includes(`then ${name}=true; fi`)) ?? ''
  const m = line.match(/grep -Eq '([^']+)'/)
  assert.ok(m, `workflow 的 ${name} 判斷要有 grep 樣式`)
  return new RegExp(m[1])
}
const pluginsRe = patternOf('plugins')
const consoleRe = patternOf('console')
const scopeOf = files => ({
  plugins: files.some(f => pluginsRe.test(f)),
  console: files.some(f => consoleRe.test(f)),
})

const TABLE = [
  ['只改畫面', ['app/ui/lib/chat/compose.mjs'], { plugins: false, console: false }],
  ['只改文件', ['docs/開發紀律.md', 'README.md'], { plugins: false, console: false }],
  ['只改後台', ['supabase/functions/a/index.ts', 'supabase/migrations/1.sql'], { plugins: false, console: false }],
  ['只改 Rust', ['app/src-tauri/src/foo.rs'], { plugins: false, console: false }],
  ['只改 pi 外掛（這兩組不測它）', ['plugins/pi/inbox.mjs'], { plugins: false, console: false }],
  ['只改 aegis 外掛（這兩組不測它）', ['plugins/aegis/compare-shadow.mjs'], { plugins: false, console: false }],
  ['只改 muse 外掛', ['plugins/muse/asn.py'], { plugins: true, console: false }],
  ['只改 muse 外掛測試', ['plugins/muse/test/test_muse_plugin.py'], { plugins: true, console: false }],
  ['只改 claude-mod 外掛', ['plugins/claude-mod/hooks/lib.ts'], { plugins: true, console: false }],
  ['只改 claude-mod 技能文件（plugin test 會讀）', ['plugins/claude-mod/skills/asn/SKILL.md'], { plugins: true, console: false }],
  ['只改控制台', ['site_console/collector/pack-rules.mjs'], { plugins: false, console: true }],
  ['只改控制台公開頁', ['site_console/public/index.html'], { plugins: false, console: true }],
  ['只改這支 workflow 本身', ['.github/workflows/asn-node-tests.yml'], { plugins: true, console: true }],
  ['只改共用 Node 環境 action', ['.github/actions/asn-node-setup/action.yml'], { plugins: true, console: true }],
  ['只改其他 workflow', ['.github/workflows/asn-backend-tests.yml'], { plugins: false, console: false }],
  ['表外路徑不觸發這兩組（node-test 照跑）', ['unknown-top/x.mjs'], { plugins: false, console: false }],
  ['長得像但不是：plugins/muse2', ['plugins/muse2/x.py'], { plugins: false, console: false }],
  ['長得像但不是：site_console2', ['site_console2/x.mjs'], { plugins: false, console: false }],
  ['混合：畫面加控制台', ['app/ui/lib/x.mjs', 'site_console/cloud/tick.mjs'], { plugins: false, console: true }],
  ['混合：文件加 muse 外掛', ['docs/a.md', 'plugins/muse/poll.py'], { plugins: true, console: false }],
]

test('#3437 Node 測試分層範圍表：改到哪些路徑才跑 plugins／console 兩組', () => {
  for (const [label, files, want] of TABLE) assert.deepEqual(scopeOf(files), want, label)
})

const walk = (dir, ext) => {
  const out = []
  for (const e of fs.readdirSync(new URL(dir, repo), { withFileTypes: true })) {
    const p = `${dir}${e.name}`
    if (e.isDirectory()) out.push(...walk(`${p}/`, ext))
    else if (e.name.endsWith(ext)) out.push(p)
  }
  return out
}

const resolveIn = (from, spec) => {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
  for (const cand of [base, `${base}.mjs`, `${base}.ts`, `${base}/index.mjs`]) if (exists(cand)) return cand
  return base
}

test('#3437 site_console 測試沿相對匯入走，不出 site_console（匯入推導，新增跨界匯入會紅）', () => {
  const entries = walk('site_console/test/', '.test.mjs')
  assert.ok(entries.length >= 10, `site_console 測試入口只找到 ${entries.length} 支`)
  const seen = new Set(entries)
  const queue = [...entries]
  while (queue.length) {
    const file = queue.pop()
    for (const spec of importSpecs(read(file))) {
      assert.ok(spec.startsWith('.') || spec.startsWith('node:'), `${file} 匯入了非內建套件 ${spec}，console 範圍要重查`)
      if (!spec.startsWith('.')) continue
      const target = resolveIn(file, spec)
      assert.ok(target.startsWith('site_console/'), `${file} 跨界匯入 ${target}，console 範圍要重查`)
      if (!seen.has(target) && exists(target)) { seen.add(target); queue.push(target) }
    }
    for (const m of read(file).matchAll(/new URL\('([^']+)',\s*import\.meta\.url\)/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]))
      assert.ok(target.startsWith('site_console/'), `${file} 讀了 site_console 外的 ${target}，console 範圍要重查`)
    }
  }
  assert.ok(seen.size > entries.length, '匯入推導沒有走到 collector／cloud，推導失效')
})

test('#3437 plugins 兩組測試的匯入不出各自資料夾（匯入推導，新增跨界匯入會紅）', () => {
  const tsFiles = walk('plugins/claude-mod/', '.ts')
  assert.ok(tsFiles.length >= 10, `claude-mod 只找到 ${tsFiles.length} 支 .ts`)
  for (const file of tsFiles) {
    for (const spec of importSpecs(read(file))) {
      if (spec.startsWith('.')) {
        const target = resolveIn(file, spec)
        assert.ok(target.startsWith('plugins/claude-mod/'), `${file} 跨界匯入 ${target}，plugins 範圍要重查`)
      } else {
        assert.ok(spec === 'claude-code' || spec.startsWith('claude-code/'), `${file} 匯入了 ${spec}，plugins 範圍要重查`)
      }
    }
  }
  const local = new Set(fs.readdirSync(new URL('plugins/muse/', repo)).filter(f => f.endsWith('.py')).map(f => f.slice(0, -3)))
  const stdlib = spawnSync('python3', ['-c', 'import sys; print("\\n".join(sorted(sys.stdlib_module_names)))'], { encoding: 'utf8' })
  assert.equal(stdlib.status, 0, 'python3 讀不到標準函式庫清單')
  const allowed = new Set([...local, ...stdlib.stdout.split('\n').filter(Boolean)])
  const pyFiles = [...walk('plugins/muse/', '.py')]
  assert.ok(pyFiles.length >= 8, `plugins/muse 只找到 ${pyFiles.length} 支 .py`)
  for (const file of pyFiles) {
    for (const m of read(file).matchAll(/^(?:import|from)\s+([A-Za-z_][\w]*)/gm)) {
      assert.ok(allowed.has(m[1]), `${file} 匯入了 ${m[1]}，不是標準函式庫也不是同資料夾模組，plugins 範圍要重查`)
    }
  }
})

const jobSection = name => {
  const start = wf.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `workflow 找不到 ${name} job`)
  const rest = wf.slice(start + 1)
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

test('#3437 workflow 釘住：預設全跑、非 PR 全跑、抓不到全跑、兩組 job 看 scope', () => {
  assert.match(wf, /plugins=true; console=true/, 'scope 預設要全跑')
  assert.match(wf, /if \[ "\$EVENT" = "pull_request" \]; then/, '只有 PR 才挑，推 main／手動全跑')
  assert.match(wf, /previous_filename/, '改名的舊檔名也要算')
  assert.match(wf, /-lt 3000/, 'PR 檔數達 API 上限時不挑、全跑')
  assert.match(wf, /plugins: \$\{\{ steps\.s\.outputs\.plugins \}\}/, 'scope 要輸出 plugins')
  assert.match(wf, /console: \$\{\{ steps\.s\.outputs\.console \}\}/, 'scope 要輸出 console')
  const nodeTest = jobSection('node-test')
  assert.match(nodeTest, /run: npm test/, 'node-test 照跑 app 整套')
  assert.match(nodeTest, /run-root-tests\.mjs --exclude=_sql,login_domains/, 'node-test 照跑 supabase 非 SQL')
  assert.doesNotMatch(nodeTest, /plugins\/muse|plugins\/claude-mod|site_console/, 'node-test 不再含 plugins／console 三步')
  const plugins = jobSection('plugin-tests')
  assert.match(plugins, /needs: scope/, 'plugin-tests 要 needs scope')
  assert.match(plugins, /if: \$\{\{ !cancelled\(\) && \(needs\.scope\.outputs\.plugins == 'true' \|\| needs\.scope\.result == 'failure'\) \}\}/, 'plugin-tests 看 scope 輸出，scope 失敗照跑')
  assert.match(plugins, /run: python3 -m unittest discover -s plugins\/muse\/test/, 'muse Python 測試在 plugin-tests')
  assert.match(plugins, /plugin test plugins\/claude-mod/, 'claude-mod 測試在 plugin-tests')
  const cons = jobSection('console-tests')
  assert.match(cons, /needs: scope/, 'console-tests 要 needs scope')
  assert.match(cons, /if: \$\{\{ !cancelled\(\) && \(needs\.scope\.outputs\.console == 'true' \|\| needs\.scope\.result == 'failure'\) \}\}/, 'console-tests 看 scope 輸出，scope 失敗照跑')
  assert.match(cons, /working-directory: site_console\n\s+run: node --test/, 'console 測試在 console-tests')
})
