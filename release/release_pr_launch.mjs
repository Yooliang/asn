import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lineSwitchProblem } from './release_pr.mjs'

export const RELEASE_PR_EVERY_MS = 15 * 60 * 1000
export const RELEASE_PR_TIMEOUT_MS = 5 * 60 * 1000
export const openedMessage = (version, number, line = false) => line
  ? `發版線已開：版本 ${version}${number ? `（#${number}）` : ''}。這張是草稿、不用合併，檢查過了會自動打標籤；更新說明是機器整理的，要改就改在發版分支上。`
  : `版本 PR 已開：release: ${version}${number ? `（#${number}）` : ''}。更新說明是機器整理的，看過改過再併。`
export const FAILED_MESSAGE = '版本 PR 沒開成，之後會再試，原因看 auto-publish.log；發版流程不受影響'
const OPENED = /^ASN_RELEASE_PR_OPENED (\d+\.\d+\.\d+) ?(\d*)\r?$/m

export function inMainTree(deps, { tmpRoot, prefix, extra = [] }, body) {
  const git = args => {
    const r = deps.git(args)
    if (r.status !== 0) throw new Error(`git ${args[0]} 失敗：${String(r.stderr).trim().slice(0, 200)}`)
  }
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  const base = fs.mkdtempSync(path.join(tmpRoot, prefix))
  try {
    const tree = path.join(base, 'script')
    git(['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'])
    return body({ base, tree })
  } finally {
    for (const name of [...extra, 'script']) {
      const tree = path.join(base, name)
      if (!fs.existsSync(tree)) continue
      const r = deps.git(['worktree', 'remove', '--force', tree])
      if (r.status !== 0) deps.log(`移除暫時工作樹失敗（${tree}）：${String(r.stderr).trim().slice(0, 200)}`)
    }
    try { fs.rmSync(base, { recursive: true, force: true }) } catch (e) { deps.log(`刪暫存資料夾失敗（${base}）：${e.message}`) }
  }
}

export function runFromMain(deps, { dryRun = false, tmpRoot = os.tmpdir() } = {}) {
  return inMainTree(deps, { tmpRoot, prefix: 'asn-release-pr-', extra: ['edit'] }, ({ base, tree }) => {
    const line = !lineSwitchProblem(() => fs.readFileSync(path.join(tree, 'release', 'release_line.mjs'), 'utf8').replace(/\r/g, ''), 'origin/main')
    const args = [path.join(tree, 'release', 'release_pr.mjs'), '--work-dir', base, ...(line ? ['--release-line'] : []), ...(dryRun ? ['--dry-run'] : [])]
    return { ...deps.spawn(process.execPath, args, { cwd: tree, timeout: RELEASE_PR_TIMEOUT_MS }), line }
  })
}

const rounds = new WeakMap()

export function releasePrRound(opts, deps, post, { run = runFromMain } = {}) {
  const state = rounds.get(deps) ?? { at: -Infinity, told: false }
  rounds.set(deps, state)
  const now = deps.now()
  if (now - state.at < RELEASE_PR_EVERY_MS) return
  state.at = now
  let r
  try {
    r = run(deps, { dryRun: opts.dryRunOnly })
  } catch (e) {
    r = { status: 1, stdout: '', stderr: e.message }
  }
  deps.log(`版本 PR 檢查結束碼 ${r.status}\n--- stdout ---\n${r.stdout ?? ''}\n--- stderr ---\n${r.stderr ?? ''}`)
  if (r.status !== 0) {
    if (!state.told) state.told = post(FAILED_MESSAGE, { noAlert: true })
    return
  }
  state.told = false
  const opened = OPENED.exec(r.stdout ?? '')
  if (opened) post(openedMessage(opened[1], opened[2], r.line === true), { noAlert: true })
}
