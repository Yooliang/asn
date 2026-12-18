import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { main as deployMain, PGLITE_VERSION, PROBE_URL, PROJECT_REF } from './backend_deploy.mjs'
import { ensureCommit, recordGroups, remoteTags, sideChanges, SIDES, tagName } from './deploy_record.mjs'
import { CUT_WINDOW } from './release_gate.mjs'
import { destructiveParts } from './migration_risk.mjs'
import { DEFAULT_REPO, parentCheckProblems } from './tag_check.mjs'

export const BACKEND_AUTO_ENABLED = true
export const DEPLOYED_MARKER = 'ASN_BACKEND_DEPLOYED'
export const BLOCKED_MARKER = 'ASN_BACKEND_BLOCKED'
export const GATE_OPEN_MARKER = 'ASN_BACKEND_GATE_OPEN'
export const FAKE_KEY = 'asn-smoke-not-a-key'
export const SETUP_COMMANDS = [
  `npm i --prefix . --no-save --no-package-lock @electric-sql/pglite@${PGLITE_VERSION} supabase@2`,
  `npx -y supabase@2 link --project-ref ${PROJECT_REF}`,
]

function isAncestor(git, from, to) {
  try {
    git(['merge-base', '--is-ancestor', from, to])
    return true
  } catch (e) {
    if (e.status === 1) return false
    throw e
  }
}

function migrationStops(git, sha, changes) {
  const rewritten = changes.filter(c => c.status !== 'A').map(c => c.file)
  if (rewritten.length) return [`上次部署之後有舊的 migration 被改或刪掉：${rewritten.join('、')}`]
  return changes.flatMap(({ file }) => {
    const parts = destructiveParts(git(['show', `${sha}:${file}`]))
    return parts.length ? [`${file} 會${parts.join('、')}，要擁有者同意後由人部署`] : []
  })
}

export function planBackend({ git, sha }) {
  const tags = remoteTags(git)
  const sides = []
  const blocked = []
  for (const side of Object.values(SIDES)) {
    const latest = recordGroups(tags, side).at(-1)
    if (!latest?.done) {
      blocked.push(`${side.label}的部署紀錄不完整（上次沒做完、撤銷過或還沒有基準）`)
      continue
    }
    ensureCommit(git, latest.done, tagName(side, latest.time, 'done'))
    if (!isAncestor(git, latest.done, sha)) continue
    const changes = sideChanges(git, side, latest.done, sha)
    if (!changes.length) continue
    sides.push({ side, changes })
    if (side.key === 'db') blocked.push(...migrationStops(git, sha, changes))
  }
  return { sides, blocked }
}

export function pickBackendTarget({ git, gh, repo = DEFAULT_REPO }) {
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  const commits = git(['rev-list', '--first-parent', '-n', String(CUT_WINDOW), 'origin/main']).split('\n').map(s => s.trim()).filter(Boolean)
  let waiting = ''
  for (const sha of commits) {
    const plan = planBackend({ git, sha })
    if (plan.blocked.length) return { plan, sha, waiting }
    if (!plan.sides.length) return waiting ? { plan: null, sha: null, waiting } : { plan, sha, waiting }
    const problems = parentCheckProblems({ tag: 'main', git: { parentOfTag: () => sha }, gh, repo, strict: true })
    if (!problems.length) return { plan, sha, waiting: '' }
    waiting = problems[0]
  }
  return { plan: null, sha: null, waiting }
}

const probeStatus = async (url, headers) => (await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) })).status
const execIn = (command, cwd) => execSync(command, { cwd, stdio: ['ignore', 'inherit', 'inherit'], timeout: 5 * 60 * 1000 })

async function smoke(probe) {
  for (const headers of [{}, { authorization: `Bearer ${FAKE_KEY}` }]) {
    let status
    try {
      status = await probe(PROBE_URL, headers)
    } catch (e) {
      return `部署後呼叫 relay 沒有回應：${e.message}`
    }
    if (status !== 401) return `部署後呼叫 relay 應該回 401，實際回 ${status}`
  }
  return ''
}

async function revokeRecords({ sides, tree, deploy, log, warn }) {
  const stuck = []
  for (const { side } of sides) {
    let code
    try {
      code = await deploy({ argv: ['revoke', side.key], cwd: tree, log, warn })
    } catch (e) {
      warn(`撤銷${side.label}的部署紀錄失敗：${String(e?.stderr || e?.message || e).trim().slice(0, 200)}`)
    }
    if (code !== 0) stuck.push(side.label)
  }
  return stuck.join('、')
}

async function deployAt({ git, sha, sides, exec, deploy, probe, log, warn, tmpRoot }) {
  const base = fs.mkdtempSync(path.join(tmpRoot, 'asn-backend-'))
  const tree = path.join(base, 'deploy')
  try {
    git(['worktree', 'add', '--quiet', '--detach', tree, sha])
    for (const command of SETUP_COMMANDS) exec(command, tree)
    for (const { side, changes } of sides) {
      const argv = side.key === 'db' ? ['db', ...changes.map(c => c.file).sort()] : ['fn']
      if (await deploy({ argv, cwd: tree, log, warn }) !== 0) return { problem: `${side.label}部署沒有完成` }
    }
    const problem = await smoke(probe)
    return { problem, stuck: problem && await revokeRecords({ sides, tree, deploy, log, warn }) }
  } finally {
    try {
      if (fs.existsSync(tree)) git(['worktree', 'remove', '--force', tree])
      fs.rmSync(base, { recursive: true, force: true })
    } catch (e) {
      warn(`移除部署用的暫時工作樹失敗（${tree}）：${String(e?.stderr || e?.message || e).trim().slice(0, 200)}`)
    }
  }
}

export async function runBackend({ git, gh, repo = DEFAULT_REPO, log, warn, dryRun = false, enabled = BACKEND_AUTO_ENABLED, exec = execIn, deploy = deployMain, probe = probeStatus, tmpRoot = os.tmpdir() }) {
  if (!enabled) return { status: 'off' }
  const { plan, sha, waiting } = pickBackendTarget({ git, gh, repo })
  if (!plan) {
    log(`後台：有改動要部署，但最近的主線提交都還沒檢查全綠（${waiting}）`)
    return { status: 'waiting' }
  }
  if (plan.blocked.length) return { status: 'blocked', reason: plan.blocked.join('；') }
  if (!plan.sides.length) return { status: 'idle' }
  const labels = plan.sides.map(s => s.side.label).join('、')
  if (dryRun) {
    log(`只報告：會把 ${sha.slice(0, 8)} 的${labels}部署上去`)
    return { status: 'would-deploy', sha }
  }
  log(`後台：開始部署 ${sha}（${labels}）`)
  const { problem, stuck } = await deployAt({ git, sha, sides: plan.sides, exec, deploy, probe, log, warn, tmpRoot })
  return problem ? { status: 'failed', reason: problem, stuck } : { status: 'deployed', sha, labels }
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })

export async function main(argv = process.argv.slice(2), {
  git = args => run('git', ['-c', 'core.quotepath=off', ...args]),
  gh = args => run('gh', args),
  log = console.log,
  warn = console.error,
  ...rest
} = {}) {
  if (argv.some(a => a !== '--dry-run')) {
    warn(`不認得的參數：${argv.join(' ')}`)
    return 2
  }
  try {
    const r = await runBackend({ ...rest, git, gh, log, warn, dryRun: argv.includes('--dry-run') })
    if (r.status === 'deployed') log(`${DEPLOYED_MARKER} ${r.sha.slice(0, 8)} ${r.labels}`)
    if (r.status === 'blocked') log(`${BLOCKED_MARKER} ${r.reason}`)
    if (r.status !== 'failed') return 0
    if (r.stuck) log(`${GATE_OPEN_MARKER} ${r.stuck}`)
    warn(r.stuck ? `${r.reason}；${r.stuck}的部署紀錄沒撤銷成功，發版閘可能放行，要馬上停發版` : r.reason)
    return 1
  } catch (e) {
    warn(`後台自動部署沒做成：${String(e?.stderr || e?.message || e).trim()}`)
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
