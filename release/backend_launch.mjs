import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const BACKEND_EVERY_MS = 5 * 60 * 1000
export const BACKEND_TIMEOUT_MS = 20 * 60 * 1000
export const BACKEND_FAILED_MESSAGE = '後台自動部署沒做成，需要的後台沒上之前不會發版；不會自動重套資料庫，原因看 auto-publish.log'
export const deployedMessage = (sha, labels) => `後台已自動部署（主線 ${sha}：${labels}）`
export const blockedMessage = reason => `後台有改動沒有自動部署，要人處理：${reason}`

const DEPLOYED = /^ASN_BACKEND_DEPLOYED ([0-9a-f]{8}) (.+?)\r?$/m
const BLOCKED = /^ASN_BACKEND_BLOCKED (.+?)\r?$/m
const SECRET = /(sbp_|eyJ)[A-Za-z0-9_.-]+/g

export function runBackendFromMain(deps, { dryRun = false, tmpRoot = os.tmpdir() } = {}) {
  const git = args => {
    const r = deps.git(args)
    if (r.status !== 0) throw new Error(`git ${args[0]} 失敗：${String(r.stderr).trim().slice(0, 200)}`)
  }
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  const base = fs.mkdtempSync(path.join(tmpRoot, 'asn-backend-script-'))
  const tree = path.join(base, 'script')
  try {
    git(['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'])
    const script = path.join(tree, 'release', 'backend_auto.mjs')
    if (!fs.existsSync(script)) return { status: 0, stdout: '', stderr: '' }
    return deps.spawn(process.execPath, [script, ...(dryRun ? ['--dry-run'] : [])], { cwd: tree, timeout: BACKEND_TIMEOUT_MS })
  } finally {
    if (fs.existsSync(tree)) {
      const r = deps.git(['worktree', 'remove', '--force', tree])
      if (r.status !== 0) deps.log(`移除暫時工作樹失敗（${tree}）：${String(r.stderr).trim().slice(0, 200)}`)
    }
    try { fs.rmSync(base, { recursive: true, force: true }) } catch (e) { deps.log(`刪暫存資料夾失敗（${base}）：${e.message}`) }
  }
}

const rounds = new WeakMap()

function report(state, r, post) {
  if (r.status !== 0) {
    if (state.told !== 'failed' && post(BACKEND_FAILED_MESSAGE, { noAlert: true })) state.told = 'failed'
    return
  }
  const deployed = DEPLOYED.exec(r.stdout ?? '')
  if (deployed) post(deployedMessage(deployed[1], deployed[2]), { noAlert: true })
  const blocked = BLOCKED.exec(r.stdout ?? '')?.[1] ?? ''
  const repeated = blocked !== '' && blocked === state.seen
  state.seen = blocked
  if (!blocked) state.told = ''
  else if (repeated && state.told !== blocked && post(blockedMessage(blocked), { noAlert: true })) state.told = blocked
}

export function backendRound(opts, deps, post, { run = runBackendFromMain } = {}) {
  const state = rounds.get(deps) ?? { at: -Infinity, told: '', seen: '' }
  rounds.set(deps, state)
  const now = deps.now()
  if (now - state.at < BACKEND_EVERY_MS) return
  state.at = now
  let r
  try {
    r = run(deps, { dryRun: opts.dryRunOnly })
  } catch (e) {
    r = { status: 1, stdout: '', stderr: e.message }
  }
  const output = `${r.stdout ?? ''}\n--- stderr ---\n${r.stderr ?? ''}`.replace(SECRET, '<遮>')
  deps.log(`後台部署檢查結束碼 ${r.status}\n--- stdout ---\n${output}`)
  report(state, r, post)
}
