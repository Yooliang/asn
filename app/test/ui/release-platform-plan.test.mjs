// #1979：依改動檔判斷要打哪幾個平台的標籤（只判斷，不打標籤）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { planPlatforms, loadRules, PLATFORMS, latestTag, collectFromTags, renderTable, changedFilesSince } from '../../../release/platform_plan.mjs'

const rules = loadRules()
const plan = changes => planPlatforms({ changes, rules })
const tagged = r => PLATFORMS.filter(p => r.platforms[p].tag)

test('只改 ui：三個都打', () => {
  const r = plan([{ file: 'app/ui/pages/chat/chat.js' }])
  assert.deepEqual(tagged(r), ['desktop', 'linux', 'android'])
  assert.deepEqual(r.unknown, [])
})

test('#4523 Rust 核心（src-tauri/**）一律三個平台都打：relay.rs 這類手機電腦共用模組不能漏發手機', () => {
  for (const f of ['app/src-tauri/src/relay.rs', 'app/src-tauri/src/lib.rs', 'app/src-tauri/src/shell/nowin.rs', 'app/src-tauri/src/view/view_d.rs', 'app/src-tauri/Cargo.toml', 'app/src-tauri/Cargo.lock', 'app/src-tauri/build.rs']) {
    assert.deepEqual(tagged(plan([{ file: f }])), ['desktop', 'linux', 'android'], f)
  }
})

test('#4523 不看 diff 內容猜平台：沒有安卓字樣的 Rust 檔照樣三個都打；安卓目錄也是三打（沒有明列只有某平台的檔）', () => {
  assert.deepEqual(tagged(plan([{ file: 'app/src-tauri/src/accounts/auth.rs', diff: '+let x = 1;' }])), ['desktop', 'linux', 'android'])
  assert.deepEqual(tagged(plan([{ file: 'app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/MainActivity.kt' }])), ['desktop', 'linux', 'android'])
  assert.ok(!rules.some(r => 'androidIfContent' in r), '對照表不能再有依內容加平台的規則')
  assert.deepEqual(tagged(plan([{ file: 'app/src-tauri/tests/a.rs' }])), [], 'Rust 測試不進安裝檔')
})

test('只動 tools、.github、docs、test：都不打', () => {
  const r = plan([
    { file: 'release/tag_check.mjs' }, { file: '.github/workflows/asn-release.yml' },
    { file: 'docs/開發紀律.md' }, { file: 'app/test/a.test.mjs' }, { file: 'tests/x.test.mjs' },
  ])
  assert.deepEqual(tagged(r), [])
  assert.equal(r.skipped.length, 5)
})

test('新目錄：三個都打並列出原因', () => {
  const r = plan([{ file: 'newdir/foo.txt' }])
  assert.deepEqual(tagged(r), ['desktop', 'linux', 'android'])
  assert.deepEqual(r.unknown, ['newdir/foo.txt'])
  assert.match(r.reason, /判斷不出來/)
})

test('混合：ui 加 docs 三個都打；docs 不列入依據', () => {
  const r = plan([{ file: 'app/ui/pages/m/m.js' }, { file: 'docs/a.md' }])
  assert.deepEqual(tagged(r), ['desktop', 'linux', 'android'])
  assert.ok(!r.platforms.desktop.files.includes('docs/a.md'))
})

test('沒有任何改動：都不打', () => {
  assert.deepEqual(tagged(plan([])), [])
})

test('資料檔：讀得進來、每條有說明與 glob、平台名稱只能是三個', () => {
  assert.ok(rules.length > 0)
  for (const r of rules) {
    assert.ok(typeof r.glob === 'string' && r.glob, '缺 glob')
    assert.ok(typeof r['說明'] === 'string' && r['說明'].trim(), `${r.glob} 缺說明`)
    assert.ok(Array.isArray(r.platforms), `${r.glob} platforms 不是陣列`)
    for (const p of r.platforms) assert.ok(PLATFORMS.includes(p), `${r.glob} 有不認得的平台 ${p}`)
    if (r.androidIfContent) new RegExp(r.androidIfContent)
  }
})

test('真 repo：每個追蹤中的檔都不拋錯', () => {
  const files = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean)
  assert.ok(files.length > 100)
  const r = plan(files.map(file => ({ file })))
  assert.equal(typeof r.reason, 'string')
  const tops = new Set(r.unknown.map(f => (f.split('/').length > 1 ? f.split('/').slice(0, 2).join('/') : f)))
  console.log('判斷不出來的目錄（前兩層）：' + [...tops].sort().join('、'))
})

test('CLI：各平台各自找最新標籤、依版號排序、git 可注入', () => {
  const calls = []
  const git = args => {
    calls.push(args.join(' '))
    if (args[0] === 'tag') {
      if (args[2] === 'v*') return 'v0.2.9\nv0.2.10\nv0.2.2\n'
      if (args[2] === 'linux-v*') return 'linux-v0.2.40\n'
      return ''
    }
    if (args[0] === 'log') return args.at(-1).startsWith('v0.2.10') ? '\x1e改畫面\n\napp/ui/a.js\n' : '\x1e改文件\n\ndocs/a.md\n'
    return ''
  }
  assert.equal(latestTag(git, 'v*'), 'v0.2.10', '依版號不是字典序')
  const out = renderTable(collectFromTags(git, rules))
  assert.match(out, /電腦｜打｜v0\.2\.10/)
  assert.match(out, /Linux｜不打｜linux-v0\.2\.40/)
  assert.match(out, /手機｜打（找不到舊標籤）/)
  assert.ok(calls.every(c => c.startsWith('tag --list') || c.startsWith('log') || c.startsWith('diff')), '只讀，不建立標籤')
})

test('CLI：依據超過 10 個檔寫「等 N 個」', () => {
  const git = args => args[0] === 'tag' ? (args[2] === 'v*' ? 'v1.0.0' : '') : args[0] === 'log' ? '\x1e改畫面\n\n' + Array.from({ length: 12 }, (_, i) => `app/ui/f${i}.js`).join('\n') : ''
  assert.match(renderTable(collectFromTags(git, rules)), /等 12 個/)
})
test('#1979 官網檔（site_official/）和後台（supabase/）不發版：發版後才提交的網站檔不能把下一版拖成三個都打', () => {
  const r = plan([{ file: 'site_official/public/update/latest.json' }, { file: 'site_official/public/index.html' }, { file: 'supabase/migrations/20261120200000_compact_notice.sql' }])
  assert.deepEqual(tagged(r), [])
  assert.deepEqual(r.unknown, [])
  assert.deepEqual(tagged(plan([{ file: 'site_official/public/index.html' }, { file: 'app/ui/pages/m/m.html' }])), [...PLATFORMS], '混到共用畫面照樣三個都打')
})
test('#3745 官網的後端網址設定檔會產進安裝檔：改它三個平台都打', () => {
  assert.deepEqual(tagged(plan([{ file: 'site_official/public/link/config.mjs' }])), [...PLATFORMS])
})
test('#1979 領隊 #4501 的歸類：claude-mod、pi-extension＝電腦＋Linux；package*.json、shared＝三個；web、cloudflare 維持判斷不出來', () => {
  assert.deepEqual(tagged(plan([{ file: 'relay/claude-mod/hooks/lib.ts' }])), ['desktop', 'linux'])
  assert.deepEqual(tagged(plan([{ file: 'relay/pi-extension/index.ts' }])), ['desktop', 'linux'])
  for (const f of ['app/package.json', 'app/package-lock.json', 'relay/shared/x.mjs']) assert.deepEqual(tagged(plan([{ file: f }])), [...PLATFORMS], f)
  for (const f of ['site_demo/relay/x.html', 'cloudflare/edge-tts/w.js']) {
    const r = plan([{ file: f }])
    assert.deepEqual(r.unknown, [f], `${f} 還沒人查證，要落到判斷不出來`)
    assert.deepEqual(tagged(r), [...PLATFORMS])
  }
})
test('#2479 目錄整理後的新位置：plugins/claude-mod、plugins/pi、shared 的歸類和舊位置一致；docs/skill、supabase/rollback 不發版；新舊兩個外掛版號檔的版號提交都不算改動', () => {
  assert.deepEqual(tagged(plan([{ file: 'plugins/claude-mod/hooks/lib.ts' }])), ['desktop', 'linux'])
  assert.deepEqual(tagged(plan([{ file: 'plugins/pi/index.ts' }])), ['desktop', 'linux'])
  assert.deepEqual(tagged(plan([{ file: 'shared/test-vectors/model-id.json' }])), [...PLATFORMS])
  for (const f of ['docs/skill/SKILL.md', 'supabase/rollback/20261201100000_x_down.sql']) {
    const r = plan([{ file: f }])
    assert.deepEqual(r.unknown, [], f)
    assert.deepEqual(tagged(r), [], f)
  }
  const log = '\x1erelease: 0.2.43（版號＋CHANGELOG）\n\napp/package.json\napp/src-tauri/tauri.conf.json\napp/src-tauri/Cargo.toml\napp/src-tauri/Cargo.lock\nplugins/claude-mod/.claude-plugin/plugin.json\napp/CHANGELOG.md\n'
  assert.deepEqual(changedFilesSince(() => log, 'android-v0.2.42'), [])
})
test('#1979 版號提交（release: x.y.z）不算改動：手機上一版沒發，不能被電腦版的版號提交拖成要發', () => {
  // 手機停在 android-v0.2.41；之後只有 0.2.42 的版號提交（動 package.json、tauri.conf.json…）和 site 檔
  const log = '\x1erelease: 0.2.42（版號＋CHANGELOG）\n\napp/package.json\napp/src-tauri/tauri.conf.json\napp/src-tauri/Cargo.toml\napp/src-tauri/Cargo.lock\nrelay/claude-mod/.claude-plugin/plugin.json\napp/CHANGELOG.md\n'
    + '\x1e發版 v0.2.42：網站檔\n\nsite_official/public/update/latest.json\n'
    + '\x1eMerge pull request #1\n\n'
  assert.deepEqual(changedFilesSince(() => log, 'android-v0.2.41'), ['site_official/public/update/latest.json'])
  const git = args => args[0] === 'tag' ? ({ 'v*': 'v0.2.42', 'linux-v*': 'linux-v0.2.42', 'android-v*': 'android-v0.2.41' })[args[2]] : args[0] === 'log' ? log : ''
  const r = collectFromTags(git, rules)
  assert.equal(r.perPlatform.android.plan.platforms.android.tag, false, '只剩版號提交和網站檔，手機不發')
  // 同一個檔若在一般提交裡也動到，照樣算
  const log2 = log + '\x1e改依賴\n\napp/package.json\n'
  assert.deepEqual(changedFilesSince(() => log2, 'x').sort(), ['app/package.json', 'site_official/public/update/latest.json'])
})

test('#1979 二審：標題像版號提交、但夾帶版號六檔以外的檔 → 整筆照算，不能漏發', () => {
  const log = '\x1erelease: 0.2.42 網站檔（夾帶）\n\napp/package.json\napp/ui/pages/m/m.html\n'
  assert.deepEqual(changedFilesSince(() => log, 'v0.2.41').sort(), ['app/package.json', 'app/ui/pages/m/m.html'])
  const git = args => args[0] === 'tag' ? ({ 'v*': 'v0.2.41', 'linux-v*': 'linux-v0.2.41', 'android-v*': 'android-v0.2.41' })[args[2]] : args[0] === 'log' ? log : ''
  const r = collectFromTags(git, rules)
  assert.equal(r.perPlatform.android.plan.platforms.android.tag, true, '夾帶 ui 改動，手機要發')
})

test('#1979 二審：搬檔（rename）時舊路徑也要算進去（真的 git，--no-renames）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plat-rename-'))
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'core.quotepath=off', ...a], { encoding: 'utf8' })
  try {
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
    fs.mkdirSync(path.join(dir, 'app/ui'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'app/ui/old.js'), 'x\n'.repeat(50))
    g('add', '-A'); g('commit', '-qm', 'base'); g('tag', 'v0.0.1')
    fs.mkdirSync(path.join(dir, 'tools'), { recursive: true })
    g('mv', 'app/ui/old.js', 'tools/old.js'); g('commit', '-qm', '搬到 tools')
    const files = changedFilesSince(args => g(...args), 'v0.0.1')
    assert.ok(files.includes('app/ui/old.js'), `舊路徑要看得到：${files}`)
    assert.deepEqual(tagged(plan(files.map(file => ({ file })))), [...PLATFORMS])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('#2010 WezTerm 相關路徑：pins＝電腦＋Linux、fetch-wezterm＝只有電腦、patches/wezterm 與 .gitattributes＝不發', () => {
  assert.deepEqual(tagged(plan([{ file: 'build/wezterm-pins.json' }])), ['desktop', 'linux'])
  assert.deepEqual(tagged(plan([{ file: 'build/fetch-wezterm.mjs' }])), ['desktop'])
  for (const f of ['patches/wezterm/0001-procinfo-build-proc-iterative.patch', 'patches/wezterm/manifest.txt', '.gitattributes']) {
    const r = plan([{ file: f }])
    assert.deepEqual(r.unknown, [], f)
    assert.deepEqual(tagged(r), [], f)
  }
})

// 12-04 目錄整理（#2479 4b）：腳本從 relay/asn/scripts、tools、.github/scripts 搬到 release／build／ci／test/smoke；
// 新位置的判法要跟舊位置一致，舊位置的規則留著（舊標籤之間的改動紀錄裡還有舊路徑）
test('#2479 4b 腳本新位置：WezTerm pins 與抓取腳本維持原判法，發版／CI／測試工具都不發', () => {
  assert.deepEqual(tagged(plan([{ file: 'build/wezterm-pins.json' }])), ['desktop', 'linux'], 'pins 仍是電腦＋Linux')
  assert.deepEqual(tagged(plan([{ file: 'build/fetch-wezterm.mjs' }])), ['desktop'], 'fetch-wezterm 仍只有電腦')
  for (const f of [
    'release/release.mjs', 'release/platform_plan.mjs', 'release/platform-rules.json', 'release/auto_publish.mjs',
    'ci/run-tests.mjs', 'ci/test-audit.mjs', 'ci/premerge-check.mjs', 'ci/apt-install.sh',
    'app/test/smoke/smoke-ui.mjs', 'app/test/smoke/probes/bar.mjs', 'app/test/smoke/shots/ui-shots.mjs', 'app/test/smoke/lib/cdp-lib.mjs',
    'build/gen-android-icons.mjs', 'build/wezterm/wezterm-src-prepare.sh',
  ]) {
    const r = plan([{ file: f }])
    assert.deepEqual(r.unknown, [], `${f} 不該判斷不出來`)
    assert.deepEqual(tagged(r), [], `${f} 不進安裝檔`)
  }
  // prep／bump 在舊位置沒有規則（判斷不出來＝三個都打），搬家後維持三個都打，不因為搬進 release/ 就悄悄變成不發版
  for (const f of ['release/prep.mjs', 'release/bump.mjs']) assert.deepEqual(tagged(plan([{ file: f }])), ['desktop', 'linux', 'android'], `${f} 維持三個平台都打`)
  // 舊位置的規則還在：舊標籤之間的改動紀錄用得到
  assert.deepEqual(tagged(plan([{ file: 'relay/asn/scripts/wezterm-pins.json' }])), ['desktop', 'linux'])
  assert.deepEqual(tagged(plan([{ file: 'relay/asn/scripts/fetch-wezterm.mjs' }])), ['desktop'])
  assert.deepEqual(tagged(plan([{ file: 'tools/release/tag_check.mjs' }])), [])
})

// 12-04 目錄整理（#2479 最後一步）：relay/asn 整棵搬到 app/；新位置的判法跟舊位置一致，舊位置的規則留著（舊標籤到搬家之間的改動紀錄裡還是 relay/asn）
test('#2479 relay/asn 改名 app：新位置維持原判法，舊位置的規則與版號提交的認法都還在', () => {
  for (const [oldF, newF] of [
    ['relay/asn/src-tauri/src/lib.rs', 'app/src-tauri/src/lib.rs'], ['relay/asn/ui/pages/m/m.html', 'app/ui/pages/m/m.html'],
    ['relay/asn/package.json', 'app/package.json'], ['relay/asn/package-lock.json', 'app/package-lock.json'],
  ]) {
    assert.deepEqual(tagged(plan([{ file: oldF }])), [...PLATFORMS], oldF)
    assert.deepEqual(tagged(plan([{ file: newF }])), [...PLATFORMS], newF)
  }
  for (const [oldF, newF] of [
    ['relay/asn/src-tauri/tests/fixtures/x.txt', 'app/src-tauri/tests/fixtures/x.txt'], ['relay/asn/test/ui/a.test.mjs', 'app/test/ui/a.test.mjs'],
    ['relay/asn/CHANGELOG.md', 'app/CHANGELOG.md'], ['relay/asn/README.md', 'app/README.md'],
  ]) {
    for (const f of [oldF, newF]) {
      const r = plan([{ file: f }])
      assert.deepEqual(r.unknown, [], `${f} 不該判斷不出來`)
      assert.deepEqual(tagged(r), [], `${f} 不進安裝檔`)
    }
  }
  // 版號提交：搬家前打的標籤到現在之間，紀錄裡有舊位置的版號提交也有新位置的，兩種都不算改動
  const oldLog = '\x1erelease: 0.2.42（版號＋CHANGELOG）\n\nrelay/asn/package.json\nrelay/asn/src-tauri/tauri.conf.json\nrelay/asn/src-tauri/Cargo.toml\nrelay/asn/src-tauri/Cargo.lock\nrelay/asn/CHANGELOG.md\n'
  assert.deepEqual(changedFilesSince(() => oldLog, 'android-v0.2.41'), [])
  // 版號提交夾帶別的檔：不論新舊位置都整筆照算
  assert.deepEqual(changedFilesSince(() => '\x1erelease: 0.2.42 夾帶\n\nrelay/asn/package.json\nrelay/asn/ui/a.js\n', 'x').sort(), ['relay/asn/package.json', 'relay/asn/ui/a.js'])
})

// #2780 B：tools/dupcheck 是開發小工具，不隨版發出、不進安裝包。四道：規則表、打包設定、發版腳本、實際判斷
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const walk = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]) : []
test('#2780 B tools/dupcheck 不進發版包：規則表、tauri 打包設定、發版腳本都沒有它，只改它判成不用打任何平台標籤', () => {
  const rule = rules.find(r => r.glob === 'tools/**')
  assert.ok(rule, 'platform-rules.json 要有 tools/**')
  assert.deepEqual(rule.platforms, [], 'tools/** 不發版')
  const cfgDir = path.join(repoRoot, 'app/src-tauri')
  const confs = fs.readdirSync(cfgDir).filter(f => /^tauri.*\.json$/.test(f))
  assert.ok(confs.includes('tauri.conf.json'))
  for (const f of confs) {
    const bundle = JSON.parse(fs.readFileSync(path.join(cfgDir, f), 'utf8')).bundle ?? {}
    const res = bundle.resources
    const paths = [...(Array.isArray(res) ? res : Object.keys(res ?? {})), ...(typeof res === 'object' && res && !Array.isArray(res) ? Object.values(res) : []), ...(bundle.externalBin ?? [])]
    assert.deepEqual(paths.filter(p => /(^|[\\/])tools[\\/]/.test(p)), [], `${f} 的 resources／externalBin 不准含 tools/`)
  }
  const scripts = [...walk(path.join(repoRoot, 'release')).filter(f => f.endsWith('.mjs')), ...walk(path.join(repoRoot, 'build')),
    ...fs.readdirSync(path.join(repoRoot, '.github/workflows')).filter(f => /^asn-release.*\.yml$/.test(f)).map(f => path.join(repoRoot, '.github/workflows', f))]
  assert.ok(scripts.length > 5, '要真的掃到發版腳本')
  assert.deepEqual(scripts.filter(f => fs.readFileSync(f, 'utf8').includes('tools/dupcheck')).map(f => path.relative(repoRoot, f)), [], '發版腳本與建置不准引用 tools/dupcheck')
  const r = plan([{ file: 'tools/dupcheck/x.mjs' }])
  assert.deepEqual(tagged(r), [], '只改 tools/dupcheck 不用打任何平台標籤')
  assert.deepEqual(r.unknown, [])
})

test('#2010 驗收：v0.2.44..v0.2.45 這段改動（真的 git）判成電腦＋Linux，不是三平台全打', (t) => {
  const g = args => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { encoding: 'utf8' })
  try { g(['rev-parse', '--verify', 'v0.2.44^{commit}']); g(['rev-parse', '--verify', 'v0.2.45^{commit}']) } catch { t.skip('本機沒有 v0.2.44／v0.2.45 標籤（淺複本）'); return }
  // 以 v0.2.45 當 HEAD：只看這兩個標籤之間的改動
  const files = changedFilesSince(args => g(args.map(a => a === 'v0.2.44..HEAD' ? 'v0.2.44..v0.2.45' : a)), 'v0.2.44')
  const r = plan(files.map(file => ({ file })))
  assert.deepEqual(r.unknown, [], `不該有判斷不出來的檔：${r.unknown}`)
  assert.deepEqual(tagged(r), ['desktop', 'linux'], `依據：${JSON.stringify(r.platforms)}`)
})
