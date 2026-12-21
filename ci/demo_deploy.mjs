import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { demoScopeOf } from './scope.mjs'
import { getOnline, retryChecks, sameTextProblems } from '../release/online_checks.mjs'

export const DEMO_BASES = ['https://asnmessenger-app.web.app', 'https://demo.myasn.app']
export const DEMO_SKINS = ['aero', 'modern', 'line']
export const PREVIEW_GATE = '預覽站瀏覽器檢查'
export const previewJobName = skin => `${PREVIEW_GATE}（${skin}）`
export const DEPLOYED_FILE = 'deployed.txt'
export const DIST_ARTIFACT = 'demo-dist'
const SHA_RE = /^[0-9a-f]{40}$/
const NOT_FOUND_RE = / 回 HTTP 404$/
export const jobTitle = job => job?.name

export function checkedProblems(jobs) {
  const problems = []
  for (const title of [PREVIEW_GATE, ...DEMO_SKINS.map(previewJobName)]) {
    const hit = jobs.filter(j => jobTitle(j) === title)
    if (hit.length !== 1) problems.push(`那一輪「${title}」有 ${hit.length} 筆，要剛好一筆`)
    else if (hit[0].conclusion !== 'success') problems.push(`那一輪「${title}」不是 success（${hit[0].conclusion ?? hit[0].status}）`)
  }
  return problems
}

export function readJobs(gh, { repo, runId, attempt }) {
  if (!/^\d+$/.test(String(runId)) || !/^\d+$/.test(String(attempt))) throw new Error(`那一輪的編號或嘗試次數不對：${runId}／${attempt}`)
  const r = gh(['api', `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`])
  if (r.status !== 0) throw new Error(`讀不到那一輪的工作清單：${String(r.stderr || r.stdout).trim().slice(0, 200)}`)
  let body
  try { body = JSON.parse(r.stdout) } catch { throw new Error('那一輪的工作清單不是合法的 JSON') }
  if (!Array.isArray(body?.jobs)) throw new Error('那一輪的工作清單看不出有哪些工作')
  if (body.total_count !== body.jobs.length) throw new Error(`那一輪的工作清單沒讀完（${body.jobs.length}／${body.total_count}）`)
  return body.jobs
}

export async function readOnline(fetchFn, t) {
  const r = await getOnline(fetchFn, `${DEMO_BASES[0]}/${DEPLOYED_FILE}`, t, 'text')
  if (r.err) {
    if (NOT_FOUND_RE.test(r.err)) return { missing: true }
    throw new Error(`讀不到線上的 ${DEPLOYED_FILE}：${r.err}`)
  }
  const sha = r.value.trim()
  if (!SHA_RE.test(sha)) throw new Error(`線上的 ${DEPLOYED_FILE} 不是一個提交：${sha.slice(0, 60)}`)
  return { sha }
}

const isAncestor = (git, a, b) => {
  const r = git(['merge-base', '--is-ancestor', a, b])
  if (r.status === 0) return true
  if (r.status === 1) return false
  throw new Error(`git merge-base 失敗：${String(r.stderr || r.stdout).trim().slice(0, 200)}`)
}

export function decide({ git, head, online, recheck = false }) {
  if (!SHA_RE.test(String(head))) throw new Error(`那一輪的提交不對：${head}`)
  if (!isAncestor(git, head, 'origin/main')) throw new Error(`那一輪的提交 ${head.slice(0, 8)} 不在主線上`)
  if (online.missing) return { deploy: true, why: `線上還沒有 ${DEPLOYED_FILE}，第一次部署` }
  if (online.sha === head) return { deploy: false, why: '線上已經是這個提交' }
  if (git(['cat-file', '-e', `${online.sha}^{commit}`]).status !== 0) return { deploy: true, why: `線上記的提交 ${online.sha.slice(0, 8)} 在 repo 裡找不到` }
  if (!isAncestor(git, online.sha, 'origin/main')) return { deploy: true, why: `線上記的提交 ${online.sha.slice(0, 8)} 不在主線上` }
  if (isAncestor(git, head, online.sha)) return { deploy: false, why: `線上已經是更新的提交 ${online.sha.slice(0, 8)}` }
  if (!isAncestor(git, online.sha, head)) return { deploy: true, why: `線上的提交 ${online.sha.slice(0, 8)} 不是這一版的祖先` }
  if (recheck) return { deploy: true, why: `線上還是較舊的 ${online.sha.slice(0, 8)}` }
  const r = git(['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', online.sha, head])
  if (r.status !== 0) throw new Error(`git diff 失敗：${String(r.stderr || r.stdout).trim().slice(0, 200)}`)
  const { deploy, hits } = demoScopeOf(r.stdout.split('\n'))
  return deploy
    ? { deploy: true, why: `從線上的 ${online.sha.slice(0, 8)} 起改到 ${hits.length} 個 demo 站的檔，例如 ${hits[0]}` }
    : { deploy: false, why: `從線上的 ${online.sha.slice(0, 8)} 起沒有改到 demo 站` }
}

export async function verifyProblems({ fetchFn, dist, head, t }) {
  const index = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  return [
    ...await sameTextProblems({ fetchFn, bases: DEMO_BASES, path: `/${DEPLOYED_FILE}`, t, expected: head, label: '這次部署的提交' }),
    ...await sameTextProblems({ fetchFn, bases: DEMO_BASES, path: '/index.html', t, expected: index, label: '建出來的首頁' }),
  ]
}

const spawnIn = (cmd, cwd) => args => spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export async function main(argv = process.argv.slice(2), env = process.env, {
  git = spawnIn('git', repoRoot), gh = spawnIn('gh', repoRoot), fetchFn = fetch, now = Date.now,
  sleep = ms => new Promise(r => setTimeout(r, ms)), out = s => process.stdout.write(`${s}\n`), log = s => process.stderr.write(`${s}\n`),
  summary = s => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${s}\n`) },
} = {}) {
  const mode = argv[0]
  const head = String(env.HEAD_SHA ?? '')
  try {
    if (mode === 'plan' || mode === 'recheck') {
      if (mode === 'plan') {
        const jobs = readJobs(gh, { repo: env.GITHUB_REPOSITORY, runId: env.RUN_ID, attempt: env.RUN_ATTEMPT })
        const bad = checkedProblems(jobs)
        if (bad.length) throw new Error(`主線的預覽站檢查沒有全部通過：${bad.join('；')}`)
      }
      const { deploy, why } = decide({ git, head, online: await readOnline(fetchFn, now()), recheck: mode === 'recheck' })
      log(`${deploy ? '要部署' : '不部署'}：${why}`)
      summary(`${mode === 'plan' ? '判斷' : '部署前再查'}：${deploy ? '要部署' : '不部署'}，${why}`)
      out(`deploy=${deploy}`)
      return 0
    }
    if (mode === 'verify') {
      const dist = argv[1]
      if (!dist) throw new Error('verify 要給建好的資料夾')
      const r = await retryChecks(() => verifyProblems({ fetchFn, dist, head, t: now() }), { label: 'demo 站線上核對', attempts: 10, intervalMs: 6000, sleep, log })
      if (!r.ok) throw new Error(`demo 站線上核對沒過：${r.problems.join('；')}`)
      log(`demo 站線上核對通過（第 ${r.attempts} 次）`)
      return 0
    }
    throw new Error(`不認得的模式：${mode ?? '（沒給）'}，只有 plan、recheck、verify`)
  } catch (e) {
    log(`demo 站部署（${head.slice(0, 8) || '沒有提交'}）：${e.message}`)
    summary(`demo 站部署（${head.slice(0, 8) || '沒有提交'}）出錯：${e.message}`)
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
