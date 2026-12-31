import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CANARY_NAME, INSTALLED_MARK, INSTALLING_MARK, MODES, REQUIRED_FILES, SHOT_WINDOW, STEP_LABELS, UNINSTALL_BUDGET_MS, assertCiRunner,
  composeResult, countChats, currentSetupProblems, guardTaskName, installCommand, judgeInstall, judgeLaunch, judgeUninstall, judgeUpgrade, normalizeVersion,
  pickPair, publishedWithSetup, summaryMarkdown, uninstallCommand,
} from '../../../release/install_check.mjs'
import { checkUninstall, chooseVersions, exitCodeFrom, parseArgs, parseJsonLines, powershell, realDeps, runInstallCheck } from '../../../release/install_check_run.mjs'
import { WEZTERM_FILES } from '../../../build/fetch-wezterm.mjs'

const read = rel => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
const setupAsset = (v, size) => ({ name: `ASN_${v}_x64-setup.exe`, size })
const REAL = [
  { tag_name: 'v0.3.36', draft: false, prerelease: false, assets: [setupAsset('0.3.36', 24651629)] },
  { tag_name: 'v0.3.34', draft: false, prerelease: false, assets: [setupAsset('0.3.34', 24634714)] },
  { tag_name: 'v0.3.33', draft: false, prerelease: false, assets: [setupAsset('0.3.33', 24622883)] },
  { tag_name: '0.2.27-test-bdaec8fe', draft: true, prerelease: false, assets: [setupAsset('0.2.27', 40196308)] },
  { tag_name: 'v0.1.104', draft: false, prerelease: false, assets: [] },
]

test('挑版本：只收已上架、有 Windows 安裝檔的版，草稿與沒有安裝檔的不算，新的在前', () => {
  assert.deepEqual(publishedWithSetup(REAL).map(r => r.version), ['0.3.36', '0.3.34', '0.3.33'])
  const draft = [{ ...REAL[0], draft: true }, REAL[1], REAL[2]]
  assert.deepEqual(publishedWithSetup(draft).map(r => r.version), ['0.3.34', '0.3.33'])
  const pre = [{ ...REAL[0], prerelease: true }, REAL[1]]
  assert.deepEqual(publishedWithSetup(pre).map(r => r.version), ['0.3.34'])
  const empty = [{ ...REAL[0], assets: [setupAsset('0.3.36', 0)] }, REAL[1]]
  assert.deepEqual(publishedWithSetup(empty).map(r => r.version), ['0.3.34'])
  const wrongName = [{ ...REAL[0], assets: [{ name: 'ASN_0.3.35_x64-setup.exe', size: 5 }] }, REAL[1]]
  assert.deepEqual(publishedWithSetup(wrongName).map(r => r.version), ['0.3.34'])
  assert.deepEqual(publishedWithSetup(null), [])
})

test('挑版本：版號依數字比，不是依字串', () => {
  const list = ['0.3.9', '0.3.10', '0.3.100'].map(v => ({ tag_name: `v${v}`, draft: false, prerelease: false, assets: [setupAsset(v, 9)] }))
  assert.deepEqual(publishedWithSetup(list).map(r => r.version), ['0.3.100', '0.3.10', '0.3.9'])
})

test('挑一對：沒指定新版就拿最新兩個；指定新版就拿比它舊的最近一個；不夠就講白話原因', () => {
  const rehearsal = pickPair(REAL)
  assert.equal(rehearsal.current.version, '0.3.36')
  assert.equal(rehearsal.previous.version, '0.3.34')
  assert.equal(rehearsal.previous.asset.size, 24634714)
  assert.equal(pickPair(REAL, { current: '0.3.37' }).previous.version, '0.3.36')
  assert.equal(pickPair(REAL, { current: '0.3.36' }).previous.version, '0.3.34', '同版號不算比它舊')
  assert.match(pickPair(REAL, { current: '0.1.0' }).problem, /找不到比 0\.1\.0 舊/)
  assert.match(pickPair([REAL[0]]).problem, /只有 1 個/)
})

test('安裝指令：靜默安裝、/D= 一定放最後；更新模式帶 /UPDATE；路徑不合格式一律丟錯', () => {
  assert.deepEqual(installCommand('C:\\t\\a.exe', 'C:\\w\\new'), { file: 'C:\\t\\a.exe', args: ['/S', '/D=C:\\w\\new'] })
  assert.deepEqual(installCommand('a.exe', 'C:\\w\\new', 'update').args, ['/S', '/UPDATE', '/D=C:\\w\\new'])
  assert.throws(() => installCommand('a.exe', 'C:\\w space\\new'), /不能有空白或引號/)
  assert.throws(() => installCommand('a.exe', 'C:\\w"x'), /不能有空白或引號/)
  assert.throws(() => installCommand('a.exe', 'relative\\dir'), /絕對路徑/)
  assert.throws(() => installCommand('a.exe', 'C:\\w', 'fast'), /不認得的安裝模式/)
  assert.deepEqual(Object.keys(MODES), ['plain', 'update'])
})

test('版號整理：x.y.z 與 x.y.z.0 都算同一個版號，別的格式不認', () => {
  assert.equal(normalizeVersion('0.3.36'), '0.3.36')
  assert.equal(normalizeVersion('0.3.36.0'), '0.3.36')
  assert.equal(normalizeVersion(' 0.3.36 '), '0.3.36')
  assert.equal(normalizeVersion('0.3.36.1'), null)
  assert.equal(normalizeVersion('0.3'), null)
  assert.equal(normalizeVersion(''), null)
  assert.equal(normalizeVersion(null), null)
})

const goodInstall = (over = {}) => ({ exitCode: 0, files: [...REQUIRED_FILES], fileVersion: '0.3.36.0', registryVersion: '0.3.36', ...over })

test('判定安裝：全部正常才是空陣列；每一項壞掉各有自己的白話原因', () => {
  assert.deepEqual(judgeInstall(goodInstall(), '0.3.36'), [])
  assert.match(judgeInstall(goodInstall({ exitCode: 1 }), '0.3.36')[0], /沒有正常結束（結束碼 1）/)
  assert.match(judgeInstall(goodInstall({ exitCode: 'timeout' }), '0.3.36')[0], /結束碼 timeout/)
  const lost = REQUIRED_FILES.filter(f => f !== 'asn-cli.exe')
  assert.match(judgeInstall(goodInstall({ files: lost }), '0.3.36')[0], /裝完少了這些檔案：asn-cli\.exe/)
  assert.match(judgeInstall(goodInstall({ fileVersion: '0.3.35.0' }), '0.3.36')[0], /asn\.exe 的檔案版本是 0\.3\.35\.0，應該是 0\.3\.36/)
  assert.match(judgeInstall(goodInstall({ fileVersion: null }), '0.3.36')[0], /讀不到/)
  assert.match(judgeInstall(goodInstall({ registryVersion: '0.3.35' }), '0.3.36')[0], /解除安裝清單裡的版本是 0\.3\.35/)
  assert.match(judgeInstall(goodInstall({ registryVersion: null }), '0.3.36')[0], /找不到這個程式/)
  assert.match(judgeInstall(goodInstall({ files: [...REQUIRED_FILES, INSTALLING_MARK] }), '0.3.36')[0], /安裝中記號（asn-installing）裝完沒有清掉/)
  assert.equal(judgeInstall(goodInstall({ exitCode: 1, files: [], fileVersion: null, registryVersion: null }), '0.3.36').length, 4)
})

const goodLaunch = (over = {}) => ({
  code: 0,
  reqs: [{ action: 'list' }, { action: 'inbox', forWindow: SHOT_WINDOW }, { action: 'ack', forWindow: SHOT_WINDOW }],
  presence: [{ status: 'online', version: '0.3.36' }, { status: 'offline', version: '0.3.36' }],
  heartbeat: { pid: 1, name: SHOT_WINDOW, t: 1 },
  files: ['list.png', 'chat.png'],
  shotProblems: [],
  chatCount: 2,
  ...over,
})

test('判定開機：全部正常才是空陣列；每一項壞掉各有自己的白話原因', () => {
  assert.deepEqual(judgeLaunch(goodLaunch(), '0.3.36'), [])
  assert.match(judgeLaunch(goodLaunch({ code: 3 }), '0.3.36')[0], /結束碼 3/)
  assert.match(judgeLaunch(goodLaunch({ code: 'timeout' }), '0.3.36')[0], /逾時被關掉/)
  assert.match(judgeLaunch(goodLaunch({ reqs: [] }), '0.3.36').join('|'), /沒有向後台要名單.*沒有收信.*沒有回報已收/)
  assert.deepEqual(judgeLaunch(goodLaunch({ reqs: goodLaunch().reqs.filter(q => q.action !== 'list') }), '0.3.36'), ['沒有向後台要名單'])
  const otherWindow = [{ action: 'list' }, { action: 'inbox', forWindow: 'H-舊名' }, { action: 'ack', forWindow: 'H-舊名' }]
  assert.deepEqual(judgeLaunch(goodLaunch({ reqs: otherWindow }), '0.3.36'), ['沒有收信', '收到信沒有回報已收'], '收信要是現用視窗收的，別的視窗收不算')
  assert.deepEqual(judgeLaunch(goodLaunch({ presence: [] }), '0.3.36'), ['沒有回報在線'])
  assert.deepEqual(judgeLaunch(goodLaunch({ presence: [{ status: 'online', version: '0.3.35' }] }), '0.3.36'), ['程式回報自己是 0.3.35，應該是 0.3.36'])
  assert.deepEqual(judgeLaunch(goodLaunch({ heartbeat: null }), '0.3.36'), ['執行中沒有寫心跳檔'])
  assert.deepEqual(judgeLaunch(goodLaunch({ files: ['list.png'] }), '0.3.36'), ['缺截圖 chat.png'])
  assert.deepEqual(judgeLaunch(goodLaunch({ shotProblems: ['截圖 list.png 是空白或不完整：截圖幾乎單色'] }), '0.3.36'), ['截圖 list.png 是空白或不完整：截圖幾乎單色'])
  assert.deepEqual(judgeLaunch(goodLaunch({ chatCount: null }), '0.3.36'), ['對話存檔沒有寫出來（或讀不出來）'])
})

test('判定升級：使用者資料被刪或被改、對話存檔不見或變少，各自講白話；沒事就是空陣列', () => {
  const kept = [{ name: 'APPDATA\\x', before: 'a', after: 'a' }]
  assert.deepEqual(judgeUpgrade({ canaries: kept, chatsBefore: 2, chatsAfter: 2 }), [])
  assert.deepEqual(judgeUpgrade({ canaries: kept, chatsBefore: 2, chatsAfter: 5 }), [])
  assert.deepEqual(judgeUpgrade({ canaries: kept }), [])
  assert.match(judgeUpgrade({ canaries: [{ name: 'APPDATA\\x', before: 'a', after: null }] })[0], /使用者資料不見了或被改掉：APPDATA\\x/)
  assert.match(judgeUpgrade({ canaries: [{ name: 'k', before: 'a', after: 'b' }] })[0], /被改掉：k/)
  assert.deepEqual(judgeUpgrade({ canaries: kept, chatsBefore: 2, chatsAfter: null }), ['升級後對話存檔不見了'])
  assert.deepEqual(judgeUpgrade({ canaries: kept, chatsBefore: 2, chatsAfter: 1 }), ['升級後對話變少了（2 → 1）'])
})

test('彙整與訊息：沒過時每個失敗步驟都用白話標題；通過時寫明新舊版與升級方式', () => {
  const ok = composeResult([{ id: 'install', problems: [] }, { id: 'launch', problems: [] }])
  assert.deepEqual(ok, { ok: true, failures: [] })
  const bad = composeResult([{ id: 'install', problems: [] }, { id: 'launch', problems: ['沒有收信'] }, { id: 'upgrade', problems: ['a', 'b'] }])
  assert.equal(bad.ok, false)
  assert.deepEqual(bad.failures.map(f => f.label), [STEP_LABELS.launch, STEP_LABELS.upgrade])
  const pair = { previous: { version: '0.3.34' }, current: { version: '0.3.36' } }
  const md = summaryMarkdown(bad, { ...pair, mode: 'update' })
  assert.match(md, /安裝檢查：沒過/)
  assert.match(md, /新版：0\.3\.36/)
  assert.match(md, /上一版：0\.3\.34/)
  assert.match(md, /升級方式：update/)
  assert.match(md, /\*\*開不起來\*\*：沒有收信/)
  assert.match(md, /\*\*升不上來\*\*：a；b/)
  assert.match(summaryMarkdown(ok, { ...pair, mode: 'plain' }), /安裝檢查：通過/)
})

test('只准在 GitHub 的 Windows 機器上跑：別的電腦或沒有 GITHUB_ACTIONS 一律拒絕（安裝程式會動到正在用的 ASN）', () => {
  assert.doesNotThrow(() => assertCiRunner({ GITHUB_ACTIONS: 'true' }, 'win32'))
  assert.throws(() => assertCiRunner({ GITHUB_ACTIONS: 'true' }, 'linux'), /Windows/)
  assert.throws(() => assertCiRunner({}, 'win32'), /只能在 GitHub 的機器上跑/)
  assert.throws(() => assertCiRunner({ GITHUB_ACTIONS: 'false' }, 'win32'), /只能在 GitHub 的機器上跑/)
})

test('對話存檔筆數：陣列算長度，物件算鍵數，壞檔丟錯不當成 0', () => {
  assert.equal(countChats('[{"a":1},{"a":2}]'), 2)
  assert.equal(countChats('{"x":1,"y":2,"z":3}'), 3)
  assert.equal(countChats('null'), 0)
  assert.throws(() => countChats('{壞掉'))
})

test('必要檔案清單對得上真的安裝設定：資源檔在 tauri 設定裡、其餘檔案與記號在安裝掛鉤裡', () => {
  const conf = JSON.parse(read('app/src-tauri/tauri.conf.json'))
  const resourceTargets = new Set(Object.values(conf.bundle.resources))
  const hooks = read('app/src-tauri/installer-hooks.nsh')
  const cargo = read('app/src-tauri/Cargo.toml')
  const bins = [...cargo.matchAll(/\[\[bin\]\]\s*\nname = "([^"]+)"/g)].map(m => `${m[1]}.exe`)
  assert.deepEqual(REQUIRED_FILES.filter(f => bins.includes(f)).sort(), [...bins].sort(), '每個執行檔都要在必要檔案清單裡')
  const wezterm = REQUIRED_FILES.filter(f => f.startsWith('wezterm/')).map(f => f.slice('wezterm/'.length))
  assert.deepEqual(wezterm.sort(), [...WEZTERM_FILES].sort(), 'WezTerm 的檔案要跟打包用的清單一致')
  const resources = REQUIRED_FILES.filter(f => /^(claude-mod|pi-extension)\//.test(f))
  assert.ok(resources.length >= 3)
  for (const f of resources) assert.ok(resourceTargets.has(f), `${f} 不在 tauri 設定的資源裡`)
  assert.ok(!REQUIRED_FILES.includes('wezterm/wezterm-gui.exe'), '這個版本不帶 WezTerm 圖形介面')
  assert.ok(hooks.includes(INSTALLING_MARK) && hooks.includes(INSTALLED_MARK))
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser')
})

test('更新程式給 NSIS 的參數是「安裝模式＋/UPDATE」：update 模式照這個做', () => {
  assert.deepEqual(MODES.update, ['/UPDATE'])
  assert.deepEqual(MODES.plain, [])
  assert.equal(CANARY_NAME, 'install-check-canary')
})

test('參數：--mode 只收 plain、update；--work 必填；--repo 要是 擁有者/名稱；不認得的參數丟錯', () => {
  assert.deepEqual(parseArgs(['--work', 'D:\\w']), { mode: 'plain', work: 'D:\\w', repo: 'Yooliang/asn' })
  assert.equal(parseArgs(['--work', 'D:\\w', '--mode', 'update']).mode, 'update')
  assert.match(parseArgs(['--work', 'D:\\w', '--mode', 'fast']).error, /--mode 只能是/)
  assert.match(parseArgs([]).error, /--work/)
  assert.match(parseArgs(['--work', 'w', '--repo', 'oops']).error, /擁有者\/名稱/)
  assert.match(parseArgs(['--x']).error, /不認得的參數/)
})

test('參數：--new 與 --new-version 要一起給；檔名要是這一版的安裝檔名；版號要是 主.次.修', () => {
  const ok = parseArgs(['--work', 'w', '--mode', 'update', '--new', 'D:\\in\\ASN_0.3.37_x64-setup.exe', '--new-version', '0.3.37'])
  assert.equal(ok.error, undefined)
  assert.deepEqual([ok.setup, ok.version, ok.mode], ['D:\\in\\ASN_0.3.37_x64-setup.exe', '0.3.37', 'update'])
  assert.match(parseArgs(['--work', 'w', '--new', 'D:\\in\\ASN_0.3.37_x64-setup.exe']).error, /要一起給/)
  assert.match(parseArgs(['--work', 'w', '--new-version', '0.3.37']).error, /要一起給/)
  assert.match(parseArgs(['--work', 'w', '--new', 'D:\\in\\ASN_0.3.36_x64-setup.exe', '--new-version', '0.3.37']).error, /檔名要是 ASN_0\.3\.37_x64-setup\.exe/)
  assert.match(parseArgs(['--work', 'w', '--new', 'D:\\in\\ASN_v0.3.37_x64-setup.exe', '--new-version', 'v0.3.37']).error, /主\.次\.修/)
  assert.deepEqual(currentSetupProblems('in/ASN_0.3.37_x64-setup.exe', '0.3.37'), [])
  assert.match(currentSetupProblems('', '0.3.37')[0], /實際是 空的/)
})

test('挑版本（發版用）：沒給 --new 是演練、拿已上架最新兩版；給了就把 --new 當這一版、上一版取比它舊的最近一個', () => {
  assert.equal(chooseVersions({}, REAL).current.version, '0.3.36')
  const real = chooseVersions({ setup: 'D:\\in\\ASN_0.3.37_x64-setup.exe', version: '0.3.37' }, REAL, p => `R:${p}`)
  assert.deepEqual(real.current, { version: '0.3.37', setup: 'R:D:\\in\\ASN_0.3.37_x64-setup.exe' })
  assert.equal(real.previous.version, '0.3.36')
  assert.equal(chooseVersions({ setup: 'x\\ASN_0.3.36_x64-setup.exe', version: '0.3.36' }, REAL).previous.version, '0.3.34', '這一版已經上架過也不會拿自己當上一版')
  assert.match(chooseVersions({ setup: 'x\\ASN_0.1.0_x64-setup.exe', version: '0.1.0' }, REAL).problem, /找不到比 0\.1\.0 舊/)
})

test('本機的安裝檔：這一版直接用給的檔，不去 GitHub 下載（下載會要 gh，沒給檔才走下載）', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'install-check-4880-'))
  try {
    const deps = realDeps({ work, repo: 'Yooliang/asn', env: { PATH: '' } })
    assert.equal(await deps.fetchSetup({ version: '0.3.37', setup: 'D:\\in\\ASN_0.3.37_x64-setup.exe' }), 'D:\\in\\ASN_0.3.37_x64-setup.exe')
    assert.deepEqual(fs.readdirSync(work), [])
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
})

test('PowerShell 執行：成功回標準輸出；失敗或起不來都丟錯，並帶出它自己的錯誤輸出，不只說「失敗」', () => {
  const seen = []
  const ok = powershell('x', (file, args) => { seen.push([file, args.slice(0, 3)]); return { status: 0, stdout: ' {"a":1}\n', stderr: '' } })
  assert.equal(ok, '{"a":1}')
  assert.deepEqual(seen, [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']]])
  assert.throws(() => powershell('x', () => ({ status: 1, stdout: '', stderr: '找不到路徑 D:\\w\\asn.exe' })), /結束碼 1.*找不到路徑 D:\\w\\asn\.exe/)
  assert.throws(() => powershell('x', () => ({ status: 1, stdout: '只有標準輸出的錯誤', stderr: '' })), /只有標準輸出的錯誤/)
  assert.throws(() => powershell('x', () => ({ status: null, error: new Error('ETIMEDOUT') })), /結束碼 沒有.*ETIMEDOUT/)
})

test('gh 分頁輸出：一行一筆，空行略過，壞行丟錯', () => {
  assert.deepEqual(parseJsonLines('{"a":1}\n\n{"a":2}\n'), [{ a: 1 }, { a: 2 }])
  assert.throws(() => parseJsonLines('{"a":1}\n不是 json'))
})

const version = setup => /ASN_(\d+\.\d+\.\d+)/.exec(setup)[1]
function fakeWorld(plan = {}) {
  const calls = []
  const dirs = new Map()
  const installedTraces = { shortcuts: ['ASN.lnk'], registry: ['ASN'] }
  let left = { ...installedTraces, task: false }, gone = ''
  const deps = {
    calls,
    dirFor: label => `C:\\w\\${label}`,
    async fetchSetup(rel) { calls.push(`fetch ${rel.version}`); return `ASN_${rel.version}_setup` },
    async install({ setup, dir, mode }) {
      calls.push(`install ${version(setup)} ${dir.split('\\').pop()} ${mode}`)
      dirs.set(dir, version(setup))
      left = { ...left, ...installedTraces }
      return plan.installExit?.(version(setup), dir) ?? 0
    },
    async observe(dir) {
      const v = dirs.get(dir)
      const files = [...REQUIRED_FILES]
      return { files, fileVersion: `${v}.0`, registryVersion: v, ...plan.observe?.(dir, v) }
    },
    async launch({ dir, carryFrom = null }) {
      calls.push(`launch ${dirs.get(dir)} ${dir.split('\\').pop()}${carryFrom ? ` carry=${carryFrom}` : ''}`)
      const v = dirs.get(dir)
      return { ...goodLaunch({ presence: [{ status: 'online', version: v }] }), dataDir: `D:\\data-${dir.split('\\').pop()}-${v}`, ...plan.launch?.(v, dir, carryFrom) }
    },
    async plantTask() { calls.push('task'); left = { ...left, task: true } },
    async traces(dir) { return { files: dirs.has(dir) ? ['asn.exe'] : [], ...left, ...plan.traces?.(gone) } },
    async uninstall({ dir, mode }) {
      calls.push(`uninstall ${dir.split('\\').pop()} ${mode}`)
      gone = mode
      dirs.delete(dir)
      left = { shortcuts: mode === 'update' ? left.shortcuts : [], registry: [], task: mode === 'update' }
      return plan.uninstallExit ?? 0
    },
    async plantCanaries() { calls.push('plant'); return [{ name: 'c', before: 'x' }] },
    async readCanaries(planted) { calls.push('read'); return planted.map(p => ({ ...p, after: Object.hasOwn(plan, 'canaryAfter') ? plan.canaryAfter : p.before })) },
  }
  return deps
}
const PAIR = { previous: { version: '0.3.34', tag: 'v0.3.34' }, current: { version: '0.3.36', tag: 'v0.3.36' } }
const stageIds = r => r.failures.map(f => f.id)

test('流程：新版全新安裝、舊版安裝、蓋上新版的順序與安裝方式；全部正常就通過', async () => {
  const deps = fakeWorld()
  const r = await runInstallCheck({ ...PAIR, mode: 'update', deps })
  assert.deepEqual(r, { ok: true, failures: [] })
  assert.deepEqual(deps.calls, [
    'fetch 0.3.36', 'install 0.3.36 fresh plain', 'launch 0.3.36 fresh',
    'fetch 0.3.34', 'install 0.3.34 upgrade plain', 'launch 0.3.34 upgrade',
    'plant', 'install 0.3.36 upgrade update', 'read', 'launch 0.3.36 upgrade carry=D:\\data-upgrade-0.3.34',
    'plant', 'task', 'uninstall upgrade update', 'read',
    'install 0.3.36 upgrade plain', 'plant', 'task', 'uninstall upgrade plain', 'read',
  ])
})

test('流程：新版全新安裝壞掉＝「裝不起來」，不開它，但升級那一段照樣檢查', async () => {
  const deps = fakeWorld({ installExit: (v, dir) => (v === '0.3.36' && dir.endsWith('fresh') ? 1 : 0) })
  const r = await runInstallCheck({ ...PAIR, mode: 'plain', deps })
  assert.deepEqual(stageIds(r), ['install'])
  assert.ok(!deps.calls.includes('launch 0.3.36 fresh'))
  assert.ok(deps.calls.includes('launch 0.3.36 upgrade carry=D:\\data-upgrade-0.3.34'))
})

test('流程：新版開不起來＝「開不起來」', async () => {
  const r = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ launch: (v, dir) => (v === '0.3.36' && dir.endsWith('fresh') ? { reqs: [] } : {}) }) })
  assert.deepEqual(stageIds(r), ['launch'])
})

test('流程：上一版裝不起來或開不起來，標成上一版的問題，後面的升級不跑', async () => {
  const a = fakeWorld({ installExit: v => (v === '0.3.34' ? 2 : 0) })
  const ra = await runInstallCheck({ ...PAIR, mode: 'plain', deps: a })
  assert.deepEqual(stageIds(ra), ['previousInstall'])
  assert.ok(!a.calls.includes('plant'))
  const b = fakeWorld({ launch: v => (v === '0.3.34' ? { heartbeat: null } : {}) })
  const rb = await runInstallCheck({ ...PAIR, mode: 'plain', deps: b })
  assert.deepEqual(stageIds(rb), ['previousLaunch'])
  assert.ok(!b.calls.includes('plant'))
})

test('流程：蓋上新版失敗、版本沒變或記號沒清＝「升不上來」，不再開程式', async () => {
  const exit = fakeWorld({ installExit: (v, dir) => (v === '0.3.36' && dir.endsWith('upgrade') ? 5 : 0) })
  const r1 = await runInstallCheck({ ...PAIR, mode: 'plain', deps: exit })
  assert.deepEqual(stageIds(r1), ['upgrade'])
  assert.match(r1.failures[0].problems.join(), /結束碼 5/)
  assert.ok(!exit.calls.includes('launch 0.3.36 upgrade carry=D:\\data-upgrade-0.3.34'))
  const stuck = fakeWorld({ observe: (dir, v) => (dir.endsWith('upgrade') && v === '0.3.36' ? { fileVersion: '0.3.34.0' } : {}) })
  const r2 = await runInstallCheck({ ...PAIR, mode: 'plain', deps: stuck })
  assert.deepEqual(stageIds(r2), ['upgrade'])
  assert.match(r2.failures[0].problems.join(), /檔案版本是 0\.3\.34\.0，應該是 0\.3\.36/)
})

test('流程：升級後使用者資料被刪、對話變少、新版開不起來，都算「升不上來」', async () => {
  const lost = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ canaryAfter: null }) })
  assert.deepEqual(stageIds(lost), ['upgrade', 'uninstallUpdate', 'uninstall'])
  assert.match(lost.failures[0].problems.join(), /使用者資料不見了或被改掉：c/)
  const fewer = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ launch: (v, dir, carry) => (carry ? { chatCount: 1 } : {}) }) })
  assert.match(fewer.failures[0].problems.join(), /對話變少了（2 → 1）/)
  const broken = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ launch: (v, dir, carry) => (carry ? { code: 1 } : {}) }) })
  assert.deepEqual(stageIds(broken), ['upgrade'])
  assert.match(broken.failures[0].problems.join(), /結束碼 1/)
})

test('流程：新版全新安裝與升級兩邊都壞，兩個都報出來', async () => {
  const r = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ installExit: v => (v === '0.3.36' ? 1 : 0) }) })
  assert.deepEqual(stageIds(r), ['install', 'upgrade'])
})

const clean = { files: [], shortcuts: [], registry: [], task: false }
const present = { files: ['asn.exe'], shortcuts: ['ASN.lnk'], registry: ['ASN'], task: true }
const kept = [{ name: 'APPDATA\\x', before: 'a', after: 'a' }]
const uninstalled = over => judgeUninstall({ mode: 'plain', exitCode: 0, before: present, after: clean, canaries: kept, ...over })

test('#6879 判定解除安裝：清乾淨、資料留著才算過；多留檔案、誤刪資料、捷徑、登錄項、排程各有白話', () => {
  assert.deepEqual(uninstalled(), [])
  assert.deepEqual(uninstalled({ after: { ...clean, files: ['wezterm/wezterm.exe'] } }), ['多留了這些檔案：wezterm/wezterm.exe'])
  assert.deepEqual(uninstalled({ canaries: [{ name: 'APPDATA\\x', before: 'a', after: null }] }), ['使用者資料不見了或被改掉：APPDATA\\x'])
  assert.match(uninstalled({ after: { ...clean, files: Array.from({ length: 12 }, (_, i) => `f${i}`) } })[0], /f9 等 12 個$/)
  assert.deepEqual(uninstalled({ after: { ...clean, shortcuts: ['ASN.lnk'] } }), ['捷徑沒有刪掉：ASN.lnk'])
  assert.deepEqual(uninstalled({ after: { ...clean, registry: ['ASN'] } }), ['登錄項沒有清掉：ASN'])
  assert.match(uninstalled({ after: { ...clean, task: true } })[0], /排程沒有刪掉/)
  assert.match(uninstalled({ exitCode: 2 })[0], /結束碼 2/)
})

test('#6879 判定解除安裝：解除之前就沒看到程式檔、捷徑、登錄項或排程，要說沒辦法確認，不能當作清掉了', () => {
  assert.equal(uninstalled({ before: { ...clean } }).filter(p => p.includes('沒辦法確認')).length, 4)
})

test('#6879 判定更新用的解除安裝：資料與排程不能動，程式檔要真的拿掉；捷徑不看', () => {
  const update = over => judgeUninstall({ mode: 'update', exitCode: 0, before: present, after: { ...present, files: [] }, canaries: kept, ...over })
  assert.deepEqual(update(), [])
  assert.deepEqual(update({ after: present }), ['多留了這些檔案：asn.exe'])
  assert.match(update({ after: clean })[0], /不該刪「自動重新開啟」的排程/)
  assert.match(update({ canaries: [{ name: 'c', before: 'a', after: 'b' }] })[0], /使用者資料不見了或被改掉：c/)
})

test('#6879 解除安裝指令：靜默、更新用的帶 /UPDATE，用安裝資料夾裡那一支', () => {
  assert.deepEqual(uninstallCommand('C:\\w\\up'), { file: 'C:\\w\\up\\uninstall.exe', args: ['/S'] })
  assert.deepEqual(uninstallCommand('C:\\w\\up', 'update').args, ['/S', '/UPDATE'])
  assert.throws(() => uninstallCommand('C:\\w up'), /不能有空白或引號/)
})

test('#6879 解除安裝程式沒開起來、讀不到結束碼：不能當成結束碼 0', () => {
  assert.deepEqual(['0\r\n', '2', '-1073741819'].map(exitCodeFrom), [0, 2, -1073741819])
  for (const none of ['', '\r\n', null, 'x']) assert.match(uninstalled({ exitCode: exitCodeFrom(none) })[0], /結束碼 讀不到/)
})

test('#6879 排程名跟程式自己建的同一個算法；算不出來的使用者名直接說不測', () => {
  assert.equal(guardTaskName('runneradmin'), 'AsnGuard-runneradmin')
  assert.ok(read('app/src-tauri/src/guard.rs').includes('format!("AsnGuard-{user}")'))
  assert.throws(() => guardTaskName('小明'), /不測/)
  assert.throws(() => guardTaskName(undefined), /不測/)
})

test('#6879 流程：解除安裝多留檔案、刪到資料、更新時刪掉排程，都擋發版，摘要說得出哪裡沒過', async () => {
  const run = plan => runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld(plan) })
  const left = await run({ traces: gone => (gone === 'plain' ? { files: ['wezterm/conpty.dll'] } : {}) })
  assert.deepEqual([left.ok, stageIds(left)], [false, ['uninstall']])
  const md = summaryMarkdown(left, { ...PAIR, mode: 'plain' })
  assert.match(md, /安裝檢查：沒過[\s\S]*一般的解除安裝沒過[\s\S]*多留了這些檔案：wezterm\/conpty\.dll/)
  assert.doesNotMatch(md, /每一步都過/)
  const noTask = await run({ traces: gone => (gone === 'update' ? { task: false } : {}) })
  assert.deepEqual([noTask.ok, noTask.failures[0].id, noTask.failures[0].problems], [false, 'uninstallUpdate', ['更新時不該刪「自動重新開啟」的排程，卻刪掉了']])
  assert.deepEqual(stageIds(await run({ uninstallExit: 2 })), ['uninstallUpdate', 'uninstall'])
  const good = await run()
  assert.match(summaryMarkdown(good, { ...PAIR, mode: 'plain' }), /安裝檢查：通過[\s\S]*每一步都過[\s\S]*使用者資料留著/)
})

test('#6879 流程：解除安裝那段自己出錯、重裝不起來或花太久，也擋發版；蓋不上新版就不跑它', async () => {
  const stagesOf = async (plan, now) => { const d = fakeWorld(plan); return [(await checkUninstall({ setup: 'ASN_0.3.36_setup', dir: 'C:\\w\\upgrade', version: '0.3.36', deps: d, now })), d.calls] }
  const [broken] = await stagesOf({ traces: () => { throw new Error('PowerShell 執行失敗') } })
  assert.deepEqual(broken, [{ id: 'uninstallRun', problems: ['PowerShell 執行失敗'] }])
  const crashed = await runInstallCheck({ ...PAIR, mode: 'plain', deps: fakeWorld({ traces: () => { throw new Error('PowerShell 執行失敗') } }) })
  assert.deepEqual([crashed.ok, stageIds(crashed)], [false, ['uninstallRun']])
  const [again] = await stagesOf({ installExit: () => 1 })
  assert.match(again.at(-1).problems[0], /重裝不起來：.*結束碼 1/)
  let t = 0, late = 0
  const [slow, calls] = await stagesOf({}, () => (t += UNINSTALL_BUDGET_MS))
  assert.match(slow.at(-1).problems[0], /超過 3 分鐘還沒跑完/)
  assert.ok(!calls.includes('uninstall upgrade plain'))
  assert.deepEqual((await stagesOf({}, () => (late += UNINSTALL_BUDGET_MS / 2)))[0].map(s => s.id), ['uninstallUpdate', 'uninstall'], '最後一輪都跑完了，不再因為花太久算沒過')
  const stopped = fakeWorld({ installExit: (v, dir) => (v === '0.3.36' && dir.endsWith('upgrade') ? 5 : 0) })
  await runInstallCheck({ ...PAIR, mode: 'plain', deps: stopped })
  assert.ok(!stopped.calls.some(c => c.startsWith('uninstall')))
})
