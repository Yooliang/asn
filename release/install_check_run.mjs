import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { isMainScript } from '../build/lib/root.mjs'
import {
  APP_ID, APP_NAME, CANARY_NAME, INSTALLED_MARK, MODES, UNINSTALL_BUDGET_MS, assertCiRunner, composeResult, countChats, currentSetupProblems,
  guardTaskName, installCommand, judgeInstall, judgeLaunch, judgeUninstall, judgeUpgrade, pickPair, summaryMarkdown, uninstallCommand,
} from './install_check.mjs'

const DEFAULT_REPO = 'Yooliang/asn'
const INSTALL_TIMEOUT_MS = 300_000
const MARK_WAIT_MS = 60_000
const UNINSTALL_TIMEOUT_MS = 60_000
const GONE_WAIT_MS = 15_000
const STEP_TIMEOUT_MS = 60_000
const REINSTALL_TIMEOUT_MS = 120_000
const sleep = ms => new Promise(r => setTimeout(r, ms))

export const parseJsonLines = text => String(text).split('\n').map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l))

export const exitCodeFrom = text => (/^-?\d+$/.test(String(text ?? '').trim()) ? Number(text) : '讀不到，解除安裝程式可能沒有開起來')

export async function checkUninstall({ setup, dir, version, deps, now = Date.now }) {
  const stages = [], startedAt = now()
  const stage = (id, problems) => stages.push({ id, problems })
  const inBudget = () => { if (now() - startedAt > UNINSTALL_BUDGET_MS) throw new Error(`超過 ${UNINSTALL_BUDGET_MS / 60_000} 分鐘還沒跑完，一般方式的解除安裝沒有測到`) }
  try {
    for (const [id, mode] of [['uninstallUpdate', 'update'], ['uninstall', 'plain']]) {
      if (mode === 'plain') {
        inBudget()
        const exitCode = await deps.install({ setup, dir, mode: 'plain', timeoutMs: REINSTALL_TIMEOUT_MS })
        const problems = judgeInstall({ exitCode, ...(await deps.observe(dir)) }, version)
        if (problems.length) throw new Error(`更新用的解除安裝之後重裝不起來：${problems.join('；')}`)
        inBudget()
      }
      const planted = await deps.plantCanaries()
      await deps.plantTask(dir)
      const before = await deps.traces(dir)
      const exitCode = await deps.uninstall({ dir, mode })
      const after = await deps.traces(dir)
      stage(id, judgeUninstall({ mode, exitCode, before, after, canaries: await deps.readCanaries(planted) }))
    }
  } catch (e) { stage('uninstallRun', [String(e?.message ?? e)]) }
  return stages
}

export async function runInstallCheck({ previous, current, mode, deps }) {
  const stages = []
  const stage = (id, problems) => stages.push({ id, problems })
  const installed = async (setup, dir, how, version) => {
    const exitCode = await deps.install({ setup, dir, mode: how })
    return judgeInstall({ exitCode, ...(await deps.observe(dir)) }, version)
  }

  const newSetup = await deps.fetchSetup(current)
  const freshDir = deps.dirFor('fresh')
  const freshProblems = await installed(newSetup, freshDir, 'plain', current.version)
  stage('install', freshProblems)
  if (!freshProblems.length) stage('launch', judgeLaunch(await deps.launch({ dir: freshDir }), current.version))

  const oldSetup = await deps.fetchSetup(previous)
  const upgradeDir = deps.dirFor('upgrade')
  const oldProblems = await installed(oldSetup, upgradeDir, 'plain', previous.version)
  stage('previousInstall', oldProblems)
  if (oldProblems.length) return composeResult(stages)
  const before = await deps.launch({ dir: upgradeDir })
  const beforeProblems = judgeLaunch(before, previous.version)
  stage('previousLaunch', beforeProblems)
  if (beforeProblems.length) return composeResult(stages)

  const planted = await deps.plantCanaries()
  const upgradeProblems = await installed(newSetup, upgradeDir, mode, current.version)
  const canaries = await deps.readCanaries(planted)
  if (upgradeProblems.length) {
    stage('upgrade', [...upgradeProblems, ...judgeUpgrade({ canaries })])
    return composeResult(stages)
  }
  const after = await deps.launch({ dir: upgradeDir, carryFrom: before.dataDir })
  stage('upgrade', [
    ...judgeUpgrade({ canaries, chatsBefore: before.chatCount, chatsAfter: after.chatCount }),
    ...judgeLaunch(after, current.version),
  ])
  stages.push(...await checkUninstall({ setup: newSetup, dir: upgradeDir, version: current.version, deps }))
  return composeResult(stages)
}

export function parseArgs(argv) {
  const out = { mode: 'plain', work: null, repo: DEFAULT_REPO }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--mode') out.mode = argv[++i]
    else if (a === '--work') out.work = argv[++i]
    else if (a === '--repo') out.repo = argv[++i]
    else if (a === '--new') out.setup = argv[++i]
    else if (a === '--new-version') out.version = argv[++i]
    else return { error: `不認得的參數：${a}` }
  }
  if (!Object.hasOwn(MODES, out.mode)) return { error: `--mode 只能是 ${Object.keys(MODES).join('、')}` }
  if (!out.work) return { error: '要用 --work 指定放安裝檔與截圖的資料夾' }
  if (!/^[\w.-]+\/[\w.-]+$/.test(out.repo)) return { error: '--repo 要寫成 擁有者/名稱' }
  if (Boolean(out.setup) !== Boolean(out.version)) return { error: '--new 和 --new-version 要一起給' }
  if (out.setup) {
    const problems = currentSetupProblems(out.setup, out.version)
    if (problems.length) return { error: problems.join('；') }
  }
  return out
}

export function chooseVersions(args, releases, resolve = path.resolve) {
  if (!args.setup) return pickPair(releases)
  const pair = pickPair(releases, { current: args.version })
  if (pair.problem) return pair
  return { previous: pair.previous, current: { version: args.version, setup: resolve(args.setup) } }
}

export function powershell(script, run = spawnSync, timeout = STEP_TIMEOUT_MS) {
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout })
  if (r.error || r.status !== 0) {
    const why = String(r.error?.message ?? (r.stderr || r.stdout) ?? '').trim().slice(0, 800)
    throw new Error(`PowerShell 執行失敗（結束碼 ${r.status ?? '沒有'}）：${why}`)
  }
  return String(r.stdout ?? '').trim()
}

function stopStrays(dir) {
  powershell(`Get-Process -Name asn -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('${dir}\\', [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0`)
}

async function waitForMark(dir) {
  const deadline = Date.now() + MARK_WAIT_MS
  while (Date.now() < deadline) {
    if (fs.existsSync(path.join(dir, INSTALLED_MARK))) return
    await sleep(1000)
  }
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => fs.statSync(path.join(dir, f)).isFile())
}

function readVersions(dir) {
  const script = `$exe = Join-Path '${dir}' 'asn.exe'; $v = $null; if (Test-Path $exe) { $v = (Get-Item $exe).VersionInfo.ProductVersion }; $keys = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq '${APP_NAME}' -or ($_.InstallLocation -and $_.InstallLocation.TrimEnd('\\') -eq '${dir}') } | Select-Object -First 1; [pscustomobject]@{ fileVersion = $v; registryVersion = $(if ($keys) { $keys.DisplayVersion } else { $null }); registryName = $(if ($keys) { $keys.PSChildName } else { $null }) } | ConvertTo-Json -Compress`
  return JSON.parse(powershell(script))
}

export function tracesScript(dir, task) {
  return `$dir = '${dir}'; $shell = New-Object -ComObject WScript.Shell; $links = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop') | Where-Object { $_ -and (Test-Path $_) } | ForEach-Object { Get-ChildItem $_ -Filter *.lnk -Recurse -ErrorAction SilentlyContinue } | Where-Object { $_.BaseName -eq '${APP_NAME}' -or $shell.CreateShortcut($_.FullName).TargetPath.StartsWith($dir + '\\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.FullName }); $keys = @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq '${APP_NAME}' } | ForEach-Object { '解除安裝清單的 ' + $_.PSChildName }); if (Test-Path 'HKCU:\\Software\\Classes\\asn') { $keys += 'asn 連結的登記' }; schtasks.exe /Query /TN '${task}' 2>$null | Out-Null; $found = $LASTEXITCODE -eq 0; $global:LASTEXITCODE = 0; [Console]::OutputEncoding = [Text.Encoding]::UTF8; [pscustomobject]@{ shortcuts = $links; registry = $keys; task = $found } | ConvertTo-Json -Compress; exit 0`
}

function canaryPlaces() {
  return [
    { name: `APPDATA\\${APP_ID}`, dir: path.join(process.env.APPDATA ?? '', APP_ID) },
    { name: `LOCALAPPDATA\\${APP_ID}`, dir: path.join(process.env.LOCALAPPDATA ?? '', APP_ID) },
    { name: '使用者資料夾\\.asn', dir: path.join(os.homedir(), '.asn') },
  ]
}

async function shotSummary(r, out) {
  const { checkShot } = await import('../app/test/shot-png.mjs')
  const { maskSecrets } = await import('../app/test/smoke/shots/shot.mjs')
  const shotProblems = []
  for (const f of ['list.png', 'chat.png']) {
    if (!r.files.includes(f)) continue
    try { checkShot(path.join(out, f)) } catch (e) { shotProblems.push(`截圖 ${f} 是空白或不完整：${String(e.message).split('：')[0]}`) }
  }
  let chatCount = null
  const chats = path.join(r.data, 'asn-chats.json')
  if (fs.existsSync(chats)) {
    try { chatCount = countChats(fs.readFileSync(chats, 'utf8')) } catch (e) { console.log(`對話存檔讀不出來：${e.message}`) }
  }
  if (r.code !== 0) console.log(`--- 程式輸出（末 40 行）---\n${maskSecrets(r.log).trim().split('\n').slice(-40).join('\n')}`)
  return {
    code: r.code,
    reqs: r.relay.reqs.map(q => ({ action: q.action, forWindow: q.agent })),
    presence: r.relay.presence,
    heartbeat: r.heartbeat,
    files: r.files,
    shotProblems,
    chatCount,
    dataDir: r.data,
  }
}

export function realDeps({ work, repo, env = process.env }) {
  let shotSeq = 0
  const gh = args => execFileSync('gh', args, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
  return {
    dirFor: label => path.join(work, 'install', label),
    async fetchSetup(rel) {
      if (rel.setup) return rel.setup
      const dir = path.join(work, 'setup', rel.version)
      fs.mkdirSync(dir, { recursive: true })
      gh(['release', 'download', rel.tag, '-R', repo, '-p', rel.asset.name, '-D', dir, '--clobber'])
      return path.join(dir, rel.asset.name)
    },
    async install({ setup, dir, mode, timeoutMs = INSTALL_TIMEOUT_MS }) {
      const cmd = installCommand(setup, dir, mode)
      const r = spawnSync(cmd.file, cmd.args, { stdio: 'inherit', timeout: timeoutMs, windowsHide: true })
      if (r.status === 0) await waitForMark(dir)
      stopStrays(dir)
      return r.status ?? 'timeout'
    },
    async observe(dir) {
      const versions = readVersions(dir)
      const files = listFiles(dir)
      console.log(`安裝後的狀態（${dir}）：${JSON.stringify({ ...versions, files })}`)
      return { files, fileVersion: versions.fileVersion, registryVersion: versions.registryVersion }
    },
    async plantTask(dir) {
      execFileSync('schtasks.exe', ['/Create', '/TN', guardTaskName(env.USERNAME), '/TR', `${path.join(dir, 'asn.exe')} --guard`, '/SC', 'ONCE', '/SD', '01/01/2099', '/ST', '00:00', '/F'], { stdio: 'inherit', timeout: STEP_TIMEOUT_MS })
    },
    async uninstall({ dir, mode }) {
      const cmd = uninstallCommand(dir, mode)
      const script = `$p = Start-Process -FilePath '${cmd.file}' -ArgumentList ${cmd.args.map(a => `'${a}'`).join(',')} -Wait -PassThru; Write-Output $p.ExitCode; exit 0`
      const exitCode = exitCodeFrom(powershell(script, spawnSync, UNINSTALL_TIMEOUT_MS))
      const deadline = Date.now() + GONE_WAIT_MS
      while (Date.now() < deadline && fs.existsSync(cmd.file)) await sleep(500)
      return exitCode
    },
    async traces(dir) {
      const seen = { files: listFiles(dir), ...JSON.parse(powershell(tracesScript(dir, guardTaskName(env.USERNAME)))) }
      console.log(`解除安裝前後看到的（${dir}）：${JSON.stringify({ ...seen, files: seen.files.length > 20 ? `${seen.files.length} 個檔` : seen.files })}`)
      return seen
    },
    async launch({ dir, carryFrom = null }) {
      const { runShot } = await import('../app/test/smoke/shots/shot.mjs')
      const out = path.join(work, 'shots', String(++shotSeq))
      fs.mkdirSync(out, { recursive: true })
      const setup = carryFrom ? env2 => fs.cpSync(carryFrom, env2.ASN_DATA, { recursive: true, force: true }) : null
      const r = await runShot(out, path.join(dir, 'asn.exe'), { noTabs: true, timeoutMs: 120_000, setup })
      return shotSummary(r, out)
    },
    async plantCanaries() {
      return canaryPlaces().map(p => {
        fs.mkdirSync(p.dir, { recursive: true })
        const before = `${Date.now()}-${p.name}`
        fs.writeFileSync(path.join(p.dir, CANARY_NAME), before)
        return { name: p.name, file: path.join(p.dir, CANARY_NAME), before }
      })
    },
    async readCanaries(planted) {
      return planted.map(p => ({ name: p.name, before: p.before, after: fs.existsSync(p.file) ? fs.readFileSync(p.file, 'utf8') : null }))
    },
    listReleases() {
      const keep = '.[] | select(.draft == false and .prerelease == false) | {tag_name, draft, prerelease, assets: [.assets[] | {name, size}]}'
      return parseJsonLines(gh(['api', `repos/${repo}/releases?per_page=100`, '--paginate', '--jq', keep]))
    },
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  assertCiRunner(env)
  const args = parseArgs(argv)
  if (args.error) throw new Error(args.error)
  const work = path.resolve(args.work)
  fs.mkdirSync(work, { recursive: true })
  const deps = realDeps({ work, repo: args.repo, env })
  const pair = chooseVersions(args, deps.listReleases())
  if (pair.problem) throw new Error(pair.problem)
  if (pair.current.setup && !fs.existsSync(pair.current.setup)) throw new Error(`找不到這一版的安裝檔：${pair.current.setup}`)
  const result = await runInstallCheck({ previous: pair.previous, current: pair.current, mode: args.mode, deps })
  const md = summaryMarkdown(result, { previous: pair.previous, current: pair.current, mode: args.mode })
  console.log(md)
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${md}\n`)
  for (const f of result.failures) console.log(`::error::安裝檢查沒過（${f.label}）：${f.problems.join('；')}`)
  return result.ok ? 0 : 1
}

if (isMainScript(import.meta.url)) {
  main().then(code => process.exit(code), e => { console.error(`::error::安裝檢查沒跑成：${e.message}`); process.exit(1) })
}
