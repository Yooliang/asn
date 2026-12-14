// 「基準檔只准減少」的守門共用：找出要比的 PR base、讀那個提交上的檔。
// node-test 在 pull_request 時設 ASN_HINT_BASE＝PR 的 base 提交（workflow 只抓這個 sha）；設了卻讀不到就是守門沒在跑，直接紅。
// 沒設（本機、推 main、其他 job）就用本機的 origin/main，沒有就略過。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

export const gitAt = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 29 })

/** 回傳 { ref }，或 { skip: 略過的原因 } */
export function resolveBaseRef(cwd, env = process.env) {
  const ok = args => { try { gitAt(cwd, args); return true } catch { return false } }
  const base = (env.ASN_HINT_BASE || '').trim()
  if (base) {
    assert.ok(ok(['cat-file', '-e', `${base}^{commit}`]), `抓不到 PR 的 base（${base}）：請確認 asn-node-tests.yml 有「取得 PR 的 base」那一步`)
    return { ref: base }
  }
  if (!ok(['rev-parse', '--verify', '--quiet', 'origin/main'])) return { skip: '沒有指定 PR 的 base，本機也沒有 origin/main（守門由 node-test 的 pull_request 負責）' }
  return { ref: 'origin/main' }
}

/** 是不是「推 main」那一輪：GitHub 的 push 事件、分支是 main、而且沒有 PR 的 base。本機與手動觸發都不算 */
export const isMainPush = (env = process.env) => !(env.ASN_HINT_BASE || '').trim() &&
  env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main'

// repoPath 是從 repo 根目錄算的。ls-tree 的路徑預設相對於 cwd，一定要 --full-tree，
// 否則輸出永遠空白＝永遠當成「第一次加入」略過（#2428 二審抓到）。git 本身出錯會丟例外＝紅
export const existsAt = (cwd, ref, repoPath) => gitAt(cwd, ['ls-tree', '--full-tree', ref, '--', repoPath]).trim() !== ''
export const showAt = (cwd, ref, repoPath) => gitAt(cwd, ['show', `${ref}:${repoPath}`])
