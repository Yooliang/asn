import { compareVersions } from './auto_publish_core.mjs'
import { installerName } from './release-lib.mjs'

export const TAG_VERSION = /^v(\d+\.\d+\.\d+)$/
export const INSTALLING_MARK = 'asn-installing'
export const INSTALLED_MARK = 'asn-installed'
export const APP_NAME = 'ASN'
export const APP_ID = 'tw.yooliang.asn'
export const REQUIRED_FILES = Object.freeze([
  'asn.exe',
  'asn-cli.exe',
  'asn-askpass.exe',
  'asn-bridge.exe',
  'uninstall.exe',
  INSTALLED_MARK,
  'wezterm/wezterm.exe',
  'wezterm/wezterm-mux-server.exe',
  'wezterm/conpty.dll',
  'wezterm/OpenConsole.exe',
  'claude-mod/hooks/hooks.json',
  'claude-mod/skills/asn/SKILL.md',
  'pi-extension/index.ts',
])
export const MODES = Object.freeze({ plain: [], update: ['/UPDATE'] })
export const STEP_LABELS = Object.freeze({
  install: '裝不起來',
  launch: '開不起來',
  upgrade: '升不上來',
  previousInstall: '上一版裝不起來（檢查環境或上一版的問題）',
  previousLaunch: '上一版開不起來（檢查環境或上一版的問題）',
  uninstallUpdate: '更新時的解除安裝動到不該動的',
  uninstall: '解除安裝沒清乾淨，或刪到使用者資料',
  uninstallRun: '解除安裝檢查沒跑成',
})
export const CANARY_NAME = 'install-check-canary'
export const GUARD_TASK_PREFIX = 'AsnGuard'
export const UNINSTALL_BUDGET_MS = 180_000
const LIST_MAX = 10
export const SHOT_WINDOW = 'H-ASN'

export function assertCiRunner(env = process.env, platform = process.platform) {
  if (platform !== 'win32') throw new Error('安裝檢查只能在 Windows 的 GitHub 機器上跑')
  if (env.GITHUB_ACTIONS !== 'true') throw new Error('安裝檢查只能在 GitHub 的機器上跑：安裝程式會結束同名的 asn.exe、改解除安裝清單，在自己的電腦上跑會動到正在用的 ASN')
}

export function publishedWithSetup(releases) {
  const out = []
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG_VERSION.exec(String(r?.tag_name ?? ''))
    if (!m || r.draft || r.prerelease) continue
    const asset = (r.assets ?? []).find(({ name: fileName, size } = {}) => fileName === installerName(m[1]) && Number(size) > 0)
    if (asset) out.push({ version: m[1], tag: r.tag_name, asset: { name: asset.name, size: Number(asset.size) } })
  }
  return out.sort((a, b) => compareVersions(b.version, a.version))
}

export function pickPair(releases, { current = null } = {}) {
  const list = publishedWithSetup(releases)
  if (current) {
    const previous = list.find(r => compareVersions(r.version, current) < 0)
    return previous ? { previous, current: { version: current } } : { problem: `找不到比 ${current} 舊、而且有 Windows 安裝檔的已上架版本，沒辦法測從上一版升上來` }
  }
  if (list.length < 2) return { problem: `已上架而且有 Windows 安裝檔的版本只有 ${list.length} 個，至少要兩個才能演練升級` }
  return { previous: list[1], current: list[0] }
}

export function currentSetupProblems(setup, version) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version ?? ''))) return ['--new-version 要寫成 主.次.修（例如 0.3.39）']
  const file = String(setup ?? '').split(/[\\/]/).pop()
  return file === installerName(version) ? [] : [`--new 的檔名要是 ${installerName(version)}，實際是 ${file || '空的'}`]
}

export function installCommand(setup, dir, mode = 'plain') {
  if (!Object.hasOwn(MODES, mode)) throw new Error(`不認得的安裝模式：${mode}`)
  if (!/^[A-Za-z]:\\[^\s"']+$/.test(dir)) throw new Error(`安裝資料夾要是絕對路徑，而且不能有空白或引號（安裝程式的 /D= 不吃引號）：${dir}`)
  return { file: setup, args: ['/S', ...MODES[mode], `/D=${dir}`] }
}

export function uninstallCommand(dir, mode = 'plain') {
  const { file, args } = installCommand(`${dir}\\uninstall.exe`, dir, mode)
  return { file, args: args.filter(a => !a.startsWith('/D=')) }
}

export function guardTaskName(user) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(user ?? ''))) throw new Error('這台機器的使用者名不是英數，排程名要另外算，這裡不測')
  return `${GUARD_TASK_PREFIX}-${user}`
}

export function normalizeVersion(raw) {
  const m = /^\s*(\d+\.\d+\.\d+)(?:\.0)?\s*$/.exec(String(raw ?? ''))
  return m ? m[1] : null
}

export function judgeInstall(obs, version) {
  const problems = []
  if (obs.exitCode !== 0) problems.push(`安裝程式沒有正常結束（結束碼 ${obs.exitCode}）`)
  const have = new Set(obs.files ?? [])
  const missing = REQUIRED_FILES.filter(f => !have.has(f))
  if (missing.length) problems.push(`裝完少了這些檔案：${missing.join('、')}`)
  const fileVersion = normalizeVersion(obs.fileVersion)
  if (fileVersion !== version) problems.push(`asn.exe 的檔案版本是 ${obs.fileVersion ?? '讀不到'}，應該是 ${version}`)
  const registryVersion = normalizeVersion(obs.registryVersion)
  if (registryVersion !== version) problems.push(`解除安裝清單裡的版本是 ${obs.registryVersion ?? '找不到這個程式'}，應該是 ${version}`)
  if (have.has(INSTALLING_MARK)) problems.push(`安裝中記號（${INSTALLING_MARK}）裝完沒有清掉`)
  return problems
}

export function judgeLaunch(res, version) {
  const problems = []
  if (res.code !== 0) problems.push(`程式沒有正常結束（${res.code === 'timeout' ? '逾時被關掉' : `結束碼 ${res.code}`}）`)
  const reqs = res.reqs ?? []
  const asked = (wanted, onlyFor = null) => reqs.some(q => q.action === wanted && (onlyFor === null || q.forWindow === onlyFor))
  if (!asked('list')) problems.push('沒有向後台要名單')
  if (!asked('inbox', SHOT_WINDOW)) problems.push('沒有收信')
  if (!asked('ack', SHOT_WINDOW)) problems.push('收到信沒有回報已收')
  const online = (res.presence ?? []).find(p => p.status === 'online')
  if (!online) problems.push('沒有回報在線')
  else if (online.version !== version) problems.push(`程式回報自己是 ${online.version}，應該是 ${version}`)
  const { name: heartbeatWindow = null } = res.heartbeat ?? {}
  if (heartbeatWindow !== SHOT_WINDOW) problems.push('執行中沒有寫心跳檔')
  for (const f of ['list.png', 'chat.png']) if (!(res.files ?? []).includes(f)) problems.push(`缺截圖 ${f}`)
  for (const p of res.shotProblems ?? []) problems.push(p)
  if (res.chatCount === null || res.chatCount === undefined) problems.push('對話存檔沒有寫出來（或讀不出來）')
  return problems
}

export function judgeUpgrade({ canaries = [], chatsBefore = null, chatsAfter = null } = {}) {
  const problems = []
  const lost = canaries.filter(c => c.after !== c.before)
  if (lost.length) problems.push(`升級後使用者資料不見了或被改掉：${lost.map(c => c.name).join('、')}`)
  if (chatsBefore !== null && chatsAfter === null) problems.push('升級後對話存檔不見了')
  else if (chatsBefore !== null && chatsAfter < chatsBefore) problems.push(`升級後對話變少了（${chatsBefore} → ${chatsAfter}）`)
  return problems
}

const few = list => (list.length > LIST_MAX ? `${list.slice(0, LIST_MAX).join('、')} 等 ${list.length} 個` : list.join('、'))

export function judgeUninstall({ mode, exitCode, before, after, canaries = [] }) {
  const problems = []
  if (exitCode !== 0) problems.push(`解除安裝程式沒有正常結束（結束碼 ${exitCode}）`)
  const lost = canaries.filter(c => c.after !== c.before)
  if (lost.length) problems.push(`使用者資料不見了或被改掉：${lost.map(c => c.name).join('、')}`)
  if (!before.task) problems.push('解除安裝前就沒有「自動重新開啟」的排程，沒辦法確認排程有沒有照規矩處理')
  if (mode === 'update') {
    if (before.task && !after.task) problems.push('更新時不該刪「自動重新開啟」的排程，卻刪掉了')
    return problems
  }
  if (!before.shortcuts.length) problems.push('解除安裝前就沒看到捷徑，沒辦法確認捷徑有沒有清掉')
  if (!before.registry.length) problems.push('解除安裝前就沒看到登錄項，沒辦法確認登錄項有沒有清掉')
  if (after.files.length) problems.push(`多留了這些檔案：${few(after.files)}`)
  if (after.shortcuts.length) problems.push(`捷徑沒有刪掉：${few(after.shortcuts)}`)
  if (after.registry.length) problems.push(`登錄項沒有清掉：${few(after.registry)}`)
  if (after.task) problems.push('「自動重新開啟」的排程沒有刪掉')
  return problems
}

export function composeResult(stages) {
  const told = stages.filter(s => s.problems.length)
  const row = s => ({ id: s.id, label: STEP_LABELS[s.id] ?? s.id, problems: s.problems })
  const failures = told.filter(s => !s.reportOnly).map(row)
  return { ok: failures.length === 0, failures, notes: told.filter(s => s.reportOnly).map(row) }
}

export function summaryMarkdown(result, { previous, current, mode }) {
  const head = `## 安裝檢查：${result.ok ? '通過' : '沒過'}\n\n- 新版：${current.version}\n- 上一版：${previous.version}\n- 升級方式：${mode}\n`
  const lines = list => list.map(f => `- **${f.label}**：${f.problems.join('；')}`).join('\n')
  const notes = result.notes?.length ? `\n### 只報告、不擋發版\n\n${lines(result.notes)}\n` : ''
  if (result.ok) return `${head}\n會擋發版的步驟都過：裝得起來、開得起來、從上一版升得上來。\n${notes || '\n解除安裝也過：程式、捷徑、登錄項與排程都清掉，使用者資料留著。\n'}`
  return `${head}\n${lines(result.failures)}\n${notes}`
}

export const countChats = text => {
  const data = JSON.parse(text)
  return Array.isArray(data) ? data.length : Object.keys(data ?? {}).length
}
